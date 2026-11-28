import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  assertRp001c1ZeroNetworkEnvironment,
  generateRp001c1Report,
  renderRp001c1Report,
} from "./rp001c1-repair-plan-contextual-selector";

const reportPath = resolve(
  process.cwd(),
  "tests/fixtures/rp001c1-repair-plan-contextual-selector-report.json",
);

async function main() {
  assertRp001c1ZeroNetworkEnvironment(process.env);
  const rendered = await renderRp001c1Report(generateRp001c1Report());

  if (process.argv.includes("--verify")) {
    if (readFileSync(reportPath, "utf8") !== rendered) {
      throw new Error("RP-001C1 committed report is not reproducible.");
    }
    process.stdout.write(
      `${JSON.stringify({
        event: "rp001c1_repair_plan_contextual_selector_verified",
        reportPath,
      })}\n`,
    );
    return;
  }

  process.stdout.write(rendered);
}

void main();
