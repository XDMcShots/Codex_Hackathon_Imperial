import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTypeScript from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTypeScript,
  globalIgnores([
    ".next/**",
    "coverage/**",
    "dist/**",
    "build/**",
    "output/**",
    "next-env.d.ts",
    "src/server/ai/conversation-runtime/upstream/openclaw-core.mjs",
    "src/server/ai/conversation-runtime/upstream-v2/openclaw-core.mjs",
  ]),
]);
