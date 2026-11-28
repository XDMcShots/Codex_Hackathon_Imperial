import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  assertCtx006b1cZeroNetworkEnvironment,
  generateCtx006b1cReport,
  renderCtx006b1cReport,
} from "./ctx006b1c-private-compact-luna-qualification";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/ctx006b1c-private-compact-luna-qualification-report.json",
);

async function main() {
  assertCtx006b1cZeroNetworkEnvironment(process.env);
  const rendered = await renderCtx006b1cReport(generateCtx006b1cReport());
  if (process.argv.includes("--verify")) {
    if (readFileSync(reportPath, "utf8") !== rendered) {
      throw new Error("CTX-006B1C qualification golden drifted.");
    }
    process.stdout.write(
      `${JSON.stringify({
        event: "ctx006b1c_private_compact_luna_qualification_verified",
        zeroNetwork: true,
        providerCallsPerformed: 0,
      })}\n`,
    );
    return;
  }
  process.stdout.write(rendered);
}

void main();
