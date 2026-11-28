import { requiredOutcomeId } from "./support/required-outcome-id";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { createSafetyService } from "@/server/domain/safety/safety-service";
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

bindFictionalDatabaseScope("active063-learning110");

const namespace = process.env.DEMO_FIXTURE_NAMESPACE ?? "";
const now = new Date("2026-07-20T23:00:00.000Z");
const environment = parseTestDatabaseEnvironment(process.env);
let first: DatabaseConnection;
let second: DatabaseConnection;

describe("[ACTIVE-111] fictional withheld generation replay characterization", () => {
  beforeAll(async () => {
    const endpoint = new URL(environment.DATABASE_URL);
    if (
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake" ||
      !/^active063-learning110-[a-z0-9-]+$/.test(namespace) ||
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
        [namespace + "-invalid"],
      );
      const safetyResult = await first.pool.query(
        `SELECT EXISTS (SELECT 1 FROM public."${name}" WHERE fixture_namespace=$1) AS present`,
        [namespace + "-safety"],
      );
      if (result.rows[0]?.present || safetyResult.rows[0]?.present)
        throw new Error("Namespace already used");
    }
  }, 30000);
  afterAll(async () => {
    await first?.close();
    await second?.close();
  });
  it.each([
    {
      suffix: "invalid",
      fixture: "invalid_schema",
      failure: "invalid_output_schema",
      retryable: true,
    },
    {
      suffix: "safety",
      fixture: "safety_signal",
      failure: "private_safety_check_requested",
      retryable: false,
    },
  ] as const)(
    "characterizes $fixture with same-key replay",
    async ({ suffix, fixture, failure, retryable }) => {
      const namespace = process.env.DEMO_FIXTURE_NAMESPACE + "-" + suffix;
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
      const fake = createFakeModelAdapter({ fixture });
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
      const safety = createSafetyService({
        database: second.database,
        fixtureNamespace: namespace,
        now: () => now,
      });
      const partnerBefore = await safety.getSafety(
        harness.daniel.id,
        harness.caseId,
      );
      const ownerBefore = await safety.getSafety(
        harness.maya.id,
        harness.caseId,
      );
      const input = {
        expectedOutcomeId: requiredOutcomeId(submitted.outcome.outcomeId),
        expectedOutcomeVersion: submitted.outcome.version,
        idempotencyKey: "learning110-withheld-replay",
        fixture,
      };
      const initialResult = await learning.generate(
        harness.maya.id,
        harness.caseId,
        input,
      );
      expect(invocations).toBe(1);
      expect(initialResult.learning).toMatchObject({
        proposal: null,
        memory: null,
        latestRun: { status: "withheld", failureKind: failure, retryable },
      });
      expect(initialResult.receipt).toMatchObject({
        commandType: "private_learning.generate",
        targetId: harness.caseId,
        resultingVersion: submitted.outcome.version,
        idempotencyStatus: "not_applicable",
      });
      const firstSafety = await safety.getSafety(
        harness.maya.id,
        harness.caseId,
      );
      expect(await safety.getSafety(harness.daniel.id, harness.caseId)).toEqual(
        partnerBefore,
      );
      if (fixture === "safety_signal")
        expect(firstSafety.state).toBe("private_check");
      else expect(firstSafety).toEqual(ownerBefore);
      const replay = await learning.generate(
        harness.maya.id,
        harness.caseId,
        input,
      );
      expect(replay.receipt).toEqual({
        ...initialResult.receipt,
        idempotencyStatus: "replayed",
      });
      expect(replay.learning).toEqual(initialResult.learning);
      expect(invocations).toBe(1);
      expect(await safety.getSafety(harness.maya.id, harness.caseId)).toEqual(
        firstSafety,
      );
      expect(await safety.getSafety(harness.daniel.id, harness.caseId)).toEqual(
        partnerBefore,
      );
      const counts = await first.pool.query<{
        runs: number;
        generation_receipts: number;
        safety_receipts: number;
        proposals: number;
        memories: number;
        safety_holds: number;
      }>(
        `select
      (select count(*)::int from private_learning_runs where fixture_namespace=$1 and owner_user_id=$2 and case_id=$3) runs,
      (select count(*)::int from operation_receipts where fixture_namespace=$1 and actor_user_id=$2 and command_type='private_learning.generate') generation_receipts,
      (select count(*)::int from operation_receipts where fixture_namespace=$1 and actor_user_id=$2 and command_type='safety_check.private_model_offer') safety_receipts,
      (select count(*)::int from private_learning_proposals where fixture_namespace=$1 and owner_user_id=$2 and case_id=$3) proposals,
      (select count(*)::int from private_memory_items where fixture_namespace=$1 and owner_user_id=$2 and case_id=$3) memories,
      (select count(*)::int from safety_holds where fixture_namespace=$1 and owner_user_id=$2 and case_id=$3) safety_holds`,
        [namespace, harness.maya.id, harness.caseId],
      );
      expect(counts.rows[0]).toEqual({
        runs: 1,
        generation_receipts: 0,
        safety_receipts: fixture === "safety_signal" ? 1 : 0,
        proposals: 0,
        memories: 0,
        safety_holds: fixture === "safety_signal" ? 1 : 0,
      });
      console.log(
        JSON.stringify({
          fixture,
          initial: initialResult.receipt.idempotencyStatus,
          replay: replay.receipt.idempotencyStatus,
          invocations,
          failure,
          ownerSafety: firstSafety.state,
          partnerUnchanged: true,
          counts: counts.rows[0],
        }),
      );
    },
    30000,
  );
});
