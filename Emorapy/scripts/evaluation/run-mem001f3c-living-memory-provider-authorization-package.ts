import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  assertMem001f3cZeroNetworkEnvironment,
  generateMem001f3cAuthorizationReport,
  renderMem001f3cAuthorizationReport,
} from "./mem001f3c-living-memory-provider-authorization-package";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/mem001f3c-living-memory-provider-authorization-report.json",
);

async function main() {
  assertMem001f3cZeroNetworkEnvironment(process.env);
  const report = generateMem001f3cAuthorizationReport();
  const rendered = await renderMem001f3cAuthorizationReport();
  if (process.argv.includes("--write")) {
    writeFileSync(reportPath, rendered, "utf8");
    process.stdout.write(
      `${JSON.stringify({
        event: "mem001f3c_living_memory_provider_authorization_written",
        packageDigest: report.packageDigest,
      })}\n`,
    );
    return;
  }
  if (process.argv.includes("--verify")) {
    if (readFileSync(reportPath, "utf8") !== rendered) {
      throw new Error("MEM-001F3C authorization report is not reproducible.");
    }
    process.stdout.write(
      `${JSON.stringify({
        event: "mem001f3c_living_memory_provider_authorization_verified",
        packageDigest: report.packageDigest,
        paidExecutionAuthorized:
          report.authorizationPackage.activation.paidExecutionAuthorized,
      })}\n`,
    );
    return;
  }
  process.stdout.write(rendered);
}

void main();
