import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  assertCtx006b4cZeroNetworkEnvironment,
  generateCtx006b4cAuthorizationReport,
  renderCtx006b4cAuthorizationReport,
} from "./ctx006b4c-private-fictional-canary-authorization-package";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/ctx006b4c-private-fictional-canary-authorization-package-report.json",
);

async function main() {
  assertCtx006b4cZeroNetworkEnvironment(process.env);
  const rendered = await renderCtx006b4cAuthorizationReport();
  if (process.argv.includes("--verify")) {
    if (readFileSync(reportPath, "utf8") !== rendered) {
      throw new Error("CTX-006B4C authorization package golden drifted.");
    }
    process.stdout.write(
      `${JSON.stringify({
        event: "ctx006b4c_private_fictional_canary_authorization_package_verified",
        packageDigest: generateCtx006b4cAuthorizationReport().packageDigest,
        contentCallCount: 6,
        absoluteSpendCeilingNanoUsd: 5_000_000_000,
        zeroNetwork: true,
        providerCallsPerformed: 0,
      })}\n`,
    );
    return;
  }
  process.stdout.write(rendered);
}

void main();
