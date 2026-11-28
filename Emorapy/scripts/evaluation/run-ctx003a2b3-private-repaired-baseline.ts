import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { assertCtx006a1ZeroNetworkEnvironment } from "./ctx006a1-private-baseline";
import {
  generateCtx003a2b3RepairedBaselineReport,
  renderCtx003a2b3RepairedBaselineReport,
} from "./ctx003a2b3-private-repaired-baseline";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/ctx003a2b3-private-repaired-baseline-report.json",
);

function main() {
  assertCtx006a1ZeroNetworkEnvironment(process.env);
  const rendered = renderCtx003a2b3RepairedBaselineReport(
    generateCtx003a2b3RepairedBaselineReport(),
  );

  if (process.argv.includes("--verify")) {
    const expected = readFileSync(reportPath, "utf8");
    if (expected !== rendered) {
      throw new Error("CTX-003A2B3 committed report is not reproducible.");
    }
    process.stdout.write(
      JSON.stringify({
        event: "ctx003a2b3_private_repaired_baseline_verified",
        reportPath,
      }) + "\n",
    );
    return;
  }

  process.stdout.write(rendered);
}

main();
