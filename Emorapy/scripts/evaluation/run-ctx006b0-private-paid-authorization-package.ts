import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  assertCtx006b0ZeroNetworkEnvironment,
  generateCtx006b0AuthorizationReport,
  renderCtx006b0AuthorizationReport,
} from "./ctx006b0-private-paid-authorization-package";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/ctx006b0-private-paid-authorization-package-report.json",
);

async function main() {
  assertCtx006b0ZeroNetworkEnvironment(process.env);
  const rendered = await renderCtx006b0AuthorizationReport(
    generateCtx006b0AuthorizationReport(),
  );
  if (process.argv.includes("--verify")) {
    if (readFileSync(reportPath, "utf8") !== rendered) {
      throw new Error("CTX-006B0 authorization package golden drifted.");
    }
    process.stdout.write(
      `${JSON.stringify({
        event: "ctx006b0_private_paid_authorization_package_verified",
        zeroNetwork: true,
        providerCallsPerformed: 0,
      })}\n`,
    );
    return;
  }
  process.stdout.write(rendered);
}

void main();
