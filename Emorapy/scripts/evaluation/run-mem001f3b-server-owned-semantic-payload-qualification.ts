import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  assertMem001f3bZeroNetworkEnvironment,
  generateMem001f3bReport,
  renderMem001f3bReport,
} from "./mem001f3b-server-owned-semantic-payload-qualification";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/mem001f3b-server-owned-semantic-payload-report.json",
);

async function main() {
  assertMem001f3bZeroNetworkEnvironment(process.env);
  const report = generateMem001f3bReport();
  const rendered = await renderMem001f3bReport(report);

  if (process.argv.includes("--verify")) {
    if (readFileSync(reportPath, "utf8") !== rendered) {
      throw new Error("MEM-001F3B committed report is not reproducible.");
    }
    process.stdout.write(
      `${JSON.stringify({
        event: "mem001f3b_server_owned_semantic_payload_verified",
        decision: report.summary.decision,
        reportPath,
      })}\n`,
    );
    return;
  }

  process.stdout.write(rendered);
}

void main();
