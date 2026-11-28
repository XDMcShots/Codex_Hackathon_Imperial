import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  livingMemoryEnvelopeGenerationAttempts,
  livingMemoryEnvelopeGenerationEnvelopes,
  livingMemoryEnvelopeGenerationLanes,
  livingMemoryEnvelopeGenerationSets,
  livingMemoryEnvelopePublicationVersions,
  relationships,
  repairCases,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";
import { validLivingMemorySupportEnvelopeAdvisorFixture } from "@/server/domain/living-memory/living-memory-support-envelope-advisor-fixtures";
import {
  prepareLivingMemorySupportEnvelopeAdvisor,
  type LivingMemorySupportEnvelopeAdvisorRequest,
} from "@/server/domain/living-memory/living-memory-support-envelope-advisor-contract";
import { createLivingMemorySupportEnvelopeOrchestrationService } from "@/server/domain/living-memory/living-memory-support-envelope-orchestration-service";
import { createLivingMemorySupportEnvelopePreparationService } from "@/server/domain/living-memory/living-memory-support-envelope-preparation-service";
import { createLivingMemorySupportEnvelopePublicationService } from "@/server/domain/living-memory/living-memory-support-envelope-publication-service";
import { compileLivingMemorySupportEnvelopeSourceSet } from "@/server/domain/living-memory/living-memory-support-envelope-source-compiler";
import { createLivingMemoryService } from "@/server/domain/living-memory/living-memory-service";
import { createLivingMemorySharedPersonalizationAuthorityService } from "@/server/domain/living-memory/living-memory-shared-personalization-authority-service";
import { hashLivingMemoryContent } from "@/server/domain/living-memory/living-memory-policy";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import type {
  LivingMemoryAtom,
  LivingMemoryDependency,
} from "@/shared/contracts/living-memory";

import { createActiveRoomHarness } from "./support/active-room-harness";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

type Advisor = (
  request: LivingMemorySupportEnvelopeAdvisorRequest,
) => Promise<unknown>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe("MEM-001E1B2B2 fake-only support-envelope orchestration", () => {
  let connection: DatabaseConnection;
  const environment = parseDatabaseEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-mem-e1b2b2-${randomUUID()}`;
  let harnessIndex = 0;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  function ownerAtom(
    statement: string,
    overrides: Partial<LivingMemoryAtom> = {},
  ): LivingMemoryAtom {
    return {
      statement,
      supportImplication:
        "Acknowledge impact before offering one bounded next question.",
      memoryClass: "support_preference",
      sensitivity: "low",
      assertionAuthority: "owner_self_statement",
      timeHorizon: "semantic",
      confidencePermille: 1_000,
      sourceDiversity: 1,
      purposes: ["personal_model_maintenance", "shared_support_adaptation"],
      consumers: ["personal_model_compiler", "participant_support_advisor"],
      providerExposure: "eligible",
      reviewAt: null,
      expiresAt: null,
      ...overrides,
    };
  }

  async function createHarness(
    input: Readonly<{
      ownerMemory?: "maya" | "daniel" | "both";
      relationshipMemory?: boolean;
      resolutionTimeoutMs?: number;
      publicationFailure?: boolean;
    }> = {},
  ) {
    harnessIndex += 1;
    const fixtureNamespace = `${runNamespace}-${harnessIndex}`;
    let currentTime = new Date("2026-08-10T18:00:00.000Z");
    const active = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now: currentTime,
      keyPrefix: `mem-e1b2b2-${harnessIndex}`,
    });
    const [repairCase] = await connection.database
      .select({ relationshipId: repairCases.relationshipId })
      .from(repairCases)
      .where(
        and(
          eq(repairCases.fixtureNamespace, fixtureNamespace),
          eq(repairCases.id, active.caseId),
        ),
      )
      .limit(1);
    if (!repairCase) throw new Error("Expected active Repair Case.");
    const [relationship] = await connection.database
      .select({ version: relationships.version })
      .from(relationships)
      .where(eq(relationships.id, repairCase.relationshipId))
      .limit(1);
    if (!relationship) throw new Error("Expected Relationship.");

    const base = {
      database: connection.database,
      fixtureNamespace,
      enabled: true,
      now: () => currentTime,
    };
    const memory = createLivingMemoryService(base);
    const personalization =
      createLivingMemorySharedPersonalizationAuthorityService(base);
    for (const [index, userId] of [
      active.maya.id,
      active.daniel.id,
    ].entries()) {
      await memory.authority.decide(userId, {
        decision: "grant",
        contractVersion: "living_memory_service_consent.v1",
        idempotencyKey: `mem_e1b2b2_memory_${harnessIndex}_${index}`,
      });
      await personalization.decide(userId, repairCase.relationshipId, {
        decision: "grant",
        contractVersion: "shared_personalization.v1",
        idempotencyKey: `mem_e1b2b2_personalization_${harnessIndex}_${index}`,
      });
    }

    async function addOwnerMemory(ownerUserId: string, statement: string) {
      const conversation = createPrivateConversationService({
        database: connection.database,
        fixtureNamespace,
        privateLifecycleEnabled: true,
        cursorSecret:
          "mem-e1b2b2-private-source-cursor-secret-with-sufficient-entropy",
      });
      const thread = await conversation.getOrCreateDailyThread(ownerUserId);
      const message = await conversation.appendHumanMessage(
        ownerUserId,
        thread.id,
        {
          text: statement,
          clientMessageId: `mem-e1b2b2-${randomUUID()}`,
          expectedThreadVersion: thread.version,
        },
      );
      const dependency: LivingMemoryDependency = {
        sourceKind: "private_message",
        sourceId: message.messageId,
        sourceVersion: 1,
        sourceContentHash: createHash("sha256")
          .update(statement, "utf8")
          .digest("hex"),
        sourceOwnerUserId: ownerUserId,
        relationshipId: null,
        role: "primary_source",
      };
      await memory.items.create(ownerUserId, {
        target: {
          scope: "owner_private",
          ownerUserId,
          subjectUserId: ownerUserId,
          relationshipId: null,
        },
        state: "active",
        versionOrigin: { kind: "owner_direct", privateModelRunId: null },
        atom: ownerAtom(statement),
        dependencies: [dependency],
        idempotencyKey: `mem_e1b2b2_owner_${harnessIndex}_${randomUUID()}`,
      });
    }

    if (input.ownerMemory === "maya" || input.ownerMemory === "both") {
      await addOwnerMemory(
        active.maya.id,
        "Please acknowledge impact before asking one gentle question.",
      );
    }
    if (input.ownerMemory === "daniel" || input.ownerMemory === "both") {
      await addOwnerMemory(
        active.daniel.id,
        "Please slow down and avoid immediate resolution pressure.",
      );
    }
    if (input.relationshipMemory) {
      const room = await active.room.getRoom(active.maya.id, active.caseId);
      const exactText =
        "When plans change, pause and check what each person understood.";
      const messageId = randomUUID();
      await active.room.sendMessage(active.maya.id, active.caseId, {
        text: exactText,
        clientMessageId: messageId,
        expectedRoomVersion: room.roomVersion,
        facilitatorRequested: false,
        idempotencyKey: `mem_e1b2b2_relationship_source_${harnessIndex}`,
      });
      const created = await memory.items.create(active.maya.id, {
        target: {
          scope: "relationship",
          ownerUserId: null,
          subjectUserId: null,
          relationshipId: repairCase.relationshipId,
        },
        state: "provisional",
        versionOrigin: { kind: "owner_direct", privateModelRunId: null },
        atom: ownerAtom(
          "When a shared plan changes, pause before proposing a fix.",
          {
            memoryClass: "relationship_support_pattern",
            assertionAuthority: "shared_visible_observation",
            purposes: [
              "relationship_model_maintenance",
              "shared_support_adaptation",
            ],
            consumers: [
              "relationship_model_compiler",
              "shared_relationship_support_compiler",
              "relationship_support_advisor",
            ],
            reviewAt: "2026-11-10T18:00:00.000Z",
          },
        ),
        dependencies: [
          {
            sourceKind: "room_message",
            sourceId: messageId,
            sourceVersion: 1,
            sourceContentHash: createHash("sha256")
              .update(exactText, "utf8")
              .digest("hex"),
            sourceOwnerUserId: active.maya.id,
            relationshipId: repairCase.relationshipId,
            role: "primary_source",
          },
        ],
        idempotencyKey: `mem_e1b2b2_relationship_item_${harnessIndex}`,
      });
      for (const [index, actorUserId] of [
        active.maya.id,
        active.daniel.id,
      ].entries()) {
        await memory.relationshipDecisions.decide(
          actorUserId,
          created.item.id,
          {
            contractVersion: "living_memory_relationship_decision.v1",
            decision: "accept",
            expectedItemVersion: 1,
            expectedRelationshipVersion: relationship.version,
            idempotencyKey: `mem_e1b2b2_relationship_accept_${harnessIndex}_${index}`,
          },
        );
      }
    }

    for (const [index, ownerUserId] of [
      active.maya.id,
      active.daniel.id,
    ].entries()) {
      await memory.projections.rebuild(
        ownerUserId,
        {
          kind: "personal_model",
          ownerUserId,
          relationshipId: null,
        },
        `mem_e1b2b2_personal_projection_${harnessIndex}_${index}`,
      );
    }
    await memory.projections.rebuild(
      active.maya.id,
      {
        kind: "relationship_model",
        ownerUserId: null,
        relationshipId: repairCase.relationshipId,
      },
      `mem_e1b2b2_relationship_projection_${harnessIndex}`,
    );

    const compilerOptions = {
      database: connection.database,
      fixtureNamespace,
      authority: personalization,
    };
    const preparation = createLivingMemorySupportEnvelopePreparationService({
      ...base,
      authority: personalization,
    });
    const publication = createLivingMemorySupportEnvelopePublicationService({
      ...base,
      authority: personalization,
    });
    const requests: LivingMemorySupportEnvelopeAdvisorRequest[] = [];
    let advise: Advisor = async (request) =>
      validLivingMemorySupportEnvelopeAdvisorFixture(request.taskId);
    const advisor = {
      async advise(request: LivingMemorySupportEnvelopeAdvisorRequest) {
        requests.push(request);
        return advise(request);
      },
    };
    const compileSources = (relationshipId: string, at: Date) =>
      compileLivingMemorySupportEnvelopeSourceSet(
        compilerOptions,
        relationshipId,
        at,
      );
    const createOrchestration = (
      publisher: { publish: typeof publication.publish } = publication,
      enabled = true,
    ) =>
      createLivingMemorySupportEnvelopeOrchestrationService({
        ...base,
        enabled,
        authority: personalization,
        preparation,
        publication: publisher,
        advisor,
        compileSources,
        resolutionTimeoutMs: input.resolutionTimeoutMs ?? 60_000,
      });
    const orchestration = createOrchestration(
      input.publicationFailure
        ? {
            async publish() {
              throw new ApplicationError("internal_failure");
            },
          }
        : publication,
    );
    return {
      ...active,
      fixtureNamespace,
      relationshipId: repairCase.relationshipId,
      memory,
      personalization,
      preparation,
      publication,
      orchestration,
      requests,
      compileSources,
      createOrchestration,
      setAdvisor(next: Advisor) {
        advise = next;
      },
      currentTime() {
        return currentTime;
      },
      setTime(value: Date) {
        currentTime = value;
      },
    };
  }

  async function compile(harness: Awaited<ReturnType<typeof createHarness>>) {
    const result = await harness.compileSources(
      harness.relationshipId,
      harness.currentTime(),
    );
    if (result.kind !== "compiled") throw new Error("Expected compilation.");
    return result.compilation;
  }

  async function orchestrate(
    harness: Awaited<ReturnType<typeof createHarness>>,
    suffix = "run",
  ) {
    return harness.orchestration.orchestrate({
      relationshipId: harness.relationshipId,
      idempotencyKey: `mem_e1b2b2_${suffix}_${harnessIndex}`,
    });
  }

  it("[EMO-MEM-ENVELOPE-ORCH-001] publishes an all-neutral set without adapter reach", async () => {
    const harness = await createHarness();
    const result = await orchestrate(harness, "neutral");
    expect(result.kind).toBe("published");
    expect(harness.requests).toHaveLength(0);
    const attempts = await connection.database
      .select()
      .from(livingMemoryEnvelopeGenerationAttempts)
      .where(
        eq(
          livingMemoryEnvelopeGenerationAttempts.fixtureNamespace,
          harness.fixtureNamespace,
        ),
      );
    expect(attempts).toHaveLength(0);
  });

  it("[EMO-MEM-ENVELOPE-ORCH-002] completes one non-neutral lane before publishing the exact set", async () => {
    const harness = await createHarness({ ownerMemory: "maya" });
    expect((await orchestrate(harness, "one_lane")).kind).toBe("published");
    expect(harness.requests).toHaveLength(1);
    const [attempt] = await connection.database
      .select()
      .from(livingMemoryEnvelopeGenerationAttempts)
      .where(
        eq(
          livingMemoryEnvelopeGenerationAttempts.fixtureNamespace,
          harness.fixtureNamespace,
        ),
      );
    expect(attempt).toMatchObject({ state: "completed", terminalReason: null });
    expect(attempt?.resolutionDeadlineAt).not.toBeNull();
  });

  it("[EMO-MEM-ENVELOPE-ORCH-003] dispatches three lane-isolated fake requests exactly once", async () => {
    const harness = await createHarness({
      ownerMemory: "both",
      relationshipMemory: true,
    });
    expect((await orchestrate(harness, "three_lanes")).kind).toBe("published");
    expect(harness.requests.map((request) => request.taskId).sort()).toEqual([
      "participant_support_envelope_advisor",
      "participant_support_envelope_advisor",
      "relationship_support_envelope_advisor",
    ]);
    expect(
      harness.requests.every((request) => request.entries.length === 1),
    ).toBe(true);
  });

  it("[EMO-MEM-ENVELOPE-ORCH-004] denies authority drift before dispatch with zero adapter reach", async () => {
    const harness = await createHarness({ ownerMemory: "maya" });
    const compilation = await compile(harness);
    const authority = await harness.personalization.read(
      harness.relationshipId,
      harness.maya.id,
    );
    if (!authority) throw new Error("Expected authority.");
    await harness.personalization.decide(
      harness.maya.id,
      harness.relationshipId,
      {
        decision: "withdraw",
        contractVersion: "shared_personalization.v1",
        expectedVersion: authority.version,
        idempotencyKey: `mem_e1b2b2_predispatch_withdraw_${harnessIndex}`,
      },
    );
    await expect(
      harness.preparation.reserve({
        compilation,
        idempotencyKey: `mem_e1b2b2_predispatch_${harnessIndex}`,
      }),
    ).rejects.toMatchObject({ code: "consent_required" });
    expect(harness.requests).toHaveLength(0);
  });

  it("[EMO-MEM-ENVELOPE-ORCH-005] concurrent callers permit one adapter reach and one in-progress result", async () => {
    const harness = await createHarness({ ownerMemory: "maya" });
    const entered = deferred<void>();
    const release = deferred<unknown>();
    harness.setAdvisor(async (request) => {
      entered.resolve();
      return release.promise.then(() =>
        validLivingMemorySupportEnvelopeAdvisorFixture(request.taskId),
      );
    });
    const first = orchestrate(harness, "concurrent");
    await entered.promise;
    const second = await orchestrate(harness, "concurrent");
    expect(second.kind).toBe("in_progress");
    expect(harness.requests).toHaveLength(1);
    release.resolve(undefined);
    expect((await first).kind).toBe("published");
  });

  it("[EMO-MEM-ENVELOPE-ORCH-006] resumes one dispatch-authorized pre-exposure attempt", async () => {
    const harness = await createHarness({ ownerMemory: "maya" });
    const compilation = await compile(harness);
    const prepared = await harness.preparation.reserve({
      compilation,
      idempotencyKey: `mem_e1b2b2_resume_prepare_${harnessIndex}`,
    });
    const laneOrdinal = compilation.participantBundles.findIndex(
      (bundle) => !bundle.neutral,
    ) as 0 | 1;
    const advisorPreparation = prepareLivingMemorySupportEnvelopeAdvisor(
      compilation.participantBundles[laneOrdinal],
    );
    if (advisorPreparation.kind !== "request") {
      throw new Error("Expected request.");
    }
    const attempt = await harness.preparation.reserveAttempt({
      generationSetId: prepared.generationSetId,
      laneOrdinal,
      requestDigest: hashLivingMemoryContent(advisorPreparation.request),
    });
    await connection.database
      .update(livingMemoryEnvelopeGenerationAttempts)
      .set({ state: "dispatch_authorized", updatedAt: harness.currentTime() })
      .where(eq(livingMemoryEnvelopeGenerationAttempts.id, attempt.attemptId));
    expect((await orchestrate(harness, "resume_prepare")).kind).toBe(
      "published",
    );
    expect(harness.requests).toHaveLength(1);
  });

  it("[EMO-MEM-ENVELOPE-ORCH-007] recovers an expired dispatched attempt without redispatch", async () => {
    const harness = await createHarness({
      ownerMemory: "maya",
      resolutionTimeoutMs: 1_000,
    });
    const entered = deferred<void>();
    const release = deferred<unknown>();
    harness.setAdvisor(async (request) => {
      entered.resolve();
      await release.promise;
      return validLivingMemorySupportEnvelopeAdvisorFixture(request.taskId);
    });
    const first = orchestrate(harness, "deadline");
    await entered.promise;
    const [attempt] = await connection.database
      .select()
      .from(livingMemoryEnvelopeGenerationAttempts)
      .where(
        eq(
          livingMemoryEnvelopeGenerationAttempts.fixtureNamespace,
          harness.fixtureNamespace,
        ),
      );
    if (!attempt?.resolutionDeadlineAt) throw new Error("Expected deadline.");
    const before = await harness.orchestration.recoverExpiredAttempt(
      attempt.id,
    );
    expect(before.kind).toBe("in_progress");
    harness.setTime(new Date(attempt.resolutionDeadlineAt.getTime() + 1));
    const recovered = await harness.orchestration.recoverExpiredAttempt(
      attempt.id,
    );
    expect(recovered).toMatchObject({
      kind: "terminal",
      state: "delivery_unknown",
    });
    release.resolve(undefined);
    expect(await first).toMatchObject({
      kind: "terminal",
      state: "delivery_unknown",
    });
    expect(harness.requests).toHaveLength(1);
  });

  it("[EMO-MEM-ENVELOPE-ORCH-008] terminalizes invalid output and known fake failure after dispatch", async () => {
    const invalid = await createHarness({ ownerMemory: "maya" });
    invalid.setAdvisor(async () => ({ unexpected: "raw output" }));
    expect(await orchestrate(invalid, "invalid_output")).toMatchObject({
      kind: "terminal",
      state: "terminal_failed",
    });
    const [invalidAttempt] = await connection.database
      .select()
      .from(livingMemoryEnvelopeGenerationAttempts)
      .where(
        eq(
          livingMemoryEnvelopeGenerationAttempts.fixtureNamespace,
          invalid.fixtureNamespace,
        ),
      );
    expect(invalidAttempt?.state).toBe("failed_after_dispatch");

    const unavailable = await createHarness({ ownerMemory: "maya" });
    unavailable.setAdvisor(async () => {
      throw new Error("fictional advisor unavailable");
    });
    expect(await orchestrate(unavailable, "unavailable")).toMatchObject({
      kind: "terminal",
      state: "terminal_failed",
    });
  });

  it("[EMO-MEM-ENVELOPE-ORCH-009] discards a valid fake result when authority changes in flight", async () => {
    const harness = await createHarness({ ownerMemory: "maya" });
    harness.setAdvisor(async (request) => {
      const authority = await harness.personalization.read(
        harness.relationshipId,
        harness.maya.id,
      );
      if (!authority) throw new Error("Expected authority.");
      await harness.personalization.decide(
        harness.maya.id,
        harness.relationshipId,
        {
          decision: "withdraw",
          contractVersion: "shared_personalization.v1",
          expectedVersion: authority.version,
          idempotencyKey: `mem_e1b2b2_inflight_withdraw_${harnessIndex}`,
        },
      );
      return validLivingMemorySupportEnvelopeAdvisorFixture(request.taskId);
    });
    expect(await orchestrate(harness, "inflight_authority")).toMatchObject({
      kind: "terminal",
      state: "terminal_failed",
    });
    const envelopes = await connection.database
      .select()
      .from(livingMemoryEnvelopeGenerationEnvelopes)
      .where(
        eq(
          livingMemoryEnvelopeGenerationEnvelopes.fixtureNamespace,
          harness.fixtureNamespace,
        ),
      );
    expect(envelopes).toHaveLength(2);
  });

  it("[EMO-MEM-ENVELOPE-ORCH-010] projection replacement closes reserved, dispatched and complete-unpublished sets", async () => {
    const reservedHarness = await createHarness({ ownerMemory: "maya" });
    const reservedCompilation = await compile(reservedHarness);
    const reservedSet = await reservedHarness.preparation.reserve({
      compilation: reservedCompilation,
      idempotencyKey: `mem_e1b2b2_invalidate_reserved_${harnessIndex}`,
    });
    const reservedOrdinal = reservedCompilation.participantBundles.findIndex(
      (bundle) => !bundle.neutral,
    ) as 0 | 1;
    const preparedRequest = prepareLivingMemorySupportEnvelopeAdvisor(
      reservedCompilation.participantBundles[reservedOrdinal],
    );
    if (preparedRequest.kind !== "request")
      throw new Error("Expected request.");
    await reservedHarness.preparation.reserveAttempt({
      generationSetId: reservedSet.generationSetId,
      laneOrdinal: reservedOrdinal,
      requestDigest: hashLivingMemoryContent(preparedRequest.request),
    });
    await reservedHarness.memory.projections.rebuild(
      reservedHarness.maya.id,
      {
        kind: "personal_model",
        ownerUserId: reservedHarness.maya.id,
        relationshipId: null,
      },
      `mem_e1b2b2_invalidate_reserved_projection_${harnessIndex}`,
    );

    const dispatchedHarness = await createHarness({ ownerMemory: "maya" });
    const entered = deferred<void>();
    const release = deferred<unknown>();
    dispatchedHarness.setAdvisor(async (request) => {
      entered.resolve();
      await release.promise;
      return validLivingMemorySupportEnvelopeAdvisorFixture(request.taskId);
    });
    const dispatchedRun = orchestrate(dispatchedHarness, "invalidate_dispatch");
    await entered.promise;
    await dispatchedHarness.memory.projections.rebuild(
      dispatchedHarness.maya.id,
      {
        kind: "personal_model",
        ownerUserId: dispatchedHarness.maya.id,
        relationshipId: null,
      },
      `mem_e1b2b2_invalidate_dispatch_projection_${harnessIndex}`,
    );
    release.resolve(undefined);
    expect(await dispatchedRun).toMatchObject({
      kind: "terminal",
      state: "delivery_unknown",
    });

    const completeHarness = await createHarness();
    const completeCompilation = await compile(completeHarness);
    const completeSet = await completeHarness.preparation.reserve({
      compilation: completeCompilation,
      idempotencyKey: `mem_e1b2b2_invalidate_complete_${harnessIndex}`,
    });
    await completeHarness.memory.projections.rebuild(
      completeHarness.maya.id,
      {
        kind: "personal_model",
        ownerUserId: completeHarness.maya.id,
        relationshipId: null,
      },
      `mem_e1b2b2_invalidate_complete_projection_${harnessIndex}`,
    );
    const states = await connection.database
      .select({
        id: livingMemoryEnvelopeGenerationSets.id,
        state: livingMemoryEnvelopeGenerationSets.state,
      })
      .from(livingMemoryEnvelopeGenerationSets)
      .where(
        eq(
          livingMemoryEnvelopeGenerationSets.fixtureNamespace,
          completeHarness.fixtureNamespace,
        ),
      );
    expect(
      states.find((row) => row.id === completeSet.generationSetId)?.state,
    ).toBe("terminal_failed");
  });

  it("[EMO-MEM-ENVELOPE-ORCH-011] replays completion-to-publication failure without another adapter call", async () => {
    const harness = await createHarness({
      ownerMemory: "maya",
      publicationFailure: true,
    });
    await expect(
      orchestrate(harness, "publication_crash"),
    ).rejects.toMatchObject({
      code: "internal_failure",
    });
    expect(harness.requests).toHaveLength(1);
    const recovered = harness.createOrchestration(harness.publication);
    const result = await recovered.orchestrate({
      relationshipId: harness.relationshipId,
      idempotencyKey: `mem_e1b2b2_publication_crash_${harnessIndex}`,
    });
    expect(result.kind).toBe("published");
    expect(harness.requests).toHaveLength(1);
  });

  it("[EMO-MEM-ENVELOPE-ORCH-012] role-swapped owner input yields the same actor-free publication hash", async () => {
    const maya = await createHarness({ ownerMemory: "maya" });
    const daniel = await createHarness({ ownerMemory: "daniel" });
    await orchestrate(maya, "role_maya");
    await orchestrate(daniel, "role_daniel");
    const rows = await connection.database
      .select({
        fixtureNamespace:
          livingMemoryEnvelopePublicationVersions.fixtureNamespace,
        policyHash: livingMemoryEnvelopePublicationVersions.policyHash,
      })
      .from(livingMemoryEnvelopePublicationVersions)
      .where(eq(livingMemoryEnvelopePublicationVersions.kind, "published"));
    expect(
      rows.find((row) => row.fixtureNamespace === maya.fixtureNamespace)
        ?.policyHash,
    ).toBe(
      rows.find((row) => row.fixtureNamespace === daniel.fixtureNamespace)
        ?.policyHash,
    );
  });

  it("[EMO-MEM-ENVELOPE-ORCH-013] rejects envelope mutation and terminal attempt reversal", async () => {
    const harness = await createHarness({ ownerMemory: "maya" });
    await orchestrate(harness, "immutable");
    const [envelope] = await connection.database
      .select()
      .from(livingMemoryEnvelopeGenerationEnvelopes)
      .where(
        eq(
          livingMemoryEnvelopeGenerationEnvelopes.fixtureNamespace,
          harness.fixtureNamespace,
        ),
      );
    const [attempt] = await connection.database
      .select()
      .from(livingMemoryEnvelopeGenerationAttempts)
      .where(
        eq(
          livingMemoryEnvelopeGenerationAttempts.fixtureNamespace,
          harness.fixtureNamespace,
        ),
      );
    if (!envelope || !attempt) throw new Error("Expected persisted output.");
    await expect(
      connection.database
        .update(livingMemoryEnvelopeGenerationEnvelopes)
        .set({ pacing: "standard" })
        .where(eq(livingMemoryEnvelopeGenerationEnvelopes.id, envelope.id)),
    ).rejects.toBeDefined();
    await expect(
      connection.database
        .update(livingMemoryEnvelopeGenerationAttempts)
        .set({ state: "dispatched", completedAt: null, outputHash: null })
        .where(eq(livingMemoryEnvelopeGenerationAttempts.id, attempt.id)),
    ).rejects.toBeDefined();
  });

  it("[EMO-MEM-ENVELOPE-ORCH-014] persists no raw private text or owner-private inventory", async () => {
    const privateText =
      "Please acknowledge impact before asking one gentle question.";
    const harness = await createHarness({ ownerMemory: "maya" });
    await orchestrate(harness, "privacy");
    const [sets, lanes, attempts, envelopes] = await Promise.all([
      connection.database
        .select()
        .from(livingMemoryEnvelopeGenerationSets)
        .where(
          eq(
            livingMemoryEnvelopeGenerationSets.fixtureNamespace,
            harness.fixtureNamespace,
          ),
        ),
      connection.database
        .select()
        .from(livingMemoryEnvelopeGenerationLanes)
        .where(
          eq(
            livingMemoryEnvelopeGenerationLanes.fixtureNamespace,
            harness.fixtureNamespace,
          ),
        ),
      connection.database
        .select()
        .from(livingMemoryEnvelopeGenerationAttempts)
        .where(
          eq(
            livingMemoryEnvelopeGenerationAttempts.fixtureNamespace,
            harness.fixtureNamespace,
          ),
        ),
      connection.database
        .select()
        .from(livingMemoryEnvelopeGenerationEnvelopes)
        .where(
          eq(
            livingMemoryEnvelopeGenerationEnvelopes.fixtureNamespace,
            harness.fixtureNamespace,
          ),
        ),
    ]);
    const persisted = JSON.stringify({ sets, lanes, attempts, envelopes });
    expect(persisted).not.toContain(privateText);
    expect(persisted).not.toContain("support_input_01");
    expect(persisted).not.toContain("statement");
  });

  it("[EMO-MEM-ENVELOPE-ORCH-015] default-off construction reaches neither compiler nor fake advisor", async () => {
    const harness = await createHarness({ ownerMemory: "maya" });
    const disabled = harness.createOrchestration(harness.publication, false);
    await expect(
      disabled.orchestrate({
        relationshipId: harness.relationshipId,
        idempotencyKey: `mem_e1b2b2_disabled_${harnessIndex}`,
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(harness.requests).toHaveLength(0);
  });
});
