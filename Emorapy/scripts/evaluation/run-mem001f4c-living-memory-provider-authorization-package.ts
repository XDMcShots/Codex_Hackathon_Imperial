import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  assertMem001f4cZeroNetworkEnvironment,
  generateMem001f4cAuthorizationReport,
  renderMem001f4cAuthorizationReport,
} from "./mem001f4c-living-memory-provider-authorization-package";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/mem001f4c-living-memory-provider-authorization-report.json",
);

async function main() {
  assertMem001f4cZeroNetworkEnvironment(process.env);
  const report = generateMem001f4cAuthorizationReport();
  const rendered = await renderMem001f4cAuthorizationReport();
  if (process.argv.includes("--write")) {
    writeFileSync(reportPath, rendered, "utf8");
    process.stdout.write(
      `${JSON.stringify({
        event: "mem001f4c_living_memory_provider_authorization_written",
        packageDigest: report.packageDigest,
      })}\n`,
    );
    return;
  }
  if (process.argv.includes("--verify")) {
    if (readFileSync(reportPath, "utf8") !== rendered) {
      throw new Error("MEM-001F4C authorization report is not reproducible.");
    }
    process.stdout.write(
      `${JSON.stringify({
        event: "mem001f4c_living_memory_provider_authorization_verified",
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
