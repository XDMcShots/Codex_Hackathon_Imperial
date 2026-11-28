import { hashLivingMemoryContent } from "@/server/domain/living-memory/living-memory-policy";
import { compilePrivatePersonalProjectionUsing } from "@/server/domain/private/private-personal-projection-compiler";
import { createLivingMemoryService } from "@/server/domain/living-memory/living-memory-service";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { createModelInputVNextExecutionAdmission } from "@/server/ai/pipeline/model-input-vnext-execution-admission";
import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import { requiredOutcomeId } from "./support/required-outcome-id";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseRepairPlanCoDesignEnvironment } from "@/server/config/repair-plan-co-design-environment";
import { createRepairPlanDesignService } from "@/server/domain/room/repair-plan-design-service";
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

const namespace = process.env.DEMO_FIXTURE_NAMESPACE ?? "";
const now = new Date("2026-07-20T23:00:00.000Z");
const environment = parseTestDatabaseEnvironment(process.env);
let first: DatabaseConnection;
let second: DatabaseConnection;

describe("[ACTIVE-112] fictional legacy projection candidate", () => {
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
  it("contrasts valid and synthetic misbound legacy items at fake provider", async () => {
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
    // Synthetic historical-corruption fixture: current product services cannot
    // naturally create the pre-112 A-proposal/B-item mismatch. We first create
    // and approve A normally, then change only the item source pointer by a
    // scoped privileged SQL update after B has been created normally.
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
      learning.decide(harness.daniel.id, harness.caseId, originalProposal.id, {
        expectedProposalVersion: originalProposal.version,
        decision: "approve",
        idempotencyKey: "learning112-legacy-wrong-owner-approve",
      }),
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
    const original = await first.pool.query<{
      id: string;
      source_outcome_id: string;
      source_outcome_version: string;
      proposal_id: string;
      current_version: string;
      current_status: string;
    }>(
      "select id, source_outcome_id, source_outcome_version, proposal_id, current_version, current_status from private_memory_items where fixture_namespace=$1 and id=$2 and owner_user_id=$3 and case_id=$4",
      [namespace, originalMemory.id, harness.maya.id, harness.caseId],
    );
    expect(original.rows).toEqual([
      {
        id: originalMemory.id,
        source_outcome_id: sourceA.outcomeId,
        source_outcome_version: String(sourceA.version),
        proposal_id: originalProposal.id,
        current_version: "1",
        current_status: "active",
      },
    ]);
    const living = createLivingMemoryService({
      database: first.database,
      fixtureNamespace: namespace,
      enabled: true,
      now: () => later,
    });
    for (const [actor, suffix] of [
      [harness.maya.id, "owner"],
      [harness.daniel.id, "partner"],
    ] as const) {
      await living.authority.decide(actor, {
        decision: "grant",
        contractVersion: "living_memory_service_consent.v1",
        idempotencyKey: `projection-grant-${suffix}`,
      });
      const built = await living.projections.rebuild(
        actor,
        { kind: "personal_model", ownerUserId: actor, relationshipId: null },
        `projection-rebuild-${suffix}`,
      );
      if (suffix === "owner") {
        const entry = built.projection.snapshot.entries.find(
          (item) => item.sourceAuthority === "legacy_private_memory",
        );
        expect(entry).toMatchObject({
          sourceId: originalMemory.id,
          statement: originalMemory.exactText,
          ownerUserId: actor,
          relationshipId: null,
        });
      }
    }
    const requests: ModelTaskRequest[] = [];
    const adapter = createFakeModelAdapter({ fixture: "success" });
    const conversation = createPrivateConversationService({
      database: first.database,
      fixtureNamespace: namespace,
      modelAdapterFactory: () => ({
        async invoke(request, signal, options) {
          requests.push(request);
          return adapter.invoke(request, signal, options);
        },
      }),
      modelInputVNextExecutionAdmission:
        createModelInputVNextExecutionAdmission("shadow"),
      privateContinuityDecisionWriterEnabled: true,
      privateLifecycleEnabled: true,
      cursorSecret: "active112-legacy-projection-local-only-cursor",
      privateLivingMemoryConsumerMode: "projection_candidate",
      now: () => later,
    });
    async function run(actor: string, suffix: string) {
      const start = await conversation.getOrCreateDailyThread(actor);
      const successor = await conversation.startNewConversation(
        actor,
        {
          expectedActiveThreadId: start.id,
          expectedActiveThreadVersion: start.version,
        },
        `projection-new-thread-${suffix}`,
      );
      const msg = await conversation.appendHumanMessage(
        actor,
        successor.thread.id,
        {
          text: "Help me respond thoughtfully today.",
          clientMessageId: `projection-message-${suffix}`,
          expectedThreadVersion: successor.thread.version,
        },
      );
      return conversation.runPrivateConversation(
        actor,
        successor.thread.id,
        msg.messageId,
      );
    }
    const preflight = await compilePrivatePersonalProjectionUsing(
      first.database,
      {
        fixtureNamespace: namespace,
        ownerUserId: harness.maya.id,
        transcriptCharacters: 40,
        currentTime: later,
      },
    );
    expect(preflight).toMatchObject({ kind: "compiled" });
    // Controlled read transformation: no DB write and no provider call. This
    // preserves query execution/dependencies and only replaces the selected
    // owner's current projection row in this test-only compiler invocation.
    const projectionRows = await first.pool.query(
      `select v.snapshot, v.content_hash from living_memory_projections p join living_memory_projection_versions v on v.projection_id=p.id and v.version=p.current_version where p.fixture_namespace=$1 and p.owner_user_id=$2 and p.kind='personal_model'`,
      [namespace, harness.maya.id],
    );
    expect(projectionRows.rows).toHaveLength(1);
    let transformedReads = 0;
    const wrapped = new Proxy(first.database, {
      get(target, property) {
        const value = Reflect.get(target, property, target);
        if (property !== "select")
          return typeof value === "function" ? value.bind(target) : value;
        return (...args: unknown[]) => {
          const builder = Reflect.apply(value, target, args);
          const selection = args[0] as Record<string, unknown> | undefined;
          if (
            !selection ||
            !("snapshot" in selection) ||
            !("contentHash" in selection)
          )
            return builder;
          const chain = (query: object): object =>
            new Proxy(query, {
              get(q, key) {
                const member = Reflect.get(q, key, q);
                if (typeof member !== "function") return member;
                return (...parameters: unknown[]) => {
                  const result = Reflect.apply(member, q, parameters);
                  if (key === "limit")
                    return Promise.resolve(
                      result as Promise<Array<Record<string, unknown>>>,
                    ).then((rows) =>
                      rows.map((row) => {
                        expect(row.ownerUserId).toBe(harness.maya.id);
                        expect(row.relationshipId).toBeNull();
                        const snapshot = row.snapshot as {
                          policyVersion: string;
                          kind: string;
                          ownerUserId: string;
                          relationshipId: null;
                          entries: Array<Record<string, unknown>>;
                        };
                        expect(Object.keys(snapshot).sort()).toEqual(
                          [
                            "entries",
                            "kind",
                            "ownerUserId",
                            "policyVersion",
                            "relationshipId",
                          ].sort(),
                        );
                        expect(snapshot.ownerUserId).toBe(harness.maya.id);
                        expect(snapshot.entries).toHaveLength(1);
                        const entry = snapshot.entries[0]!;
                        expect(Object.keys(entry).sort()).toEqual(
                          [
                            "sourceAuthority",
                            "sourceId",
                            "sourceVersion",
                            "sourceContentHash",
                            "memoryClass",
                            "statement",
                            "supportImplication",
                            "sensitivity",
                            "assertionAuthority",
                            "ownerUserId",
                            "relationshipId",
                          ].sort(),
                        );
                        expect(entry.sourceId).toBe(originalMemory.id);
                        expect(entry.ownerUserId).toBe(harness.maya.id);
                        expect(entry.relationshipId).toBeNull();
                        const clean = {
                          policyVersion: snapshot.policyVersion,
                          kind: snapshot.kind,
                          ownerUserId: snapshot.ownerUserId,
                          relationshipId: snapshot.relationshipId,
                          entries: [
                            {
                              sourceAuthority: entry.sourceAuthority,
                              sourceId: entry.sourceId,
                              sourceVersion: entry.sourceVersion,
                              sourceContentHash: entry.sourceContentHash,
                              memoryClass: entry.memoryClass,
                              statement: entry.statement,
                              supportImplication: entry.supportImplication,
                              sensitivity: entry.sensitivity,
                              assertionAuthority: entry.assertionAuthority,
                            },
                          ],
                        };
                        transformedReads++;
                        return {
                          ...row,
                          snapshot: clean,
                          contentHash: hashLivingMemoryContent(clean),
                        };
                      }),
                    );
                  return typeof result === "object" && result !== null
                    ? chain(result)
                    : result;
                };
              },
            });
          return chain(builder as object);
        };
      },
    });
    const transformedValid = await compilePrivatePersonalProjectionUsing(
      wrapped,
      {
        fixtureNamespace: namespace,
        ownerUserId: harness.maya.id,
        transcriptCharacters: 40,
        currentTime: later,
      },
    );
    expect(transformedReads).toBe(1);
    expect(
      (
        await first.pool.query(
          `select v.snapshot, v.content_hash from living_memory_projections p join living_memory_projection_versions v on v.projection_id=p.id and v.version=p.current_version where p.fixture_namespace=$1 and p.owner_user_id=$2 and p.kind='personal_model'`,
          [namespace, harness.maya.id],
        )
      ).rows,
    ).toEqual(projectionRows.rows);
    expect(transformedValid).toMatchObject({
      kind: "compiled",
      compilation: {
        eligibleEntryCount: 1,
        entries: [
          { sourceId: originalMemory.id, statement: originalMemory.exactText },
        ],
      },
    });
    console.log("ACTIVE115_VALID_NORMALIZED", transformedValid.kind);
    const validRun = await run(harness.maya.id, "valid");
    expect(validRun.latestRun?.status).toBe("validated");
    expect(requests).toHaveLength(1);
    expect(
      requests[0]?.personalSupportContext?.entries.some(
        (entry) => entry.statement === originalMemory.exactText,
      ),
    ).toBe(true);
    const bId = requiredOutcomeId(sourceB.outcomeId);
    // Privileged synthetic mutation, deliberately restricted to this exact
    // newly created item and matching B's current, same-owner Case/version.
    const changed = await first.pool.query<{ id: string }>(
      `update private_memory_items i set source_outcome_id=$1
       where i.fixture_namespace=$2 and i.id=$3 and i.owner_user_id=$4 and i.case_id=$5
         and i.proposal_id=$6 and i.source_outcome_id=$7 and i.source_outcome_version=$8
         and i.current_version=1 and i.current_status='active'
         and exists (select 1 from private_outcomes b where b.id=$1 and b.fixture_namespace=$2
           and b.owner_user_id=$4 and b.case_id=$5 and b.current_version=$8 and b.current_status='submitted')
       returning i.id`,
      [
        bId,
        namespace,
        originalMemory.id,
        harness.maya.id,
        harness.caseId,
        originalProposal.id,
        sourceA.outcomeId,
        sourceA.version,
      ],
    );
    expect(changed.rows).toEqual([{ id: originalMemory.id }]);
    const rebuilt = await living.projections.rebuild(
      harness.maya.id,
      {
        kind: "personal_model",
        ownerUserId: harness.maya.id,
        relationshipId: null,
      },
      "projection-rebuild-owner-mutated",
    );
    expect(
      rebuilt.projection.snapshot.entries.find(
        (item) => item.sourceAuthority === "legacy_private_memory",
      ),
    ).toMatchObject({
      sourceId: originalMemory.id,
      statement: originalMemory.exactText,
      ownerUserId: harness.maya.id,
      relationshipId: null,
    });
    const corrupt = await compilePrivatePersonalProjectionUsing(
      first.database,
      {
        fixtureNamespace: namespace,
        ownerUserId: harness.maya.id,
        transcriptCharacters: 40,
        currentTime: later,
      },
    );
    expect(corrupt).toEqual({
      kind: "unavailable",
      reason: "dependency_stale",
    });
    const transformedCorrupt = await compilePrivatePersonalProjectionUsing(
      wrapped,
      {
        fixtureNamespace: namespace,
        ownerUserId: harness.maya.id,
        transcriptCharacters: 40,
        currentTime: later,
      },
    );
    expect(transformedReads).toBe(2);
    expect(transformedCorrupt).toEqual({
      kind: "unavailable",
      reason: "dependency_stale",
    });
    await expect(run(harness.maya.id, "mutated")).rejects.toMatchObject({
      code: "model_unavailable",
    });
    expect(requests).toHaveLength(1);
    const partner = await run(harness.daniel.id, "partner");
    expect(partner.latestRun?.status).toBe("validated");
    expect(requests).toHaveLength(2);
    expect(
      requests[1]?.personalSupportContext?.entries.some(
        (entry) => entry.statement === originalMemory.exactText,
      ),
    ).toBe(false);
    expect(
      (
        await compilePrivateMemoryUsing(
          first.database,
          namespace,
          harness.maya.id,
          "future_private_support",
        )
      ).some((item) => item.id === originalMemory.id),
    ).toBe(false);
  }, 60000);
});
