import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    env: {
      CTX_SHARED_AI_SOURCE_TIME_MODE: "enforced",
      MODEL_PROVIDER: "fake",
    },
    globalSetup: ["./tests/integration/support/fictional-database-setup.ts"],
    fileParallelism: false,
    include: ["tests/integration/**/*.test.ts"],
    restoreMocks: true,
  },
});
