import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { assertCtx006b1aZeroNetworkEnvironment } from "./ctx006b1a-solo-founder-review-authorization-package";
import { renderCtx006b1GateReport } from "./ctx006b1-private-paid-wave-execution-gate";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/ctx006b1-private-paid-wave-execution-gate-report.json",
);

async function main() {
  assertCtx006b1aZeroNetworkEnvironment(process.env);
  const rendered = await renderCtx006b1GateReport();
  if (process.argv.includes("--verify")) {
    if (readFileSync(reportPath, "utf8") !== rendered) {
      throw new Error("CTX-006B1B execution-gate golden drifted.");
    }
    process.stdout.write(
      `${JSON.stringify({
        event: "ctx006b1b_private_paid_wave_execution_gate_verified",
        zeroNetwork: true,
        providerCallsPerformed: 0,
        providerResourcesCreated: false,
      })}\n`,
    );
    return;
  }
  process.stdout.write(rendered);
}

void main();
