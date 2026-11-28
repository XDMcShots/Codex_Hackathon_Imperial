import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, asc, eq, or } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { parseDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  aiInterventions,
  livingMemoryOwnerPrivateSidecarAttempts,
  livingMemoryOwnerPrivateSidecarCandidates,
  livingMemoryOwnerPrivateSidecarSources,
  livingMemoryPublicResponseCandidates,
  livingMemoryPublicResponseCandidateSources,
  livingMemoryPublicResponseRealizations,
  livingMemoryPublicResponseRequiredAtoms,
  livingMemoryPublicResponseRequiredAtomSources,
  livingMemoryPublicResponseRuns,
  livingMemoryPublicResponseSemanticPlans,
  livingMemoryPublicResponseSources,
  livingMemoryPublicResponseStageAttempts,
  operationReceipts,
  repairCases,
  relationshipParticipants,
  relationships,
  relationshipRooms,
  roomDomainEvents,
  roomMessageExactContextDependencies,
  roomMessages,
  sharedAiSourceTimeReceipts,
} from "@/server/data/schema";
import {
  createLivingMemoryCompleteFakeOrchestrationService,
  createLivingMemoryCompleteFakeParticipantResolver,
} from "@/server/domain/living-memory/living-memory-complete-fake-orchestration-service";
import {
  projectLivingMemoryCandidateToSharedConversationOutput,
  readCanonicalLivingMemoryPublicResponseCandidateUsing,
} from "@/server/domain/living-memory/living-memory-public-response-candidate-read-model";
import { createLivingMemoryPublicResponsePreparationService } from "@/server/domain/living-memory/living-memory-public-response-preparation-service";
import {
  invalidateLivingMemoryPublicResponseClosureUsing,
  invalidateLivingMemoryPublicResponseRunsForRelationshipUsing,
} from "@/server/domain/living-memory/living-memory-public-response-lifecycle";
import { validLivingMemoryOwnerPrivateSidecarFixture } from "@/server/domain/living-memory/living-memory-owner-private-sidecar-fake";
import { createLivingMemoryOwnerPrivateSidecarAttemptService } from "@/server/domain/living-memory/living-memory-owner-private-sidecar-attempt-service";
import { createLivingMemoryOwnerPrivateSidecarOrchestrationService } from "@/server/domain/living-memory/living-memory-owner-private-sidecar-orchestration-service";
import { createLivingMemoryOwnerPrivateSidecarService } from "@/server/domain/living-memory/living-memory-owner-private-sidecar-service";
import { createLivingMemoryPublicResponsePublicationService } from "@/server/domain/living-memory/living-memory-public-response-publication-service";
import { createLivingMemoryPublicResponseRealizerAttemptService } from "@/server/domain/living-memory/living-memory-public-response-realizer-attempt-service";
import { validLivingMemoryPublicRealizerFixture } from "@/server/domain/living-memory/living-memory-public-realizer-fake";
import { createLivingMemoryPublicResponseRealizerOrchestrationService } from "@/server/domain/living-memory/living-memory-public-response-realizer-orchestration-service";
import { createLivingMemoryPublicResponseRealizerPreparationService } from "@/server/domain/living-memory/living-memory-public-response-realizer-preparation-service";
import { createLivingMemoryPublicResponseSemanticAttemptService } from "@/server/domain/living-memory/living-memory-public-response-semantic-attempt-service";
import { createLivingMemoryPublicResponseSemanticOrchestrationService } from "@/server/domain/living-memory/living-memory-public-response-semantic-orchestration-service";
import { createLivingMemoryService } from "@/server/domain/living-memory/living-memory-service";
import { createLivingMemorySharedPersonalizationAuthorityService } from "@/server/domain/living-memory/living-memory-shared-personalization-authority-service";
import { hashLivingMemoryContent } from "@/server/domain/living-memory/living-memory-policy";
import { validLivingMemorySharedSemanticPlanFixture } from "@/server/domain/living-memory/living-memory-shared-semantic-plan-fake";
import type { LivingMemorySharedSemanticPlanRequest } from "@/server/domain/living-memory/living-memory-shared-semantic-plan-contract";
import { createRoomMessageFutureAiUseService } from "@/server/domain/room/room-message-future-ai-use-service";
import { createRelationshipLifecycleService } from "@/server/domain/relationship/relationship-lifecycle-service";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import {
  deriveRoomMessageSourceTime,
  selectEligibleConversationMessagesUsing,
} from "@/server/domain/room/shared-ai-source-time-authority";
import { readDisplayedInterventionUsing } from "@/server/domain/room/shared-intervention-read-model";
import type {
  LivingMemoryAtom,
  LivingMemoryDependency,
} from "@/shared/contracts/living-memory";

import { createActiveRoomHarness } from "./support/active-room-harness";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

const neutralPolicy = Object.freeze({
  policyVersion: "living_memory_room_support_policy.v1" as const,
  role: "actor_free_non_evidence_room_policy" as const,
  pacing: "standard" as const,
  acknowledgementOrder: "standard" as const,
  questionLoad: "standard" as const,
  resolutionPressure: "standard" as const,
  wordingDirectness: "balanced" as const,
});

describe("MEM-001E2B2A public-response preparation persistence", () => {
  let connection: DatabaseConnection;
  const environment = parseDatabaseEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-mem-e2b2a-${randomUUID()}`;
  let harnessIndex = 0;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  async function createHarness(
    policyAvailable = true,
    mentionAuthor: "maya" | "daniel" = "maya",
  ) {
    harnessIndex += 1;
    const fixtureNamespace = `${runNamespace}-${harnessIndex}`;
    let currentTime = new Date("2026-08-10T15:00:00.000Z");
    let available = policyAvailable;
    let decisionIdentity = "a".repeat(64);
    const active = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now: currentTime,
      keyPrefix: `mem-e2b2a-${harnessIndex}`,
    });
    const author = active[mentionAuthor];
    const before = await active.room.getRoom(author.id, active.caseId);
    const mentionId = randomUUID();
    const sent = await active.room.sendMessage(author.id, active.caseId, {
      text: "@Emorapy, help us understand the current Shared conversation.",
      clientMessageId: mentionId,
      expectedRoomVersion: before.roomVersion,
      facilitatorRequested: true,
      idempotencyKey: `mem_e2b2a_message_${harnessIndex}`,
    });
    const [intervention] = await connection.database
      .select()
      .from(aiInterventions)
      .where(
        and(
          eq(aiInterventions.fixtureNamespace, fixtureNamespace),
          eq(aiInterventions.directMentionMessageId, mentionId),
        ),
      )
      .limit(1);
    if (!intervention) throw new Error("Expected prepared direct Mention.");
    const [scope] = await connection.database
      .select({
        relationshipId: repairCases.relationshipId,
        roomId: relationshipRooms.id,
      })
      .from(repairCases)
      .innerJoin(
        relationshipRooms,
        and(
          eq(relationshipRooms.caseId, repairCases.id),
          eq(relationshipRooms.fixtureNamespace, fixtureNamespace),
        ),
      )
      .where(
        and(
          eq(repairCases.id, active.caseId),
          eq(repairCases.fixtureNamespace, fixtureNamespace),
        ),
      )
      .limit(1);
    if (!scope) throw new Error("Expected Room scope.");
    const policy = {
      resolveUsing: async (_transaction: unknown, relationshipId: string) =>
        available
          ? ({
              kind: "available" as const,
              relationshipId,
              publicationVersion: 1,
              policy: neutralPolicy,
              decisionIdentity,
            } as const)
          : ({ kind: "unavailable" as const } as const),
    };
    return {
      ...active,
      fixtureNamespace,
      intervention,
      mentionId,
      roomId: scope.roomId,
      relationshipId: scope.relationshipId,
      mentionAuthor,
      sent,
      policy,
      service: createLivingMemoryPublicResponsePreparationService({
        database: connection.database,
        fixtureNamespace,
        enabled: true,
        policy,
        now: () => currentTime,
      }),
      reserveInput: {
        interventionId: intervention.id,
        idempotencyKey: intervention.idempotencyKey,
        interventionRequestFingerprint: intervention.requestFingerprint,
      },
      setPolicyAvailable(value: boolean) {
        available = value;
      },
      setDecisionIdentity(value: string) {
        decisionIdentity = value;
      },
      currentTime() {
        return currentTime;
      },
      advanceTime(milliseconds = 1_000) {
        currentTime = new Date(currentTime.getTime() + milliseconds);
      },
    };
  }

  async function expectedParticipantSlot(
    harness: Awaited<ReturnType<typeof createHarness>>,
    userId: string,
  ) {
    const participants = await connection.database
      .select({ userId: relationshipParticipants.userId })
      .from(relationshipParticipants)
      .where(
        and(
          eq(
            relationshipParticipants.fixtureNamespace,
            harness.fixtureNamespace,
          ),
          eq(relationshipParticipants.relationshipId, harness.relationshipId),
        ),
      )
      .orderBy(asc(relationshipParticipants.userId));
    const index = participants.findIndex(
      (participant) => participant.userId === userId,
    );
    if (participants.length !== 2 || index < 0) {
      throw new Error("Expected exact two-participant slot authority.");
    }
    return index === 0 ? "participant_01" : "participant_02";
  }

  function createSemanticStage(
    harness: Awaited<ReturnType<typeof createHarness>>,
    planner: Readonly<{
      plan: (
        request: LivingMemorySharedSemanticPlanRequest,
      ) => Promise<unknown>;
    }>,
    resolutionTimeoutMs = 1_000,
  ) {
    const attempts = createLivingMemoryPublicResponseSemanticAttemptService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      enabled: true,
      preparationAuthority: harness.service,
      resolutionTimeoutMs,
      now: harness.currentTime,
    });
    return {
      attempts,
      orchestration:
        createLivingMemoryPublicResponseSemanticOrchestrationService({
          enabled: true,
          attempts,
          planner,
        }),
    };
  }

  async function completeSemanticStage(
    harness: Awaited<ReturnType<typeof createHarness>>,
  ) {
    const reserved = await harness.service.reserve(harness.reserveInput);
    const planner = {
      plan: vi.fn(async (request: LivingMemorySharedSemanticPlanRequest) =>
        validLivingMemorySharedSemanticPlanFixture(request),
      ),
    };
    const stage = createSemanticStage(harness, planner);
    await expect(
      stage.orchestration.orchestrate(reserved.runId),
    ).resolves.toEqual({
      kind: "semantic_plan_complete",
      runId: reserved.runId,
    });
    return { reserved, planner, stage };
  }

  function createRealizerPreparation(
    harness: Awaited<ReturnType<typeof createHarness>>,
  ) {
    return createLivingMemoryPublicResponseRealizerPreparationService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      enabled: true,
      preparationAuthority: harness.service,
    });
  }

  function createRealizerStage(
    harness: Awaited<ReturnType<typeof createHarness>>,
    realizer: Readonly<{
      realize: (
        request: Parameters<typeof validLivingMemoryPublicRealizerFixture>[0],
      ) => Promise<unknown>;
    }>,
    resolutionTimeoutMs = 1_000,
  ) {
    const attempts = createLivingMemoryPublicResponseRealizerAttemptService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      enabled: true,
      preparationAuthority: createRealizerPreparation(harness),
      resolutionTimeoutMs,
      now: harness.currentTime,
    });
    return {
      attempts,
      orchestration:
        createLivingMemoryPublicResponseRealizerOrchestrationService({
          enabled: true,
          attempts,
          realizer,
        }),
    };
  }

  async function completeCandidate(
    harness: Awaited<ReturnType<typeof createHarness>>,
  ) {
    const completed = await completeSemanticStage(harness);
    const realizer = {
      realize: vi.fn(async (request) =>
        validLivingMemoryPublicRealizerFixture(request),
      ),
    };
    const stage = createRealizerStage(harness, realizer);
    await expect(
      stage.orchestration.orchestrate(completed.reserved.runId),
    ).resolves.toEqual({
      kind: "candidate_complete_unpublished",
      runId: completed.reserved.runId,
    });
    return { ...completed, realizer, stage };
  }

  function createPublicationService(
    harness: Awaited<ReturnType<typeof createHarness>>,
    createId?: () => string,
  ) {
    const preparation = createLivingMemoryPublicResponsePreparationService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      enabled: true,
      policy: harness.policy,
      now: harness.currentTime,
    });
    return createLivingMemoryPublicResponsePublicationService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      enabled: true,
      preparation,
      now: harness.currentTime,
      ...(createId ? { createId } : {}),
    });
  }

  async function createFollowupHarness(
    harness: Awaited<ReturnType<typeof createHarness>>,
  ) {
    const room = await harness.room.getRoom(harness.daniel.id, harness.caseId);
    const mentionId = randomUUID();
    const sent = await harness.room.sendMessage(
      harness.daniel.id,
      harness.caseId,
      {
        text: "@Emorapy, connect this request to the current Shared history.",
        clientMessageId: mentionId,
        expectedRoomVersion: room.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: `mem_e2b2c2_followup_${harnessIndex}`,
      },
    );
    const [intervention] = await connection.database
      .select()
      .from(aiInterventions)
      .where(
        and(
          eq(aiInterventions.fixtureNamespace, harness.fixtureNamespace),
          eq(aiInterventions.directMentionMessageId, mentionId),
        ),
      )
      .limit(1);
    if (!intervention) throw new Error("Expected follow-up direct Mention.");
    const service = createLivingMemoryPublicResponsePreparationService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      enabled: true,
      policy: harness.policy,
      now: harness.currentTime,
    });
    return {
      ...harness,
      intervention,
      mentionId,
      mentionAuthor: "daniel" as const,
      sent,
      service,
      reserveInput: {
        interventionId: intervention.id,
        idempotencyKey: intervention.idempotencyKey,
        interventionRequestFingerprint: intervention.requestFingerprint,
      },
    };
  }

  async function completeCandidateFromHistoricalAi(
    harness: Awaited<ReturnType<typeof createHarness>>,
  ) {
    const reserved = await harness.service.reserve(harness.reserveInput);
    const planner = {
      plan: vi.fn(async (request: LivingMemorySharedSemanticPlanRequest) => {
        const historicalAi = request.sources.find(
          (source) => source.authority === "shared_ai_message_context",
        );
        if (!historicalAi) {
          throw new Error("Expected one eligible historical AI source.");
        }
        const base = validLivingMemorySharedSemanticPlanFixture(request);
        return {
          ...base,
          posture: "planned" as const,
          responseIntent: "reflect_shared_evidence" as const,
          semanticMoves: [
            {
              ...base.semanticMoves[0]!,
              kind: "neutral_question" as const,
              sourceAliases: [historicalAi.sourceAlias],
              semanticText:
                "Ask a neutral follow-up grounded only in exact public continuity.",
            },
          ],
        };
      }),
    };
    const semantic = createSemanticStage(harness, planner);
    await expect(
      semantic.orchestration.orchestrate(reserved.runId),
    ).resolves.toEqual({
      kind: "semantic_plan_complete",
      runId: reserved.runId,
    });
    const realizer = {
      realize: vi.fn(async (request) =>
        validLivingMemoryPublicRealizerFixture(request),
      ),
    };
    const realization = createRealizerStage(harness, realizer);
    await expect(
      realization.orchestration.orchestrate(reserved.runId),
    ).resolves.toEqual({
      kind: "candidate_complete_unpublished",
      runId: reserved.runId,
    });
    return { reserved, planner, semantic, realizer, realization };
  }

  it("[EMO-MEM-PUBLIC-RUN-001][002][003][004][005][008] reserves one truthful exact composed run without private identity fields", async () => {
    const harness = await createHarness();
    expect(harness.intervention).toMatchObject({
      executionKind: "single_model",
      taskId: "AI-SHR-CONVERSE-001",
    });
    expect(harness.intervention.taskVersion).not.toBeNull();
    expect(harness.intervention.promptVersion).not.toBeNull();
    expect(harness.intervention.schemaVersion).not.toBeNull();

    const results = await Promise.all([
      harness.service.reserve(harness.reserveInput),
      harness.service.reserve(harness.reserveInput),
    ]);
    expect(new Set(results.map((result) => result.runId)).size).toBe(1);
    expect(results.map((result) => result.idempotencyStatus).sort()).toEqual([
      "created",
      "replayed",
    ]);

    const [parent] = await connection.database
      .select()
      .from(aiInterventions)
      .where(eq(aiInterventions.id, harness.intervention.id));
    expect(parent).toMatchObject({
      executionKind: "living_memory_two_stage",
      taskId: null,
      taskVersion: null,
      promptVersion: null,
      schemaVersion: null,
      status: "pending",
    });

    const runs = await connection.database
      .select()
      .from(livingMemoryPublicResponseRuns)
      .where(
        eq(
          livingMemoryPublicResponseRuns.interventionId,
          harness.intervention.id,
        ),
      );
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      relationshipId: harness.relationshipId,
      caseId: harness.caseId,
      roomId: harness.roomId,
      directMentionMessageId: harness.mentionId,
      state: "prepared",
      runContractVersion: "living_memory_public_response_run.v1",
      semanticPlanContractVersion: "living_memory_shared_semantic_plan.v1",
      publicRealizerContractVersion: "living_memory_public_realizer.v1",
    });
    for (const digest of [
      runs[0]!.semanticPreparationDigest,
      runs[0]!.semanticRequestDigest,
      runs[0]!.sourceSetDigest,
      runs[0]!.requiredAtomSetDigest,
      runs[0]!.supportPolicyDecisionIdentity,
      runs[0]!.supportPolicyHash,
      runs[0]!.requestFingerprint,
    ]) {
      expect(digest).toMatch(/^[a-f0-9]{64}$/);
    }

    const sources = await connection.database
      .select()
      .from(livingMemoryPublicResponseSources)
      .where(eq(livingMemoryPublicResponseSources.runId, runs[0]!.id))
      .orderBy(asc(livingMemoryPublicResponseSources.ordinal));
    const transcript = sources.filter(
      (source) => source.lane === "visible_transcript",
    );
    expect(transcript.length).toBeGreaterThan(0);
    expect(transcript.map((source) => source.sourceOrder)).toEqual(
      [...transcript.map((source) => source.sourceOrder)].sort(
        (left, right) => left - right,
      ),
    );
    expect(transcript.at(-1)).toMatchObject({
      roomMessageId: harness.mentionId,
      currentReplyTarget: true,
      authority: "shared_human_message",
      speakerSlot: await expectedParticipantSlot(harness, harness.maya.id),
    });
    expect(sources.filter((source) => source.currentReplyTarget)).toHaveLength(
      1,
    );

    const atoms = await connection.database
      .select()
      .from(livingMemoryPublicResponseRequiredAtoms)
      .where(eq(livingMemoryPublicResponseRequiredAtoms.runId, runs[0]!.id))
      .orderBy(asc(livingMemoryPublicResponseRequiredAtoms.ordinal));
    expect(atoms.map((atom) => atom.kind)).toEqual([
      "current_request",
      "capability_boundary",
    ]);
    const closures = await connection.database
      .select()
      .from(livingMemoryPublicResponseRequiredAtomSources)
      .where(
        eq(livingMemoryPublicResponseRequiredAtomSources.runId, runs[0]!.id),
      );
    expect(closures).toHaveLength(2);
    expect(new Set(closures.map((closure) => closure.sourceOrdinal))).toEqual(
      new Set([transcript.at(-1)!.ordinal]),
    );

    const columns = await connection.pool.query<{ column_name: string }>(
      `select column_name from information_schema.columns
       where table_schema = 'public'
         and table_name in (
           'living_memory_public_response_runs',
           'living_memory_public_response_sources',
           'living_memory_public_response_required_atoms',
           'living_memory_public_response_required_atom_sources',
           'living_memory_public_response_stage_attempts',
           'living_memory_public_response_semantic_plans',
           'living_memory_public_response_realizations',
           'living_memory_public_response_candidates',
           'living_memory_public_response_candidate_sources'
         )`,
    );
    expect(
      columns.rows.some((column) =>
        /private|owner_user|participant_user|envelope/i.test(
          column.column_name,
        ),
      ),
    ).toBe(false);
  });

  it("[EMO-MEM-PUBLIC-RUN-006] unavailable actor-free policy creates no run and does not convert the parent", async () => {
    const harness = await createHarness(false);
    await expect(
      harness.service.reserve(harness.reserveInput),
    ).rejects.toMatchObject({ code: "consent_required" });
    expect(
      await connection.database
        .select()
        .from(livingMemoryPublicResponseRuns)
        .where(
          eq(
            livingMemoryPublicResponseRuns.interventionId,
            harness.intervention.id,
          ),
        ),
    ).toHaveLength(0);
    const [parent] = await connection.database
      .select({
        executionKind: aiInterventions.executionKind,
        taskId: aiInterventions.taskId,
      })
      .from(aiInterventions)
      .where(eq(aiInterventions.id, harness.intervention.id));
    expect(parent).toEqual({
      executionKind: "single_model",
      taskId: "AI-SHR-CONVERSE-001",
    });
  });

  it("[EMO-MEM-PUBLIC-RUN-007] exact replay converges and mismatched root identity fails closed", async () => {
    const harness = await createHarness();
    const first = await harness.service.reserve(harness.reserveInput);
    const replay = await harness.service.reserve(harness.reserveInput);
    expect(replay).toMatchObject({
      runId: first.runId,
      requestFingerprint: first.requestFingerprint,
      idempotencyStatus: "replayed",
    });
    await expect(
      harness.service.reserve({
        ...harness.reserveInput,
        interventionRequestFingerprint: "f".repeat(64),
      }),
    ).rejects.toMatchObject({ code: "duplicate_mismatch" });
  });

  it("[EMO-MEM-PUBLIC-RUN-020][021] later messages preserve the bounded run but exact target withdrawal closes the graph", async () => {
    const harness = await createHarness();
    const reserved = await harness.service.reserve(harness.reserveInput);
    const room = await harness.room.getRoom(harness.daniel.id, harness.caseId);
    await harness.room.sendMessage(harness.daniel.id, harness.caseId, {
      text: "This later message is outside the prepared reply boundary.",
      clientMessageId: randomUUID(),
      expectedRoomVersion: room.roomVersion,
      facilitatorRequested: false,
      idempotencyKey: `mem_e2b2a_later_${harnessIndex}`,
    });
    expect(await harness.service.reauthorize(reserved.runId)).toMatchObject({
      state: "prepared",
      runId: reserved.runId,
    });

    const [target] = await connection.database
      .select({
        version: roomMessages.version,
        futureUseVersion: roomMessages.sourceAuthorFutureUseVersion,
      })
      .from(roomMessages)
      .where(eq(roomMessages.id, harness.mentionId));
    if (!target?.futureUseVersion) {
      throw new Error("Expected current future-use authority.");
    }
    const futureUse = createRoomMessageFutureAiUseService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => new Date("2026-08-10T15:05:00.000Z"),
    });
    await futureUse.withdrawFutureUse(
      harness.maya.id,
      harness.caseId,
      harness.mentionId,
      {
        expectedMessageVersion: target.version,
        expectedFutureUseVersion: target.futureUseVersion,
        expectedFutureUseState: "eligible",
        expectedCompatibilityRevision: 1,
        idempotencyKey: `mem_e2b2a_withdraw_${harnessIndex}`,
      },
    );
    const invalidated = await harness.service.reauthorize(reserved.runId);
    expect(invalidated).toMatchObject({
      state: "invalidated",
      runId: reserved.runId,
    });
    const [parent] = await connection.database
      .select({
        status: aiInterventions.status,
        failureKind: aiInterventions.failureKind,
      })
      .from(aiInterventions)
      .where(eq(aiInterventions.id, harness.intervention.id));
    expect(parent).toEqual({
      status: "withheld",
      failureKind: "context_revoked",
    });
  });

  it("[EMO-MEM-PUBLIC-RUN-009][013][019] commits one immutable semantic plan and concurrent replay never redispatches", async () => {
    const harness = await createHarness();
    const reserved = await harness.service.reserve(harness.reserveInput);
    let releasePlanner!: () => void;
    let markPlannerEntered!: () => void;
    const plannerEntered = new Promise<void>((resolve) => {
      markPlannerEntered = resolve;
    });
    const plannerGate = new Promise<void>((resolve) => {
      releasePlanner = resolve;
    });
    const planner = {
      plan: vi.fn(async (request: LivingMemorySharedSemanticPlanRequest) => {
        markPlannerEntered();
        await plannerGate;
        return validLivingMemorySharedSemanticPlanFixture(request);
      }),
    };
    const stage = createSemanticStage(harness, planner);

    const first = stage.orchestration.orchestrate(reserved.runId);
    await plannerEntered;
    const concurrent = await stage.orchestration.orchestrate(reserved.runId);
    expect(concurrent).toMatchObject({
      kind: "in_progress",
      runId: reserved.runId,
    });
    releasePlanner();
    await expect(first).resolves.toEqual({
      kind: "semantic_plan_complete",
      runId: reserved.runId,
    });
    await expect(
      stage.orchestration.orchestrate(reserved.runId),
    ).resolves.toEqual({
      kind: "semantic_plan_complete",
      runId: reserved.runId,
    });
    expect(planner.plan).toHaveBeenCalledTimes(1);

    const attempts = await connection.database
      .select()
      .from(livingMemoryPublicResponseStageAttempts)
      .where(eq(livingMemoryPublicResponseStageAttempts.runId, reserved.runId));
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({
      stageRole: "semantic_plan",
      taskId: "shared_only_semantic_planner",
      contractVersion: "living_memory_shared_semantic_plan.v1",
      state: "completed",
      terminalReason: null,
    });
    expect(attempts[0]!.clientRequestIdDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(attempts[0]!.outputHash).toMatch(/^[a-f0-9]{64}$/);

    const plans = await connection.database
      .select()
      .from(livingMemoryPublicResponseSemanticPlans)
      .where(eq(livingMemoryPublicResponseSemanticPlans.runId, reserved.runId));
    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({
      attemptId: attempts[0]!.id,
      contractVersion: "living_memory_shared_semantic_plan.v1",
      outputHash: attempts[0]!.outputHash,
    });
    const [run] = await connection.database
      .select()
      .from(livingMemoryPublicResponseRuns)
      .where(eq(livingMemoryPublicResponseRuns.id, reserved.runId));
    expect(run).toMatchObject({
      state: "semantic_plan_complete",
      semanticPlanHash: attempts[0]!.outputHash,
      terminalReason: null,
      terminalAt: null,
    });
    expect(run?.semanticPlanCompletedAt).not.toBeNull();
    const [parent] = await connection.database
      .select({
        status: aiInterventions.status,
        failureKind: aiInterventions.failureKind,
      })
      .from(aiInterventions)
      .where(eq(aiInterventions.id, harness.intervention.id));
    expect(parent).toEqual({ status: "pending", failureKind: null });
  });

  it("[EMO-MEM-PUBLIC-RUN-010] resumes the same authorized pre-dispatch attempt after a process boundary", async () => {
    const harness = await createHarness();
    const reserved = await harness.service.reserve(harness.reserveInput);
    const planner = {
      plan: vi.fn(async (request: LivingMemorySharedSemanticPlanRequest) =>
        validLivingMemorySharedSemanticPlanFixture(request),
      ),
    };
    const stage = createSemanticStage(harness, planner);
    const attempt = await stage.attempts.reserve(reserved.runId);
    expect(await stage.attempts.authorize(attempt.id)).toMatchObject({
      kind: "authorized",
      attemptId: attempt.id,
    });
    await expect(
      stage.orchestration.orchestrate(reserved.runId),
    ).resolves.toEqual({
      kind: "semantic_plan_complete",
      runId: reserved.runId,
    });
    const attempts = await connection.database
      .select({ id: livingMemoryPublicResponseStageAttempts.id })
      .from(livingMemoryPublicResponseStageAttempts)
      .where(eq(livingMemoryPublicResponseStageAttempts.runId, reserved.runId));
    expect(attempts).toEqual([{ id: attempt.id }]);
    expect(planner.plan).toHaveBeenCalledTimes(1);
  });

  it("[EMO-MEM-PUBLIC-RUN-011] a durable dispatch marker is never retried and expires to delivery unknown", async () => {
    const harness = await createHarness();
    const reserved = await harness.service.reserve(harness.reserveInput);
    const planner = { plan: vi.fn(async () => ({})) };
    const stage = createSemanticStage(harness, planner);
    const attempt = await stage.attempts.reserve(reserved.runId);
    expect((await stage.attempts.authorize(attempt.id)).kind).toBe(
      "authorized",
    );
    const dispatched = await stage.attempts.markDispatched(attempt.id);
    expect(dispatched.kind).toBe("dispatch");
    expect(await stage.attempts.markDispatched(attempt.id)).toMatchObject({
      kind: "in_progress",
      attemptId: attempt.id,
    });
    expect(await stage.attempts.recoverExpired(attempt.id)).toMatchObject({
      kind: "in_progress",
      attemptId: attempt.id,
    });
    harness.advanceTime(1_001);
    expect(await stage.attempts.recoverExpired(attempt.id)).toEqual({
      kind: "terminal",
      attemptId: attempt.id,
      runState: "delivery_unknown",
    });
    await expect(
      stage.orchestration.orchestrate(reserved.runId),
    ).resolves.toEqual({
      kind: "terminal",
      runId: reserved.runId,
      state: "delivery_unknown",
    });
    expect(planner.plan).not.toHaveBeenCalled();
    const [parent] = await connection.database
      .select({
        status: aiInterventions.status,
        failureKind: aiInterventions.failureKind,
      })
      .from(aiInterventions)
      .where(eq(aiInterventions.id, harness.intervention.id));
    expect(parent).toEqual({
      status: "withheld",
      failureKind: "living_memory_delivery_unknown",
    });
  });

  it("[EMO-MEM-PUBLIC-RUN-012] invalid semantic output and executor failure are terminal with no later-stage or legacy fallback", async () => {
    const invalidHarness = await createHarness();
    const invalidRun = await invalidHarness.service.reserve(
      invalidHarness.reserveInput,
    );
    const invalidPlanner = { plan: vi.fn(async () => ({ invented: true })) };
    const invalidStage = createSemanticStage(invalidHarness, invalidPlanner);
    await expect(
      invalidStage.orchestration.orchestrate(invalidRun.runId),
    ).resolves.toEqual({
      kind: "terminal",
      runId: invalidRun.runId,
      state: "terminal_failed",
    });
    await expect(
      invalidStage.orchestration.orchestrate(invalidRun.runId),
    ).resolves.toEqual({
      kind: "terminal",
      runId: invalidRun.runId,
      state: "terminal_failed",
    });
    expect(invalidPlanner.plan).toHaveBeenCalledTimes(1);
    expect(
      await connection.database
        .select({ id: livingMemoryPublicResponseStageAttempts.id })
        .from(livingMemoryPublicResponseStageAttempts)
        .where(
          and(
            eq(livingMemoryPublicResponseStageAttempts.runId, invalidRun.runId),
            eq(
              livingMemoryPublicResponseStageAttempts.stageRole,
              "public_realization",
            ),
          ),
        ),
    ).toHaveLength(0);

    const failedHarness = await createHarness();
    const failedRun = await failedHarness.service.reserve(
      failedHarness.reserveInput,
    );
    const failedPlanner = {
      plan: vi.fn(async () => {
        throw new Error("synthetic planner failure");
      }),
    };
    const failedStage = createSemanticStage(failedHarness, failedPlanner);
    await expect(
      failedStage.orchestration.orchestrate(failedRun.runId),
    ).resolves.toEqual({
      kind: "terminal",
      runId: failedRun.runId,
      state: "terminal_failed",
    });
    const parents = await connection.database
      .select({
        status: aiInterventions.status,
        failureKind: aiInterventions.failureKind,
      })
      .from(aiInterventions)
      .where(
        or(
          eq(aiInterventions.id, invalidHarness.intervention.id),
          eq(aiInterventions.id, failedHarness.intervention.id),
        ),
      );
    expect(parents).toHaveLength(2);
    expect(parents).toEqual(
      expect.arrayContaining([
        {
          status: "withheld",
          failureKind: "living_memory_stage_failed",
        },
        {
          status: "withheld",
          failureKind: "living_memory_stage_failed",
        },
      ]),
    );
  });

  it("[EMO-MEM-PUBLIC-RUN-013] a concurrently accepted semantic plan wins over a late executor error", async () => {
    const harness = await createHarness();
    const reserved = await harness.service.reserve(harness.reserveInput);
    let releasePlanner!: () => void;
    let markPlannerEntered!: () => void;
    let capturedRequest: LivingMemorySharedSemanticPlanRequest | undefined;
    const plannerEntered = new Promise<void>((resolve) => {
      markPlannerEntered = resolve;
    });
    const plannerGate = new Promise<void>((resolve) => {
      releasePlanner = resolve;
    });
    const planner = {
      plan: vi.fn(async (request: LivingMemorySharedSemanticPlanRequest) => {
        capturedRequest = request;
        markPlannerEntered();
        await plannerGate;
        throw new Error("synthetic late executor failure");
      }),
    };
    const stage = createSemanticStage(harness, planner);
    const inFlight = stage.orchestration.orchestrate(reserved.runId);
    await plannerEntered;
    if (!capturedRequest) throw new Error("Expected the dispatched request.");
    const [attempt] = await connection.database
      .select()
      .from(livingMemoryPublicResponseStageAttempts)
      .where(eq(livingMemoryPublicResponseStageAttempts.runId, reserved.runId));
    if (!attempt) throw new Error("Expected the dispatched attempt.");
    await expect(
      stage.attempts.complete(
        attempt.id,
        validLivingMemorySharedSemanticPlanFixture(capturedRequest),
      ),
    ).resolves.toMatchObject({ kind: "completed", attemptId: attempt.id });
    releasePlanner();
    await expect(inFlight).resolves.toEqual({
      kind: "semantic_plan_complete",
      runId: reserved.runId,
    });
    expect(planner.plan).toHaveBeenCalledTimes(1);
  });

  it("[EMO-MEM-PUBLIC-RUN-019][020] resolver invalidation overrides historical completion", async () => {
    const harness = await createHarness();
    const reserved = await harness.service.reserve(harness.reserveInput);
    const stage = createSemanticStage(harness, { plan: vi.fn() });
    const attempt = await stage.attempts.reserve(reserved.runId);
    await stage.attempts.authorize(attempt.id);
    const dispatched = await stage.attempts.markDispatched(attempt.id);
    if (dispatched.kind !== "dispatch") {
      throw new Error("Expected semantic dispatch.");
    }
    await expect(
      stage.attempts.complete(
        attempt.id,
        validLivingMemorySharedSemanticPlanFixture(dispatched.request),
      ),
    ).resolves.toMatchObject({ kind: "completed", attemptId: attempt.id });

    harness.setDecisionIdentity("b".repeat(64));
    await expect(
      stage.attempts.failAfterDispatch(attempt.id, "executor_unavailable"),
    ).resolves.toEqual({
      kind: "terminal",
      attemptId: attempt.id,
      runState: "invalidated",
    });
    const [run] = await connection.database
      .select()
      .from(livingMemoryPublicResponseRuns)
      .where(eq(livingMemoryPublicResponseRuns.id, reserved.runId));
    expect(run).toMatchObject({
      state: "invalidated",
      terminalReason: "dependency_or_authority_stale",
    });
  });

  it("[EMO-MEM-PUBLIC-RUN-020] policy drift before dispatch fails before exposure and invalidates the run", async () => {
    const harness = await createHarness();
    const reserved = await harness.service.reserve(harness.reserveInput);
    const planner = { plan: vi.fn(async () => ({})) };
    const stage = createSemanticStage(harness, planner);
    const attempt = await stage.attempts.reserve(reserved.runId);
    harness.setDecisionIdentity("b".repeat(64));
    expect(await stage.attempts.authorize(attempt.id)).toEqual({
      kind: "terminal",
      attemptId: attempt.id,
      runState: "invalidated",
    });
    const [storedAttempt] = await connection.database
      .select()
      .from(livingMemoryPublicResponseStageAttempts)
      .where(eq(livingMemoryPublicResponseStageAttempts.id, attempt.id));
    expect(storedAttempt).toMatchObject({
      state: "failed_before_dispatch",
      terminalReason: "authority_stale",
      clientRequestIdDigest: null,
    });
    expect(planner.plan).not.toHaveBeenCalled();
  });

  it("[EMO-MEM-PUBLIC-RUN-021] a later message remains outside the bounded target and does not invalidate semantic execution", async () => {
    const harness = await createHarness();
    const reserved = await harness.service.reserve(harness.reserveInput);
    const room = await harness.room.getRoom(harness.daniel.id, harness.caseId);
    await harness.room.sendMessage(harness.daniel.id, harness.caseId, {
      text: "This newer message stays outside the prepared reply boundary.",
      clientMessageId: randomUUID(),
      expectedRoomVersion: room.roomVersion,
      facilitatorRequested: false,
      idempotencyKey: `mem_e2b2b1_later_${harnessIndex}`,
    });
    const planner = {
      plan: vi.fn(async (request: LivingMemorySharedSemanticPlanRequest) =>
        validLivingMemorySharedSemanticPlanFixture(request),
      ),
    };
    const stage = createSemanticStage(harness, planner);
    await expect(
      stage.orchestration.orchestrate(reserved.runId),
    ).resolves.toEqual({
      kind: "semantic_plan_complete",
      runId: reserved.runId,
    });
    expect(planner.plan).toHaveBeenCalledTimes(1);
  });

  it("[EMO-MEM-PUBLIC-RUN-020] source withdrawal after dispatch rejects the returned plan and closes the graph", async () => {
    const harness = await createHarness();
    const reserved = await harness.service.reserve(harness.reserveInput);
    const planner = { plan: vi.fn(async () => ({})) };
    const stage = createSemanticStage(harness, planner);
    const attempt = await stage.attempts.reserve(reserved.runId);
    await stage.attempts.authorize(attempt.id);
    const dispatched = await stage.attempts.markDispatched(attempt.id);
    if (dispatched.kind !== "dispatch") {
      throw new Error("Expected semantic dispatch.");
    }
    const output = validLivingMemorySharedSemanticPlanFixture(
      dispatched.request,
    );

    const [target] = await connection.database
      .select({
        version: roomMessages.version,
        futureUseVersion: roomMessages.sourceAuthorFutureUseVersion,
      })
      .from(roomMessages)
      .where(eq(roomMessages.id, harness.mentionId));
    if (!target?.futureUseVersion) {
      throw new Error("Expected current future-use authority.");
    }
    const futureUse = createRoomMessageFutureAiUseService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => new Date("2026-08-10T15:05:00.000Z"),
    });
    await futureUse.withdrawFutureUse(
      harness.maya.id,
      harness.caseId,
      harness.mentionId,
      {
        expectedMessageVersion: target.version,
        expectedFutureUseVersion: target.futureUseVersion,
        expectedFutureUseState: "eligible",
        expectedCompatibilityRevision: 1,
        idempotencyKey: `mem_e2b2b1_withdraw_${harnessIndex}`,
      },
    );
    expect(await stage.attempts.reserve(reserved.runId)).toMatchObject({
      id: attempt.id,
      state: "failed_after_dispatch",
      terminalReason: "dependency_stale",
    });
    expect(await stage.attempts.complete(attempt.id, output)).toEqual({
      kind: "terminal",
      attemptId: attempt.id,
      runState: "invalidated",
    });
    expect(
      await connection.database
        .select()
        .from(livingMemoryPublicResponseSemanticPlans)
        .where(
          eq(livingMemoryPublicResponseSemanticPlans.runId, reserved.runId),
        ),
    ).toHaveLength(0);
    const [storedAttempt] = await connection.database
      .select()
      .from(livingMemoryPublicResponseStageAttempts)
      .where(eq(livingMemoryPublicResponseStageAttempts.id, attempt.id));
    expect(storedAttempt).toMatchObject({
      state: "failed_after_dispatch",
      terminalReason: "dependency_stale",
    });
    const [parent] = await connection.database
      .select({
        status: aiInterventions.status,
        failureKind: aiInterventions.failureKind,
      })
      .from(aiInterventions)
      .where(eq(aiInterventions.id, harness.intervention.id));
    expect(parent).toEqual({
      status: "withheld",
      failureKind: "context_revoked",
    });
  });

  it("[EMO-MEM-PUBLIC-RUN-014] reconstructs one exact realizer request from the current A preparation and immutable B1 plan", async () => {
    const harness = await createHarness();
    const completed = await completeSemanticStage(harness);
    const service = createRealizerPreparation(harness);
    const first = await service.resolve(completed.reserved.runId);
    if (first.kind !== "ready") {
      throw new Error(
        `Expected exact realizer preparation, received ${JSON.stringify(first)}.`,
      );
    }
    expect(first.preparation.request).toMatchObject({
      taskId: "actor_free_public_realizer",
      contractVersion: "living_memory_public_realizer.v1",
      purpose: "realize_actor_free_shared_response",
      constraints: {
        semanticAuthority: "validated_shared_plan_only",
        policyAuthority: "delivery_form_only",
        finalCompositionAuthority: "server_owned",
      },
    });
    expect(first.requestDigest).toBe(
      hashLivingMemoryContent(first.preparation.request),
    );
    expect(first.preparation.semanticPreparationDigest).toBe(
      completed.reserved.semanticPreparationDigest,
    );
    expect(await service.resolve(completed.reserved.runId)).toEqual(first);
    const attempts = await connection.database
      .select({ role: livingMemoryPublicResponseStageAttempts.stageRole })
      .from(livingMemoryPublicResponseStageAttempts)
      .where(
        eq(
          livingMemoryPublicResponseStageAttempts.runId,
          completed.reserved.runId,
        ),
      );
    expect(attempts).toEqual([{ role: "semantic_plan" }]);
  });

  it("[EMO-MEM-PUBLIC-RUN-014] fails closed when the stored semantic plan no longer matches its immutable hash", async () => {
    const harness = await createHarness();
    const completed = await completeSemanticStage(harness);
    await connection.database
      .update(livingMemoryPublicResponseSemanticPlans)
      .set({ output: { contractVersion: "tampered" } })
      .where(
        eq(
          livingMemoryPublicResponseSemanticPlans.runId,
          completed.reserved.runId,
        ),
      );
    await expect(
      createRealizerPreparation(harness).resolve(completed.reserved.runId),
    ).resolves.toEqual({
      kind: "unavailable",
      runId: completed.reserved.runId,
      reason: "semantic_plan_integrity_failure",
    });
  });

  it("[EMO-MEM-PUBLIC-RUN-015] policy drift between semantic completion and realizer preparation invalidates before exposure", async () => {
    const harness = await createHarness();
    const completed = await completeSemanticStage(harness);
    harness.setDecisionIdentity("c".repeat(64));
    await expect(
      createRealizerPreparation(harness).resolve(completed.reserved.runId),
    ).resolves.toEqual({
      kind: "invalidated",
      runId: completed.reserved.runId,
    });
    const attempts = await connection.database
      .select({ role: livingMemoryPublicResponseStageAttempts.stageRole })
      .from(livingMemoryPublicResponseStageAttempts)
      .where(
        eq(
          livingMemoryPublicResponseStageAttempts.runId,
          completed.reserved.runId,
        ),
      );
    expect(attempts).toEqual([{ role: "semantic_plan" }]);
  });

  it("[EMO-MEM-PUBLIC-RUN-020][021] later messages preserve realizer preparation while target withdrawal invalidates it", async () => {
    const harness = await createHarness();
    const completed = await completeSemanticStage(harness);
    const service = createRealizerPreparation(harness);
    const beforeLater = await service.resolve(completed.reserved.runId);
    if (beforeLater.kind !== "ready") {
      throw new Error(
        `Expected initial realizer preparation, received ${JSON.stringify(beforeLater)}.`,
      );
    }
    const room = await harness.room.getRoom(harness.daniel.id, harness.caseId);
    await harness.room.sendMessage(harness.daniel.id, harness.caseId, {
      text: "This message is newer than the exact reply target.",
      clientMessageId: randomUUID(),
      expectedRoomVersion: room.roomVersion,
      facilitatorRequested: false,
      idempotencyKey: `mem_e2b2b2a_later_${harnessIndex}`,
    });
    const afterLater = await service.resolve(completed.reserved.runId);
    expect(afterLater).toEqual(beforeLater);

    const [target] = await connection.database
      .select({
        version: roomMessages.version,
        futureUseVersion: roomMessages.sourceAuthorFutureUseVersion,
      })
      .from(roomMessages)
      .where(eq(roomMessages.id, harness.mentionId));
    if (!target?.futureUseVersion) {
      throw new Error("Expected current future-use authority.");
    }
    await createRoomMessageFutureAiUseService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => new Date("2026-08-10T15:10:00.000Z"),
    }).withdrawFutureUse(harness.maya.id, harness.caseId, harness.mentionId, {
      expectedMessageVersion: target.version,
      expectedFutureUseVersion: target.futureUseVersion,
      expectedFutureUseState: "eligible",
      expectedCompatibilityRevision: 1,
      idempotencyKey: `mem_e2b2b2a_withdraw_${harnessIndex}`,
    });
    await expect(service.resolve(completed.reserved.runId)).resolves.toEqual({
      kind: "invalidated",
      runId: completed.reserved.runId,
    });
  });

  it("[EMO-MEM-PUBLIC-RUN-014][018][019][021] atomically completes one normalized unpublished candidate and replays without a second call", async () => {
    const harness = await createHarness();
    const completed = await completeSemanticStage(harness);
    const realizer = {
      realize: vi.fn(async (request) =>
        validLivingMemoryPublicRealizerFixture(request),
      ),
    };
    const stage = createRealizerStage(harness, realizer);
    await expect(
      stage.orchestration.orchestrate(completed.reserved.runId),
    ).resolves.toEqual({
      kind: "candidate_complete_unpublished",
      runId: completed.reserved.runId,
    });
    await expect(
      stage.orchestration.orchestrate(completed.reserved.runId),
    ).resolves.toEqual({
      kind: "candidate_complete_unpublished",
      runId: completed.reserved.runId,
    });
    expect(realizer.realize).toHaveBeenCalledTimes(1);

    const [run] = await connection.database
      .select()
      .from(livingMemoryPublicResponseRuns)
      .where(eq(livingMemoryPublicResponseRuns.id, completed.reserved.runId));
    const [candidate] = await connection.database
      .select()
      .from(livingMemoryPublicResponseCandidates)
      .where(
        eq(
          livingMemoryPublicResponseCandidates.runId,
          completed.reserved.runId,
        ),
      );
    const [realization] = await connection.database
      .select()
      .from(livingMemoryPublicResponseRealizations)
      .where(
        eq(
          livingMemoryPublicResponseRealizations.runId,
          completed.reserved.runId,
        ),
      );
    const sourceLinks = await connection.database
      .select()
      .from(livingMemoryPublicResponseCandidateSources)
      .where(
        eq(
          livingMemoryPublicResponseCandidateSources.runId,
          completed.reserved.runId,
        ),
      )
      .orderBy(asc(livingMemoryPublicResponseCandidateSources.ordinal));
    const attempts = await connection.database
      .select()
      .from(livingMemoryPublicResponseStageAttempts)
      .where(
        eq(
          livingMemoryPublicResponseStageAttempts.runId,
          completed.reserved.runId,
        ),
      );
    expect(run).toMatchObject({
      state: "candidate_complete_unpublished",
      semanticPlanHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      publicRealizerRequestDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
      publicRealizerPreparationDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
      publicRealizationHash: realization?.outputHash,
      candidateHash: candidate?.candidateHash,
      terminalReason: null,
    });
    expect(candidate).toMatchObject({
      realizationAttemptId: realization?.attemptId,
      outputType: "shared_public_response_candidate",
      replyTargetSourceOrdinal: expect.any(Number),
      userVisibleText: expect.any(String),
    });
    expect(candidate!.userVisibleText.length).toBeGreaterThan(0);
    expect(candidate!.userVisibleText.length).toBeLessThanOrEqual(1_500);
    expect(sourceLinks.length).toBeGreaterThan(0);
    expect(new Set(sourceLinks.map((link) => link.sourceOrdinal)).size).toBe(
      sourceLinks.length,
    );
    expect(attempts.map((attempt) => attempt.stageRole).sort()).toEqual([
      "public_realization",
      "semantic_plan",
    ]);
    expect(
      attempts.find((attempt) => attempt.stageRole === "public_realization"),
    ).toMatchObject({
      state: "completed",
      outputHash: realization?.outputHash,
    });
    const [parent] = await connection.database
      .select()
      .from(aiInterventions)
      .where(eq(aiInterventions.id, harness.intervention.id));
    expect(parent).toMatchObject({ status: "pending", completedAt: null });

    const jsonColumns = await connection.pool.query<{
      table_name: string;
      column_name: string;
      data_type: string;
    }>(
      `select table_name, column_name, data_type
       from information_schema.columns
       where table_schema = 'public'
         and table_name like 'living_memory_public_response_%'
         and data_type in ('json', 'jsonb')
       order by table_name, column_name`,
    );
    expect(jsonColumns.rows).toEqual([
      {
        table_name: "living_memory_public_response_realizations",
        column_name: "output",
        data_type: "jsonb",
      },
      {
        table_name: "living_memory_public_response_semantic_plans",
        column_name: "output",
        data_type: "jsonb",
      },
    ]);
  });

  it("[EMO-MEM-PUBLIC-RUN-018] completes the same actor-free candidate path when participant 02 requests support", async () => {
    const harness = await createHarness(true, "daniel");
    const completed = await completeSemanticStage(harness);
    const realizer = {
      realize: vi.fn(async (request) =>
        validLivingMemoryPublicRealizerFixture(request),
      ),
    };
    const stage = createRealizerStage(harness, realizer);

    await expect(
      stage.orchestration.orchestrate(completed.reserved.runId),
    ).resolves.toEqual({
      kind: "candidate_complete_unpublished",
      runId: completed.reserved.runId,
    });
    expect(realizer.realize).toHaveBeenCalledTimes(1);

    const [target] = await connection.database
      .select()
      .from(livingMemoryPublicResponseSources)
      .where(
        and(
          eq(livingMemoryPublicResponseSources.runId, completed.reserved.runId),
          eq(livingMemoryPublicResponseSources.currentReplyTarget, true),
        ),
      );
    const [candidate] = await connection.database
      .select()
      .from(livingMemoryPublicResponseCandidates)
      .where(
        eq(
          livingMemoryPublicResponseCandidates.runId,
          completed.reserved.runId,
        ),
      );
    expect(target).toMatchObject({
      roomMessageId: harness.mentionId,
      speakerSlot: await expectedParticipantSlot(harness, harness.daniel.id),
      currentReplyTarget: true,
    });
    expect(candidate).toMatchObject({
      outputType: "shared_public_response_candidate",
      replyTargetSourceOrdinal: target?.ordinal,
    });
  });

  it("[EMO-MEM-PUBLIC-RUN-016][019] one accepted candidate wins over a concurrent late realizer error", async () => {
    const harness = await createHarness();
    const completed = await completeSemanticStage(harness);
    let releaseRealizer!: () => void;
    let markRealizerEntered!: () => void;
    let capturedRequest:
      Parameters<typeof validLivingMemoryPublicRealizerFixture>[0] | undefined;
    const entered = new Promise<void>((resolve) => {
      markRealizerEntered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      releaseRealizer = resolve;
    });
    const realizer = {
      realize: vi.fn(async (request) => {
        capturedRequest = request;
        markRealizerEntered();
        await gate;
        throw new Error("synthetic late realizer failure");
      }),
    };
    const stage = createRealizerStage(harness, realizer);
    const inFlight = stage.orchestration.orchestrate(completed.reserved.runId);
    await entered;
    if (!capturedRequest) throw new Error("Expected realizer request.");
    const [attempt] = await connection.database
      .select()
      .from(livingMemoryPublicResponseStageAttempts)
      .where(
        and(
          eq(
            livingMemoryPublicResponseStageAttempts.runId,
            completed.reserved.runId,
          ),
          eq(
            livingMemoryPublicResponseStageAttempts.stageRole,
            "public_realization",
          ),
        ),
      );
    if (!attempt) throw new Error("Expected realizer attempt.");
    await expect(
      stage.attempts.complete(
        attempt.id,
        validLivingMemoryPublicRealizerFixture(capturedRequest),
      ),
    ).resolves.toMatchObject({ kind: "completed", attemptId: attempt.id });
    releaseRealizer();
    await expect(inFlight).resolves.toEqual({
      kind: "candidate_complete_unpublished",
      runId: completed.reserved.runId,
    });
    expect(realizer.realize).toHaveBeenCalledTimes(1);
  });

  it("[EMO-MEM-PUBLIC-RUN-015][020] denies pre-dispatch drift and rejects a returned realization after dispatch drift", async () => {
    const beforeHarness = await createHarness();
    const before = await completeSemanticStage(beforeHarness);
    const neverCalled = { realize: vi.fn(async () => ({})) };
    const beforeStage = createRealizerStage(beforeHarness, neverCalled);
    const reservation = await beforeStage.attempts.reserve(
      before.reserved.runId,
    );
    if (reservation.kind !== "attempt") {
      throw new Error("Expected realizer reservation.");
    }
    beforeHarness.setDecisionIdentity("c".repeat(64));
    await expect(
      beforeStage.attempts.authorize(reservation.attempt.id),
    ).resolves.toEqual({
      kind: "terminal",
      attemptId: reservation.attempt.id,
      runState: "invalidated",
    });
    expect(neverCalled.realize).not.toHaveBeenCalled();

    const afterHarness = await createHarness();
    const after = await completeSemanticStage(afterHarness);
    const afterStage = createRealizerStage(afterHarness, neverCalled);
    const afterReservation = await afterStage.attempts.reserve(
      after.reserved.runId,
    );
    if (afterReservation.kind !== "attempt") {
      throw new Error("Expected realizer reservation.");
    }
    await afterStage.attempts.authorize(afterReservation.attempt.id);
    const dispatched = await afterStage.attempts.markDispatched(
      afterReservation.attempt.id,
    );
    if (dispatched.kind !== "dispatch") {
      throw new Error("Expected realizer dispatch.");
    }
    afterHarness.setDecisionIdentity("d".repeat(64));
    await expect(
      afterStage.attempts.complete(
        afterReservation.attempt.id,
        validLivingMemoryPublicRealizerFixture(dispatched.request),
      ),
    ).resolves.toEqual({
      kind: "terminal",
      attemptId: afterReservation.attempt.id,
      runState: "invalidated",
    });
    expect(
      await connection.database
        .select()
        .from(livingMemoryPublicResponseCandidates)
        .where(
          eq(livingMemoryPublicResponseCandidates.runId, after.reserved.runId),
        ),
    ).toHaveLength(0);
  });

  it("[EMO-MEM-PUBLIC-RUN-017] invalid output and executor failure terminate without partial candidate truth", async () => {
    for (const mode of ["invalid", "throw"] as const) {
      const harness = await createHarness();
      const completed = await completeSemanticStage(harness);
      const realizer = {
        realize: vi.fn(async () => {
          if (mode === "throw") throw new Error("synthetic realizer failure");
          return {};
        }),
      };
      const stage = createRealizerStage(harness, realizer);
      await expect(
        stage.orchestration.orchestrate(completed.reserved.runId),
      ).resolves.toEqual({
        kind: "terminal",
        runId: completed.reserved.runId,
        state: "terminal_failed",
      });
      expect(
        await connection.database
          .select()
          .from(livingMemoryPublicResponseRealizations)
          .where(
            eq(
              livingMemoryPublicResponseRealizations.runId,
              completed.reserved.runId,
            ),
          ),
      ).toHaveLength(0);
      expect(
        await connection.database
          .select()
          .from(livingMemoryPublicResponseCandidates)
          .where(
            eq(
              livingMemoryPublicResponseCandidates.runId,
              completed.reserved.runId,
            ),
          ),
      ).toHaveLength(0);
    }
  });

  it("[EMO-MEM-PUBLIC-RUN-016] an expired dispatched realizer is delivery-unknown and never redispatched", async () => {
    const harness = await createHarness();
    const completed = await completeSemanticStage(harness);
    const realizer = { realize: vi.fn(async () => ({})) };
    const stage = createRealizerStage(harness, realizer, 500);
    const reservation = await stage.attempts.reserve(completed.reserved.runId);
    if (reservation.kind !== "attempt") {
      throw new Error("Expected realizer reservation.");
    }
    await stage.attempts.authorize(reservation.attempt.id);
    await stage.attempts.markDispatched(reservation.attempt.id);
    harness.advanceTime(501);
    await expect(
      stage.attempts.recoverExpired(reservation.attempt.id),
    ).resolves.toEqual({
      kind: "terminal",
      attemptId: reservation.attempt.id,
      runState: "delivery_unknown",
    });
    await expect(
      stage.orchestration.orchestrate(completed.reserved.runId),
    ).resolves.toEqual({
      kind: "terminal",
      runId: completed.reserved.runId,
      state: "delivery_unknown",
    });
    expect(realizer.realize).not.toHaveBeenCalled();
  });

  it("[EMO-MEM-PUBLIC-RUN-022][023][026][028] publishes one durable candidate atomically and replays exact public readback", async () => {
    const harness = await createHarness();
    const completed = await completeCandidate(harness);
    const [caseBefore] = await connection.database
      .select({ version: repairCases.version })
      .from(repairCases)
      .where(eq(repairCases.id, harness.caseId));
    const canonicalBefore =
      await readCanonicalLivingMemoryPublicResponseCandidateUsing(
        connection.database,
        {
          fixtureNamespace: harness.fixtureNamespace,
          runId: completed.reserved.runId,
        },
      );

    const created = await createPublicationService(harness).publish(
      completed.reserved.runId,
    );
    const replayed = await createPublicationService(harness).publish(
      completed.reserved.runId,
    );
    expect(completed.realizer.realize).toHaveBeenCalledTimes(1);
    expect(created).toMatchObject({
      runId: completed.reserved.runId,
      interventionId: harness.intervention.id,
      roomVersion: caseBefore!.version + 1,
      idempotencyStatus: "created",
      output: projectLivingMemoryCandidateToSharedConversationOutput(
        canonicalBefore.candidate,
      ),
    });
    expect(replayed).toEqual({
      ...created,
      idempotencyStatus: "replayed",
    });

    const [message] = await connection.database
      .select()
      .from(roomMessages)
      .where(eq(roomMessages.id, created.displayMessageId));
    const [parent] = await connection.database
      .select()
      .from(aiInterventions)
      .where(eq(aiInterventions.id, harness.intervention.id));
    const [run] = await connection.database
      .select()
      .from(livingMemoryPublicResponseRuns)
      .where(eq(livingMemoryPublicResponseRuns.id, completed.reserved.runId));
    const [caseAfter] = await connection.database
      .select({ version: repairCases.version })
      .from(repairCases)
      .where(eq(repairCases.id, harness.caseId));
    const events = await connection.database
      .select()
      .from(roomDomainEvents)
      .where(
        and(
          eq(roomDomainEvents.fixtureNamespace, harness.fixtureNamespace),
          eq(roomDomainEvents.messageId, created.displayMessageId),
        ),
      );
    const dependencies = await connection.database
      .select()
      .from(roomMessageExactContextDependencies)
      .where(
        and(
          eq(
            roomMessageExactContextDependencies.fixtureNamespace,
            harness.fixtureNamespace,
          ),
          eq(
            roomMessageExactContextDependencies.dependentMessageId,
            created.displayMessageId,
          ),
        ),
      )
      .orderBy(
        asc(roomMessageExactContextDependencies.dependencyMessageSequence),
      );
    const expectedVisibleSources = [
      canonicalBefore.replyTarget,
      ...canonicalBefore.sources,
    ].filter(
      (source, index, sources) =>
        source.lane === "visible_transcript" &&
        source.roomMessageId !== null &&
        sources.findIndex(
          (candidate) => candidate.roomMessageId === source.roomMessageId,
        ) === index,
    );

    expect(message).toMatchObject({
      roomId: harness.roomId,
      authorType: "shared_facilitator",
      authorUserId: null,
      messageType: "facilitator_intervention",
      displayContent: canonicalBefore.candidate.userVisibleText,
      roomVersion: caseBefore!.version + 1,
      version: 1,
      invalidatedAt: null,
    });
    expect(message?.messageSequence).not.toBeNull();
    expect(parent).toMatchObject({
      executionKind: "living_memory_two_stage",
      status: "displayed",
      displayMessageId: created.displayMessageId,
      output: created.output,
      returnedModel: null,
      latencyMs: null,
    });
    expect(run).toMatchObject({
      state: "published",
      publishedAt: harness.currentTime(),
      invalidatedAt: null,
    });
    expect(caseAfter?.version).toBe(caseBefore!.version + 1);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      eventType: "room_message.saved",
      roomVersion: caseBefore!.version + 1,
    });
    expect(dependencies).toHaveLength(expectedVisibleSources.length);
    expect(
      dependencies.map((dependency) => dependency.dependencyMessageId),
    ).toEqual(
      expectedVisibleSources
        .slice()
        .sort((left, right) => left.sourceOrder - right.sourceOrder)
        .map((source) => source.roomMessageId),
    );
    expect(
      dependencies.find(
        (dependency) => dependency.dependencyMessageId === harness.mentionId,
      )?.dependencyKind,
    ).toBe("reply");

    const readback = await readDisplayedInterventionUsing(
      connection.database,
      harness.fixtureNamespace,
      harness.caseId,
      created.displayMessageId,
      message!.displayContent,
      null,
    );
    expect(readback).toMatchObject({
      id: harness.intervention.id,
      timing: "direct_request",
      outputType: canonicalBefore.candidate.responseKind,
      requestedByDisplayName: "Maya",
    });
    expect(
      readback.sources
        .filter((source) => source.usedInResponse)
        .map((source) => source.sourceId),
    ).toEqual(
      canonicalBefore.candidate.sourceBindings.map((source) => source.sourceId),
    );
    const publicReadback = JSON.stringify(readback);
    for (const hiddenIdentity of [
      canonicalBefore.run.supportPolicyDecisionIdentity,
      canonicalBefore.run.supportPolicyHash,
      canonicalBefore.run.semanticPreparationDigest,
      canonicalBefore.run.publicRealizerPreparationDigest,
    ]) {
      expect(publicReadback).not.toContain(hiddenIdentity!);
    }
    const receipts = await connection.database
      .select()
      .from(sharedAiSourceTimeReceipts)
      .where(
        eq(sharedAiSourceTimeReceipts.operationId, harness.intervention.id),
      );
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({
      phase: "selection",
      outcome: "allowed",
      reasonCode: "eligible_exact_sources",
      providerHandoffAllowed: false,
    });
    const receiptRecord = JSON.stringify(receipts);
    expect(receiptRecord).not.toContain(
      canonicalBefore.candidate.userVisibleText,
    );
    expect(receiptRecord).not.toContain(
      canonicalBefore.run.supportPolicyDecisionIdentity,
    );
  });

  it("[EMO-MEM-PUBLIC-RUN-024] rolls back every publication surface and then permits publication-only retry", async () => {
    const harness = await createHarness();
    const completed = await completeCandidate(harness);
    const [caseBefore] = await connection.database
      .select({ version: repairCases.version })
      .from(repairCases)
      .where(eq(repairCases.id, harness.caseId));
    const [existingEvent] = await connection.database
      .select({ id: roomDomainEvents.id })
      .from(roomDomainEvents)
      .where(eq(roomDomainEvents.fixtureNamespace, harness.fixtureNamespace))
      .limit(1);
    if (!existingEvent) throw new Error("Expected an existing Room event.");
    const rolledBackMessageId = randomUUID();
    let idCall = 0;
    const failing = createPublicationService(harness, () => {
      idCall += 1;
      return idCall === 1 ? rolledBackMessageId : existingEvent.id;
    });

    await expect(
      failing.publish(completed.reserved.runId),
    ).rejects.toBeDefined();
    expect(
      await connection.database
        .select()
        .from(roomMessages)
        .where(eq(roomMessages.id, rolledBackMessageId)),
    ).toEqual([]);
    expect(
      await connection.database
        .select()
        .from(roomMessageExactContextDependencies)
        .where(
          eq(
            roomMessageExactContextDependencies.dependentMessageId,
            rolledBackMessageId,
          ),
        ),
    ).toEqual([]);
    const [parentAfterRollback] = await connection.database
      .select()
      .from(aiInterventions)
      .where(eq(aiInterventions.id, harness.intervention.id));
    const [runAfterRollback] = await connection.database
      .select()
      .from(livingMemoryPublicResponseRuns)
      .where(eq(livingMemoryPublicResponseRuns.id, completed.reserved.runId));
    const [caseAfterRollback] = await connection.database
      .select({ version: repairCases.version })
      .from(repairCases)
      .where(eq(repairCases.id, harness.caseId));
    expect(parentAfterRollback).toMatchObject({
      status: "pending",
      displayMessageId: null,
    });
    expect(runAfterRollback).toMatchObject({
      state: "candidate_complete_unpublished",
      publishedAt: null,
    });
    expect(caseAfterRollback).toEqual(caseBefore);

    await expect(
      createPublicationService(harness).publish(completed.reserved.runId),
    ).resolves.toMatchObject({ idempotencyStatus: "created" });
    expect(completed.realizer.realize).toHaveBeenCalledTimes(1);
  });

  it("[EMO-MEM-PUBLIC-RUN-025] converges concurrent publication and lost-response replay on one message and event", async () => {
    const harness = await createHarness();
    const completed = await completeCandidate(harness);
    const service = createPublicationService(harness);
    const results = await Promise.all([
      service.publish(completed.reserved.runId),
      service.publish(completed.reserved.runId),
    ]);
    expect(new Set(results.map((result) => result.displayMessageId)).size).toBe(
      1,
    );
    expect(results.map((result) => result.idempotencyStatus).sort()).toEqual([
      "created",
      "replayed",
    ]);
    const displayMessageId = results[0]!.displayMessageId;
    expect(
      await connection.database
        .select()
        .from(roomMessages)
        .where(eq(roomMessages.id, displayMessageId)),
    ).toHaveLength(1);
    expect(
      await connection.database
        .select()
        .from(roomDomainEvents)
        .where(
          and(
            eq(roomDomainEvents.fixtureNamespace, harness.fixtureNamespace),
            eq(roomDomainEvents.messageId, displayMessageId),
          ),
        ),
    ).toHaveLength(1);
    await expect(
      createPublicationService(harness).publish(completed.reserved.runId),
    ).resolves.toEqual({ ...results[0], idempotencyStatus: "replayed" });
    expect(completed.realizer.realize).toHaveBeenCalledTimes(1);
  });

  it.each(["maya", "daniel"] as const)(
    "[EMO-MEM-PUBLIC-RUN-026][027] preserves %s actor symmetry, admits current composed history, and recursively denies it after exact source withdrawal",
    async (mentionAuthor) => {
      const harness = await createHarness(true, mentionAuthor);
      const completed = await completeCandidate(harness);
      const published = await createPublicationService(harness).publish(
        completed.reserved.runId,
      );
      const [message] = await connection.database
        .select({
          text: roomMessages.displayContent,
          sequence: roomMessages.messageSequence,
        })
        .from(roomMessages)
        .where(eq(roomMessages.id, published.displayMessageId));
      if (!message?.sequence)
        throw new Error("Expected published Room message.");

      const readback = await readDisplayedInterventionUsing(
        connection.database,
        harness.fixtureNamespace,
        harness.caseId,
        published.displayMessageId,
        message.text,
        null,
      );
      const author = harness[mentionAuthor];
      expect(readback.requestedByDisplayName).toBe(
        mentionAuthor === "maya" ? "Maya" : "Daniel",
      );
      expect(
        readback.sources.find(
          (source) => source.sourceId === `message:${harness.mentionId}:v1`,
        ),
      ).toMatchObject({
        sourceUserId: author.id,
        sourceDisplayName: mentionAuthor === "maya" ? "Maya" : "Daniel",
      });

      const eligibleBeforeWithdrawal =
        await selectEligibleConversationMessagesUsing(connection.database, {
          fixtureNamespace: harness.fixtureNamespace,
          caseId: harness.caseId,
          roomId: harness.roomId,
          purpose: "shared_conversation",
          participantUserIds: [harness.maya.id, harness.daniel.id],
          throughMessageSequence: message.sequence,
          mandatoryMessageId: harness.mentionId,
          now: harness.currentTime(),
        });
      expect(
        eligibleBeforeWithdrawal.messages.map(
          (candidate) => candidate.messageId,
        ),
      ).toEqual(
        expect.arrayContaining([harness.mentionId, published.displayMessageId]),
      );

      const [target] = await connection.database
        .select({
          version: roomMessages.version,
          futureUseVersion: roomMessages.sourceAuthorFutureUseVersion,
        })
        .from(roomMessages)
        .where(eq(roomMessages.id, harness.mentionId));
      if (!target?.futureUseVersion) {
        throw new Error("Expected current future-use authority.");
      }
      const futureUse = createRoomMessageFutureAiUseService({
        database: connection.database,
        fixtureNamespace: harness.fixtureNamespace,
        now: harness.currentTime,
      });
      await futureUse.withdrawFutureUse(
        author.id,
        harness.caseId,
        harness.mentionId,
        {
          expectedMessageVersion: target.version,
          expectedFutureUseVersion: target.futureUseVersion,
          expectedFutureUseState: "eligible",
          expectedCompatibilityRevision: 1,
          idempotencyKey: `mem_e2b2c2_withdraw_${harnessIndex}`,
        },
      );
      const laterMessageId = randomUUID();
      const roomAfterWithdrawal = await harness.room.getRoom(
        harness.maya.id,
        harness.caseId,
      );
      await harness.room.sendMessage(harness.maya.id, harness.caseId, {
        text: "This current Human message remains an eligible selection anchor.",
        clientMessageId: laterMessageId,
        expectedRoomVersion: roomAfterWithdrawal.roomVersion,
        facilitatorRequested: false,
        idempotencyKey: `mem_e2b2c2_later_${harnessIndex}`,
      });
      const [later] = await connection.database
        .select({ sequence: roomMessages.messageSequence })
        .from(roomMessages)
        .where(eq(roomMessages.id, laterMessageId));
      if (!later?.sequence) throw new Error("Expected later Human message.");
      const eligibleAfterWithdrawal =
        await selectEligibleConversationMessagesUsing(connection.database, {
          fixtureNamespace: harness.fixtureNamespace,
          caseId: harness.caseId,
          roomId: harness.roomId,
          purpose: "shared_conversation",
          participantUserIds: [harness.maya.id, harness.daniel.id],
          throughMessageSequence: later.sequence,
          mandatoryMessageId: laterMessageId,
          now: harness.currentTime(),
        });
      expect(
        eligibleAfterWithdrawal.messages.map(
          (candidate) => candidate.messageId,
        ),
      ).toContain(laterMessageId);
      const eligibleIdsAfterWithdrawal = eligibleAfterWithdrawal.messages.map(
        (candidate) => candidate.messageId,
      );
      expect(eligibleIdsAfterWithdrawal).not.toContain(harness.mentionId);
      expect(eligibleIdsAfterWithdrawal).not.toContain(
        published.displayMessageId,
      );
      const [publishedAfterWithdrawal] = await connection.database
        .select({
          state: livingMemoryPublicResponseRuns.state,
          invalidatedAt: livingMemoryPublicResponseRuns.invalidatedAt,
        })
        .from(livingMemoryPublicResponseRuns)
        .where(eq(livingMemoryPublicResponseRuns.id, completed.reserved.runId));
      const [messageAfterWithdrawal] = await connection.database
        .select({ invalidatedAt: roomMessages.invalidatedAt })
        .from(roomMessages)
        .where(eq(roomMessages.id, published.displayMessageId));
      expect(publishedAfterWithdrawal).toEqual({
        state: "published",
        invalidatedAt: null,
      });
      expect(messageAfterWithdrawal?.invalidatedAt).toBeNull();
    },
  );

  it("[EMO-MEM-PUBLIC-RUN-027][029] admits an exact current two-stage dependency and recursively closes displayed AI descendants", async () => {
    const harness = await createHarness();
    const firstCompleted = await completeCandidate(harness);
    const firstPublished = await createPublicationService(harness).publish(
      firstCompleted.reserved.runId,
    );
    const followup = await createFollowupHarness(harness);
    const secondCompleted = await completeCandidateFromHistoricalAi(followup);
    const secondPublished = await createPublicationService(followup).publish(
      secondCompleted.reserved.runId,
    );
    const dependencyEdges = await connection.database
      .select({
        dependencyMessageId:
          roomMessageExactContextDependencies.dependencyMessageId,
      })
      .from(roomMessageExactContextDependencies)
      .where(
        and(
          eq(
            roomMessageExactContextDependencies.fixtureNamespace,
            harness.fixtureNamespace,
          ),
          eq(
            roomMessageExactContextDependencies.dependentMessageId,
            secondPublished.displayMessageId,
          ),
        ),
      );
    expect(dependencyEdges.map((edge) => edge.dependencyMessageId)).toContain(
      firstPublished.displayMessageId,
    );
    const messageCountBeforeInvalidation = (
      await connection.database
        .select({ id: roomMessages.id })
        .from(roomMessages)
        .where(eq(roomMessages.fixtureNamespace, harness.fixtureNamespace))
    ).length;

    const operationId = randomUUID();
    await connection.database.insert(operationReceipts).values({
      id: operationId,
      actorUserId: harness.maya.id,
      commandType: "living_memory.public_response.invalidate_test_fixture",
      idempotencyKey: `mem_e2b2c2_invalidate_${harnessIndex}`,
      requestFingerprint: "e".repeat(64),
      targetId: firstCompleted.reserved.runId,
      resultingVersion: 1,
      committedAt: harness.currentTime(),
      fixtureNamespace: harness.fixtureNamespace,
    });
    const invalidation = await connection.database.transaction((transaction) =>
      invalidateLivingMemoryPublicResponseClosureUsing(transaction, {
        fixtureNamespace: harness.fixtureNamespace,
        rootMessageIds: [firstPublished.displayMessageId],
        operationId,
        changedAt: harness.currentTime(),
      }),
    );
    expect(invalidation.invalidatedRunIds).toEqual(
      expect.arrayContaining([
        firstCompleted.reserved.runId,
        secondCompleted.reserved.runId,
      ]),
    );
    expect(invalidation.invalidatedMessageIds).toEqual(
      expect.arrayContaining([
        firstPublished.displayMessageId,
        secondPublished.displayMessageId,
      ]),
    );
    const closedRuns = await connection.database
      .select({
        id: livingMemoryPublicResponseRuns.id,
        state: livingMemoryPublicResponseRuns.state,
        terminalReason: livingMemoryPublicResponseRuns.terminalReason,
      })
      .from(livingMemoryPublicResponseRuns)
      .where(
        or(
          eq(livingMemoryPublicResponseRuns.id, firstCompleted.reserved.runId),
          eq(livingMemoryPublicResponseRuns.id, secondCompleted.reserved.runId),
        ),
      );
    expect(closedRuns).toHaveLength(2);
    expect(closedRuns).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          state: "invalidated",
          terminalReason: "dependency_or_authority_stale",
        }),
        expect.objectContaining({
          state: "invalidated",
          terminalReason: "dependency_or_authority_stale",
        }),
      ]),
    );
    expect(
      (
        await connection.database
          .select({ id: roomMessages.id })
          .from(roomMessages)
          .where(eq(roomMessages.fixtureNamespace, harness.fixtureNamespace))
      ).length,
    ).toBe(messageCountBeforeInvalidation);
  });

  it("[EMO-MEM-PUBLIC-RUN-027] atomically aligns a published run with Relationship pause and never resurrects it", async () => {
    const harness = await createHarness();
    const completed = await completeCandidate(harness);
    const publication = createPublicationService(harness);
    const published = await publication.publish(completed.reserved.runId);
    const [relationship] = await connection.database
      .select({ version: relationships.version })
      .from(relationships)
      .where(
        and(
          eq(relationships.id, harness.relationshipId),
          eq(relationships.fixtureNamespace, harness.fixtureNamespace),
        ),
      );
    if (!relationship) throw new Error("Expected current Relationship.");
    let failInvalidation = true;
    const alignLivingMemoryRuns = vi.fn(
      async (
        transaction: Parameters<
          typeof invalidateLivingMemoryPublicResponseRunsForRelationshipUsing
        >[0],
        input: Parameters<
          typeof invalidateLivingMemoryPublicResponseRunsForRelationshipUsing
        >[1],
      ) => {
        if (failInvalidation)
          throw new Error("c2_relationship_alignment_failure");
        return invalidateLivingMemoryPublicResponseRunsForRelationshipUsing(
          transaction,
          input,
        );
      },
    );
    const lifecycle = createRelationshipLifecycleService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: harness.currentTime,
      invalidatePublishedLivingMemoryRuns: alignLivingMemoryRuns,
    });
    const pauseInput = {
      expectedVersion: relationship.version,
      idempotencyKey: `mem_e2b2c2_pause_${harnessIndex}`,
    } as const;
    await expect(
      lifecycle.pause(harness.maya.id, harness.relationshipId, pauseInput),
    ).rejects.toThrow("c2_relationship_alignment_failure");
    const [afterRollback] = await connection.database
      .select({
        relationshipStatus: relationships.status,
        runState: livingMemoryPublicResponseRuns.state,
        interventionStatus: aiInterventions.status,
        messageInvalidatedAt: roomMessages.invalidatedAt,
      })
      .from(relationships)
      .innerJoin(
        livingMemoryPublicResponseRuns,
        eq(livingMemoryPublicResponseRuns.relationshipId, relationships.id),
      )
      .innerJoin(
        aiInterventions,
        eq(aiInterventions.id, livingMemoryPublicResponseRuns.interventionId),
      )
      .innerJoin(
        roomMessages,
        eq(roomMessages.id, aiInterventions.displayMessageId),
      )
      .where(eq(livingMemoryPublicResponseRuns.id, completed.reserved.runId));
    expect(afterRollback).toEqual({
      relationshipStatus: "linked",
      runState: "published",
      interventionStatus: "displayed",
      messageInvalidatedAt: null,
    });
    failInvalidation = false;
    const paused = await lifecycle.pause(
      harness.maya.id,
      harness.relationshipId,
      pauseInput,
    );
    expect(alignLivingMemoryRuns).toHaveBeenCalledTimes(2);
    const invalidatedAt = new Date(paused.receipt.committedAt);
    const [run] = await connection.database
      .select({
        state: livingMemoryPublicResponseRuns.state,
        terminalReason: livingMemoryPublicResponseRuns.terminalReason,
        invalidatedAt: livingMemoryPublicResponseRuns.invalidatedAt,
      })
      .from(livingMemoryPublicResponseRuns)
      .where(eq(livingMemoryPublicResponseRuns.id, completed.reserved.runId));
    const [intervention] = await connection.database
      .select({
        status: aiInterventions.status,
        invalidatedAt: aiInterventions.invalidatedAt,
        invalidatedByOperationId: aiInterventions.invalidatedByOperationId,
      })
      .from(aiInterventions)
      .where(eq(aiInterventions.id, harness.intervention.id));
    const [message] = await connection.database
      .select({
        invalidatedAt: roomMessages.invalidatedAt,
        invalidatedByOperationId: roomMessages.invalidatedByOperationId,
      })
      .from(roomMessages)
      .where(eq(roomMessages.id, published.displayMessageId));
    expect(run).toEqual({
      state: "invalidated",
      terminalReason: "dependency_or_authority_stale",
      invalidatedAt,
    });
    expect(intervention).toEqual({
      status: "invalidated",
      invalidatedAt,
      invalidatedByOperationId: paused.receipt.operationId,
    });
    expect(message).toEqual({
      invalidatedAt,
      invalidatedByOperationId: paused.receipt.operationId,
    });
    await expect(
      publication.publish(completed.reserved.runId),
    ).rejects.toMatchObject({ code: "invalid_transition" });
  });

  it("[EMO-MEM-PUBLIC-RUN-029] rejects dependency edges from an unowned facilitator message", async () => {
    const harness = await createHarness();
    const [target] = await connection.database
      .select({
        version: roomMessages.version,
        sequence: roomMessages.messageSequence,
      })
      .from(roomMessages)
      .where(eq(roomMessages.id, harness.mentionId));
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    if (!target?.sequence) throw new Error("Expected direct Mention target.");
    const targetSequence = target.sequence;
    const unownedFacilitatorId = randomUUID();

    await expect(
      connection.database.transaction(async (transaction) => {
        const [message] = await transaction
          .insert(roomMessages)
          .values({
            id: unownedFacilitatorId,
            caseId: harness.caseId,
            authorType: "shared_facilitator",
            authorUserId: null,
            messageType: "facilitator_intervention",
            displayContent: "Unowned synthetic facilitator message.",
            clientMessageId: null,
            roomVersion: room.roomVersion + 1,
            status: "saved",
            version: 1,
            createdAt: harness.currentTime(),
            ...deriveRoomMessageSourceTime(room.charter),
            producingModelCompatibilityDigest: "f".repeat(64),
            sourceTimeMigratedAt: harness.currentTime(),
            fixtureNamespace: harness.fixtureNamespace,
          })
          .returning({ sequence: roomMessages.messageSequence });
        if (!message?.sequence) {
          throw new Error("Expected synthetic facilitator sequence.");
        }
        await transaction.insert(roomMessageExactContextDependencies).values({
          fixtureNamespace: harness.fixtureNamespace,
          caseId: harness.caseId,
          roomId: harness.roomId,
          dependentMessageId: unownedFacilitatorId,
          dependentMessageVersion: 1,
          dependentMessageSequence: message.sequence,
          dependencyMessageId: harness.mentionId,
          dependencyMessageVersion: target.version,
          dependencyMessageSequence: targetSequence,
          dependencyKind: "referent",
          createdAt: harness.currentTime(),
        });
      }),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringContaining("mem001e2b2c_write_fence"),
      },
    });
    expect(
      await connection.database
        .select()
        .from(roomMessages)
        .where(eq(roomMessages.id, unownedFacilitatorId)),
    ).toEqual([]);
  });

  async function createSidecarSource(
    harness: Awaited<ReturnType<typeof createHarness>>,
    memory: ReturnType<typeof createLivingMemoryService>,
    ownerUserId: string,
    label: string,
    sidecarEligible = true,
  ) {
    const text = `Fictional owner-private sidecar source ${label}.`;
    const privateConversation = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      privateLifecycleEnabled: true,
      cursorSecret:
        "mem001e3a-private-source-cursor-secret-with-sufficient-entropy",
    });
    const thread =
      await privateConversation.getOrCreateDailyThread(ownerUserId);
    const appended = await privateConversation.appendHumanMessage(
      ownerUserId,
      thread.id,
      {
        text,
        clientMessageId: `mem-e3a-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    const dependency: LivingMemoryDependency = {
      sourceKind: "private_message",
      sourceId: appended.messageId,
      sourceVersion: 1,
      sourceContentHash: createHash("sha256")
        .update(text, "utf8")
        .digest("hex"),
      sourceOwnerUserId: ownerUserId,
      relationshipId: null,
      role: "primary_source",
    };
    const atom: LivingMemoryAtom = {
      statement: text,
      supportImplication:
        "Pause and help the owner reflect without inferring partner intent.",
      memoryClass: "support_preference",
      sensitivity: "moderate",
      assertionAuthority: "owner_self_statement",
      timeHorizon: "semantic",
      confidencePermille: 900,
      sourceDiversity: 1,
      purposes: sidecarEligible
        ? ["owner_private_shared_sidecar"]
        : ["private_support"],
      consumers: sidecarEligible
        ? ["owner_private_sidecar"]
        : ["private_support_compiler"],
      providerExposure: "eligible",
      reviewAt: null,
      expiresAt: null,
    };
    return memory.items.create(ownerUserId, {
      target: {
        scope: "owner_private",
        ownerUserId,
        subjectUserId: ownerUserId,
        relationshipId: null,
      },
      state: "active",
      versionOrigin: { kind: "owner_direct", privateModelRunId: null },
      atom,
      dependencies: [dependency],
      idempotencyKey: `mem_e3a_source_${harnessIndex}_${randomUUID()}`,
    });
  }

  async function createSidecarHarness() {
    const harness = await createHarness();
    const completed = await completeCandidate(harness);
    const publication = createPublicationService(harness);
    const published = await publication.publish(completed.reserved.runId);
    const base = {
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      enabled: true,
      now: harness.currentTime,
    };
    const memory = createLivingMemoryService(base);
    const personalization =
      createLivingMemorySharedPersonalizationAuthorityService(base);
    for (const [index, ownerUserId] of [
      harness.maya.id,
      harness.daniel.id,
    ].entries()) {
      await memory.authority.decide(ownerUserId, {
        decision: "grant",
        contractVersion: "living_memory_service_consent.v1",
        idempotencyKey: `mem_e3a_memory_${harnessIndex}_${index}`,
      });
      await personalization.decide(ownerUserId, harness.relationshipId, {
        decision: "grant",
        contractVersion: "shared_personalization.v1",
        idempotencyKey: `mem_e3a_personalization_${harnessIndex}_${index}`,
      });
    }
    const source = await createSidecarSource(
      harness,
      memory,
      harness.maya.id,
      "primary",
    );
    const sidecars = createLivingMemoryOwnerPrivateSidecarService({
      ...base,
      authority: personalization,
    });
    return {
      ...harness,
      memory,
      personalization,
      publication,
      published,
      publicRunId: completed.reserved.runId,
      sidecars,
      source,
    };
  }

  async function createCompleteFakeHarness(
    advisor: Readonly<{
      advise: (
        request: Parameters<
          typeof validLivingMemoryOwnerPrivateSidecarFixture
        >[0],
      ) => Promise<unknown>;
    }>,
  ) {
    const harness = await createHarness();
    const reserved = await harness.service.reserve(harness.reserveInput);
    const base = {
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      enabled: true,
      now: harness.currentTime,
    };
    const memory = createLivingMemoryService(base);
    const personalization =
      createLivingMemorySharedPersonalizationAuthorityService(base);
    for (const [index, ownerUserId] of [
      harness.maya.id,
      harness.daniel.id,
    ].entries()) {
      await memory.authority.decide(ownerUserId, {
        decision: "grant",
        contractVersion: "living_memory_service_consent.v1",
        idempotencyKey: `mem_e3b_memory_${harnessIndex}_${index}`,
      });
      await personalization.decide(ownerUserId, harness.relationshipId, {
        decision: "grant",
        contractVersion: "shared_personalization.v1",
        idempotencyKey: `mem_e3b_personalization_${harnessIndex}_${index}`,
      });
    }
    const mayaSource = await createSidecarSource(
      harness,
      memory,
      harness.maya.id,
      "complete-maya",
    );
    const danielSource = await createSidecarSource(
      harness,
      memory,
      harness.daniel.id,
      "complete-daniel",
    );
    const sidecars = createLivingMemoryOwnerPrivateSidecarService({
      ...base,
      authority: personalization,
    });
    const sidecarOrchestration =
      createLivingMemoryOwnerPrivateSidecarOrchestrationService({
        ...base,
        sidecars,
        advisor,
        resolutionTimeoutMs: 1_000,
      });
    const semantic = createSemanticStage(harness, {
      plan: vi.fn(async (request) =>
        validLivingMemorySharedSemanticPlanFixture(request),
      ),
    });
    const realizer = createRealizerStage(harness, {
      realize: vi.fn(async (request) =>
        validLivingMemoryPublicRealizerFixture(request),
      ),
    });
    const publication = createPublicationService(harness);
    const complete = createLivingMemoryCompleteFakeOrchestrationService({
      enabled: true,
      semantic: semantic.orchestration,
      realizer: realizer.orchestration,
      publication,
      sidecars: sidecarOrchestration,
      participants: createLivingMemoryCompleteFakeParticipantResolver({
        database: connection.database,
        fixtureNamespace: harness.fixtureNamespace,
      }),
    });
    return {
      ...harness,
      reserved,
      memory,
      personalization,
      mayaSource,
      danielSource,
      sidecars,
      sidecarOrchestration,
      complete,
    };
  }

  it("[EMO-MEM-SIDECAR-001][002] prepares a strict owner-only request from exact eligible owner material and visible Shared anchors", async () => {
    const harness = await createSidecarHarness();
    await createSidecarSource(
      harness,
      harness.memory,
      harness.daniel.id,
      "partner-private",
    );
    await createSidecarSource(
      harness,
      harness.memory,
      harness.maya.id,
      "wrong-purpose",
      false,
    );
    const prepared = await harness.sidecars.prepare(
      harness.maya.id,
      harness.publicRunId,
    );
    expect(prepared.request).toMatchObject({
      taskId: "owner_private_shared_sidecar_advisor",
      purpose: "support_owner_privately_after_shared_response",
      constraints: {
        audience: "owner_only",
        outputEffect: "private_reflection_only",
      },
    });
    expect(prepared.request.personalEntries).toHaveLength(1);
    expect(prepared.request.personalEntries[0]?.sourceAlias).toBe(
      "personal_input_01",
    );
    expect(JSON.stringify(prepared.request)).not.toContain(harness.daniel.id);
    expect(JSON.stringify(prepared.request)).not.toContain(harness.maya.id);

    const roleSwapped = await harness.sidecars.prepare(
      harness.daniel.id,
      harness.publicRunId,
    );
    expect(roleSwapped.request.personalEntries).toHaveLength(1);
    expect(roleSwapped.request.personalEntries[0]?.statement).toContain(
      "partner-private",
    );
    expect(JSON.stringify(roleSwapped.request)).not.toContain(harness.maya.id);
    expect(JSON.stringify(roleSwapped.request)).not.toContain(
      harness.daniel.id,
    );
  });

  it("[EMO-MEM-SIDECAR-003][005][006] atomically persists one candidate without changing Room state and exposes it only to the owner", async () => {
    const harness = await createSidecarHarness();
    const prepared = await harness.sidecars.prepare(
      harness.maya.id,
      harness.publicRunId,
    );
    const beforeMessages = await connection.database
      .select({ id: roomMessages.id })
      .from(roomMessages)
      .where(eq(roomMessages.fixtureNamespace, harness.fixtureNamespace));
    const output = validLivingMemoryOwnerPrivateSidecarFixture(
      prepared.request,
    );
    const accepted = await harness.sidecars.accept(harness.maya.id, {
      publicRunId: harness.publicRunId,
      expectedRequestDigest: prepared.requestDigest,
      output,
    });
    expect(accepted).toMatchObject({
      idempotencyStatus: "created",
      sidecar: {
        ownerUserId: harness.maya.id,
        publicRunId: harness.publicRunId,
        output,
      },
    });
    await expect(
      harness.sidecars.read(harness.daniel.id, accepted.sidecar.id),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      harness.sidecars.readForPublicRun(harness.daniel.id, harness.publicRunId),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(
      await harness.sidecars.read(harness.maya.id, accepted.sidecar.id),
    ).toEqual(accepted.sidecar);
    const afterMessages = await connection.database
      .select({ id: roomMessages.id })
      .from(roomMessages)
      .where(eq(roomMessages.fixtureNamespace, harness.fixtureNamespace));
    expect(afterMessages).toEqual(beforeMessages);
  });

  it("[EMO-MEM-SIDECAR-004] converges concurrent identical acceptance and rejects a different output", async () => {
    const harness = await createSidecarHarness();
    const prepared = await harness.sidecars.prepare(
      harness.maya.id,
      harness.publicRunId,
    );
    const output = validLivingMemoryOwnerPrivateSidecarFixture(
      prepared.request,
    );
    const input = {
      publicRunId: harness.publicRunId,
      expectedRequestDigest: prepared.requestDigest,
      output,
    };
    const results = await Promise.all([
      harness.sidecars.accept(harness.maya.id, input),
      harness.sidecars.accept(harness.maya.id, input),
    ]);
    expect(results.map((result) => result.idempotencyStatus).sort()).toEqual([
      "created",
      "replayed",
    ]);
    const [candidates, sources] = await Promise.all([
      connection.database
        .select()
        .from(livingMemoryOwnerPrivateSidecarCandidates)
        .where(
          eq(
            livingMemoryOwnerPrivateSidecarCandidates.publicRunId,
            harness.publicRunId,
          ),
        ),
      connection.database.select().from(livingMemoryOwnerPrivateSidecarSources),
    ]);
    expect(candidates).toHaveLength(1);
    expect(
      sources.filter((source) => source.candidateId === candidates[0]?.id),
    ).toHaveLength(1);
    await expect(
      harness.sidecars.accept(harness.maya.id, {
        ...input,
        output: { ...output, acknowledgement: "A different candidate." },
      }),
    ).rejects.toMatchObject({ code: "duplicate_mismatch" });

    await harness.personalization.decide(
      harness.maya.id,
      harness.relationshipId,
      {
        decision: "withdraw",
        contractVersion: "shared_personalization.v1",
        expectedVersion: 1,
        idempotencyKey: `mem_e3a_replay_authority_withdraw_${harnessIndex}`,
      },
    );
    await harness.personalization.decide(
      harness.maya.id,
      harness.relationshipId,
      {
        decision: "regrant",
        contractVersion: "shared_personalization.v1",
        expectedVersion: 2,
        idempotencyKey: `mem_e3a_replay_authority_regrant_${harnessIndex}`,
      },
    );
    const reauthorized = await harness.sidecars.prepare(
      harness.maya.id,
      harness.publicRunId,
    );
    expect(reauthorized.requestDigest).toBe(prepared.requestDigest);
    await expect(
      harness.sidecars.accept(harness.maya.id, {
        ...input,
        expectedRequestDigest: reauthorized.requestDigest,
      }),
    ).rejects.toMatchObject({ code: "duplicate_mismatch" });
  });

  it("[EMO-MEM-SIDECAR-003] reauthorizes exact sources and bilateral authority before persistence", async () => {
    const sourceHarness = await createSidecarHarness();
    const prepared = await sourceHarness.sidecars.prepare(
      sourceHarness.maya.id,
      sourceHarness.publicRunId,
    );
    await sourceHarness.memory.items.change(
      sourceHarness.maya.id,
      sourceHarness.source.item.id,
      {
        action: "withdraw",
        expectedVersion: sourceHarness.source.item.version,
        idempotencyKey: `mem_e3a_withdraw_${harnessIndex}`,
      },
    );
    await expect(
      sourceHarness.sidecars.accept(sourceHarness.maya.id, {
        publicRunId: sourceHarness.publicRunId,
        expectedRequestDigest: prepared.requestDigest,
        output: validLivingMemoryOwnerPrivateSidecarFixture(prepared.request),
      }),
    ).rejects.toMatchObject({ code: "not_found" });

    const authorityHarness = await createSidecarHarness();
    const authorityPrepared = await authorityHarness.sidecars.prepare(
      authorityHarness.maya.id,
      authorityHarness.publicRunId,
    );
    await authorityHarness.personalization.decide(
      authorityHarness.daniel.id,
      authorityHarness.relationshipId,
      {
        decision: "withdraw",
        contractVersion: "shared_personalization.v1",
        expectedVersion: 1,
        idempotencyKey: `mem_e3a_authority_withdraw_${harnessIndex}`,
      },
    );
    await expect(
      authorityHarness.sidecars.accept(authorityHarness.maya.id, {
        publicRunId: authorityHarness.publicRunId,
        expectedRequestDigest: authorityPrepared.requestDigest,
        output: validLivingMemoryOwnerPrivateSidecarFixture(
          authorityPrepared.request,
        ),
      }),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("[EMO-MEM-COMPLETE-001][002][007][008] completes and replays one deterministic zero-network public-plus-sidecar manifest", async () => {
    const advisor = {
      advise: vi.fn(async (request) =>
        validLivingMemoryOwnerPrivateSidecarFixture(request),
      ),
    };
    const harness = await createCompleteFakeHarness(advisor);
    const input = {
      publicRunId: harness.reserved.runId,
      requestedSidecarOwnerUserIds: [harness.maya.id, harness.daniel.id],
    };
    const completed = await harness.complete.orchestrate(input);
    expect(completed.public).toMatchObject({ state: "published" });
    expect(completed.sidecars).toHaveLength(2);
    expect(completed.sidecars.every((lane) => lane.state === "completed")).toBe(
      true,
    );
    expect(advisor.advise).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(completed)).not.toContain(
      "Fictional owner-private sidecar source",
    );

    const replayed = await harness.complete.orchestrate(input);
    expect(replayed).toEqual(completed);
    expect(advisor.advise).toHaveBeenCalledTimes(2);
    expect(
      await connection.database
        .select()
        .from(livingMemoryOwnerPrivateSidecarAttempts)
        .where(
          eq(
            livingMemoryOwnerPrivateSidecarAttempts.publicRunId,
            harness.reserved.runId,
          ),
        ),
    ).toHaveLength(2);
  });

  it("[EMO-MEM-COMPLETE-002] converges concurrent complete calls without duplicate sidecar exposure", async () => {
    const advisor = {
      advise: vi.fn(async (request) =>
        validLivingMemoryOwnerPrivateSidecarFixture(request),
      ),
    };
    const harness = await createCompleteFakeHarness(advisor);
    const input = {
      publicRunId: harness.reserved.runId,
      requestedSidecarOwnerUserIds: [harness.maya.id, harness.daniel.id],
    };
    await Promise.all([
      harness.complete.orchestrate(input),
      harness.complete.orchestrate(input),
    ]);
    const converged = await harness.complete.orchestrate(input);
    expect(converged.public.state).toBe("published");
    expect(converged.sidecars.every((lane) => lane.state === "completed")).toBe(
      true,
    );
    expect(advisor.advise).toHaveBeenCalledTimes(2);
    expect(
      await connection.database
        .select()
        .from(livingMemoryOwnerPrivateSidecarAttempts)
        .where(
          eq(
            livingMemoryOwnerPrivateSidecarAttempts.publicRunId,
            harness.reserved.runId,
          ),
        ),
    ).toHaveLength(2);
  });

  it("[EMO-MEM-COMPLETE-004] rejects post-dispatch bilateral authority drift without persisting a sidecar", async () => {
    const authorityChange = { run: async () => {} };
    let changed = false;
    const advisor = {
      advise: vi.fn(async (request) => {
        if (!changed) {
          changed = true;
          await authorityChange.run();
        }
        return validLivingMemoryOwnerPrivateSidecarFixture(request);
      }),
    };
    const harness = await createCompleteFakeHarness(advisor);
    authorityChange.run = async () => {
      await harness.personalization.decide(
        harness.maya.id,
        harness.relationshipId,
        {
          decision: "withdraw",
          contractVersion: "shared_personalization.v1",
          expectedVersion: 1,
          idempotencyKey: `mem_e3b_authority_withdraw_${harnessIndex}`,
        },
      );
      await harness.personalization.decide(
        harness.maya.id,
        harness.relationshipId,
        {
          decision: "regrant",
          contractVersion: "shared_personalization.v1",
          expectedVersion: 2,
          idempotencyKey: `mem_e3b_authority_regrant_${harnessIndex}`,
        },
      );
    };
    const result = await harness.complete.orchestrate({
      publicRunId: harness.reserved.runId,
      requestedSidecarOwnerUserIds: [harness.maya.id],
    });
    expect(result.public.state).toBe("published");
    expect(result.sidecars).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          state: "failed_after_dispatch",
          terminalReason: "authority_stale",
          candidateId: null,
        }),
      ]),
    );
    expect(
      await connection.database
        .select()
        .from(livingMemoryOwnerPrivateSidecarCandidates)
        .where(
          eq(
            livingMemoryOwnerPrivateSidecarCandidates.publicRunId,
            harness.reserved.runId,
          ),
        ),
    ).toHaveLength(0);
  });

  it("[EMO-MEM-COMPLETE-004][006][007] preserves public and partner completion when one owner returns invalid output", async () => {
    const advisor = {
      advise: vi.fn(async (request) =>
        request.personalEntries[0]?.statement.includes("complete-maya")
          ? { invalid: true }
          : validLivingMemoryOwnerPrivateSidecarFixture(request),
      ),
    };
    const harness = await createCompleteFakeHarness(advisor);
    const result = await harness.complete.orchestrate({
      publicRunId: harness.reserved.runId,
      requestedSidecarOwnerUserIds: [harness.maya.id, harness.daniel.id],
    });
    expect(result.public.state).toBe("published");
    expect(
      result.sidecars.find((lane) => lane.ownerUserId === harness.maya.id),
    ).toMatchObject({
      state: "failed_after_dispatch",
      terminalReason: "invalid_output",
      candidateId: null,
    });
    expect(
      result.sidecars.find((lane) => lane.ownerUserId === harness.daniel.id),
    ).toMatchObject({ state: "completed", terminalReason: null });
    const candidates = await connection.database
      .select()
      .from(livingMemoryOwnerPrivateSidecarCandidates)
      .where(
        eq(
          livingMemoryOwnerPrivateSidecarCandidates.publicRunId,
          harness.reserved.runId,
        ),
      );
    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.ownerUserId).toBe(harness.daniel.id);
  });

  it("[EMO-MEM-COMPLETE-003] fails a reserved owner lane before exposure after exact source withdrawal", async () => {
    const harness = await createSidecarHarness();
    const attempts = createLivingMemoryOwnerPrivateSidecarAttemptService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      enabled: true,
      sidecars: harness.sidecars,
      resolutionTimeoutMs: 1_000,
      now: harness.currentTime,
    });
    const reserved = await attempts.reserve(
      harness.maya.id,
      harness.publicRunId,
    );
    await harness.memory.items.change(harness.maya.id, harness.source.item.id, {
      action: "withdraw",
      expectedVersion: harness.source.item.version,
      idempotencyKey: `mem_e3b_predispatch_withdraw_${harnessIndex}`,
    });
    expect(await attempts.authorizeAndDispatch(reserved.id)).toMatchObject({
      kind: "terminal",
      attempt: {
        state: "failed_before_dispatch",
        terminalReason: "dependency_stale",
      },
    });
    expect(
      await connection.database
        .select()
        .from(livingMemoryOwnerPrivateSidecarCandidates)
        .where(
          eq(
            livingMemoryOwnerPrivateSidecarCandidates.publicRunId,
            harness.publicRunId,
          ),
        ),
    ).toHaveLength(0);
  });

  it("[EMO-MEM-COMPLETE-005] makes executor failure and expired committed dispatch terminal without retry", async () => {
    const failureHarness = await createSidecarHarness();
    const advisor = {
      advise: vi.fn(async () => {
        throw new Error("synthetic executor failure");
      }),
    };
    const orchestration =
      createLivingMemoryOwnerPrivateSidecarOrchestrationService({
        database: connection.database,
        fixtureNamespace: failureHarness.fixtureNamespace,
        enabled: true,
        sidecars: failureHarness.sidecars,
        advisor,
        resolutionTimeoutMs: 1_000,
        now: failureHarness.currentTime,
      });
    await expect(
      orchestration.orchestrate(
        failureHarness.maya.id,
        failureHarness.publicRunId,
      ),
    ).resolves.toMatchObject({
      kind: "terminal",
      state: "delivery_unknown",
      reason: "executor_unavailable",
    });
    await orchestration.orchestrate(
      failureHarness.maya.id,
      failureHarness.publicRunId,
    );
    expect(advisor.advise).toHaveBeenCalledTimes(1);

    const expiryHarness = await createSidecarHarness();
    const attempts = createLivingMemoryOwnerPrivateSidecarAttemptService({
      database: connection.database,
      fixtureNamespace: expiryHarness.fixtureNamespace,
      enabled: true,
      sidecars: expiryHarness.sidecars,
      resolutionTimeoutMs: 100,
      now: expiryHarness.currentTime,
    });
    const reserved = await attempts.reserve(
      expiryHarness.maya.id,
      expiryHarness.publicRunId,
    );
    expect(await attempts.authorizeAndDispatch(reserved.id)).toMatchObject({
      kind: "dispatch",
      attempt: { state: "dispatched" },
    });
    expiryHarness.advanceTime(101);
    expect(await attempts.authorizeAndDispatch(reserved.id)).toMatchObject({
      kind: "terminal",
      attempt: {
        state: "delivery_unknown",
        terminalReason: "deadline_exceeded",
      },
    });
  });
});
