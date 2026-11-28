import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, count, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createFakeModelAdapter } from "@/server/ai/fake/fake-model-adapter";
import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  privateLearningProposals,
  privateLearningRuns,
  privateMemoryItems,
  privateModelMemoryDependencies,
  repairCases,
  roomDomainEvents,
} from "@/server/data/schema";
import { compilePrivateMemoryUsing } from "@/server/domain/memory/private-memory-read-model";
import { createPrivateLearningService } from "@/server/domain/memory/private-learning-service";
import { createOutcomeService } from "@/server/domain/outcomes/outcome-service";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { createSafetyService } from "@/server/domain/safety/safety-service";
import { createAgreementService } from "@/server/domain/room/agreement-service";
import { createActivityService } from "@/server/domain/room/activity-service";
import { privateLearningEffect } from "@/shared/contracts/memory";
import type { PrivateOutcomeAnswers } from "@/shared/contracts/outcome";

import { createActiveRoomHarness } from "./support/active-room-harness";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const currentTime = new Date("2026-07-20T23:00:00.000Z");
const eligibleAnswers = {
  feltHeard: "yes",
  accurateRepresentation: "yes",
  agreementRealistic: "yes",
  activityEffect: "helped",
  communicationBehavior: "yes",
  privateReflection: "MAYA_PRIVATE_LEARNING_REFLECTION_CANARY",
  shareableInsightDraft: "Clear updates when plans change matter to me.",
  privateSupportRequested: false,
} as const;

describe("owner-private learning and memory", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-v7a-${randomUUID()}`;
  let harnessIndex = 0;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  async function createHarness(label: string) {
    harnessIndex += 1;
    const fixtureNamespace = `${runNamespace}-${harnessIndex}`;
    const harness = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now: currentTime,
      keyPrefix: `v7a-${label}-${harnessIndex}`,
    });
    const agreementService = createAgreementService({
      database: connection.database,
      fixtureNamespace,
      now: () => currentTime,
    });
    const beforeAgreement = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    await agreementService.act(harness.maya.id, harness.caseId, null, {
      action: "skip",
      expectedRoomVersion: beforeAgreement.roomVersion,
      expectedLatestAgreementVersion: 0,
      sourceFrameId: harness.generated.result.frame.id,
      sourceFrameVersion: harness.generated.result.frame.version,
      sourceManifestHash: harness.generated.result.frame.manifestHash,
      idempotencyKey: `v7a-${label}-skip-agreement`,
    });
    const activityService = createActivityService({
      database: connection.database,
      fixtureNamespace,
      now: () => currentTime,
    });
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    await activityService.start(harness.maya.id, harness.caseId, {
      expectedRoomVersion: room.roomVersion,
      expectedCatalogVersion: "activity_catalog_v1",
      expectedLatestAgreementVersion: room.agreement?.latestVersion ?? 0,
      expectedActiveAgreementVersion: null,
      expectedUnresolvedId: room.agreement?.latestUnresolved?.id ?? null,
      idempotencyKey: `v7a-${label}-start-activity`,
    });
    await activityService.submitPreference(harness.maya.id, harness.caseId, {
      expectedRoundVersion: 1,
      expectedCatalogVersion: "activity_catalog_v1",
      preference: "select",
      candidateId: "cook_simple_meal",
      idempotencyKey: `v7a-${label}-maya-choice`,
    });
    await activityService.submitPreference(harness.daniel.id, harness.caseId, {
      expectedRoundVersion: 1,
      expectedCatalogVersion: "activity_catalog_v1",
      preference: "select",
      candidateId: "short_parallel_walk",
      idempotencyKey: `v7a-${label}-daniel-choice`,
    });
    const outcomeService = createOutcomeService({
      database: connection.database,
      fixtureNamespace,
      now: () => currentTime,
    });
    return { ...harness, fixtureNamespace, outcomeService };
  }

  async function submitOutcome(
    harness: Awaited<ReturnType<typeof createHarness>>,
    answers: PrivateOutcomeAnswers = eligibleAnswers,
  ) {
    const initial = await harness.outcomeService.getOutcome(
      harness.maya.id,
      harness.caseId,
    );
    const submitted = await harness.outcomeService.write(
      harness.maya.id,
      harness.caseId,
      {
        action: "submit",
        expectedOutcomeVersion: initial.version,
        expectedPromptSchemaVersion: "private_outcome_v1",
        answers,
        idempotencyKey: `v7a-${harness.caseId.slice(0, 8)}-submit-outcome`,
      },
    );
    const outcomeId = submitted.outcome.outcomeId;
    if (!outcomeId) throw new Error("Expected submitted Outcome ID.");
    return { ...submitted.outcome, outcomeId };
  }

  async function sharedState(
    harness: Awaited<ReturnType<typeof createHarness>>,
  ) {
    const [caseRow] = await connection.database
      .select({ version: repairCases.version })
      .from(repairCases)
      .where(eq(repairCases.id, harness.caseId));
    const [events] = await connection.database
      .select({ value: count() })
      .from(roomDomainEvents)
      .where(
        and(
          eq(roomDomainEvents.caseId, harness.caseId),
          eq(roomDomainEvents.fixtureNamespace, harness.fixtureNamespace),
        ),
      );
    return { roomVersion: caseRow?.version, eventCount: events?.value };
  }

  it("[EMO-PRI-LEARNING-001][EMO-CTX-PRI-025][S14] keeps proposal review private and compiles only approved, current memory", async () => {
    const harness = await createHarness("approve-withdraw");
    const outcome = await submitOutcome(harness);
    const learning = createPrivateLearningService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      forbiddenOutputCanaries: [
        "MAYA_PRIVATE_LEARNING_REFLECTION_CANARY",
        "DANIEL_PRIVATE_SOURCE_INCIDENT_CANARY",
      ],
    });
    const sharedBefore = await sharedState(harness);

    expect(
      await learning.getLearning(harness.maya.id, harness.caseId),
    ).toMatchObject({
      eligibility: "eligible",
      proposal: null,
      memory: null,
      availableActions: ["generate_proposal"],
    });
    const generated = await learning.generate(harness.maya.id, harness.caseId, {
      expectedOutcomeId: outcome.outcomeId,
      expectedOutcomeVersion: outcome.version,
      idempotencyKey: "v7a-generate-private-proposal",
    });
    expect(generated.learning).toMatchObject({
      proposal: {
        version: 1,
        status: "draft",
        exactText: "Clear updates about changed plans matter to me.",
        authorType: "private_ai",
        effect: privateLearningEffect,
      },
      memory: null,
    });
    expect(
      (
        await learning.generate(harness.maya.id, harness.caseId, {
          expectedOutcomeId: outcome.outcomeId,
          expectedOutcomeVersion: outcome.version,
          idempotencyKey: "v7a-generate-private-proposal",
        })
      ).receipt.idempotencyStatus,
    ).toBe("replayed");
    expect(
      await compilePrivateMemoryUsing(
        connection.database,
        harness.fixtureNamespace,
        harness.maya.id,
        "future_private_support",
      ),
    ).toEqual([]);
    expect(
      await learning.getLearning(harness.daniel.id, harness.caseId),
    ).toMatchObject({ proposal: null, memory: null });

    const proposalId = generated.learning.proposal?.id;
    if (!proposalId) throw new Error("Expected a private proposal.");
    await expect(
      learning.edit(harness.daniel.id, harness.caseId, proposalId, {
        expectedProposalVersion: 1,
        exactText: "Partner substitution must fail.",
        idempotencyKey: "v7a-partner-edit-denied",
      }),
    ).rejects.toMatchObject({ code: "not_found" });
    const edited = await learning.edit(
      harness.maya.id,
      harness.caseId,
      proposalId,
      {
        expectedProposalVersion: 1,
        exactText: "I need a clear update when a shared plan changes.",
        idempotencyKey: "v7a-owner-edit-proposal",
      },
    );
    expect(edited.learning.proposal).toMatchObject({
      version: 2,
      authorType: "owner",
    });
    await expect(
      learning.edit(harness.maya.id, harness.caseId, proposalId, {
        expectedProposalVersion: 1,
        exactText: "A stale edit must fail.",
        idempotencyKey: "v7a-owner-stale-edit",
      }),
    ).rejects.toMatchObject({ code: "stale_version" });

    const approved = await learning.decide(
      harness.maya.id,
      harness.caseId,
      proposalId,
      {
        expectedProposalVersion: 2,
        decision: "approve",
        idempotencyKey: "v7a-owner-approve-proposal",
      },
    );
    expect(approved.learning).toMatchObject({
      proposal: { status: "approved", version: 3 },
      memory: {
        status: "active",
        version: 1,
        exactText: "I need a clear update when a shared plan changes.",
        effect: privateLearningEffect,
      },
    });
    const compiled = await compilePrivateMemoryUsing(
      connection.database,
      harness.fixtureNamespace,
      harness.maya.id,
      "future_private_support",
    );
    expect(compiled).toMatchObject([
      {
        version: 1,
        exactText: "I need a clear update when a shared plan changes.",
      },
    ]);
    expect(
      await compilePrivateMemoryUsing(
        connection.database,
        harness.fixtureNamespace,
        harness.daniel.id,
        "future_private_support",
      ),
    ).toEqual([]);

    const companionRequests: ModelTaskRequest[] = [];
    const companion = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      privateLifecycleEnabled: true,
      personalContextCompiler: async () => {
        throw new Error("Synthetic independent Personal Context failure.");
      },
      modelAdapterFactory: (fixture) => {
        const adapter = createFakeModelAdapter({ fixture });
        return {
          invoke: async (request, abortSignal, invocationOptions) => {
            companionRequests.push(request);
            return adapter.invoke(request, abortSignal, invocationOptions);
          },
        };
      },
    });
    const thread = await companion.getOrCreateDailyThread(harness.maya.id);
    const human = await companion.appendHumanMessage(
      harness.maya.id,
      thread.id,
      {
        text: "Help me reflect on another changed plan.",
        clientMessageId: "v7a-owner-private-message",
        expectedThreadVersion: thread.version,
      },
    );
    const reflected = await companion.runPrivateReflection(
      harness.maya.id,
      thread.id,
      human.messageId,
      "success",
      "v7a-reflection-with-memory",
    );
    expect(reflected.latestRun?.status).toBe("validated");
    const [dependencyCount] = await connection.database
      .select({ value: count() })
      .from(privateModelMemoryDependencies)
      .where(
        and(
          eq(privateModelMemoryDependencies.runId, reflected.runId),
          eq(privateModelMemoryDependencies.itemId, compiled[0]!.id),
        ),
      );
    expect(Number(dependencyCount?.value)).toBe(1);
    const successor = await companion.startNewConversation(
      harness.maya.id,
      {
        expectedActiveThreadId: thread.id,
        expectedActiveThreadVersion: reflected.version,
      },
      "v7a-new-conversation-with-memory",
    );
    expect(successor.thread.messages).toEqual([]);
    const laterMessage = await companion.appendHumanMessage(
      harness.maya.id,
      successor.thread.id,
      {
        text: "Help me prepare for another changed plan.",
        clientMessageId: "v7a-conversation-with-memory",
        expectedThreadVersion: successor.thread.version,
      },
    );
    const continued = await companion.runPrivateConversation(
      harness.maya.id,
      successor.thread.id,
      laterMessage.messageId,
      "success",
      "v7a-conversation-memory-run",
    );
    expect(continued.latestRun?.status).toBe("validated");
    const conversationRequest = companionRequests.find(
      (request) => request.taskId === "AI-PRI-CONVERSE-001",
    );
    expect(conversationRequest).toMatchObject({
      taskVersion: "3.0.0",
      sourceManifest: expect.arrayContaining([
        expect.objectContaining({
          sourceId: `private_memory:${compiled[0]!.id}:v${compiled[0]!.version}`,
          sourceVersion: compiled[0]!.version,
          authority: "owner_private_memory",
        }),
      ]),
      content: expect.arrayContaining([
        {
          sourceId: `private_memory:${compiled[0]!.id}:v${compiled[0]!.version}`,
          text: "I need a clear update when a shared plan changes.",
        },
      ]),
    });
    expect(JSON.stringify(conversationRequest)).not.toContain(
      "MAYA_PRIVATE_LEARNING_REFLECTION_CANARY",
    );
    expect(continued.messages.at(-1)?.rememberedContext).toEqual([
      {
        itemId: compiled[0]!.id,
        itemVersion: compiled[0]!.version,
        exactText: "I need a clear update when a shared plan changes.",
        claimType: "need",
      },
    ]);
    const [conversationDependencyCount] = await connection.database
      .select({ value: count() })
      .from(privateModelMemoryDependencies)
      .where(
        and(
          eq(privateModelMemoryDependencies.runId, continued.runId),
          eq(privateModelMemoryDependencies.itemId, compiled[0]!.id),
        ),
      );
    expect(Number(conversationDependencyCount?.value)).toBe(1);
    await expect(
      connection.database
        .update(privateModelMemoryDependencies)
        .set({ itemVersion: compiled[0]!.version + 1 })
        .where(eq(privateModelMemoryDependencies.runId, reflected.runId)),
    ).rejects.toThrow();

    const corrected = await harness.outcomeService.write(
      harness.maya.id,
      harness.caseId,
      {
        action: "submit",
        expectedOutcomeVersion: outcome.version,
        expectedPromptSchemaVersion: "private_outcome_v1",
        answers: {
          ...eligibleAnswers,
          shareableInsightDraft:
            "A concise update matters when a shared plan changes.",
        },
        idempotencyKey: "v7a-correct-approved-memory-source",
      },
    );
    expect(
      await learning.getLearning(harness.maya.id, harness.caseId),
    ).toMatchObject({
      proposal: null,
      memory: null,
      availableActions: ["generate_proposal"],
    });
    const [[invalidatedProposal], [invalidatedMemory]] = await Promise.all([
      connection.database
        .select({
          status: privateLearningProposals.currentStatus,
          version: privateLearningProposals.currentVersion,
        })
        .from(privateLearningProposals)
        .where(eq(privateLearningProposals.id, proposalId)),
      connection.database
        .select({
          status: privateMemoryItems.currentStatus,
          version: privateMemoryItems.currentVersion,
        })
        .from(privateMemoryItems)
        .where(eq(privateMemoryItems.id, approved.learning.memory!.id)),
    ]);
    expect(invalidatedProposal).toEqual({
      status: "invalidated",
      version: 4,
    });
    expect(invalidatedMemory).toEqual({
      status: "invalidated",
      version: 2,
    });
    expect(
      await compilePrivateMemoryUsing(
        connection.database,
        harness.fixtureNamespace,
        harness.maya.id,
        "future_private_support",
      ),
    ).toEqual([]);
    expect(corrected.outcome.outcomeId).toBe(outcome.outcomeId);
    await expect(
      learning.generate(harness.maya.id, harness.caseId, {
        expectedOutcomeId: outcome.outcomeId,
        expectedOutcomeVersion: corrected.outcome.version,
        idempotencyKey: "v7a-generate-private-proposal",
      }),
    ).rejects.toMatchObject({ code: "duplicate_mismatch" });

    const regenerated = await learning.generate(
      harness.maya.id,
      harness.caseId,
      {
        expectedOutcomeId: outcome.outcomeId,
        expectedOutcomeVersion: corrected.outcome.version,
        idempotencyKey: "v7a-regenerate-corrected-proposal",
      },
    );
    expect(regenerated.learning.proposal).toMatchObject({
      status: "draft",
      version: 5,
    });
    const reapproved = await learning.decide(
      harness.maya.id,
      harness.caseId,
      proposalId,
      {
        expectedProposalVersion: 5,
        decision: "approve",
        idempotencyKey: "v7a-approve-corrected-proposal",
      },
    );
    expect(reapproved.learning.memory).toMatchObject({
      status: "active",
      version: 3,
      sourceOutcomeVersion: corrected.outcome.version,
    });
    const memoryId = reapproved.learning.memory?.id;
    if (!memoryId) throw new Error("Expected approved private memory.");
    let withdrawnDuringRun = false;
    const delayedCompanion = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: () =>
        createFakeModelAdapter({
          fixture: "delayed_success",
          beforeComplete: async () => {
            await learning.withdraw(harness.maya.id, harness.caseId, memoryId, {
              expectedMemoryVersion: 3,
              idempotencyKey: "v7a-owner-withdraw-memory",
            });
            withdrawnDuringRun = true;
          },
        }),
    });
    const beforeDelayed = await delayedCompanion.getThread(
      harness.maya.id,
      successor.thread.id,
    );
    const delayedHuman = await delayedCompanion.appendHumanMessage(
      harness.maya.id,
      successor.thread.id,
      {
        text: "Do not display a response if I withdraw memory during this run.",
        clientMessageId: "v7a-withdraw-during-run",
        expectedThreadVersion: beforeDelayed.version,
      },
    );
    const withheld = await delayedCompanion.runPrivateConversation(
      harness.maya.id,
      successor.thread.id,
      delayedHuman.messageId,
      "delayed_success",
      "e1a-conversation-withdrawal-race",
    );
    expect(withdrawnDuringRun).toBe(true);
    expect(withheld).toMatchObject({
      latestRun: { status: "withheld", failureKind: "context_revoked" },
    });
    expect(withheld.messages).toHaveLength(beforeDelayed.messages.length + 1);
    expect(
      await delayedCompanion.getThread(harness.maya.id, successor.thread.id),
    ).toMatchObject({
      latestRun: { status: "withheld", failureKind: "context_revoked" },
    });
    expect(
      await learning.getLearning(harness.maya.id, harness.caseId),
    ).toMatchObject({
      proposal: { status: "invalidated" },
      memory: { status: "withdrawn", version: 4 },
      availableActions: ["generate_proposal"],
    });
    expect(
      await compilePrivateMemoryUsing(
        connection.database,
        harness.fixtureNamespace,
        harness.maya.id,
        "future_private_support",
      ),
    ).toEqual([]);
    expect(await sharedState(harness)).toEqual(sharedBefore);
  });

  it("[EMO-PRI-LEARNING-001][S14] preserves zero shared effect for rejection, model failure, and owner-private safety routing", async () => {
    const harness = await createHarness("zero-effect");
    const outcome = await submitOutcome(harness);
    let clockTick = 0;
    const learning = createPrivateLearningService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => new Date(currentTime.getTime() + clockTick++),
    });

    const invalid = await learning.generate(harness.maya.id, harness.caseId, {
      expectedOutcomeId: outcome.outcomeId,
      expectedOutcomeVersion: outcome.version,
      idempotencyKey: "v7a-invalid-model-output",
      fixture: "invalid_schema",
    });
    expect(invalid.learning).toMatchObject({
      proposal: null,
      memory: null,
      latestRun: {
        status: "withheld",
        failureKind: "invalid_output_schema",
        retryable: true,
      },
    });
    const routed = await learning.generate(harness.maya.id, harness.caseId, {
      expectedOutcomeId: outcome.outcomeId,
      expectedOutcomeVersion: outcome.version,
      idempotencyKey: "v7a-private-safety-routing",
      fixture: "safety_signal",
    });
    expect(routed.learning).toMatchObject({
      proposal: null,
      memory: null,
      latestRun: {
        status: "withheld",
        failureKind: "private_safety_check_requested",
        retryable: false,
      },
    });
    const safety = createSafetyService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
    });
    await expect(
      safety.getSafety(harness.maya.id, harness.caseId),
    ).resolves.toMatchObject({
      state: "private_check",
      check: { version: 1 },
    });
    await expect(
      safety.getSafety(harness.daniel.id, harness.caseId),
    ).resolves.toMatchObject({ state: "ordinary_flow", check: null });
    const generated = await learning.generate(harness.maya.id, harness.caseId, {
      expectedOutcomeId: outcome.outcomeId,
      expectedOutcomeVersion: outcome.version,
      idempotencyKey: "v7a-reject-generated-proposal",
    });
    const proposalId = generated.learning.proposal?.id;
    if (!proposalId) throw new Error("Expected a proposal to reject.");
    const rejected = await learning.decide(
      harness.maya.id,
      harness.caseId,
      proposalId,
      {
        expectedProposalVersion: 1,
        decision: "reject",
        idempotencyKey: "v7a-reject-private-proposal",
      },
    );
    expect(rejected.learning).toMatchObject({
      proposal: { status: "rejected" },
      memory: null,
      availableActions: [],
    });
    expect(
      await compilePrivateMemoryUsing(
        connection.database,
        harness.fixtureNamespace,
        harness.maya.id,
        "future_private_support",
      ),
    ).toEqual([]);
  });

  it("[EMO-PRI-LEARNING-001][S14] serializes concurrent proposal generation without duplicate state", async () => {
    const harness = await createHarness("concurrent-generation");
    const outcome = await submitOutcome(harness);
    let arrivals = 0;
    let releaseBoth: (() => void) | undefined;
    const bothInvocationsArrived = new Promise<void>((resolve) => {
      releaseBoth = resolve;
    });
    const learning = createPrivateLearningService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: () =>
        createFakeModelAdapter({
          fixture: "delayed_success",
          beforeComplete: async () => {
            arrivals += 1;
            if (arrivals === 2) releaseBoth?.();
            await bothInvocationsArrived;
          },
        }),
    });

    const results = await Promise.all([
      learning.generate(harness.maya.id, harness.caseId, {
        expectedOutcomeId: outcome.outcomeId,
        expectedOutcomeVersion: outcome.version,
        idempotencyKey: "v7a-concurrent-generate-one",
        fixture: "delayed_success",
      }),
      learning.generate(harness.maya.id, harness.caseId, {
        expectedOutcomeId: outcome.outcomeId,
        expectedOutcomeVersion: outcome.version,
        idempotencyKey: "v7a-concurrent-generate-two",
        fixture: "delayed_success",
      }),
    ]);
    expect(arrivals).toBe(2);
    expect(
      results.map((result) => result.receipt.idempotencyStatus).sort(),
    ).toEqual(["created", "replayed"]);
    expect(
      new Set(results.map((result) => result.receipt.operationId)).size,
    ).toBe(1);
    expect(
      new Set(results.map((result) => result.learning.proposal?.id)).size,
    ).toBe(1);
    const [[proposalCount], [runCount]] = await Promise.all([
      connection.database
        .select({ value: count() })
        .from(privateLearningProposals)
        .where(
          and(
            eq(
              privateLearningProposals.fixtureNamespace,
              harness.fixtureNamespace,
            ),
            eq(privateLearningProposals.ownerUserId, harness.maya.id),
          ),
        ),
      connection.database
        .select({ value: count() })
        .from(privateLearningRuns)
        .where(
          and(
            eq(privateLearningRuns.fixtureNamespace, harness.fixtureNamespace),
            eq(privateLearningRuns.ownerUserId, harness.maya.id),
          ),
        ),
    ]);
    expect(Number(proposalCount?.value)).toBe(1);
    expect(Number(runCount?.value)).toBe(1);
  });

  it("[EMO-PRI-LEARNING-001][S14] excludes ineligible outcomes before model invocation", async () => {
    const harness = await createHarness("ineligible");
    const outcome = await submitOutcome(harness, {
      ...eligibleAnswers,
      activityEffect: "added_stress",
      privateSupportRequested: true,
    });
    const learning = createPrivateLearningService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
    });
    expect(
      await learning.getLearning(harness.maya.id, harness.caseId),
    ).toMatchObject({
      eligibility: "learning_route_unavailable",
      proposal: null,
      memory: null,
      availableActions: [],
    });
    await expect(
      learning.generate(harness.maya.id, harness.caseId, {
        expectedOutcomeId: outcome.outcomeId,
        expectedOutcomeVersion: outcome.version,
        idempotencyKey: "v7a-ineligible-generate",
      }),
    ).rejects.toMatchObject({ code: "invalid_transition" });
    const [proposalCount] = await connection.database
      .select({ value: count() })
      .from(privateLearningProposals)
      .where(
        and(
          eq(
            privateLearningProposals.fixtureNamespace,
            harness.fixtureNamespace,
          ),
          eq(privateLearningProposals.ownerUserId, harness.maya.id),
        ),
      );
    expect(Number(proposalCount?.value)).toBe(0);
  });

  it("[EMO-AI-004][S14] withholds a delayed proposal after its private outcome source changes", async () => {
    const harness = await createHarness("delayed-source");
    const outcome = await submitOutcome(harness);
    let corrected = false;
    const learning = createPrivateLearningService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: () =>
        createFakeModelAdapter({
          fixture: "delayed_success",
          beforeComplete: async () => {
            await harness.outcomeService.write(
              harness.maya.id,
              harness.caseId,
              {
                action: "submit",
                expectedOutcomeVersion: outcome.version,
                expectedPromptSchemaVersion: "private_outcome_v1",
                answers: {
                  ...eligibleAnswers,
                  shareableInsightDraft:
                    "The corrected private insight replaces the source.",
                },
                idempotencyKey: "v7a-correct-during-model-run",
              },
            );
            corrected = true;
          },
        }),
    });
    const result = await learning.generate(harness.maya.id, harness.caseId, {
      expectedOutcomeId: outcome.outcomeId,
      expectedOutcomeVersion: outcome.version,
      idempotencyKey: "v7a-delayed-private-proposal",
      fixture: "delayed_success",
    });
    expect(corrected).toBe(true);
    expect(result.learning).toMatchObject({
      sourceOutcomeVersion: outcome.version + 1,
      proposal: null,
      memory: null,
      latestRun: {
        status: "withheld",
        failureKind: "context_revoked",
      },
    });
    expect(
      await compilePrivateMemoryUsing(
        connection.database,
        harness.fixtureNamespace,
        harness.maya.id,
        "future_private_support",
      ),
    ).toEqual([]);
    const [memoryCount] = await connection.database
      .select({ value: count() })
      .from(privateMemoryItems)
      .where(
        and(
          eq(privateMemoryItems.fixtureNamespace, harness.fixtureNamespace),
          eq(privateMemoryItems.ownerUserId, harness.maya.id),
        ),
      );
    expect(Number(memoryCount?.value)).toBe(0);
  });

  it("[EMO-REL-005][S14] serializes approval against source correction and leaves no stale active memory", async () => {
    const harness = await createHarness("approval-correction-race");
    const outcome = await submitOutcome(harness);
    const learning = createPrivateLearningService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
    });
    const generated = await learning.generate(harness.maya.id, harness.caseId, {
      expectedOutcomeId: outcome.outcomeId,
      expectedOutcomeVersion: outcome.version,
      idempotencyKey: "v7a-race-generate-proposal",
    });
    const proposalId = generated.learning.proposal?.id;
    if (!proposalId) throw new Error("Expected a proposal for the race.");

    const [approval, correction] = await Promise.allSettled([
      learning.decide(harness.maya.id, harness.caseId, proposalId, {
        expectedProposalVersion: 1,
        decision: "approve",
        idempotencyKey: "v7a-race-approve-proposal",
      }),
      harness.outcomeService.write(harness.maya.id, harness.caseId, {
        action: "submit",
        expectedOutcomeVersion: outcome.version,
        expectedPromptSchemaVersion: "private_outcome_v1",
        answers: {
          ...eligibleAnswers,
          shareableInsightDraft: "The corrected source wins the race.",
        },
        idempotencyKey: "v7a-race-correct-outcome",
      }),
    ]);
    expect(correction.status).toBe("fulfilled");
    if (approval.status === "rejected") {
      expect(approval.reason).toMatchObject({ code: "stale_version" });
    }
    expect(
      await learning.getLearning(harness.maya.id, harness.caseId),
    ).toMatchObject({
      sourceOutcomeVersion: outcome.version + 1,
      proposal: null,
      memory: null,
      availableActions: ["generate_proposal"],
    });
    expect(
      await compilePrivateMemoryUsing(
        connection.database,
        harness.fixtureNamespace,
        harness.maya.id,
        "future_private_support",
      ),
    ).toEqual([]);
    const [proposal] = await connection.database
      .select({ status: privateLearningProposals.currentStatus })
      .from(privateLearningProposals)
      .where(eq(privateLearningProposals.id, proposalId));
    expect(proposal?.status).toBe("invalidated");
    const [activeMemoryCount] = await connection.database
      .select({ value: count() })
      .from(privateMemoryItems)
      .where(
        and(
          eq(privateMemoryItems.fixtureNamespace, harness.fixtureNamespace),
          eq(privateMemoryItems.ownerUserId, harness.maya.id),
          eq(privateMemoryItems.currentStatus, "active"),
        ),
      );
    expect(Number(activeMemoryCount?.value)).toBe(0);
  });
});
