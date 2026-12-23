import type { AddressInfo } from "node:net";
import { connect } from "./db/client.js";
import { migrate } from "./db/schema.js";
import { seed } from "./db/seed.js";
import { createApp } from "./http/app.js";
import { startSimulator } from "./services/orders.js";

/** Starts everything in one process. Tests and evals use it with port 0 and an in-memory database. */
export async function startServer(options: { port: number; databaseUrl: string; pgliteDir: string }) {
  const db = await connect(options.databaseUrl, options.pgliteDir);
  await db.tx(async (q) => {
    await q.query("SELECT pg_advisory_xact_lock(74091)"); // Two instances may start at the same moment.
    await migrate(q);
    await seed(q);
  });
  let port = options.port;
  // Genie reaches the MCP server the way any other client does: over HTTP, with the user's token.
  const app = createApp(db, () => `http://127.0.0.1:${port}/mcp`);
  const http = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
    const listener = app.listen(options.port, (error?: Error) => (error ? reject(error) : resolve(listener)));
  });
  port = (http.address() as AddressInfo).port;
  const stopSimulator = startSimulator(db);
  return {
    db,
    url: `http://127.0.0.1:${port}`,
    async stop() {
      stopSimulator();
      http.closeAllConnections();
      await new Promise((resolve) => http.close(resolve));
      await db.close();
    },
  };
}
