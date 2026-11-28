import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  assertCtx006a3ZeroNetworkEnvironment,
  generateCtx006a3HoldoutReport,
  renderCtx006a3HoldoutReport,
} from "./ctx006a3-private-cap48-independent-holdout";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/ctx006a3-private-cap48-independent-holdout-report.json",
);

async function main() {
  assertCtx006a3ZeroNetworkEnvironment(process.env);
  const rendered = await renderCtx006a3HoldoutReport(
    generateCtx006a3HoldoutReport(),
  );

  if (process.argv.includes("--write")) {
    writeFileSync(reportPath, rendered);
    process.stdout.write(
      `${JSON.stringify({
        event: "ctx006a3_private_cap48_holdout_written",
        reportPath,
      })}\n`,
    );
    return;
  }

  if (process.argv.includes("--verify")) {
    if (readFileSync(reportPath, "utf8") !== rendered) {
      throw new Error("CTX-006A3 repository report is not reproducible.");
    }
    process.stdout.write(
      `${JSON.stringify({
        event: "ctx006a3_private_cap48_holdout_verified",
        reportPath,
      })}\n`,
    );
    return;
  }

  process.stdout.write(rendered);
}

void main();
