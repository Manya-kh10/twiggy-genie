import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

if (existsSync(".env")) process.loadEnvFile(".env");

const num = (value: string | undefined, fallback: number) => {
  const n = Number(value);
  return value && Number.isFinite(n) ? n : fallback;
};

export const config = {
  port: num(process.env.PORT, 3000),
  databaseUrl: process.env.DATABASE_URL || "",
  pgliteDir: process.env.PGLITE_DIR || ".data/pglite",
  dataDir: fileURLToPath(new URL("../data/", import.meta.url)),
  webDir: fileURLToPath(new URL("../dist/web/", import.meta.url)),
  cookieSecure: process.env.COOKIE_SECURE === "true",
  llm: {
    apiKey: process.env.LLM_API_KEY || "",
    baseUrl: (process.env.LLM_BASE_URL || "https://generativelanguage.googleapis.com/v1beta/openai").replace(/\/$/, ""),
    model: process.env.LLM_MODEL || "gemini-3.5-flash-lite",
    priceInput: num(process.env.LLM_PRICE_INPUT, 0.3),
    priceOutput: num(process.env.LLM_PRICE_OUTPUT, 2.5),
    timeoutMs: num(process.env.LLM_TIMEOUT_MS, 30_000),
    maxRpm: num(process.env.LLM_MAX_RPM, 0),
    maxWaitMs: num(process.env.LLM_MAX_WAIT_MS, 8_000),
    attempts: 3,
  },
  simStageSeconds: num(process.env.SIM_STAGE_SECONDS, 20),
  confirmationTtlSeconds: num(process.env.CONFIRMATION_TTL_SECONDS, 600),
  /** Orders above this total need a second, separate confirmation. */
  highValueLimit: 2000,
};
