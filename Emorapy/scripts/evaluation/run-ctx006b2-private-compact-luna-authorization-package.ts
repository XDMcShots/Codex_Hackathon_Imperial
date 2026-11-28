import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  assertCtx006b2ZeroNetworkEnvironment,
  generateCtx006b2AuthorizationReport,
  renderCtx006b2AuthorizationReport,
} from "./ctx006b2-private-compact-luna-authorization-package";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/ctx006b2-private-compact-luna-authorization-package-report.json",
);

async function main() {
  assertCtx006b2ZeroNetworkEnvironment(process.env);
  const rendered = await renderCtx006b2AuthorizationReport();
  if (process.argv.includes("--verify")) {
    if (readFileSync(reportPath, "utf8") !== rendered) {
      throw new Error("CTX-006B2 authorization package golden drifted.");
    }
    process.stdout.write(
      `${JSON.stringify({
        event: "ctx006b2_private_compact_luna_authorization_package_verified",
        packageDigest: generateCtx006b2AuthorizationReport().packageDigest,
        zeroNetwork: true,
        providerCallsPerformed: 0,
      })}\n`,
    );
    return;
  }
  process.stdout.write(rendered);
}

void main();
