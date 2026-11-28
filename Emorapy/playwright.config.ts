import { resolve } from "node:path";

import { defineConfig, devices } from "@playwright/test";

const requiredEnvironmentVariables = [
  "APP_ENV",
  "APP_BASE_URL",
  "DATABASE_URL",
  "DEMO_FIXTURE_NAMESPACE",
  "SESSION_SIGNING_SECRET",
  "REPAIR_PLAN_CO_DESIGN_V1",
] as const;

const allowedRepairPlanCoDesignModes = new Set([
  "disabled",
  "enabled",
  "contextual",
]);

const missingVariables = requiredEnvironmentVariables.filter(
  (variableName) => !process.env[variableName],
);

if (missingVariables.length > 0) {
  throw new Error(
    `Browser test environment is incomplete: ${missingVariables.join(", ")}`,
  );
}

if (
  !allowedRepairPlanCoDesignModes.has(process.env.REPAIR_PLAN_CO_DESIGN_V1!)
) {
  throw new Error(
    "Browser tests require an explicit Repair Plan co-design profile: disabled, enabled, or contextual.",
  );
}

const baseUrl = new URL(process.env.APP_BASE_URL!);
const allowedHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);
const outputDir =
  process.env.PLAYWRIGHT_OUTPUT_DIR ?? "./output/playwright/test-results";
const webServerEnvironment: Record<string, string> = {};
for (const [name, value] of Object.entries(process.env)) {
  if (value !== undefined) webServerEnvironment[name] = value;
}
webServerEnvironment.CTX_PRIVATE_LIFECYCLE_V1_ENABLED = "true";
webServerEnvironment.CTX_SHARED_AI_SOURCE_TIME_MODE = "enforced";

if (
  process.env.APP_ENV === "test" &&
  process.env.AUTH_PROVIDER === "demo" &&
  process.env.MODEL_PROVIDER === "fake"
) {
  const diagnosticFile = resolve(
    process.cwd(),
    outputDir,
    "shared-memory-http-diagnostics.ndjson",
  );
  const diagnosticPreload = resolve(
    __dirname,
    "tests/e2e/support/shared-memory-http-diagnostic-preload.cjs",
  );
  const inheritedNodeOptions = process.env.NODE_OPTIONS?.trim();
  webServerEnvironment.NODE_OPTIONS = [
    inheritedNodeOptions,
    `--require=${JSON.stringify(diagnosticPreload)}`,
  ]
    .filter(Boolean)
    .join(" ");
  webServerEnvironment.ECR_SHARED_MEMORY_HTTP_DIAGNOSTIC_FILE = diagnosticFile;
  process.env.ECR_SHARED_MEMORY_HTTP_DIAGNOSTIC_FILE = diagnosticFile;
}

if (
  !allowedHosts.has(baseUrl.hostname) ||
  !baseUrl.port.match(/^\d{2,5}$/) ||
  (process.env.APP_ENV !== "local" && process.env.APP_ENV !== "test")
) {
  throw new Error("Browser tests require an explicit local or test profile.");
}

export default defineConfig({
  testDir: "./tests/e2e",
  outputDir,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: 1,
  reporter:
    process.env.REPAIR_PLAN_E2E_STRICT === "1"
      ? [["list"], ["./scripts/repair-plan-profile-reporter.ts"]]
      : "list",
  timeout: 20_000,
  expect: { timeout: 5_000 },
  use: {
    baseURL: baseUrl.toString(),
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command: `pnpm start --hostname ${baseUrl.hostname} --port ${baseUrl.port}`,
    env: webServerEnvironment,
    url: new URL("/api/health", baseUrl).toString(),
    reuseExistingServer: false,
    timeout: 15_000,
  },
});
