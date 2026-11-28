import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  assertCtx006aParentImmutableControls,
  assertCtx006aParentZeroNetworkEnvironment,
  generateCtx006aParentClosureReport,
  renderCtx006aParentClosureReport,
} from "./ctx006a-private-final-candidate-manifest";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/ctx006a-private-final-candidate-manifest-report.json",
);

async function main() {
  assertCtx006aParentZeroNetworkEnvironment(process.env);
  assertCtx006aParentImmutableControls();
  const rendered = await renderCtx006aParentClosureReport(
    generateCtx006aParentClosureReport(),
  );

  if (process.argv.includes("--write")) {
    writeFileSync(reportPath, rendered);
    process.stdout.write(
      `${JSON.stringify({
        event: "ctx006a_parent_closure_report_written",
        reportPath,
      })}\n`,
    );
    return;
  }
  if (process.argv.includes("--verify")) {
    if (readFileSync(reportPath, "utf8") !== rendered) {
      throw new Error("CTX-006A parent closure report is not reproducible.");
    }
    process.stdout.write(
      `${JSON.stringify({
        event: "ctx006a_parent_closure_report_verified",
        reportPath,
      })}\n`,
    );
    return;
  }
  process.stdout.write(rendered);
}

void main();
