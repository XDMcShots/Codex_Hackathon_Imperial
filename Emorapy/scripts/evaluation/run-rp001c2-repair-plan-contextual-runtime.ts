import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  assertRp001c2ZeroNetworkEnvironment,
  renderRp001c2Report,
} from "./rp001c2-repair-plan-contextual-runtime";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/rp001c2-repair-plan-contextual-runtime-report.json",
);

async function main() {
  assertRp001c2ZeroNetworkEnvironment(process.env);
  const rendered = await renderRp001c2Report();
  if (process.argv.includes("--verify")) {
    if (readFileSync(reportPath, "utf8") !== rendered) {
      throw new Error("RP-001C2 committed report is not reproducible.");
    }
    process.stdout.write(
      `${JSON.stringify({
        event: "rp001c2_repair_plan_contextual_runtime_verified",
        reportPath,
      })}\n`,
    );
    return;
  }
  process.stdout.write(rendered);
}

void main();
