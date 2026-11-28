import { requiredOutcomeId } from "./support/required-outcome-id";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseRepairPlanCoDesignEnvironment } from "@/server/config/repair-plan-co-design-environment";
import { createRepairPlanDesignService } from "@/server/domain/room/repair-plan-design-service";
import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import { createSafetyService } from "@/server/domain/safety/safety-service";
import { createFakeModelAdapter } from "@/server/ai/fake/fake-model-adapter";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
  type EmorapyDatabase,
} from "@/server/data/database";
import { createPrivateLearningService } from "@/server/domain/memory/private-learning-service";
import { createOutcomeService } from "@/server/domain/outcomes/outcome-service";
import { createAgreementService } from "@/server/domain/room/agreement-service";
import { createActivityService } from "@/server/domain/room/activity-service";
import { createActiveRoomHarness } from "./support/active-room-harness";
import { ApplicationError } from "@/shared/contracts/application-error";
import { users } from "@/server/data/schema";
import { authorizeSafetyParticipantUsing } from "@/server/domain/safety/safety-read-model";
import { lockRelationshipAuthorityForCaseUsing } from "@/server/domain/relationship/relationship-authority-lock";
import { sql } from "drizzle-orm";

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

describe("[ACTIVE-110] fictional Learning signal after Outcome source change", () => {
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
        [namespace],
      );
      if (result.rows[0]?.present) throw new Error("Namespace already used");
    }
  }, 30000);
  afterAll(async () => {
    await first?.close();
    await second?.close();
  });
  it("characterizes safety routing after a held fake signal", async () => {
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
    let testTime = now;
    const outcomeService = createOutcomeService({
      database: first.database,
      fixtureNamespace: namespace,
      now: () => testTime,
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
    const secondSubmit = await outcomeService.write(
      harness.maya.id,
      harness.caseId,
      {
        action: "submit",
        expectedOutcomeVersion: submitted.outcome.version,
        expectedPromptSchemaVersion: "private_outcome_v1",
        answers: {
          ...submitted.outcome.answers!,
          shareableInsightDraft: "Fictional old outcome A insight",
        },
        idempotencyKey: "learning111-outcome-a-second-submit",
      },
    );
    const sourceA = secondSubmit.outcome;
    expect(sourceA.version).toBe(3);
    const scenario = process.env.ACTIVE112_SAFETY_SCENARIO ?? "same";
    const expected = process.env.ACTIVE112_EXPECT_SAFETY ?? "yes";
    const race = process.env.ACTIVE112_SAFETY_RACE ?? "none";
    const guard = process.env.ACTIVE112_SAFETY_GUARD ?? "none";
    if (
      !["same", "changed"].includes(scenario ?? "") ||
      !["yes", "no"].includes(expected ?? "") ||
      !["none", "same_key", "proposal_alias", "mismatch"].includes(race) ||
      ![
        "none",
        "existing",
        "pause",
        "unlink",
        "read_failure",
        "safety_first",
        "a_changed",
        "post_switch",
        "post_a_changed",
        "post_same_a_changed",
        "shared_hold",
        "wrong_actor",
        "participant_inactive",
      ].includes(guard) ||
      (guard !== "none" &&
        guard !== "post_same_a_changed" &&
        scenario !== "changed") ||
      (guard === "post_same_a_changed" &&
        (race !== "none" || scenario !== "same")) ||
      (guard !== "none" && !guard.startsWith("post_") && race !== "none") ||
      (race !== "none" && scenario !== "changed") ||
      (race !== "none" && expected !== (race === "mismatch" ? "no" : "yes"))
    )
      throw new Error("Missing test scenario");
    let release = () => {};
    let entered = () => {};
    let arrivedAt = 0;
    let invocations = 0;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const arrived = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const postAuthority = guard.startsWith("post_");
    let finalArmed = false;
    let finalReached = () => {};
    let finalRelease = () => {};
    const finalArrived = new Promise<void>((resolve) => {
      finalReached = resolve;
    });
    const finalGate = new Promise<void>((resolve) => {
      finalRelease = resolve;
    });
    const wrapped = new Proxy(second.database, {
      get(target, property) {
        if (property === "transaction") {
          return async (
            ...args: Parameters<EmorapyDatabase["transaction"]>
          ) => {
            if (finalArmed) {
              finalArmed = false;
              finalReached();
              await finalGate;
            }
            return Reflect.apply(target.transaction, target, args);
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const inner = createFakeModelAdapter({ fixture: "safety_signal" });
    const adapter: ModelAdapter = {
      async invoke(request, signal, options) {
        invocations++;
        arrivedAt = Date.now();
        entered();
        await gate;
        if (guard === "read_failure") {
          vi.spyOn(second.database, "select").mockImplementationOnce(() => {
            throw new Error("Synthetic authority read failure");
          });
        }
        const result = await inner.invoke(request, signal, options);
        if (postAuthority) finalArmed = true;
        return result;
      },
    };
    const learning = createPrivateLearningService({
      database: wrapped,
      fixtureNamespace: namespace,
      now: () => now,
      modelAdapterFactory: () => adapter,
    });
    if (guard === "wrong_actor") {
      const outsiderId = randomUUID();
      await first.database.insert(users).values({
        id: outsiderId,
        fixtureNamespace: namespace,
        fixtureKey: "active112-fictional-outsider",
        displayName: "Fictional outsider",
        avatarKey: "maya",
        status: "active",
      });
      await expect(
        authorizeSafetyParticipantUsing(
          first.database,
          namespace,
          outsiderId,
          harness.caseId,
        ),
      ).rejects.toMatchObject({ code: "not_found" });
      let unauthorizedInvocations = 0;
      const wrongActorLearning = createPrivateLearningService({
        database: first.database,
        fixtureNamespace: namespace,
        now: () => now,
        modelAdapterFactory: () => {
          unauthorizedInvocations++;
          return createFakeModelAdapter({ fixture: "safety_signal" });
        },
      });
      const before = await first.pool.query(
        `select (select count(*) from private_learning_runs where fixture_namespace=$1) as runs,
                (select count(*) from private_learning_proposals where fixture_namespace=$1) as proposals,
                (select count(*) from safety_holds where fixture_namespace=$1) as holds,
                (select count(*) from operation_receipts where fixture_namespace=$1) as receipts`,
        [namespace],
      );
      for (const [actor, key] of [
        [harness.daniel.id, "learning112-wrong-partner"],
        [outsiderId, "learning112-wrong-outsider"],
      ] as const) {
        const result = await wrongActorLearning
          .generate(actor, harness.caseId, {
            expectedOutcomeId: requiredOutcomeId(sourceA.outcomeId),
            expectedOutcomeVersion: sourceA.version,
            idempotencyKey: key,
          })
          .then(
            () => "resolved",
            (error: unknown) => {
              if (!(error instanceof ApplicationError)) throw error;
              return error.code;
            },
          );
        expect(["not_found", "stale_version"]).toContain(result);
      }
      const after = await first.pool.query(
        `select (select count(*) from private_learning_runs where fixture_namespace=$1) as runs,
                (select count(*) from private_learning_proposals where fixture_namespace=$1) as proposals,
                (select count(*) from safety_holds where fixture_namespace=$1) as holds,
                (select count(*) from operation_receipts where fixture_namespace=$1) as receipts`,
        [namespace],
      );
      expect(after.rows).toEqual(before.rows);
      expect(unauthorizedInvocations).toBe(0);
    }
    const safety = createSafetyService({
      database: first.database,
      fixtureNamespace: namespace,
      now: () => now,
    });
    const held = learning.generate(harness.maya.id, harness.caseId, {
      expectedOutcomeId: requiredOutcomeId(sourceA.outcomeId),
      expectedOutcomeVersion: sourceA.version,
      idempotencyKey: "learning112-held-safety-a",
    });
    try {
      await Promise.race([
        arrived,
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error("Fake signal did not arrive")),
            5000,
          ),
        ),
      ]);
      if (postAuthority) {
        release();
        await Promise.race([
          finalArrived,
          held.then(() => {
            throw new Error("Finalizer passed barrier");
          }),
          new Promise<never>((_, reject) =>
            setTimeout(
              () => reject(new Error("Finalizer barrier unavailable")),
              5_000,
            ),
          ),
        ]);
      }
      let competingOperationId: string | null = null;
      if (race === "same_key" || race === "proposal_alias") {
        const competing = createPrivateLearningService({
          database: first.database,
          fixtureNamespace: namespace,
          now: () => now,
          modelAdapterFactory: () =>
            createFakeModelAdapter({ fixture: "success" }),
        });
        const result = await competing.generate(
          harness.maya.id,
          harness.caseId,
          {
            expectedOutcomeId: requiredOutcomeId(sourceA.outcomeId),
            expectedOutcomeVersion: sourceA.version,
            idempotencyKey:
              race === "same_key"
                ? "learning112-held-safety-a"
                : "learning112-competing-a",
          },
        );
        competingOperationId = result.receipt.operationId;
      }
      let sourceBId: string | null = null;
      if (scenario === "changed") {
        const later = new Date(now.getTime() + 60_000);
        testTime = later;
        const design = createRepairPlanDesignService({
          database: first.database,
          fixtureNamespace: namespace,
          environment: parseRepairPlanCoDesignEnvironment({
            REPAIR_PLAN_CO_DESIGN_V1: "enabled",
          }),
          now: () => later,
        });
        const startRead = await design.read(harness.maya.id, harness.caseId);
        if (!startRead.startContext)
          throw new Error("Natural co-design start unavailable after no-plan");
        const start = await design.start(harness.maya.id, harness.caseId, {
          ...startRead.startContext,
          idempotencyKey: "learning111-design-start",
        });
        const session = start.design.currentSession;
        if (!session) throw new Error("Missing design session");
        await design.submitBallot(harness.maya.id, harness.caseId, session.id, {
          expectedSessionVersion: 1,
          expectedCandidateSetVersion: 1,
          expectedBallotVersion: 0,
          preferredCandidateId: "cook_simple_meal",
          openToCandidateId: "short_parallel_walk",
          idempotencyKey: "learning111-ballot-maya",
        });
        await design.submitBallot(
          harness.daniel.id,
          harness.caseId,
          session.id,
          {
            expectedSessionVersion: 1,
            expectedCandidateSetVersion: 1,
            expectedBallotVersion: 0,
            preferredCandidateId: "short_parallel_walk",
            openToCandidateId: "cook_simple_meal",
            idempotencyKey: "learning111-ballot-daniel",
          },
        );
        await design.proposeDraft(harness.maya.id, harness.caseId, session.id, {
          expectedSessionVersion: 2,
          expectedCandidateSetVersion: 1,
          expectedDraftVersion: 0,
          selectedCandidateId: "short_parallel_walk",
          objective:
            "Make one changed plan easier to discuss without forcing agreement.",
          actionSequence: [
            "Walk side by side for ten minutes.",
            "Name one practical need before deciding a next step.",
          ],
          voluntaryRoles: [
            {
              participantUserId: harness.maya.id,
              action: "Name the changed expectation in one sentence.",
            },
            {
              participantUserId: harness.daniel.id,
              action: "Reflect back the practical need before responding.",
            },
          ],
          timeBand: "10–15 minutes",
          locationMode: "Local or indoor",
          stopCondition: "Either participant may stop without giving a reason.",
          fallback: "Return to ordinary conversation and choose no Plan.",
          reviewCondition: "Review after the walk or when either person asks.",
          evidenceLimitation:
            "Trying this Plan does not prove agreement, completion, or repair.",
          idempotencyKey: "learning111-design-draft",
        });
        await design.confirmDraft(harness.maya.id, harness.caseId, session.id, {
          expectedSessionVersion: 3,
          expectedDraftVersion: 1,
          idempotencyKey: "learning111-confirm-maya",
        });
        const activated = await design.confirmDraft(
          harness.daniel.id,
          harness.caseId,
          session.id,
          {
            expectedSessionVersion: 3,
            expectedDraftVersion: 1,
            idempotencyKey: "learning111-confirm-daniel",
          },
        );
        const plan = activated.design.activePlan;
        if (!plan) throw new Error("Missing naturally activated plan");
        const current = await outcomeService.getOutcome(
          harness.maya.id,
          harness.caseId,
        );
        expect(current.outcomeId).not.toBe(sourceA.outcomeId);
        expect(current.status).toBe("awaiting_completion_report");
        expect(current.version).toBe(1);
        const report = await outcomeService.reportCompletion(
          harness.maya.id,
          harness.caseId,
          plan.id,
          {
            expectedOutcomeVersion: 1,
            expectedPlanVersion: 1,
            expectedReportVersion: 0,
            completion: "completed",
            idempotencyKey: "learning111-report-b",
          },
        );
        expect(report.outcome.version).toBe(2);
        const sourceB = (
          await outcomeService.write(harness.maya.id, harness.caseId, {
            action: "submit",
            expectedOutcomeVersion: 2,
            expectedPromptSchemaVersion: "private_outcome_v1",
            answers: {
              ...submitted.outcome.answers!,
              shareableInsightDraft: "Fictional newer outcome B insight",
            },
            idempotencyKey: "learning111-submit-b",
          })
        ).outcome;
        expect(sourceB.version).toBe(sourceA.version);
        expect(sourceB.outcomeId).not.toBe(sourceA.outcomeId);

        sourceBId = sourceB.outcomeId;
        if (guard === "a_changed" || guard === "post_a_changed") {
          // Privileged, test-only corruption: A's pointer is rolled back to its
          // existing version 2. This does not claim a natural product path.
          const changed = await first.pool.query(
            `update private_outcomes set current_version = 2
             where fixture_namespace = $1 and case_id = $2 and owner_user_id = $3
               and id = $4 and current_version = 3 and current_status = 'submitted'`,
            [namespace, harness.caseId, harness.maya.id, sourceA.outcomeId],
          );
          expect(changed.rowCount).toBe(1);
        }
        if (race === "mismatch") {
          const competing = createPrivateLearningService({
            database: first.database,
            fixtureNamespace: namespace,
            now: () => now,
            modelAdapterFactory: () =>
              createFakeModelAdapter({ fixture: "success" }),
          });
          await competing.generate(harness.maya.id, harness.caseId, {
            expectedOutcomeId: requiredOutcomeId(sourceB.outcomeId),
            expectedOutcomeVersion: sourceB.version,
            idempotencyKey: "learning112-held-safety-a",
          });
        }
      }
      if (guard === "post_same_a_changed") {
        const changed = await first.pool.query(
          `update private_outcomes set current_version = 2
           where fixture_namespace = $1 and case_id = $2 and owner_user_id = $3
             and id = $4 and current_version = 3 and current_status = 'submitted'`,
          [namespace, harness.caseId, harness.maya.id, sourceA.outcomeId],
        );
        expect(changed.rowCount).toBe(1);
      }
      const ownerBefore = await safety.getSafety(
        harness.maya.id,
        harness.caseId,
      );
      const partnerBefore = await safety.getSafety(
        harness.daniel.id,
        harness.caseId,
      );
      const partnerOutcomeBefore = await outcomeService.getOutcome(
        harness.daniel.id,
        harness.caseId,
      );
      if (guard === "participant_inactive") {
        // Synthetic scoped state, not a natural removal or lifecycle event.
        await first.database.transaction(async (transaction) => {
          await lockRelationshipAuthorityForCaseUsing(
            transaction,
            namespace,
            harness.caseId,
          );
          await transaction.execute(
            sql`select id from repair_cases where fixture_namespace=${namespace} and id=${harness.caseId} for update`,
          );
          const result = await transaction.execute(sql`
            update case_participants set status = 'withdrawn'
            where fixture_namespace = ${namespace} and case_id = ${harness.caseId}
              and user_id = ${harness.maya.id} and status = 'ready'
          `);
          expect(result.rowCount).toBe(1);
        });
        await expect(
          authorizeSafetyParticipantUsing(
            first.database,
            namespace,
            harness.maya.id,
            harness.caseId,
          ),
        ).rejects.toMatchObject({ code: "not_found" });
      }
      let existingCheck: { id: string; version: number } | null = null;
      let sharedBefore: Awaited<ReturnType<typeof safety.getSafety>> | null =
        null;
      if (guard === "shared_hold") {
        const currentRoom = await harness.room.getRoom(
          harness.daniel.id,
          harness.caseId,
        );
        const opened = await safety.openCheck(
          harness.daniel.id,
          harness.caseId,
          {
            expectedCaseVersion: currentRoom.roomVersion,
            idempotencyKey: "learning112-partner-open-check",
          },
        );
        if (!opened.safety.check) throw new Error("Missing partner check");
        await safety.actOnCheck(
          harness.daniel.id,
          harness.caseId,
          opened.safety.check.id,
          {
            expectedCaseVersion: currentRoom.roomVersion,
            expectedCheckVersion: opened.safety.check.version,
            action: "activate_hold",
            idempotencyKey: "learning112-partner-activate-hold",
          },
        );
        sharedBefore = await safety.getSafety(harness.maya.id, harness.caseId);
        expect(sharedBefore.state).toBe("safety_hold");
        expect(
          await safety.getSafety(harness.daniel.id, harness.caseId),
        ).toEqual(sharedBefore);
      }
      if (guard === "existing") {
        const currentRoom = await harness.room.getRoom(
          harness.maya.id,
          harness.caseId,
        );
        const opened = await safety.openCheck(harness.maya.id, harness.caseId, {
          expectedCaseVersion: currentRoom.roomVersion,
          idempotencyKey: "learning112-existing-private-check",
        });
        existingCheck = opened.safety.check;
        if (!existingCheck) throw new Error("Missing participant safety check");
      }
      if (guard === "pause" || guard === "unlink") {
        const currentRoom = await harness.room.getRoom(
          harness.maya.id,
          harness.caseId,
        );
        const input = {
          expectedVersion: 1,
          idempotencyKey: `learning112-${guard}-first`,
        };
        if (guard === "pause")
          await harness.lifecycle.pause(
            harness.maya.id,
            currentRoom.relationshipId,
            input,
          );
        else
          await harness.lifecycle.unlink(
            harness.maya.id,
            currentRoom.relationshipId,
            input,
          );
      }
      const heldMs = Date.now() - arrivedAt;
      expect(heldMs).toBeLessThan(25_000);
      release();
      finalRelease();
      if (guard === "participant_inactive") {
        const result = await held;
        expect(result.receipt.idempotencyStatus).toBe("not_applicable");
        expect(
          await safety.getSafety(harness.daniel.id, harness.caseId),
        ).toEqual(partnerBefore);
        const counts = await first.pool.query<{
          holds: number;
          receipts: number;
          proposals: number;
        }>(
          `select (select count(*)::int from safety_holds where fixture_namespace=$1 and owner_user_id=$2) as holds,
                  (select count(*)::int from operation_receipts where fixture_namespace=$1 and actor_user_id=$2 and command_type='safety_check.private_model_offer') as receipts,
                  (select count(*)::int from private_learning_proposals where fixture_namespace=$1 and owner_user_id=$2) as proposals`,
          [namespace, harness.maya.id],
        );
        expect(counts.rows[0]).toEqual({ holds: 0, receipts: 0, proposals: 0 });
        expect(invocations).toBe(1);
        return;
      }
      if (guard === "shared_hold") {
        const result = await held;
        expect(result.receipt.idempotencyStatus).toBe("not_applicable");
        expect(await safety.getSafety(harness.maya.id, harness.caseId)).toEqual(
          sharedBefore,
        );
        expect(
          await safety.getSafety(harness.daniel.id, harness.caseId),
        ).toEqual(sharedBefore);
        const modelOffers = await first.pool.query<{ n: number }>(
          "select count(*)::int as n from operation_receipts where fixture_namespace=$1 and actor_user_id=$2 and command_type='safety_check.private_model_offer'",
          [namespace, harness.maya.id],
        );
        const proposals = await first.pool.query<{ n: number }>(
          "select count(*)::int as n from private_learning_proposals where fixture_namespace=$1 and owner_user_id=$2 and case_id=$3",
          [namespace, harness.maya.id, harness.caseId],
        );
        expect(modelOffers.rows[0]?.n).toBe(0);
        expect(proposals.rows[0]?.n).toBe(0);
        expect(invocations).toBe(1);
        return;
      }
      if (guard === "pause" || guard === "unlink") {
        const heldResult = await held.then(
          () => "resolved",
          (error: unknown) => {
            if (!(error instanceof ApplicationError)) throw error;
            return error.code;
          },
        );
        expect([
          "resolved",
          "relationship_paused",
          "relationship_unlinked",
          "not_found",
        ]).toContain(heldResult);
        const safetyRows = await first.pool.query<{ n: number }>(
          "select count(*)::int as n from safety_holds where fixture_namespace=$1 and case_id=$2 and owner_user_id=$3",
          [namespace, harness.caseId, harness.maya.id],
        );
        const safetyReceipts = await first.pool.query<{ n: number }>(
          "select count(*)::int as n from operation_receipts where fixture_namespace=$1 and actor_user_id=$2 and command_type='safety_check.private_model_offer'",
          [namespace, harness.maya.id],
        );
        const proposalCount = await first.pool.query<{ n: number }>(
          "select count(*)::int as n from private_learning_proposals where fixture_namespace=$1 and owner_user_id=$2 and case_id=$3",
          [namespace, harness.maya.id, harness.caseId],
        );
        expect(safetyRows.rows[0]?.n).toBe(0);
        expect(safetyReceipts.rows[0]?.n).toBe(0);
        expect(proposalCount.rows[0]?.n).toBe(0);
        expect(invocations).toBe(1);
        console.log(
          JSON.stringify({
            guard,
            heldResult,
            safetyCount: safetyRows.rows[0]?.n,
          }),
        );
        return;
      }
      if (race === "mismatch") {
        await expect(held).rejects.toMatchObject({
          code: "duplicate_mismatch",
        });
        expect(await safety.getSafety(harness.maya.id, harness.caseId)).toEqual(
          ownerBefore,
        );
        expect(
          await safety.getSafety(harness.daniel.id, harness.caseId),
        ).toEqual(partnerBefore);
        const safetyReceipts = await first.pool.query<{ n: number }>(
          "select count(*)::int as n from operation_receipts where fixture_namespace=$1 and actor_user_id=$2 and command_type='safety_check.private_model_offer'",
          [namespace, harness.maya.id],
        );
        expect(safetyReceipts.rows[0]?.n).toBe(0);
        expect(invocations).toBe(1);
        return;
      }
      const result = await held;
      const ownerAfter = await safety.getSafety(
        harness.maya.id,
        harness.caseId,
      );
      const partnerAfter = await safety.getSafety(
        harness.daniel.id,
        harness.caseId,
      );
      const rows = await first.pool.query<{
        status: string;
        failure_kind: string;
      }>(
        "select status, failure_kind from private_learning_runs where fixture_namespace=$1 and idempotency_key=$2",
        [namespace, "learning112-held-safety-a"],
      );
      const safetyRows = await first.pool.query<{
        source_type: string;
        current_status: string;
      }>(
        "select source_type,current_status from safety_holds where fixture_namespace=$1 and case_id=$2 and owner_user_id=$3",
        [namespace, harness.caseId, harness.maya.id],
      );
      const safetyReceipts = await first.pool.query<{ n: number }>(
        "select count(*)::int as n from operation_receipts where fixture_namespace=$1 and actor_user_id=$2 and command_type='safety_check.private_model_offer'",
        [namespace, harness.maya.id],
      );
      const proposalCount = await first.pool.query<{ n: number }>(
        "select count(*)::int as n from private_learning_proposals where fixture_namespace=$1 and owner_user_id=$2 and case_id=$3",
        [namespace, harness.maya.id, harness.caseId],
      );
      expect(invocations).toBe(1);
      if (race === "none") {
        expect(rows.rows).toHaveLength(1);
        expect(rows.rows[0]?.status).toBe("withheld");
        expect(result.receipt.idempotencyStatus).toBe("not_applicable");
      } else {
        expect(result.receipt.operationId).toBe(competingOperationId);
        expect(result.receipt.idempotencyStatus).toBe("replayed");
      }
      expect(partnerAfter).toEqual(partnerBefore);
      expect(
        await outcomeService.getOutcome(harness.daniel.id, harness.caseId),
      ).toEqual(partnerOutcomeBefore);
      expect(proposalCount.rows[0]?.n).toBe(race === "none" ? 0 : 1);
      if (scenario === "changed") expect(sourceBId).not.toBe(sourceA.outcomeId);
      if (expected === "yes") {
        expect(ownerAfter.state).toBe("private_check");
        if (existingCheck) expect(ownerAfter.check).toEqual(existingCheck);
        if (race === "none")
          expect(rows.rows[0]?.failure_kind).toBe(
            scenario === "changed" && !postAuthority
              ? "context_revoked"
              : "private_safety_check_requested",
          );
        expect(safetyRows.rows).toHaveLength(1);
        expect(safetyReceipts.rows[0]?.n).toBe(existingCheck ? 0 : 1);
      } else {
        expect(rows.rows[0]?.failure_kind).toBe(
          postAuthority ? "private_safety_check_requested" : "context_revoked",
        );
        expect(ownerAfter).toEqual(ownerBefore);
        expect(safetyRows.rows).toHaveLength(0);
        expect(safetyReceipts.rows[0]?.n).toBe(0);
      }
      if (guard === "safety_first") {
        if (!ownerAfter.check) throw new Error("Missing owner safety check");
        const currentRoom = await harness.room.getRoom(
          harness.maya.id,
          harness.caseId,
        );
        await harness.lifecycle.pause(
          harness.maya.id,
          currentRoom.relationshipId,
          {
            expectedVersion: 1,
            idempotencyKey: "learning112-safety-before-pause",
          },
        );
        const afterPause = await safety.getSafety(
          harness.maya.id,
          harness.caseId,
        );
        expect(afterPause.state).toBe("private_check");
        expect(afterPause.check).toEqual(ownerAfter.check);
      }
      console.log(
        JSON.stringify({
          scenario,
          expected,
          sourceChanged: sourceBId !== null,
          heldMs,
          invocations,
          runStatus: rows.rows[0]?.status,
          failureKind: rows.rows[0]?.failure_kind,
          receipt: result.receipt.idempotencyStatus,
          ownerSafetyBefore: ownerBefore.state,
          ownerSafetyAfter: ownerAfter.state,
          partnerUnchanged:
            JSON.stringify(partnerBefore) === JSON.stringify(partnerAfter),
          safetyHoldCount: safetyRows.rows.length,
          safetyReceiptCount: safetyReceipts.rows[0]?.n,
          proposalCount: proposalCount.rows[0]?.n,
        }),
      );
    } finally {
      release();
      finalRelease();
      await held.catch(() => undefined);
    }
  }, 30000);
});
