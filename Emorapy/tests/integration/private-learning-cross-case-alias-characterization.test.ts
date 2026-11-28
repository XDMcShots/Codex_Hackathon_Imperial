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

describe("[ACTIVE-111] fictional cross-Case alias binding characterization", () => {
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
  it("characterizes cross-Case alias reuse and owner-scoped replay", async () => {
    const a = await createActiveRoomHarness({
      connection: first,
      fixtureNamespace: namespace,
      now,
      keyPrefix: "learning111-case-a",
    });
    const b = await createActiveRoomHarness({
      connection: second,
      fixtureNamespace: namespace,
      now,
      keyPrefix: "learning111-case-b",
      relationshipAlreadyLinked: true,
      principals: [a.maya, a.daniel],
    });
    expect(b.maya.id).toBe(a.maya.id);
    expect(b.caseId).not.toBe(a.caseId);
    const outcomeA = await prepare(
      a,
      "case-a",
      a.maya.id,
      "Fictional Case A insight",
    );
    const outcomeB = await prepare(
      b,
      "case-b",
      b.maya.id,
      "Fictional Case B distinct insight",
    );
    let invocations = 0;
    const fake = createFakeModelAdapter({ fixture: "success" });
    const factory = () => ({
      invoke: async (...args: Parameters<typeof fake.invoke>) => {
        invocations++;
        return fake.invoke(...args);
      },
    });
    const learningA = createPrivateLearningService({
      database: first.database,
      fixtureNamespace: namespace,
      now: () => now,
      modelAdapterFactory: factory,
    });
    const learningB = createPrivateLearningService({
      database: second.database,
      fixtureNamespace: namespace,
      now: () => now,
      modelAdapterFactory: factory,
    });
    const initial = await learningA.generate(a.maya.id, a.caseId, {
      expectedOutcomeId: requiredOutcomeId(outcomeA.outcomeId),
      expectedOutcomeVersion: outcomeA.version,
      idempotencyKey: "learning111-cross-a-initial",
    });
    expect(initial.receipt).toMatchObject({
      commandType: "private_learning.generate",
      idempotencyStatus: "created",
    });
    expect(invocations).toBe(1);
    const proposal = initial.learning.proposal;
    if (!proposal) throw new Error("Expected Case A proposal");
    const edit = await learningA.edit(a.maya.id, a.caseId, proposal.id, {
      expectedProposalVersion: proposal.version,
      exactText: "Fictional edited Case A.",
      idempotencyKey: "learning111-cross-edit",
    });
    const alias = "learning111-cross-alias-key";
    const aliasA = await learningA.generate(a.maya.id, a.caseId, {
      expectedOutcomeId: requiredOutcomeId(outcomeA.outcomeId),
      expectedOutcomeVersion: outcomeA.version,
      idempotencyKey: alias,
    });
    expect(aliasA.receipt).toMatchObject({
      commandType: "private_learning.edit",
      operationId: edit.receipt.operationId,
      idempotencyStatus: "replayed",
    });
    expect(invocations).toBe(1);
    const unbound = await second.pool.query(
      "select (select count(*)::int from private_learning_runs where fixture_namespace=$1 and owner_user_id=$2 and idempotency_key=$3) as runs, (select count(*)::int from operation_receipts where fixture_namespace=$1 and actor_user_id=$2 and idempotency_key=$3) as receipts",
      [namespace, a.maya.id, alias],
    );
    expect(unbound.rows).toEqual([{ runs: 0, receipts: 0 }]);
    const generatedB = await learningB.generate(b.maya.id, b.caseId, {
      expectedOutcomeId: requiredOutcomeId(outcomeB.outcomeId),
      expectedOutcomeVersion: outcomeB.version,
      idempotencyKey: alias,
    });
    expect(generatedB.receipt).toMatchObject({
      commandType: "private_learning.generate",
      idempotencyStatus: "created",
    });
    expect(generatedB.learning.proposal?.id).not.toBe(proposal.id);
    expect(invocations).toBe(2);
    const replayB = await learningB.generate(b.maya.id, b.caseId, {
      expectedOutcomeId: requiredOutcomeId(outcomeB.outcomeId),
      expectedOutcomeVersion: outcomeB.version,
      idempotencyKey: alias,
    });
    expect(replayB.receipt).toMatchObject({
      operationId: generatedB.receipt.operationId,
      commandType: "private_learning.generate",
      idempotencyStatus: "replayed",
    });
    await expect(
      learningA.generate(a.maya.id, a.caseId, {
        expectedOutcomeId: requiredOutcomeId(outcomeA.outcomeId),
        expectedOutcomeVersion: outcomeA.version,
        idempotencyKey: alias,
      }),
    ).rejects.toMatchObject({ code: "duplicate_mismatch" });
    expect(invocations).toBe(2);
    const danielInitial = await createOutcomeService({
      database: second.database,
      fixtureNamespace: namespace,
      now: () => now,
    }).getOutcome(b.daniel.id, b.caseId);
    const danielOutcome = await createOutcomeService({
      database: second.database,
      fixtureNamespace: namespace,
      now: () => now,
    }).write(b.daniel.id, b.caseId, {
      action: "submit",
      expectedOutcomeVersion: danielInitial.version,
      expectedPromptSchemaVersion: "private_outcome_v1",
      answers: answers("Fictional other owner insight"),
      idempotencyKey: "learning111-daniel-outcome",
    });
    const otherOwner = await learningB.generate(b.daniel.id, b.caseId, {
      expectedOutcomeId: requiredOutcomeId(danielOutcome.outcome.outcomeId),
      expectedOutcomeVersion: danielOutcome.outcome.version,
      idempotencyKey: alias,
    });
    expect(otherOwner.receipt).toMatchObject({
      commandType: "private_learning.generate",
      idempotencyStatus: "created",
    });
    expect(otherOwner.receipt.operationId).not.toBe(
      generatedB.receipt.operationId,
    );
    expect(invocations).toBe(3);
    const afterA = await learningA.getLearning(a.maya.id, a.caseId);
    const afterB = await learningB.getLearning(b.maya.id, b.caseId);
    const afterOtherOwner = await learningB.getLearning(b.daniel.id, b.caseId);
    expect(afterA.proposal).toMatchObject({
      id: proposal.id,
      status: "draft",
      exactText: "Fictional edited Case A.",
    });
    expect(afterB.proposal?.id).toBe(generatedB.learning.proposal?.id);
    expect(afterOtherOwner.proposal?.id).toBe(otherOwner.learning.proposal?.id);
    expect(afterOtherOwner.proposal?.id).not.toBe(afterB.proposal?.id);
    const rows = await second.pool.query(
      "select owner_user_id,case_id,id from private_learning_runs where fixture_namespace=$1 and idempotency_key=$2 order by owner_user_id",
      [namespace, alias],
    );
    expect(rows.rowCount).toBe(2);
    expect(new Set(rows.rows.map((r) => r.owner_user_id))).toEqual(
      new Set([b.maya.id, b.daniel.id]),
    );
    expect(rows.rows.every((r) => r.case_id === b.caseId)).toBe(true);
    console.log(
      JSON.stringify({
        aliasA: aliasA.receipt.commandType,
        aliasAReceiptStatus: aliasA.receipt.idempotencyStatus,
        beforeBinding: unbound.rows[0],
        caseB: generatedB.receipt.idempotencyStatus,
        caseBReplay: replayB.receipt.idempotencyStatus,
        caseARetry: "duplicate_mismatch",
        otherOwner: otherOwner.receipt.idempotencyStatus,
        finalFakeInvocations: invocations,
        aliasRunCount: rows.rowCount,
      }),
    );
  }, 30000);
});

function answers(insight: string) {
  return {
    feltHeard: "yes",
    accurateRepresentation: "yes",
    agreementRealistic: "yes",
    activityEffect: "helped",
    communicationBehavior: "yes",
    privateReflection: "Fictional private reflection",
    shareableInsightDraft: insight,
    privateSupportRequested: false,
  } as const;
}
async function prepare(
  harness: Awaited<ReturnType<typeof createActiveRoomHarness>>,
  label: string,
  actor: string,
  insight: string,
) {
  const agreement = createAgreementService({
    database: first.database,
    fixtureNamespace: namespace,
    now: () => now,
  });
  const before = await harness.room.getRoom(actor, harness.caseId);
  await agreement.act(actor, harness.caseId, null, {
    action: "skip",
    expectedRoomVersion: before.roomVersion,
    expectedLatestAgreementVersion: 0,
    sourceFrameId: harness.generated.result.frame.id,
    sourceFrameVersion: harness.generated.result.frame.version,
    sourceManifestHash: harness.generated.result.frame.manifestHash,
    idempotencyKey: `learning111-${label}-skip`,
  });
  const activity = createActivityService({
    database: first.database,
    fixtureNamespace: namespace,
    now: () => now,
  });
  const room = await harness.room.getRoom(actor, harness.caseId);
  await activity.start(actor, harness.caseId, {
    expectedRoomVersion: room.roomVersion,
    expectedCatalogVersion: "activity_catalog_v1",
    expectedLatestAgreementVersion: room.agreement?.latestVersion ?? 0,
    expectedActiveAgreementVersion: null,
    expectedUnresolvedId: room.agreement?.latestUnresolved?.id ?? null,
    idempotencyKey: `learning111-${label}-activity`,
  });
  for (const [who, candidate, suffix] of [
    [harness.maya.id, "cook_simple_meal", "maya"],
    [harness.daniel.id, "short_parallel_walk", "daniel"],
  ] as const)
    await activity.submitPreference(who, harness.caseId, {
      expectedRoundVersion: 1,
      expectedCatalogVersion: "activity_catalog_v1",
      preference: "select",
      candidateId: candidate,
      idempotencyKey: `learning111-${label}-${suffix}`,
    });
  const service = createOutcomeService({
    database: first.database,
    fixtureNamespace: namespace,
    now: () => now,
  });
  const initial = await service.getOutcome(actor, harness.caseId);
  const result = await service.write(actor, harness.caseId, {
    action: "submit",
    expectedOutcomeVersion: initial.version,
    expectedPromptSchemaVersion: "private_outcome_v1",
    answers: answers(insight),
    idempotencyKey: `learning111-${label}-submit`,
  });
  return result.outcome;
}
