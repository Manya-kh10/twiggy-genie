import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    testTimeout: 20_000,
    hookTimeout: 60_000,
    env: { LLM_API_KEY: "", SIM_STAGE_SECONDS: "3600" },
  },
});
