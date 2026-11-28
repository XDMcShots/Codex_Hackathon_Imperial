import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  assertMem001f1ZeroNetworkEnvironment,
  generateMem001f1Report,
  renderMem001f1Report,
} from "./mem001f1-living-memory-adversarial-qualification";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/mem001f1-living-memory-adversarial-report.json",
);

async function main() {
  assertMem001f1ZeroNetworkEnvironment(process.env);
  const report = await generateMem001f1Report();
  const rendered = await renderMem001f1Report(report);

  if (process.argv.includes("--verify")) {
    if (readFileSync(reportPath, "utf8") !== rendered) {
      throw new Error("MEM-001F1 committed report is not reproducible.");
    }
    process.stdout.write(
      `${JSON.stringify({
        event: "mem001f1_living_memory_adversarial_qualification_verified",
        decision: report.summary.decision,
        reportPath,
      })}\n`,
    );
    return;
  }

  process.stdout.write(rendered);
}

void main();
