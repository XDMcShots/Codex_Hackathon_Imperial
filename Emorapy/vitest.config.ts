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
    include: ["tests/unit/**/*.test.ts", "tests/contract/**/*.test.ts"],
    exclude: [
      "tests/unit/server/fake-model-adapter.test.ts",
      "tests/unit/server/model-output-schema.test.ts",
      "tests/unit/server/model-task-request.test.ts",
      "tests/unit/server/v8b3-model-eval.test.ts",
    ],
    restoreMocks: true,
  },
});
