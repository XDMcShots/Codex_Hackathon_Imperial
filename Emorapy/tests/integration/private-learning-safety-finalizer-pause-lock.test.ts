import { requiredOutcomeId } from "./support/required-outcome-id";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
} from "@/server/data/database";
import { createPrivateLearningService } from "@/server/domain/memory/private-learning-service";
import { createOutcomeService } from "@/server/domain/outcomes/outcome-service";
import { createAgreementService } from "@/server/domain/room/agreement-service";
import { createActivityService } from "@/server/domain/room/activity-service";
import { createActiveRoomHarness } from "./support/active-room-harness";
import { createRelationshipLifecycleService } from "@/server/domain/relationship/relationship-lifecycle-service";
import { PgDialect } from "drizzle-orm/pg-core";
import { sql, type SQL } from "drizzle-orm";
import type { EmorapyDatabase } from "@/server/data/database";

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

describe("[ACTIVE-112] Learning finalization locks before pause", () => {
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
    second.pool.options.max = 2;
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
  it("serializes a private safety check before a concurrent pause", async () => {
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

    const gate = () => {
      let release = () => {};
      const promise = new Promise<void>((resolve) => {
        release = resolve;
      });
      return { promise, release };
    };
    const fakeArrived = gate();
    const fakeRelease = gate();
    const finalizerLocked = gate();
    const finalizerRelease = gate();
    const pauseTransactionStarted = gate();
    let armed = false;
    let intercepted = false;
    let finalizerPid: number | undefined;
    let writerPid: number | undefined;
    const lockOrder: string[] = [];
    let invocations = 0;
    const dialect = new PgDialect();
    type Transaction = Parameters<
      Parameters<EmorapyDatabase["transaction"]>[0]
    >[0];
    const pauseDatabase = new Proxy(first.database, {
      get(target, property) {
        if (property === "transaction") {
          return (
            callback: (transaction: Transaction) => Promise<unknown>,
            ...rest: unknown[]
          ) =>
            Reflect.apply(target.transaction, target, [
              async (transaction: Transaction) => {
                const pidResult = await transaction.execute(
                  sql`select pg_backend_pid() as pid`,
                );
                writerPid = Number(pidResult.rows[0]?.pid);
                if (!writerPid) throw new Error("Missing pause writer PID");
                pauseTransactionStarted.release();
                return callback(transaction);
              },
              ...rest,
            ]);
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const pauseLifecycle = createRelationshipLifecycleService({
      database: pauseDatabase,
      fixtureNamespace: namespace,
      now: () => now,
    });
    const wrapped = new Proxy(second.database, {
      get(target, property) {
        if (property === "transaction") {
          return (
            callback: (transaction: Transaction) => Promise<unknown>,
            ...rest: unknown[]
          ) =>
            Reflect.apply(target.transaction, target, [
              async (transaction: Transaction) => {
                const monitored = new Proxy(transaction, {
                  get(tx, member) {
                    const value = Reflect.get(tx, member, tx);
                    if (member !== "execute" || typeof value !== "function")
                      return typeof value === "function"
                        ? value.bind(tx)
                        : value;
                    return async (query: SQL) => {
                      const result = await Reflect.apply(value, tx, [query]);
                      if (!armed || intercepted) return result;
                      const statement = dialect.sqlToQuery(query);
                      const normalized = statement.sql
                        .replace(/\s+/g, " ")
                        .trim()
                        .toLowerCase();
                      if (!normalized.includes("for update")) return result;
                      const name = normalized.includes("from relationships")
                        ? "relationship"
                        : normalized.includes("from repair_cases")
                          ? "case"
                          : normalized.includes("from private_outcomes")
                            ? "outcome"
                            : null;
                      if (!name) return result;
                      expect(statement.params).toContain(namespace);
                      if (name === "outcome") {
                        expect(statement.params).toContain(harness.caseId);
                        expect(statement.params).toContain(harness.maya.id);
                        expect(normalized).toContain("order by id");
                      }
                      lockOrder.push(name);
                      if (name === "outcome") {
                        expect(lockOrder).toEqual([
                          "relationship",
                          "case",
                          "outcome",
                        ]);
                        intercepted = true;
                        const pidResult = await tx.execute(
                          sql`select pg_backend_pid() as pid`,
                        );
                        finalizerPid = Number(pidResult.rows[0]?.pid);
                        finalizerLocked.release();
                        await finalizerRelease.promise;
                      }
                      return result;
                    };
                  },
                });
                return callback(monitored);
              },
              ...rest,
            ]);
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const inner = createFakeModelAdapter({ fixture: "safety_signal" });
    const adapter: ModelAdapter = {
      async invoke(request, signal, options) {
        invocations++;
        fakeArrived.release();
        await fakeRelease.promise;
        return inner.invoke(request, signal, options);
      },
    };
    const learning = createPrivateLearningService({
      database: wrapped,
      fixtureNamespace: namespace,
      now: () => now,
      modelAdapterFactory: () => adapter,
    });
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
    let pause: ReturnType<typeof harness.lifecycle.pause> | undefined;
    try {
      await Promise.race([
        fakeArrived.promise,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Fake adapter not reached")), 5000),
        ),
      ]);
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
      await design.submitBallot(harness.daniel.id, harness.caseId, session.id, {
        expectedSessionVersion: 1,
        expectedCandidateSetVersion: 1,
        expectedBallotVersion: 0,
        preferredCandidateId: "short_parallel_walk",
        openToCandidateId: "cook_simple_meal",
        idempotencyKey: "learning111-ballot-daniel",
      });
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

      const roomBefore = await harness.room.getRoom(
        harness.maya.id,
        harness.caseId,
      );
      const partnerBefore = await safety.getSafety(
        harness.daniel.id,
        harness.caseId,
      );
      armed = true;
      fakeRelease.release();
      await Promise.race([
        finalizerLocked.promise,
        held.then(() => {
          throw new Error("Finalizer completed before barrier");
        }),
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error("Finalizer did not reach barrier")),
            5000,
          ),
        ),
      ]);
      if (!finalizerPid) throw new Error("Missing finalizer PID");
      pause = pauseLifecycle.pause(harness.maya.id, roomBefore.relationshipId, {
        expectedVersion: 1,
        idempotencyKey: "learning112-lock-pause",
      });
      await Promise.race([
        pauseTransactionStarted.promise,
        pause.then(() => {
          throw new Error(
            "Pause completed before its transaction was captured",
          );
        }),
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error("Pause transaction did not start")),
            5000,
          ),
        ),
      ]);
      if (!writerPid) throw new Error("Missing pause writer PID");
      let writerSettled = false;
      pause.then(
        () => {
          writerSettled = true;
        },
        () => {
          writerSettled = true;
        },
      );
      let blocked = false;
      for (let i = 0; i < 300; i++) {
        const observed = await second.pool.query<{ blocked: boolean }>(
          "select $2 = any(pg_blocking_pids($1)) as blocked",
          [writerPid, finalizerPid],
        );
        if (observed.rows[0]?.blocked) {
          blocked = true;
          break;
        }
        if (writerSettled) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(blocked).toBe(true);
      await expect(
        second.pool.query(
          "select id from relationships where fixture_namespace=$1 and id=$2 for update nowait",
          [namespace, roomBefore.relationshipId],
        ),
      ).rejects.toMatchObject({ code: "55P03" });
      finalizerRelease.release();
      const result = await held;
      const paused = await pause;
      expect(paused.lifecycle.status).toBe("paused");
      expect(result.receipt.idempotencyStatus).toBe("not_applicable");
      const safetyRows = await second.pool.query<{
        owner_user_id: string;
        source_type: string;
        current_status: string;
      }>(
        "select owner_user_id,source_type,current_status from safety_holds where fixture_namespace=$1 and case_id=$2",
        [namespace, harness.caseId],
      );
      expect(safetyRows.rows).toEqual([
        {
          owner_user_id: harness.maya.id,
          source_type: "private_model_check_requested",
          current_status: "private_check",
        },
      ]);
      const privateOfferReceipts = await second.pool.query<{ n: number }>(
        "select count(*)::int as n from operation_receipts where fixture_namespace=$1 and actor_user_id=$2 and command_type='safety_check.private_model_offer'",
        [namespace, harness.maya.id],
      );
      expect(privateOfferReceipts.rows[0]?.n).toBe(1);
      const proposals = await second.pool.query<{ n: number }>(
        "select count(*)::int as n from private_learning_proposals where fixture_namespace=$1 and owner_user_id=$2 and case_id=$3",
        [namespace, harness.maya.id, harness.caseId],
      );
      expect(proposals.rows[0]?.n).toBe(0);
      const ownerAfter = await safety.getSafety(
        harness.maya.id,
        harness.caseId,
      );
      expect(ownerAfter.state).toBe("private_check");
      expect(ownerAfter.check).toBeTruthy();
      expect(partnerBefore.state).toBe("ordinary_flow");
      await expect(
        safety.getSafety(harness.daniel.id, harness.caseId),
      ).rejects.toMatchObject({ code: "relationship_paused" });
      expect(invocations).toBe(1);
    } finally {
      fakeRelease.release();
      finalizerRelease.release();
      await held.catch(() => undefined);
      if (pause) await pause.catch(() => undefined);
    }
  }, 60000);
});
