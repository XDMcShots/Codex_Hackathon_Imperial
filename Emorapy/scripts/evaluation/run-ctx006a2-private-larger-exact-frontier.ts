import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { assertCtx006a1ZeroNetworkEnvironment } from "./ctx006a1-private-baseline";
import {
  assertCtx006a2ControlRequestIdentity,
  generateCtx006a2LargerExactFrontierReport,
  renderCtx006a2LargerExactFrontierReport,
} from "./ctx006a2-private-larger-exact-frontier";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/ctx006a2-private-larger-exact-frontier-report.json",
);

async function main() {
  assertCtx006a1ZeroNetworkEnvironment(process.env);
  assertCtx006a2ControlRequestIdentity();
  const rendered = await renderCtx006a2LargerExactFrontierReport(
    generateCtx006a2LargerExactFrontierReport(),
  );

  if (process.argv.includes("--verify")) {
    const expected = readFileSync(reportPath, "utf8");
    if (expected !== rendered) {
      throw new Error("CTX-006A2 committed report is not reproducible.");
    }
    process.stdout.write(
      JSON.stringify({
        event: "ctx006a2_private_larger_exact_frontier_verified",
        reportPath,
      }) + "\n",
    );
    return;
  }

  process.stdout.write(rendered);
}

void main();
