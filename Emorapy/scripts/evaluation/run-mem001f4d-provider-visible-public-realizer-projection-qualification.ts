import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  assertMem001f4dZeroNetworkEnvironment,
  generateMem001f4dReport,
  renderMem001f4dReport,
} from "./mem001f4d-provider-visible-public-realizer-projection-qualification";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/mem001f4d-provider-visible-public-realizer-projection-report.json",
);

async function main() {
  assertMem001f4dZeroNetworkEnvironment(process.env);
  const report = generateMem001f4dReport();
  const rendered = await renderMem001f4dReport(report);

  if (process.argv.includes("--write-golden")) {
    writeFileSync(reportPath, rendered, { encoding: "utf8" });
    process.stdout.write(
      `${JSON.stringify({
        event: "mem001f4d_provider_visible_projection_golden_written",
        decision: report.summary.decision,
        reportPath,
      })}\n`,
    );
    return;
  }

  if (process.argv.includes("--verify")) {
    if (readFileSync(reportPath, "utf8") !== rendered) {
      throw new Error("MEM-001F4D committed report is not reproducible.");
    }
    process.stdout.write(
      `${JSON.stringify({
        event: "mem001f4d_provider_visible_projection_verified",
        decision: report.summary.decision,
        reportPath,
      })}\n`,
    );
    return;
  }

  process.stdout.write(rendered);
}

void main();
