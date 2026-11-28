import { requiredOutcomeId } from "./support/required-outcome-id";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { createFakeModelAdapter } from "@/server/ai/fake/fake-model-adapter";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { createPrivateLearningService } from "@/server/domain/memory/private-learning-service";
import { createOutcomeService } from "@/server/domain/outcomes/outcome-service";
import { createAgreementService } from "@/server/domain/room/agreement-service";
import { createActivityService } from "@/server/domain/room/activity-service";
import { createActiveRoomHarness } from "./support/active-room-harness";

import {
  bindFictionalDatabaseScope,
  CURRENT_TEST_MIGRATION_COUNT,
  CURRENT_TEST_NAMESPACE_TABLE_COUNT,
} from "./support/fictional-database-scope";

bindFictionalDatabaseScope("active063-learning111");

const namespace = process.env.DEMO_FIXTURE_NAMESPACE ?? "";
const now = new Date("2026-07-20T23:00:00.000Z");
const environment = parseTestDatabaseEnvironment(process.env);
let first: DatabaseConnection;
let second: DatabaseConnection;

describe("[ACTIVE-111] fictional existing proposal replay characterization", () => {
  beforeAll(async () => {
    const endpoint = new URL(environment.DATABASE_URL);
    if (
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake" ||
      !/^active063-learning111-[a-z0-9-]+$/.test(namespace) ||
      process.env.ACTIVE063_TEST_NAMESPACE !== namespace ||
      endpoint.hostname !== "127.0.0.1" ||
      endpoint.pathname !== "/emorapy_test" ||
      endpoint.search ||
      endpoint.hash
    ) {
      throw new Error("Unexpected fictional target");
    }
    await attestTestDatabaseTarget(environment.DATABASE_URL);
    first = createDatabaseConnection(environment);
    second = createDatabaseConnection(environment);
    const identity = await first.pool.query<{
      database_name: string;
      system_identifier: string;
    }>(
      "SELECT current_database() AS database_name, system_identifier::text FROM pg_control_system()",
    );
    if (
      identity.rows[0]?.database_name !== "emorapy_test" ||
      identity.rows[0]?.system_identifier !==
        process.env.ACTIVE063_TEST_SYSTEM_ID
    )
      throw new Error("Database identity mismatch");
    const entries = (
      JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as {
        entries: Array<{ tag: string; when: number }>;
      }
    ).entries;
    const journal = await first.pool.query<{
      hash: string;
      created_at: string;
    }>("SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id");
    const approved = new Map([
      [
        "0132_active063_reflection_claim",
        "c1bc6568075b9ea053b639a3ec1016b6a8907a2d223fde8a33fe603a3188d934",
      ],
      [
        "0133_active063_budget_denial_proof",
        "dee860ce9550dbcddf1b5debf2477fe11674cfdbcdcfce1b03bb485d47fecf0e",
      ],
      [
        "0134_shared_public_qualification_successor",
        "26e5666b13fe71b899ad7accc4219d3078d171f2307250650e68668665d4ae07",
      ],
    ]);
    if (
      entries.length !== CURRENT_TEST_MIGRATION_COUNT ||
      journal.rows.length !== entries.length ||
      [...approved.keys()].some(
        (tag) => !entries.some((entry) => entry.tag === tag),
      ) ||
      entries.some((entry, index) => {
        const hash = createHash("sha256")
          .update(readFileSync(`drizzle/${entry.tag}.sql`))
          .digest("hex");
        return (
          (approved.has(entry.tag) && approved.get(entry.tag) !== hash) ||
          journal.rows[index]?.hash !== hash ||
          Number(journal.rows[index]?.created_at) !== entry.when
        );
      })
    )
      throw new Error("Migration journal mismatch");
    const tables = await first.pool.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='fixture_namespace'",
    );
    if (tables.rows.length !== CURRENT_TEST_NAMESPACE_TABLE_COUNT)
      throw new Error("Unexpected namespace table count");
    for (const table of tables.rows) {
      const name = table.table_name.replaceAll('"', '""');
      const result = await first.pool.query(
        `SELECT EXISTS (SELECT 1 FROM public."${name}" WHERE fixture_namespace=$1) AS present`,
        [namespace],
      );
      if (result.rows[0]?.present) throw new Error("Namespace already used");
    }
  }, 30000);
  afterAll(async () => {
    await first?.close();
    await second?.close();
  });
  it("returns current proposal operation receipt for new generation keys", async () => {
    const harness = await createActiveRoomHarness({
      connection: first,
      fixtureNamespace: namespace,
      now,
      keyPrefix: "learning110-same-key",
    });
    const agreement = createAgreementService({
      database: first.database,
      fixtureNamespace: namespace,
      now: () => now,
    });
    const beforeAgreement = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    await agreement.act(harness.maya.id, harness.caseId, null, {
      action: "skip",
      expectedRoomVersion: beforeAgreement.roomVersion,
      expectedLatestAgreementVersion: 0,
      sourceFrameId: harness.generated.result.frame.id,
      sourceFrameVersion: harness.generated.result.frame.version,
      sourceManifestHash: harness.generated.result.frame.manifestHash,
      idempotencyKey: "learning110-skip-agreement",
    });
    const activity = createActivityService({
      database: first.database,
      fixtureNamespace: namespace,
      now: () => now,
    });
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    await activity.start(harness.maya.id, harness.caseId, {
      expectedRoomVersion: room.roomVersion,
      expectedCatalogVersion: "activity_catalog_v1",
      expectedLatestAgreementVersion: room.agreement?.latestVersion ?? 0,
      expectedActiveAgreementVersion: null,
      expectedUnresolvedId: room.agreement?.latestUnresolved?.id ?? null,
      idempotencyKey: "learning110-start-activity",
    });
    for (const [actor, candidate, key] of [
      [harness.maya.id, "cook_simple_meal", "learning110-maya-choice"],
      [harness.daniel.id, "short_parallel_walk", "learning110-daniel-choice"],
    ] as const) {
      await activity.submitPreference(actor, harness.caseId, {
        expectedRoundVersion: 1,
        expectedCatalogVersion: "activity_catalog_v1",
        preference: "select",
        candidateId: candidate,
        idempotencyKey: key,
      });
    }
    const outcomeService = createOutcomeService({
      database: first.database,
      fixtureNamespace: namespace,
      now: () => now,
    });
    const initial = await outcomeService.getOutcome(
      harness.maya.id,
      harness.caseId,
    );
    const submitted = await outcomeService.write(
      harness.maya.id,
      harness.caseId,
      {
        action: "submit",
        expectedOutcomeVersion: initial.version,
        expectedPromptSchemaVersion: "private_outcome_v1",
        answers: {
          feltHeard: "yes",
          accurateRepresentation: "yes",
          agreementRealistic: "yes",
          activityEffect: "helped",
          communicationBehavior: "yes",
          privateReflection: "Fictional private reflection",
          shareableInsightDraft:
            "Fictional updates when plans change matter to me.",
          privateSupportRequested: false,
        },
        idempotencyKey: "learning110-submit-outcome",
      },
    );
    let invocations = 0;
    const fake = createFakeModelAdapter({ fixture: "success" });
    const learning = createPrivateLearningService({
      database: first.database,
      fixtureNamespace: namespace,
      now: () => now,
      modelAdapterFactory: () => ({
        invoke: async (...args) => {
          invocations++;
          return fake.invoke(...args);
        },
      }),
    });
    const generated = await learning.generate(harness.maya.id, harness.caseId, {
      expectedOutcomeId: requiredOutcomeId(submitted.outcome.outcomeId),
      expectedOutcomeVersion: submitted.outcome.version,
      idempotencyKey: "learning111-initial-generation",
    });
    expect(invocations).toBe(1);
    expect(generated.receipt).toMatchObject({
      commandType: "private_learning.generate",
      idempotencyStatus: "created",
    });
    const initialProposal = generated.learning.proposal;
    if (!initialProposal) throw new Error("Expected fictional proposal");
    const edited = await learning.edit(
      harness.maya.id,
      harness.caseId,
      initialProposal.id,
      {
        expectedProposalVersion: initialProposal.version,
        exactText: "Fictional carefully edited wording.",
        idempotencyKey: "learning111-edit-original",
      },
    );
    expect(edited.receipt).toMatchObject({
      commandType: "private_learning.edit",
      idempotencyStatus: "created",
    });
    const beforeAlias = await snapshot();
    const editAlias = await learning.generate(harness.maya.id, harness.caseId, {
      expectedOutcomeId: requiredOutcomeId(submitted.outcome.outcomeId),
      expectedOutcomeVersion: submitted.outcome.version,
      idempotencyKey: "learning111-after-edit-new-key",
    });
    expect(editAlias.receipt).toMatchObject({
      commandType: "private_learning.edit",
      operationId: edited.receipt.operationId,
      targetId: initialProposal.id,
      resultingVersion: edited.receipt.resultingVersion,
      idempotencyStatus: "replayed",
    });
    expect(editAlias.learning.proposal).toMatchObject({
      id: initialProposal.id,
      version: edited.receipt.resultingVersion,
      status: "draft",
      exactText: "Fictional carefully edited wording.",
    });
    expect(await snapshot()).toEqual(beforeAlias);
    expect(invocations).toBe(1);
    const approved = await learning.decide(
      harness.maya.id,
      harness.caseId,
      initialProposal.id,
      {
        expectedProposalVersion: edited.receipt.resultingVersion,
        decision: "approve",
        idempotencyKey: "learning111-approve-original",
      },
    );
    expect(approved.receipt).toMatchObject({
      commandType: "private_learning.decide",
      idempotencyStatus: "created",
    });
    expect(approved.learning.memory?.status).toBe("active");
    const beforeDecisionAlias = await snapshot();
    const decisionAlias = await learning.generate(
      harness.maya.id,
      harness.caseId,
      {
        expectedOutcomeId: requiredOutcomeId(submitted.outcome.outcomeId),
        expectedOutcomeVersion: submitted.outcome.version,
        idempotencyKey: "learning111-after-decision-new-key",
      },
    );
    expect(decisionAlias.receipt).toMatchObject({
      commandType: "private_learning.decide",
      operationId: approved.receipt.operationId,
      targetId: initialProposal.id,
      resultingVersion: approved.receipt.resultingVersion,
      idempotencyStatus: "replayed",
    });
    expect(decisionAlias.learning.proposal).toMatchObject({
      id: initialProposal.id,
      status: "approved",
      version: approved.receipt.resultingVersion,
    });
    expect(decisionAlias.learning.memory?.status).toBe("active");
    expect(await snapshot()).toEqual(beforeDecisionAlias);
    expect(invocations).toBe(1);
    const aliasReceipts = await second.pool.query(
      "select count(*)::int as count from operation_receipts where fixture_namespace=$1 and idempotency_key=any($2::text[])",
      [
        namespace,
        [
          "learning111-after-edit-new-key",
          "learning111-after-decision-new-key",
        ],
      ],
    );
    expect(aliasReceipts.rows).toEqual([{ count: 0 }]);
    console.log(
      JSON.stringify({
        initialReceipt: generated.receipt.commandType,
        editAlias: {
          command: editAlias.receipt.commandType,
          status: editAlias.receipt.idempotencyStatus,
          matchesOriginal:
            editAlias.receipt.operationId === edited.receipt.operationId,
        },
        decisionAlias: {
          command: decisionAlias.receipt.commandType,
          status: decisionAlias.receipt.idempotencyStatus,
          matchesOriginal:
            decisionAlias.receipt.operationId === approved.receipt.operationId,
        },
        invocations,
        aliasReceipts: aliasReceipts.rows[0].count,
      }),
    );
  }, 30000);
});

async function snapshot() {
  const tables = [
    "private_outcomes",
    "private_outcome_versions",
    "private_learning_runs",
    "private_learning_proposals",
    "private_learning_proposal_versions",
    "private_memory_items",
    "private_memory_item_versions",
    "operation_receipts",
    "room_domain_events",
  ];
  const rows = [];
  for (const table of tables) {
    const result = await second.pool.query(
      `select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text), '[]'::jsonb) as data from public."${table}" t where fixture_namespace=$1`,
      [namespace],
    );
    rows.push(result.rows[0].data);
  }
  return rows;
}
