import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  assertCtx006a5ImmutableControls,
  assertCtx006a5ZeroNetworkEnvironment,
  generateCtx006a5Report,
  renderCtx006a5Report,
} from "./ctx006a5-private-provider-native-roundtrip";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/ctx006a5-private-provider-native-roundtrip-report.json",
);

async function main() {
  assertCtx006a5ZeroNetworkEnvironment(process.env);
  assertCtx006a5ImmutableControls();
  const rendered = await renderCtx006a5Report(generateCtx006a5Report());

  if (process.argv.includes("--write")) {
    writeFileSync(reportPath, rendered);
    process.stdout.write(
      `${JSON.stringify({
        event: "ctx006a5_private_provider_native_roundtrip_written",
        reportPath,
      })}\n`,
    );
    return;
  }
  if (process.argv.includes("--verify")) {
    if (readFileSync(reportPath, "utf8") !== rendered) {
      throw new Error("CTX-006A5 repository report is not reproducible.");
    }
    process.stdout.write(
      `${JSON.stringify({
        event: "ctx006a5_private_provider_native_roundtrip_verified",
        reportPath,
      })}\n`,
    );
    return;
  }
  process.stdout.write(rendered);
}

void main();
