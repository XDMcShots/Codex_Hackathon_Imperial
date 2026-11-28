import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  assertMem001f4bZeroNetworkEnvironment,
  generateMem001f4bReport,
  renderMem001f4bReport,
} from "./mem001f4b-server-owned-public-realizer-payload-qualification";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/mem001f4b-server-owned-public-realizer-payload-report.json",
);

async function main() {
  assertMem001f4bZeroNetworkEnvironment(process.env);
  const report = generateMem001f4bReport();
  const rendered = await renderMem001f4bReport(report);

  if (process.argv.includes("--verify")) {
    if (readFileSync(reportPath, "utf8") !== rendered) {
      throw new Error("MEM-001F4B committed report is not reproducible.");
    }
    process.stdout.write(
      `${JSON.stringify({
        event: "mem001f4b_server_owned_public_realizer_payload_verified",
        decision: report.summary.decision,
        reportPath,
      })}\n`,
    );
    return;
  }

  process.stdout.write(rendered);
}

void main();
