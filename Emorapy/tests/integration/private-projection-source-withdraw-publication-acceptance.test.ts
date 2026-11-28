import { loadLegacyPersonalMemoryEntriesUsing } from "@/server/domain/living-memory/living-memory-legacy-adapter";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { createModelInputVNextExecutionAdmission } from "@/server/ai/pipeline/model-input-vnext-execution-admission";
import {
  compilePrivatePersonalProjectionUsing,
  reauthorizePrivatePersonalProjectionUsing,
} from "@/server/domain/private/private-personal-projection-compiler";
import { createLivingMemoryService } from "@/server/domain/living-memory/living-memory-service";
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
import { compilePrivateMemoryUsing } from "@/server/domain/memory/private-memory-read-model";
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

const baseNamespace = process.env.DEMO_FIXTURE_NAMESPACE ?? "";
const now = new Date("2026-07-20T23:00:00.000Z");
const environment = parseTestDatabaseEnvironment(process.env);
let first: DatabaseConnection;
let second: DatabaseConnection;

describe("[ACTIVE-117] source withdrawal publication acceptance", () => {
  beforeAll(async () => {
    const endpoint = new URL(environment.DATABASE_URL);
    if (
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake" ||
      !/^active063-learning110-[a-z0-9-]+$/.test(baseNamespace) ||
      process.env.ACTIVE063_TEST_NAMESPACE !== baseNamespace ||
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
    second.pool.options.max = 1;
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
      for (const suffix of [
        "provider-held",
        "reauth-before-final",
        "reauth-after-final",
        "final-lock-first",
      ]) {
        const result = await first.pool.query(
          `SELECT EXISTS (SELECT 1 FROM public."${name}" WHERE fixture_namespace=$1) AS present`,
          [`${baseNamespace}-${suffix}`],
        );
        if (result.rows[0]?.present) throw new Error("Namespace already used");
      }
    }
  }, 30000);
  afterAll(async () => {
    await first?.close();
    await second?.close();
  });
  it.each([
    "provider-held",
    "reauth-before-final",
    "reauth-after-final",
    "final-lock-first",
  ] as const)(
    "preserves authority during %s",
    async (scenario) => {
      const namespace = `${baseNamespace}-${scenario}`;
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
      const testTime = now;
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
      let invocations = 0;
      const inner = createFakeModelAdapter({ fixture: "success" });
      const learning = createPrivateLearningService({
        database: second.database,
        fixtureNamespace: namespace,
        now: () => now,
        modelAdapterFactory: () => ({
          async invoke(request, signal, options) {
            invocations++;
            return inner.invoke(request, signal, options);
          },
        }),
      });
      const result = await learning.generate(harness.maya.id, harness.caseId, {
        expectedOutcomeId: requiredOutcomeId(sourceA.outcomeId),
        expectedOutcomeVersion: sourceA.version,
        idempotencyKey: "learning112-legacy-generate-a",
      });
      expect(result.receipt.idempotencyStatus).toBe("created");
      const originalProposal = result.learning.proposal;
      if (!originalProposal)
        throw new Error("Missing original fictional proposal");
      await expect(
        learning.decide(
          harness.daniel.id,
          harness.caseId,
          originalProposal.id,
          {
            expectedProposalVersion: originalProposal.version,
            decision: "approve",
            idempotencyKey: "learning112-legacy-wrong-owner-approve",
          },
        ),
      ).rejects.toMatchObject({ code: "not_found" });
      const approval = await learning.decide(
        harness.maya.id,
        harness.caseId,
        originalProposal.id,
        {
          expectedProposalVersion: originalProposal.version,
          decision: "approve",
          idempotencyKey: "learning112-legacy-owner-approve-a",
        },
      );
      expect(approval.receipt.idempotencyStatus).toBe("created");
      const originalMemory = approval.learning.memory;
      if (!originalMemory || originalMemory.status !== "active")
        throw new Error("Missing original active memory");
      expect(invocations).toBe(1);
      expect(
        (
          await compilePrivateMemoryUsing(
            first.database,
            namespace,
            harness.maya.id,
            "future_private_support",
          )
        ).some((item) => item.id === originalMemory.id),
      ).toBe(true);
      const living = createLivingMemoryService({
        database: first.database,
        fixtureNamespace: namespace,
        enabled: true,
        now: () => now,
      });
      await living.authority.decide(harness.maya.id, {
        decision: "grant",
        contractVersion: "living_memory_service_consent.v1",
        idempotencyKey: "derived-grant",
      });
      const legacy = (
        await loadLegacyPersonalMemoryEntriesUsing(
          first.database,
          namespace,
          harness.maya.id,
        )
      ).find(
        (entry) =>
          entry.sourceAuthority === "legacy_private_memory" &&
          entry.sourceId === originalMemory.id,
      );
      if (!legacy) throw new Error("Expected approved fictional legacy source");
      const created = await living.items.create(harness.maya.id, {
        target: {
          scope: "owner_private",
          ownerUserId: harness.maya.id,
          subjectUserId: harness.maya.id,
          relationshipId: null,
        },
        state: "active",
        versionOrigin: { kind: "owner_direct", privateModelRunId: null },
        atom: {
          statement: legacy.statement,
          supportImplication: "Offer a bounded supportive option.",
          memoryClass: "support_preference",
          sensitivity: "moderate",
          assertionAuthority: "owner_self_statement",
          timeHorizon: "semantic",
          confidencePermille: 1000,
          sourceDiversity: 1,
          purposes: ["private_support", "personal_model_maintenance"],
          consumers: ["private_support_compiler", "personal_model_compiler"],
          providerExposure: "eligible",
          reviewAt: null,
          expiresAt: null,
        },
        dependencies: [
          {
            sourceKind: "legacy_private_memory",
            sourceId: legacy.sourceId,
            sourceVersion: legacy.sourceVersion,
            sourceContentHash: legacy.sourceContentHash,
            sourceOwnerUserId: harness.maya.id,
            relationshipId: null,
            role: "primary_source",
          },
        ],
        idempotencyKey: "derived-create",
      });
      expect(created.receipt.idempotencyStatus).toBe("created");
      const rebuilt = await living.projections.rebuild(
        harness.maya.id,
        {
          kind: "personal_model",
          ownerUserId: harness.maya.id,
          relationshipId: null,
        },
        "derived-rebuild",
      );
      expect(
        rebuilt.projection.snapshot.entries.map(
          (entry) => entry.sourceAuthority,
        ),
      ).toEqual(["living_memory"]);
      const input = {
        fixtureNamespace: namespace,
        ownerUserId: harness.maya.id,
        transcriptCharacters: 40,
        currentTime: now,
      };
      const before = await compilePrivatePersonalProjectionUsing(
        first.database,
        input,
      );
      expect(before.kind).toBe("compiled");
      if (before.kind !== "compiled")
        throw new Error("Expected initial compiled projection");
      function barrier() {
        let release = () => {};
        const promise = new Promise<void>((resolve) => {
          release = resolve;
        });
        return { promise, release };
      }
      const entered = barrier();
      const release = barrier();
      let authorityReads = 0;
      let calls = 0;
      let sawSource = false;
      const fake = createFakeModelAdapter({ fixture: "success" });
      const companion = createPrivateConversationService({
        database: first.database,
        fixtureNamespace: namespace,
        modelAdapterFactory: () => ({
          async invoke(request, signal, options) {
            calls++;
            sawSource =
              request.personalSupportContext?.entries.some(
                (entry) => entry.statement === legacy.statement,
              ) ?? false;
            if (scenario === "provider-held") {
              entered.release();
              await release.promise;
            }
            return fake.invoke(request, signal, options);
          },
        }),
        modelInputVNextExecutionAdmission:
          createModelInputVNextExecutionAdmission("shadow"),
        privateContinuityDecisionWriterEnabled: true,
        privateLifecycleEnabled: true,
        cursorSecret: "active117-source-race-fictional-only-secret",
        privateLivingMemoryConsumerMode: "projection_candidate",
        now: () => now,
        privatePersonalProjectionReauthorizer: async (...args) => {
          const result = await reauthorizePrivatePersonalProjectionUsing(
            ...args,
          );
          authorityReads++;
          if (
            (scenario === "reauth-before-final" && authorityReads === 3) ||
            ((scenario === "reauth-after-final" ||
              scenario === "final-lock-first") &&
              authorityReads === 4)
          ) {
            if (!result)
              throw new Error("Expected valid authority at controlled barrier");
            entered.release();
            await release.promise;
          }
          return result;
        },
      });
      const initialThread = await companion.getOrCreateDailyThread(
        harness.maya.id,
      );
      const thread = await companion.startNewConversation(
        harness.maya.id,
        {
          expectedActiveThreadId: initialThread.id,
          expectedActiveThreadVersion: initialThread.version,
        },
        `active117-source-race-thread-${scenario}`,
      );
      const message = await companion.appendHumanMessage(
        harness.maya.id,
        thread.thread.id,
        {
          text: "Fictional conversation source.",
          clientMessageId: `active117-source-race-msg-${scenario}`,
          expectedThreadVersion: thread.thread.version,
        },
      );
      const running = companion.runPrivateConversation(
        harness.maya.id,
        thread.thread.id,
        message.messageId,
      );
      let writing: ReturnType<typeof learning.withdraw> | undefined;
      try {
        const reached = await Promise.race([
          entered.promise.then(() => true),
          running.then(
            () => false,
            () => false,
          ),
          new Promise<boolean>((resolve) =>
            setTimeout(() => resolve(false), 7000),
          ),
        ]);
        expect(reached).toBe(true);
        expect(calls).toBe(1);
        expect(sawSource).toBe(true);
        let itemLocked = false;
        try {
          await second.pool.query(
            "select id from private_memory_items where fixture_namespace=$1 and id=$2 for update nowait",
            [namespace, originalMemory.id],
          );
        } catch (error) {
          if ((error as { code?: string }).code !== "55P03") throw error;
          itemLocked = true;
        }
        const writerPid = (
          await second.pool.query<{ pid: number }>(
            "select pg_backend_pid() as pid",
          )
        ).rows[0]?.pid;
        if (!writerPid) throw new Error("Missing writer PID");
        writing = learning.withdraw(
          harness.maya.id,
          harness.caseId,
          originalMemory.id,
          {
            expectedMemoryVersion: originalMemory.version,
            idempotencyKey: `active117-source-race-withdraw-${scenario}`,
          },
        );
        let settled = false;
        writing.then(
          () => {
            settled = true;
          },
          () => {
            settled = true;
          },
        );
        let blocked = false;
        for (let i = 0; i < 200; i++) {
          const observed = await first.pool.query<{ blocked: boolean }>(
            "select exists (select 1 from pg_stat_activity where pid=$1 and wait_event_type='Lock' and cardinality(pg_blocking_pids(pid))>0) as blocked",
            [writerPid],
          );
          if (observed.rows[0]?.blocked) {
            blocked = true;
            break;
          }
          if (settled) break;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        if (!blocked && !settled)
          throw new Error("Writer neither settled nor shown blocked");
        if (!blocked) {
          const result = await writing;
          expect(result.receipt).toMatchObject({
            commandType: "private_memory.withdraw",
            targetId: originalMemory.id,
            idempotencyStatus: "created",
          });
        }
        release.release();
        const outcome = await running;
        const withdrawn = await writing;
        expect(withdrawn.receipt).toMatchObject({
          commandType: "private_memory.withdraw",
          targetId: originalMemory.id,
          idempotencyStatus: "created",
        });
        const persisted = await first.pool.query(
          "select r.status,r.failure_kind,(select count(*)::int from private_messages m where m.fixture_namespace=$1 and m.model_run_id=r.id and m.author_type='private_ai') as ai_count,(select count(*)::int from model_execution_receipts e where e.fixture_namespace=$1 and e.operation_id=r.id) as receipt_count from private_model_runs r where r.fixture_namespace=$1 and r.id=$2",
          [namespace, outcome.runId],
        );
        expect(persisted.rows).toHaveLength(1);
        const visibleAi = outcome.messages.some(
          (entry) => entry.authorType === "private_ai",
        );
        if (scenario === "final-lock-first") {
          expect
            .soft(itemLocked, "final reauthorization must hold source lock")
            .toBe(true);
          expect
            .soft(
              blocked,
              "source withdrawal must wait for publication transaction",
            )
            .toBe(true);
        }
        if (!blocked) {
          expect
            .soft(
              outcome.latestRun?.status,
              "withdraw committed before publication must withhold",
            )
            .toBe("withheld");
          expect
            .soft(
              visibleAi,
              "withdraw committed before publication must not produce AI",
            )
            .toBe(false);
          expect
            .soft(
              persisted.rows[0]?.ai_count,
              "withdraw committed before publication must not persist AI",
            )
            .toBe(0);
        } else {
          expect(outcome.latestRun?.status).toBe("validated");
          expect(visibleAi).toBe(true);
          expect(persisted.rows[0]?.ai_count).toBe(1);
        }
        console.log(
          JSON.stringify({
            scenario,
            authorityReads,
            itemLocked,
            writerBlocked: blocked,
            writerCommittedBeforeRelease: !blocked,
            ownerRunStatus: outcome.latestRun?.status,
            aiVisible: outcome.messages.some(
              (entry) => entry.authorType === "private_ai",
            ),
            persisted: persisted.rows[0],
            fakeCalls: calls,
            fakeSawSource: sawSource,
            withdrawalReceipt: withdrawn.receipt.idempotencyStatus,
          }),
        );
      } finally {
        release.release();
        await running.catch(() => undefined);
        if (writing) await writing.catch(() => undefined);
      }
    },
    60000,
  );
});
