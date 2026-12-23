import { config } from "./config.js";
import { startServer } from "./server.js";

const server = await startServer(config);
console.log(`Twiggy is running at ${server.url} (MCP at ${server.url}/mcp)`);
console.log(`Database: ${config.databaseUrl ? "Postgres" : `embedded, ${config.pgliteDir}`}. Planner: ${config.llm.apiKey ? config.llm.model : "rules, no LLM_API_KEY set"}.`);

for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void server.stop().then(() => process.exit(0)));
