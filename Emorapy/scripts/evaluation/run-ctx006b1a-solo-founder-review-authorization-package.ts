import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  assertCtx006b1aZeroNetworkEnvironment,
  renderCtx006b1aAuthorizationReport,
} from "./ctx006b1a-solo-founder-review-authorization-package";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/ctx006b1a-solo-founder-review-authorization-package-report.json",
);

async function main() {
  assertCtx006b1aZeroNetworkEnvironment(process.env);
  const rendered = await renderCtx006b1aAuthorizationReport();
  if (process.argv.includes("--verify")) {
    if (readFileSync(reportPath, "utf8") !== rendered) {
      throw new Error("CTX-006B1A solo-founder package golden drifted.");
    }
    process.stdout.write(
      `${JSON.stringify({
        event: "ctx006b1a_solo_founder_authorization_package_verified",
        zeroNetwork: true,
        providerCallsPerformed: 0,
      })}\n`,
    );
    return;
  }
  process.stdout.write(rendered);
}

void main();
