import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseDatabaseEnvironment } from "@/server/config/database-environment";
import { createFakeModelAdapter } from "@/server/ai/fake/fake-model-adapter";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  aiInterventions,
  livingMemorySharedContextShadowDependencies,
  livingMemorySharedContextShadowReceipts,
  repairCases,
  relationships,
} from "@/server/data/schema";
import { createLivingMemoryService } from "@/server/domain/living-memory/living-memory-service";
import { createPrivateLearningService } from "@/server/domain/memory/private-learning-service";
import { createSharedMemoryService } from "@/server/domain/memory/shared-memory-service";
import { createOutcomeService } from "@/server/domain/outcomes/outcome-service";
import { createAgreementService } from "@/server/domain/room/agreement-service";
import { createActivityService } from "@/server/domain/room/activity-service";
import { createRoomService } from "@/server/domain/room/room-service";
import { createSharedInterventionService } from "@/server/domain/room/shared-intervention-service";
import { hashSharedRelationshipContextShadowRequest } from "@/server/domain/living-memory/living-memory-shared-context-shadow-runtime";
import {
  compileSharedRelationshipContextShadowUsing,
  reauthorizeSharedRelationshipContextShadowUsing,
  sharedRelationshipContextShadowPolicyVersion,
} from "@/server/domain/living-memory/living-memory-shared-context-shadow-compiler";
import type {
  LivingMemoryAtom,
  LivingMemoryDependency,
} from "@/shared/contracts/living-memory";

import { createActiveRoomHarness } from "./support/active-room-harness";

import {
  fixtureDecisionTokens,
  readPartnerDecisionToken,
} from "./support/shared-memory-decision-fixture";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

describe("MEM-001D2A Shared Relationship-context shadow compiler", () => {
  let connection: DatabaseConnection;
  const environment = parseDatabaseEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-mem001d2a-${randomUUID()}`;
  let harnessIndex = 0;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  async function createHarness() {
    harnessIndex += 1;
    const fixtureNamespace = `${runNamespace}-${harnessIndex}`;
    const currentTime = new Date("2026-08-10T12:00:00.000Z");
    const active = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now: currentTime,
      keyPrefix: `mem001d2a-${harnessIndex}`,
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
    if (!relationship) throw new Error("Expected linked Relationship.");
    const memory = createLivingMemoryService({
      database: connection.database,
      fixtureNamespace,
      enabled: true,
      now: () => currentTime,
    });
    await memory.authority.decide(active.maya.id, {
      decision: "grant",
      contractVersion: "living_memory_service_consent.v1",
      idempotencyKey: `mem001d2a-grant-maya-${harnessIndex}`,
    });
    await memory.authority.decide(active.daniel.id, {
      decision: "grant",
      contractVersion: "living_memory_service_consent.v1",
      idempotencyKey: `mem001d2a-grant-daniel-${harnessIndex}`,
    });
    const room = await active.room.getRoom(active.maya.id, active.caseId);
    return {
      ...active,
      fixtureNamespace,
      currentTime,
      memory,
      relationshipId: repairCase.relationshipId,
      relationshipVersion: relationship.version,
      roomId: room.roomId,
    };
  }

  async function activateSupportPattern(
    harness: Awaited<ReturnType<typeof createHarness>>,
  ) {
    const sourceText =
      "When a plan changes, we can pause and check the visible change first.";
    const sourceId = randomUUID();
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    await harness.room.sendMessage(harness.maya.id, harness.caseId, {
      text: sourceText,
      clientMessageId: sourceId,
      expectedRoomVersion: room.roomVersion,
      idempotencyKey: `mem001d2a-source-${harnessIndex}`,
    });
    const dependency: LivingMemoryDependency = {
      sourceKind: "room_message",
      sourceId,
      sourceVersion: 1,
      sourceContentHash: createHash("sha256")
        .update(sourceText, "utf8")
        .digest("hex"),
      sourceOwnerUserId: harness.maya.id,
      relationshipId: harness.relationshipId,
      role: "primary_source",
    };
    const atom: LivingMemoryAtom = {
      statement: "Pause before choosing a response to a changed shared plan.",
      supportImplication:
        "Invite a brief check of the visible change before discussing options.",
      memoryClass: "relationship_support_pattern",
      sensitivity: "moderate",
      assertionAuthority: "shared_visible_observation",
      timeHorizon: "semantic",
      confidencePermille: 1_000,
      sourceDiversity: 1,
      purposes: ["relationship_model_maintenance", "shared_support_adaptation"],
      consumers: [
        "relationship_model_compiler",
        "shared_relationship_support_compiler",
        "relationship_support_advisor",
      ],
      providerExposure: "eligible",
      reviewAt: "2026-11-10T12:00:00.000Z",
      expiresAt: null,
    };
    const created = await harness.memory.items.create(harness.maya.id, {
      target: {
        scope: "relationship",
        ownerUserId: null,
        subjectUserId: null,
        relationshipId: harness.relationshipId,
      },
      state: "provisional",
      versionOrigin: { kind: "owner_direct", privateModelRunId: null },
      atom,
      dependencies: [dependency],
      idempotencyKey: `mem001d2a-create-${harnessIndex}`,
    });
    await harness.memory.relationshipDecisions.decide(
      harness.maya.id,
      created.item.id,
      {
        contractVersion: "living_memory_relationship_decision.v1",
        decision: "accept",
        expectedItemVersion: 1,
        expectedRelationshipVersion: harness.relationshipVersion,
        idempotencyKey: `mem001d2a-accept-maya-${harnessIndex}`,
      },
    );
    const accepted = await harness.memory.relationshipDecisions.decide(
      harness.daniel.id,
      created.item.id,
      {
        contractVersion: "living_memory_relationship_decision.v1",
        decision: "accept",
        expectedItemVersion: 1,
        expectedRelationshipVersion: harness.relationshipVersion,
        idempotencyKey: `mem001d2a-accept-daniel-${harnessIndex}`,
      },
    );
    expect(accepted.governance.item).toMatchObject({
      state: "active",
      version: 2,
    });
    await harness.memory.projections.rebuild(
      harness.maya.id,
      {
        kind: "relationship_model",
        ownerUserId: null,
        relationshipId: harness.relationshipId,
      },
      `mem001d2a-projection-${harnessIndex}`,
    );
    return created.item.id;
  }

  async function activateCanonicalSharedEvidence(
    harness: Awaited<ReturnType<typeof createHarness>>,
  ) {
    const agreement = createAgreementService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => harness.currentTime,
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
      idempotencyKey: `mem001d2a-skip-agreement-${harnessIndex}`,
    });
    const activity = createActivityService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => harness.currentTime,
    });
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    await activity.start(harness.maya.id, harness.caseId, {
      expectedRoomVersion: room.roomVersion,
      expectedCatalogVersion: "activity_catalog_v1",
      expectedLatestAgreementVersion: room.agreement?.latestVersion ?? 0,
      expectedActiveAgreementVersion: null,
      expectedUnresolvedId: room.agreement?.latestUnresolved?.id ?? null,
      idempotencyKey: `mem001d2a-start-activity-${harnessIndex}`,
    });
    for (const actorUserId of [harness.maya.id, harness.daniel.id]) {
      await activity.submitPreference(actorUserId, harness.caseId, {
        expectedRoundVersion: 1,
        expectedCatalogVersion: "activity_catalog_v1",
        preference: "decline",
        candidateId: null,
        idempotencyKey: `mem001d2a-decline-${actorUserId.slice(0, 6)}-${harnessIndex}`,
      });
    }
    const outcomes = createOutcomeService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => harness.currentTime,
    });
    const initial = await outcomes.getOutcome(harness.maya.id, harness.caseId);
    const submitted = await outcomes.write(harness.maya.id, harness.caseId, {
      action: "submit",
      expectedOutcomeVersion: initial.version,
      expectedPromptSchemaVersion: "private_outcome_v1",
      answers: {
        feltHeard: "yes",
        accurateRepresentation: "partly",
        agreementRealistic: "yes",
        activityEffect: "helped",
        communicationBehavior: "yes",
        privateReflection: "D2A_PRIVATE_REFLECTION_CANARY",
        shareableInsightDraft:
          "A clear update when a shared plan changes helps me stay grounded.",
        privateSupportRequested: false,
      },
      idempotencyKey: `mem001d2a-submit-outcome-${harnessIndex}`,
    });
    const learning = createPrivateLearningService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => harness.currentTime,
    });
    if (!submitted.outcome.outcomeId)
      throw new Error("Expected submitted Outcome ID.");
    const generated = await learning.generate(harness.maya.id, harness.caseId, {
      expectedOutcomeId: submitted.outcome.outcomeId,
      expectedOutcomeVersion: submitted.outcome.version,
      idempotencyKey: `mem001d2a-private-draft-${harnessIndex}`,
    });
    const privateProposal = generated.learning.proposal;
    if (!privateProposal) throw new Error("Expected private proposal.");
    const shared = createSharedMemoryService({
      ...fixtureDecisionTokens,
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => harness.currentTime,
    });
    const created = await shared.createProposal(
      harness.maya.id,
      harness.caseId,
      {
        expectedPrivateProposalVersion: privateProposal.version,
        target: "durable_shared_perspective",
        idempotencyKey: `mem001d2a-shared-draft-${harnessIndex}`,
      },
    );
    const proposal = created.memory.private.proposal;
    if (!proposal) throw new Error("Expected Shared Memory proposal.");
    await shared.decideProposal(harness.maya.id, harness.caseId, proposal.id, {
      expectedProposalVersion: proposal.version,
      decision: "source_approve",
      idempotencyKey: `mem001d2a-source-approve-${harnessIndex}`,
    });
    const activated = await shared.decideProposal(
      harness.daniel.id,
      harness.caseId,
      proposal.id,
      {
        decisionToken: await readPartnerDecisionToken(
          shared,
          harness.daniel.id,
          harness.caseId,
          proposal.id,
        ),
        decision: "acknowledge",
        idempotencyKey: `mem001d2a-partner-acknowledge-${harnessIndex}`,
      },
    );
    const item = activated.memory.shared.items[0];
    if (!item) throw new Error("Expected canonical Shared Memory item.");
    return { item, shared };
  }

  function compileInput(harness: Awaited<ReturnType<typeof createHarness>>) {
    return {
      fixtureNamespace: harness.fixtureNamespace,
      relationshipId: harness.relationshipId,
      caseId: harness.caseId,
      roomId: harness.roomId,
      currentTime: harness.currentTime,
    };
  }

  async function invokeDirectMentionWithShadow(
    harness: Awaited<ReturnType<typeof createHarness>>,
    options: Readonly<{ beforeDispatch?: () => Promise<void> }> = {},
  ) {
    const before = await harness.room.getRoom(harness.maya.id, harness.caseId);
    const mentionId = randomUUID();
    const sent = await harness.room.sendMessage(
      harness.maya.id,
      harness.caseId,
      {
        text: "@Emorapy, help us reflect the current visible conversation.",
        clientMessageId: mentionId,
        expectedRoomVersion: before.roomVersion,
        facilitatorRequested: true,
        idempotencyKey: `mem001d2b-mention-${harnessIndex}`,
      },
    );
    const capturedRequests: unknown[] = [];
    const intervention = createSharedInterventionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => harness.currentTime,
      sharedRelationshipContextShadowMode: "observe",
      ...(options.beforeDispatch
        ? { beforeSourceTimeDispatch: options.beforeDispatch }
        : {}),
      modelAdapterFactory: (fixture) => {
        const adapter = createFakeModelAdapter({ fixture });
        return {
          invoke: async (request, signal, invocationOptions) => {
            capturedRequests.push(structuredClone(request));
            return adapter.invoke(request, signal, invocationOptions);
          },
        };
      },
    });
    const displayed = await intervention.request(
      harness.maya.id,
      harness.caseId,
      {
        directMentionMessageId: mentionId,
        expectedRoomVersion: sent.room.roomVersion,
        expectedCharterVersion: sent.room.charter.version,
        idempotencyKey: `mem001d2b-intervention-${harnessIndex}`,
      },
    );
    return { capturedRequests, displayed };
  }

  async function prepareDirectMention(
    harness: Awaited<ReturnType<typeof createHarness>>,
    provider: "fake" | "openai" = "fake",
  ) {
    const room = createRoomService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      cursorSecret: harness.cursorSecret,
      now: () => harness.currentTime,
      sharedExactLongHistoryModelProvider: provider,
      sharedRelationshipContextShadowMode: "candidate_fake",
    });
    const before = await room.getRoom(harness.maya.id, harness.caseId);
    const mentionId = randomUUID();
    const sent = await room.sendMessage(harness.maya.id, harness.caseId, {
      text: "@Emorapy, help us reflect the current visible conversation.",
      clientMessageId: mentionId,
      expectedRoomVersion: before.roomVersion,
      facilitatorRequested: true,
      idempotencyKey: `mem001d3b-mention-${harnessIndex}`,
    });
    return { mentionId, sent };
  }

  function createCandidateService(
    harness: Awaited<ReturnType<typeof createHarness>>,
    options: Readonly<{
      beforeDispatch?: () => Promise<void>;
      fixture?: "success" | "timeout";
      capturedRequests?: unknown[];
      provider?: "fake" | "openai";
    }> = {},
  ) {
    const capturedRequests = options.capturedRequests ?? [];
    return {
      capturedRequests,
      service: createSharedInterventionService({
        database: connection.database,
        fixtureNamespace: harness.fixtureNamespace,
        now: () => harness.currentTime,
        sharedRelationshipContextShadowMode: "candidate_fake",
        ...(options.beforeDispatch
          ? { beforeSourceTimeDispatch: options.beforeDispatch }
          : {}),
        ...(options.provider
          ? {
              sourceTimeRuntime: {
                mode: "enforced" as const,
                expectedCompatibilityRevision: 1 as const,
                selectorRevision: "ctx004a.v1" as const,
                modelProvider: options.provider,
              },
            }
          : {}),
        modelAdapterFactory: (fixture) => {
          const adapter = createFakeModelAdapter({
            fixture: options.fixture ?? fixture,
          });
          return {
            invoke: async (request, signal, invocationOptions) => {
              capturedRequests.push(structuredClone(request));
              return adapter.invoke(request, signal, invocationOptions);
            },
          };
        },
      }),
    };
  }

  it("[EMO-MEM-D2A-001] resolves one actor-free governed support entry without provider input", async () => {
    const harness = await createHarness();
    const itemId = await activateSupportPattern(harness);
    const result = await compileSharedRelationshipContextShadowUsing(
      connection.database,
      compileInput(harness),
    );
    expect(result.kind).toBe("compiled");
    if (result.kind !== "compiled") throw new Error("Expected compilation.");
    expect(result.compilation).toMatchObject({
      policyVersion: sharedRelationshipContextShadowPolicyVersion,
      relationshipId: harness.relationshipId,
      caseId: harness.caseId,
      roomId: harness.roomId,
      evidenceIndexedCount: 0,
      evidenceOmittedCount: 0,
      supportEligibleCount: 1,
      supportOmittedCount: 0,
    });
    expect(result.compilation.sharedEvidence).toEqual([]);
    expect(result.compilation.relationshipSupport).toMatchObject([
      {
        ordinal: 0,
        itemId,
        itemVersion: 2,
        sensitivity: "moderate",
      },
    ]);
    expect(
      await reauthorizeSharedRelationshipContextShadowUsing(
        connection.database,
        compileInput(harness),
        result.compilation,
      ),
    ).toBe(true);
  });

  it("[EMO-MEM-D2A-002] fails closed for absent projection and wrong Room scope", async () => {
    const harness = await createHarness();
    await expect(
      compileSharedRelationshipContextShadowUsing(
        connection.database,
        compileInput(harness),
      ),
    ).resolves.toEqual({ kind: "unavailable", reason: "projection_absent" });
    await expect(
      compileSharedRelationshipContextShadowUsing(connection.database, {
        ...compileInput(harness),
        roomId: randomUUID(),
      }),
    ).resolves.toEqual({ kind: "unavailable", reason: "room_scope_invalid" });
  });

  it("[EMO-MEM-D2A-003] invalidates reauthorization after either participant withdraws memory authority", async () => {
    const harness = await createHarness();
    await activateSupportPattern(harness);
    const initial = await compileSharedRelationshipContextShadowUsing(
      connection.database,
      compileInput(harness),
    );
    if (initial.kind !== "compiled") throw new Error("Expected compilation.");
    await harness.memory.authority.decide(harness.daniel.id, {
      decision: "withdraw",
      contractVersion: "living_memory_service_consent.v1",
      expectedVersion: 1,
      idempotencyKey: `mem001d2a-withdraw-daniel-${harnessIndex}`,
    });
    await expect(
      reauthorizeSharedRelationshipContextShadowUsing(
        connection.database,
        compileInput(harness),
        initial.compilation,
      ),
    ).resolves.toBe(false);
    await expect(
      compileSharedRelationshipContextShadowUsing(
        connection.database,
        compileInput(harness),
      ),
    ).resolves.toEqual({
      kind: "unavailable",
      reason: "authority_unavailable",
    });
  });

  it("[EMO-MEM-D2A-004] keeps canonical Shared evidence separate from Relationship support and omits withdrawn evidence", async () => {
    const harness = await createHarness();
    const supportItemId = await activateSupportPattern(harness);
    const { item: evidenceItem, shared } =
      await activateCanonicalSharedEvidence(harness);
    await harness.memory.projections.rebuild(
      harness.maya.id,
      {
        kind: "relationship_model",
        ownerUserId: null,
        relationshipId: harness.relationshipId,
      },
      `mem001d2a-two-lane-projection-${harnessIndex}`,
    );
    const initial = await compileSharedRelationshipContextShadowUsing(
      connection.database,
      compileInput(harness),
    );
    if (initial.kind !== "compiled") {
      throw new Error(`Expected compilation; received ${initial.reason}.`);
    }
    expect(initial.compilation).toMatchObject({
      evidenceIndexedCount: 1,
      evidenceOmittedCount: 0,
      supportEligibleCount: 1,
      supportOmittedCount: 0,
      sharedEvidence: [{ itemId: evidenceItem.id, itemVersion: 1 }],
      relationshipSupport: [{ itemId: supportItemId, itemVersion: 2 }],
    });
    await shared.withdrawItem(
      harness.maya.id,
      harness.caseId,
      evidenceItem.id,
      {
        expectedItemVersion: evidenceItem.version,
        idempotencyKey: `mem001d2a-withdraw-evidence-${harnessIndex}`,
      },
    );
    await expect(
      reauthorizeSharedRelationshipContextShadowUsing(
        connection.database,
        compileInput(harness),
        initial.compilation,
      ),
    ).resolves.toBe(false);
    const reduced = await compileSharedRelationshipContextShadowUsing(
      connection.database,
      compileInput(harness),
    );
    expect(reduced.kind).toBe("compiled");
    if (reduced.kind !== "compiled") throw new Error("Expected compilation.");
    expect(reduced.compilation).toMatchObject({
      evidenceIndexedCount: 1,
      evidenceOmittedCount: 1,
      sharedEvidence: [],
      relationshipSupport: [{ itemId: supportItemId, itemVersion: 2 }],
    });
  });

  it("[EMO-MEM-D2B-001] records three matched attempt-scoped shadow phases without changing the model request", async () => {
    const harness = await createHarness();
    const supportItemId = await activateSupportPattern(harness);
    const { capturedRequests, displayed } =
      await invokeDirectMentionWithShadow(harness);
    expect(displayed.result.message.authorType).toBe("shared_facilitator");
    expect(capturedRequests).toHaveLength(1);
    const request = capturedRequests[0];
    const requestDigest = hashSharedRelationshipContextShadowRequest(request);
    const receipts = await connection.database
      .select()
      .from(livingMemorySharedContextShadowReceipts)
      .where(
        eq(
          livingMemorySharedContextShadowReceipts.fixtureNamespace,
          harness.fixtureNamespace,
        ),
      );
    expect(receipts).toHaveLength(3);
    expect(
      receipts
        .map((receipt) => ({
          phase: receipt.phase,
          outcome: receipt.outcome,
          attemptNumber: receipt.attemptNumber,
          requestDigest: receipt.requestDigest,
        }))
        .sort((left, right) => left.phase.localeCompare(right.phase)),
    ).toEqual([
      {
        phase: "dispatch",
        outcome: "matched",
        attemptNumber: 1,
        requestDigest,
      },
      {
        phase: "publication",
        outcome: "matched",
        attemptNumber: 1,
        requestDigest,
      },
      {
        phase: "selection",
        outcome: "compiled",
        attemptNumber: 1,
        requestDigest,
      },
    ]);
    const selectionReceipt = receipts.find(
      (receipt) => receipt.phase === "selection",
    );
    if (!selectionReceipt) throw new Error("Expected selection receipt.");
    const dependencies = await connection.database
      .select()
      .from(livingMemorySharedContextShadowDependencies)
      .where(
        eq(
          livingMemorySharedContextShadowDependencies.receiptId,
          selectionReceipt.id,
        ),
      );
    expect(dependencies).toMatchObject([
      {
        ordinal: 0,
        lane: "relationship_support",
        sourceAuthority: "living_memory",
        sourceId: supportItemId,
        sourceVersion: 2,
      },
    ]);
    expect(JSON.stringify(request)).not.toContain(
      "Invite a brief check of the visible change before discussing options.",
    );
    expect(JSON.stringify(request)).not.toContain("relationshipSupport");
  });

  it("[EMO-MEM-D2B-002] keeps direct Mention available while all shadow phases report an absent projection", async () => {
    const harness = await createHarness();
    const { capturedRequests, displayed } =
      await invokeDirectMentionWithShadow(harness);
    expect(displayed.result.message.authorType).toBe("shared_facilitator");
    expect(capturedRequests).toHaveLength(1);
    const receipts = await connection.database
      .select({
        phase: livingMemorySharedContextShadowReceipts.phase,
        outcome: livingMemorySharedContextShadowReceipts.outcome,
        reasonCode: livingMemorySharedContextShadowReceipts.reasonCode,
      })
      .from(livingMemorySharedContextShadowReceipts)
      .where(
        eq(
          livingMemorySharedContextShadowReceipts.fixtureNamespace,
          harness.fixtureNamespace,
        ),
      );
    expect(receipts).toHaveLength(3);
    expect(receipts.every((receipt) => receipt.outcome === "unavailable")).toBe(
      true,
    );
    expect(
      receipts.every((receipt) => receipt.reasonCode === "projection_absent"),
    ).toBe(true);
  });

  it("[EMO-MEM-D2B-003] observes authority reduction without withholding the unchanged direct-Mention result", async () => {
    const harness = await createHarness();
    await activateSupportPattern(harness);
    const { capturedRequests, displayed } = await invokeDirectMentionWithShadow(
      harness,
      {
        beforeDispatch: async () => {
          await harness.memory.authority.decide(harness.daniel.id, {
            decision: "withdraw",
            contractVersion: "living_memory_service_consent.v1",
            expectedVersion: 1,
            idempotencyKey: `mem001d2b-withdraw-before-dispatch-${harnessIndex}`,
          });
        },
      },
    );
    expect(displayed.result.message.authorType).toBe("shared_facilitator");
    expect(capturedRequests).toHaveLength(1);
    const receipts = await connection.database
      .select({
        phase: livingMemorySharedContextShadowReceipts.phase,
        outcome: livingMemorySharedContextShadowReceipts.outcome,
        reasonCode: livingMemorySharedContextShadowReceipts.reasonCode,
      })
      .from(livingMemorySharedContextShadowReceipts)
      .where(
        eq(
          livingMemorySharedContextShadowReceipts.fixtureNamespace,
          harness.fixtureNamespace,
        ),
      );
    expect(receipts).toEqual(
      expect.arrayContaining([
        {
          phase: "selection",
          outcome: "compiled",
          reasonCode: "selection_compiled",
        },
        {
          phase: "dispatch",
          outcome: "unavailable",
          reasonCode: "authority_unavailable",
        },
        {
          phase: "publication",
          outcome: "unavailable",
          reasonCode: "authority_unavailable",
        },
      ]),
    );
  });

  it("[EMO-MEM-D3B-001] publishes one fake p2 candidate with exact Shared Memory readback and non-evidence Relationship support", async () => {
    const harness = await createHarness();
    await activateSupportPattern(harness);
    const { item: evidenceItem } =
      await activateCanonicalSharedEvidence(harness);
    await harness.memory.projections.rebuild(
      harness.maya.id,
      {
        kind: "relationship_model",
        ownerUserId: null,
        relationshipId: harness.relationshipId,
      },
      `mem001d3b-two-lane-projection-${harnessIndex}`,
    );
    const { mentionId, sent } = await prepareDirectMention(harness);
    const { service, capturedRequests } = createCandidateService(harness);
    const displayed = await service.request(harness.maya.id, harness.caseId, {
      directMentionMessageId: mentionId,
      expectedRoomVersion: sent.room.roomVersion,
      expectedCharterVersion: sent.room.charter.version,
      idempotencyKey: `mem001d3b-intervention-${harnessIndex}`,
    });

    expect(capturedRequests).toHaveLength(1);
    expect(capturedRequests[0]).toMatchObject({
      taskId: "AI-SHR-CONVERSE-001",
      promptVersion: "p2",
      relationshipSupportContext: {
        role: "non_evidence_relationship_support",
        disclosurePolicy: "do_not_quote_cite_or_treat_as_evidence",
        entries: [{ sensitivity: "moderate" }],
      },
      sourceManifest: expect.arrayContaining([
        expect.objectContaining({
          sourceId: `shared_memory:${evidenceItem.id}:v${evidenceItem.version}`,
          sourceVersion: evidenceItem.version,
          authority: evidenceItem.authority,
        }),
      ]),
    });
    expect(displayed.result.message.intervention.sources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceId: `shared_memory:${evidenceItem.id}:v${evidenceItem.version}`,
          authority: evidenceItem.authority,
          usedInResponse: true,
        }),
      ]),
    );
    expect(displayed.result.message.intervention.contextBoundary).toContain(
      "Relationship support could shape delivery but was not evidence",
    );
    const [operation] = await connection.database
      .select({ promptVersion: aiInterventions.promptVersion })
      .from(aiInterventions)
      .where(
        and(
          eq(aiInterventions.fixtureNamespace, harness.fixtureNamespace),
          eq(aiInterventions.directMentionMessageId, mentionId),
        ),
      )
      .limit(1);
    expect(operation?.promptVersion).toBe("p2");
    const receipts = await connection.database
      .select({
        phase: livingMemorySharedContextShadowReceipts.phase,
        outcome: livingMemorySharedContextShadowReceipts.outcome,
        requestDigest: livingMemorySharedContextShadowReceipts.requestDigest,
      })
      .from(livingMemorySharedContextShadowReceipts)
      .where(
        eq(
          livingMemorySharedContextShadowReceipts.fixtureNamespace,
          harness.fixtureNamespace,
        ),
      );
    expect(receipts).toHaveLength(3);
    expect(receipts.map((receipt) => receipt.outcome)).toEqual(
      expect.arrayContaining(["compiled", "matched", "matched"]),
    );
    expect(new Set(receipts.map((receipt) => receipt.requestDigest)).size).toBe(
      1,
    );
    expect(receipts[0]!.requestDigest).toBe(
      hashSharedRelationshipContextShadowRequest(capturedRequests[0]),
    );
  });

  it("[EMO-MEM-D3B-002] commits a pre-exposure denial and performs zero adapter calls after Relationship authority reduction", async () => {
    const harness = await createHarness();
    await activateSupportPattern(harness);
    const { mentionId, sent } = await prepareDirectMention(harness);
    const { service, capturedRequests } = createCandidateService(harness, {
      beforeDispatch: async () => {
        await harness.memory.authority.decide(harness.daniel.id, {
          decision: "withdraw",
          contractVersion: "living_memory_service_consent.v1",
          expectedVersion: 1,
          idempotencyKey: `mem001d3b-withdraw-before-dispatch-${harnessIndex}`,
        });
      },
    });
    await expect(
      service.request(harness.maya.id, harness.caseId, {
        directMentionMessageId: mentionId,
        expectedRoomVersion: sent.room.roomVersion,
        expectedCharterVersion: sent.room.charter.version,
        idempotencyKey: `mem001d3b-intervention-${harnessIndex}`,
      }),
    ).rejects.toMatchObject({ code: "model_unavailable" });
    expect(capturedRequests).toEqual([]);
    const receipts = await connection.database
      .select({
        phase: livingMemorySharedContextShadowReceipts.phase,
        outcome: livingMemorySharedContextShadowReceipts.outcome,
      })
      .from(livingMemorySharedContextShadowReceipts)
      .where(
        eq(
          livingMemorySharedContextShadowReceipts.fixtureNamespace,
          harness.fixtureNamespace,
        ),
      );
    expect(receipts).toEqual(
      expect.arrayContaining([
        { phase: "selection", outcome: "compiled" },
        { phase: "dispatch", outcome: "unavailable" },
      ]),
    );
    expect(receipts.some((receipt) => receipt.phase === "publication")).toBe(
      false,
    );
  });

  it("[EMO-MEM-D3B-003] rejects the constructor-only candidate before preparation when the provider is not fake", async () => {
    const harness = await createHarness();
    await activateSupportPattern(harness);
    await expect(prepareDirectMention(harness, "openai")).rejects.toMatchObject(
      {
        code: "model_unavailable",
        currentState: "relationship_candidate_fake_only",
      },
    );
    const operations = await connection.database
      .select({ id: aiInterventions.id })
      .from(aiInterventions)
      .where(eq(aiInterventions.fixtureNamespace, harness.fixtureNamespace));
    expect(operations).toEqual([]);
  });

  it("[EMO-MEM-D3B-004] never re-executes a dispatched candidate under the same Mention after a withheld result", async () => {
    const harness = await createHarness();
    await activateSupportPattern(harness);
    const { mentionId, sent } = await prepareDirectMention(harness);
    const first = createCandidateService(harness, { fixture: "timeout" });
    await expect(
      first.service.request(harness.maya.id, harness.caseId, {
        directMentionMessageId: mentionId,
        expectedRoomVersion: sent.room.roomVersion,
        expectedCharterVersion: sent.room.charter.version,
        idempotencyKey: `mem001d3b-first-${harnessIndex}`,
      }),
    ).rejects.toMatchObject({ code: "delivery_unknown", retryable: false });
    expect(first.capturedRequests).toHaveLength(1);

    const second = createCandidateService(harness);
    await expect(
      second.service.request(harness.maya.id, harness.caseId, {
        directMentionMessageId: mentionId,
        expectedRoomVersion: sent.room.roomVersion,
        expectedCharterVersion: sent.room.charter.version,
        idempotencyKey: `mem001d3b-second-${harnessIndex}`,
      }),
    ).rejects.toMatchObject({ code: "delivery_unknown", retryable: false });
    expect(second.capturedRequests).toEqual([]);
  });

  it("[EMO-MEM-D3B-005] permits one fresh compilation after a pre-exposure unavailable result with no dispatch receipt", async () => {
    const harness = await createHarness();
    const { mentionId, sent } = await prepareDirectMention(harness);
    const first = createCandidateService(harness);
    const firstInput = {
      directMentionMessageId: mentionId,
      expectedRoomVersion: sent.room.roomVersion,
      expectedCharterVersion: sent.room.charter.version,
      idempotencyKey: `mem001d3b-unavailable-first-${harnessIndex}`,
    } as const;
    await expect(
      first.service.request(harness.maya.id, harness.caseId, firstInput),
    ).rejects.toMatchObject({ code: "model_unavailable" });
    await expect(
      first.service.request(harness.maya.id, harness.caseId, firstInput),
    ).rejects.toMatchObject({ code: "model_unavailable" });
    expect(first.capturedRequests).toEqual([]);

    await activateSupportPattern(harness);
    const currentRoom = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    const second = createCandidateService(harness);
    const displayed = await second.service.request(
      harness.maya.id,
      harness.caseId,
      {
        ...firstInput,
        expectedRoomVersion: currentRoom.roomVersion,
        idempotencyKey: `mem001d3b-unavailable-second-${harnessIndex}`,
      },
    );
    expect(displayed.result.message.authorType).toBe("shared_facilitator");
    expect(second.capturedRequests).toHaveLength(1);
    const operations = await connection.database
      .select({
        id: aiInterventions.id,
        promptVersion: aiInterventions.promptVersion,
      })
      .from(aiInterventions)
      .where(
        and(
          eq(aiInterventions.fixtureNamespace, harness.fixtureNamespace),
          eq(aiInterventions.directMentionMessageId, mentionId),
        ),
      );
    expect(operations).toHaveLength(1);
    expect(operations[0]?.promptVersion).toBe("p2");
  });
});
