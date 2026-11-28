import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  assertCtx006a1ZeroNetworkEnvironment,
  generateCtx006a1Report,
  renderCtx006a1Report,
} from "./ctx006a1-private-baseline";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/ctx006a1-private-baseline-report.json",
);

function main() {
  assertCtx006a1ZeroNetworkEnvironment(process.env);
  const rendered = renderCtx006a1Report(generateCtx006a1Report());

  if (process.argv.includes("--verify")) {
    const expected = readFileSync(reportPath, "utf8");
    if (expected !== rendered) {
      throw new Error("CTX-006A1 committed report is not reproducible.");
    }
    process.stdout.write(
      JSON.stringify({
        event: "ctx006a1_private_baseline_verified",
        reportPath,
      }) + "\n",
    );
    return;
  }

  process.stdout.write(rendered);
}

main();
