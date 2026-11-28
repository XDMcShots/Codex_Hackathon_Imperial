import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  assertCtx006a6ImmutableControls,
  assertCtx006a6ZeroNetworkEnvironment,
  generateCtx006a6Report,
  renderCtx006a6Report,
} from "./ctx006a6-private-provider-replay-operational-profile";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/ctx006a6-private-provider-replay-operational-report.json",
);

async function main() {
  assertCtx006a6ZeroNetworkEnvironment(process.env);
  assertCtx006a6ImmutableControls();
  const rendered = await renderCtx006a6Report(generateCtx006a6Report());

  if (process.argv.includes("--write")) {
    writeFileSync(reportPath, rendered);
    process.stdout.write(
      `${JSON.stringify({
        event: "ctx006a6_private_provider_replay_operational_report_written",
        reportPath,
      })}\n`,
    );
    return;
  }
  if (process.argv.includes("--verify")) {
    if (readFileSync(reportPath, "utf8") !== rendered) {
      throw new Error("CTX-006A6 repository report is not reproducible.");
    }
    process.stdout.write(
      `${JSON.stringify({
        event: "ctx006a6_private_provider_replay_operational_report_verified",
        reportPath,
      })}\n`,
    );
    return;
  }
  process.stdout.write(rendered);
}

void main();
