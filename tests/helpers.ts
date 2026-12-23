import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { AgentEvent, Preview, TurnStats } from "../src/agent/types.js";
import { startServer } from "../src/server.js";

export type Server = Awaited<ReturnType<typeof startServer>>;
export const boot = () => startServer({ port: 0, databaseUrl: process.env.TEST_DATABASE_URL ?? "", pgliteDir: "memory" });

export interface Profile { diet: string; allergens?: string[]; city: string; budget?: number }

export async function evalToken(server: Server, profile: Profile) {
  const response = await fetch(`${server.url}/api/eval/token`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(profile) });
  if (!response.ok) throw new Error(await response.text());
  return ((await response.json()) as { token: string }).token;
}

/** Calls tools the way an outside assistant does. Returns the data, or the error code. */
export async function mcp(server: Server, token: string) {
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  await client.listTools(); // Makes the client check results against the output schemas.
  return {
    client,
    async ok(name: string, args: Record<string, unknown> = {}): Promise<any> {
      const result = await client.callTool({ name, arguments: args });
      if (result.isError) throw new Error(`${name}: ${JSON.stringify(result.content)}`);
      return result.structuredContent;
    },
    async fails(name: string, args: Record<string, unknown> = {}): Promise<any> {
      const result = await client.callTool({ name, arguments: args });
      if (!result.isError) throw new Error(`${name} should have failed: ${JSON.stringify(result.structuredContent)}`);
      const text = (result.content as { text: string }[])[0]!.text;
      return text.startsWith("{") ? JSON.parse(text).error : { code: "INVALID_INPUT", message: text };
    },
  };
}

export interface Turn { text: string; tools: { name: string; ok: boolean; args: any; summary: string }[]; preview?: Preview; order?: any; conversationId: string; stats: TurnStats }

export function chat(server: Server, token: string, planner?: "llm" | "rules") {
  let conversationId: string | undefined;
  return async (message: string): Promise<Turn> => {
    const response = await fetch(`${server.url}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ message, conversation_id: conversationId, planner }),
    });
    const events = (await response.text()).split("\n\n").filter(Boolean).map((e) => JSON.parse(e.slice(6)) as AgentEvent);
    const turn = { text: "", tools: [] } as unknown as Turn;
    const starts = new Map<string, Extract<AgentEvent, { type: "tool_start" }>>();
    for (const event of events) {
      if (event.type === "text") turn.text += event.delta;
      if (event.type === "tool_start") starts.set(event.id, event);
      if (event.type === "tool_end") turn.tools.push({ name: starts.get(event.id)!.name, args: starts.get(event.id)!.args, ok: event.ok, summary: event.summary });
      if (event.type === "preview") turn.preview = event.preview;
      if (event.type === "order") turn.order = event.order;
      if (event.type === "done") {
        turn.stats = event.stats;
        turn.conversationId = conversationId = event.conversation_id;
      }
    }
    if (!turn.stats) throw new Error(`The turn did not finish: ${JSON.stringify(events)}`);
    return turn;
  };
}
