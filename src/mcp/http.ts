import type { Request, Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Db } from "../db/client.js";
import { userForToken } from "../services/auth.js";
import { createMcpServer } from "./server.js";

const rpcError = (res: Response, status: number, message: string) => res.status(status).json({ jsonrpc: "2.0", id: null, error: { code: -32000, message } });

/** Clients differ in casing. "dishId" and "dish_id" mean the same argument. */
function snakeCaseArguments(body: unknown) {
  for (const message of Array.isArray(body) ? body : [body]) {
    const args = message?.method === "tools/call" && message.params?.arguments;
    if (args && typeof args === "object") {
      message.params.arguments = Object.fromEntries(Object.entries(args).map(([k, v]) => [k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`), v]));
    }
  }
  return body;
}

/** Streamable HTTP without sessions: each request carries its own token and stands alone, so any instance can answer. */
export const mcpHandler = (db: Db) => async (req: Request, res: Response) => {
  const token = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? "")?.[1];
  const user = token ? await userForToken(db, token) : null;
  if (!user) {
    res.setHeader("WWW-Authenticate", 'Bearer realm="twiggy"');
    return void rpcError(res, 401, "A valid bearer token is required. See the README for how to get one.");
  }
  if (req.method !== "POST") return void rpcError(res.setHeader("Allow", "POST"), 405, "Use POST. This server keeps no sessions.");

  const server = createMcpServer(db, user);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => void server.close());
  await server.connect(transport);
  await transport.handleRequest(req, res, snakeCaseArguments(req.body));
};
