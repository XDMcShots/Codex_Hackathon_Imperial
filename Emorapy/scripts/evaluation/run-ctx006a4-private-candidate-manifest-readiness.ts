import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  assertCtx006a4ImmutableControls,
  assertCtx006a4ZeroNetworkEnvironment,
  generateCtx006a4ReadinessReport,
  renderCtx006a4ReadinessReport,
} from "./ctx006a4-private-candidate-manifest-readiness";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/ctx006a4-private-candidate-readiness-report.json",
);

async function main() {
  assertCtx006a4ZeroNetworkEnvironment(process.env);
  assertCtx006a4ImmutableControls();
  const rendered = await renderCtx006a4ReadinessReport(
    generateCtx006a4ReadinessReport(),
  );

  if (process.argv.includes("--write")) {
    writeFileSync(reportPath, rendered);
    process.stdout.write(
      `${JSON.stringify({
        event: "ctx006a4_private_candidate_readiness_written",
        reportPath,
      })}\n`,
    );
    return;
  }
  if (process.argv.includes("--verify")) {
    if (readFileSync(reportPath, "utf8") !== rendered) {
      throw new Error("CTX-006A4 repository report is not reproducible.");
    }
    process.stdout.write(
      `${JSON.stringify({
        event: "ctx006a4_private_candidate_readiness_verified",
        reportPath,
      })}\n`,
    );
    return;
  }
  process.stdout.write(rendered);
}

void main();
