import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { attestFictionalDatabase } from "../../support/fictional-database-attestation";

type Scenario = {
  spec: string;
  profile?: "ACTIVE036" | "ACTIVE063" | "ACTIVE086";
  unseeded?: true;
  mode?: { variable: string; values: readonly string[] };
};

const scenarios: readonly Scenario[] = [
  {
    spec: "private-conversation-internal-anchor-route",
    profile: "ACTIVE036",
    unseeded: true,
  },
  {
    spec: "private-reflection-memory-late-delivery",
    profile: "ACTIVE063",
    unseeded: true,
  },
  {
    spec: "shared-memory-private-revision-token-route",
    profile: "ACTIVE086",
    unseeded: true,
  },
  {
    spec: "private-first-thread-create-relay-fictional",
    profile: "ACTIVE063",
    mode: {
      variable: "ACTIVE094_FIRST_THREAD_MODE",
      values: ["committed", "unforwarded", "normal"],
    },
  },
  {
    spec: "private-outcome-skip-recovery-fictional",
    mode: { variable: "SKIP_TEST_MODE", values: ["committed", "unforwarded"] },
  },
  {
    spec: "shared-direct-mention-real-sse-interleaving-fictional",
    mode: { variable: "ACTIVE067_SSE_SCENARIO", values: ["event", "head"] },
  },
  {
    spec: "private-learning-generate-relay-fictional",
    mode: {
      variable: "ACTIVE110_GENERATE_MODE",
      values: ["created", "safety"],
    },
  },
  {
    spec: "private-learning-generation-loss-fictional",
    mode: {
      variable: "ACTIVE110_GENERATE_MODE",
      values: ["committed", "unforwarded"],
    },
  },
  {
    spec: "private-learning-generation-alias-fictional",
    mode: {
      variable: "ACTIVE110_GENERATE_MODE",
      values: ["aliasedit", "aliasapprove"],
    },
  },
  {
    spec: "private-learning-approval-relay-fictional",
    mode: {
      variable: "ACTIVE110_APPROVAL_MODE",
      values: ["confirmed", "committed", "unforwarded"],
    },
  },
  {
    spec: "private-learning-approval-synthetic400-fictional",
    mode: {
      variable: "ACTIVE110_APPROVAL_MODE",
      values: ["confirmed", "committed", "unforwarded"],
    },
  },
  {
    spec: "private-learning-reject-relay-fictional",
    mode: {
      variable: "ACTIVE110_REJECT_MODE",
      values: ["confirmed", "committed", "unforwarded"],
    },
  },
  {
    spec: "private-learning-withdraw-relay-service-fictional",
    mode: {
      variable: "ACTIVE116_LOSS_MODE",
      values: ["committed", "unforwarded"],
    },
  },
];

function pnpm(args: string[], env: NodeJS.ProcessEnv) {
  const result = spawnSync("pnpm", args, { env, stdio: "inherit" });
  if (result.error) throw result.error;
  return result.status === 0;
}

async function main() {
  const env = { ...process.env, AUTH_PROVIDER: "demo", MODEL_PROVIDER: "fake" };
  const lane = process.argv[2];
  if (/^\d+\/\d+$/.test(lane ?? "")) {
    parseTestDatabaseEnvironment(env);
    const excluded = join(
      mkdtempSync(join(tmpdir(), "emorapy-browser-")),
      "scenario-specs.txt",
    );
    // Playwright test lists use paths relative to testDir.
    writeFileSync(
      excluded,
      [
        ...scenarios.map(({ spec }) => `${spec}.spec.ts`),
        "repair-plan-design-401-sidebar.spec.ts",
        "repair-plan-design-get-401-sidebar.spec.ts",
        "repair-plan-design-late-401-sidebar.spec.ts",
      ].join("\n") + "\n",
    );
    process.exitCode = pnpm(
      [
        "test:e2e",
        "--reporter=line",
        `--shard=${lane}`,
        `--test-list-invert=${excluded}`,
      ],
      env,
    )
      ? 0
      : 1;
    return;
  }
  if (lane !== "scenarios") {
    throw new Error("Supply a Playwright shard (index/total) or scenarios.");
  }

  const { systemId, journalCount } = await attestFictionalDatabase(env);
  for (const { spec, mode, profile, unseeded } of scenarios) {
    for (const value of mode?.values ?? ["default"]) {
      const namespace = `${profile?.toLowerCase() ?? "ci-scenario"}-${randomUUID()}`;
      const scenarioEnv = {
        ...env,
        DEMO_FIXTURE_NAMESPACE: namespace,
        PLAYWRIGHT_OUTPUT_DIR: `output/playwright/scenarios/${spec}/${value}`,
        ...(mode && { [mode.variable]: value }),
        ...(profile && {
          [`${profile}_TEST_NAMESPACE`]: namespace,
          [`${profile}_TEST_SYSTEM_ID`]: systemId,
          [`${profile}_TEST_JOURNAL_COUNT`]: journalCount,
        }),
      };
      console.log(`Browser scenario: ${spec} / ${value}`);
      if (
        (!unseeded && !pnpm(["db:seed"], scenarioEnv)) ||
        !pnpm(
          ["test:e2e", "--reporter=line", `tests/e2e/${spec}.spec.ts`],
          scenarioEnv,
        )
      ) {
        process.exitCode = 1;
      }
    }
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
