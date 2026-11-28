import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, count, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import {
  livingMemoryItemVersions,
  livingMemoryProjectionVersions,
  operationReceipts,
  personalContextItemVersions,
  relationships,
} from "@/server/data/schema";
import { createLivingMemoryService } from "@/server/domain/living-memory/living-memory-service";
import { createPersonalContextService } from "@/server/domain/personal-context/personal-context-service";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { createRelationshipService } from "@/server/domain/relationship/relationship-service";
import type { ApplicationError } from "@/shared/contracts/application-error";
import type {
  LivingMemoryAtom,
  LivingMemoryDependency,
} from "@/shared/contracts/living-memory";

import { createActiveRoomHarness } from "./support/active-room-harness";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

describe("MEM-001B living-memory persistence kernel", () => {
  let connection: DatabaseConnection;
  const environment = parseDatabaseEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-living-memory-${randomUUID()}`;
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
    const [maya, daniel] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!maya || !daniel) throw new Error("Expected fictional principals.");
    let currentTime = new Date("2026-08-10T10:00:00.000Z");
    const relationshipService = createRelationshipService({
      database: connection.database,
      fixtureNamespace,
      now: () => currentTime,
    });
    const proposal = await relationshipService.createProposal(maya.id, {
      inviteeUserId: daniel.id,
      neutralLabel: "Maya and Daniel",
      expiresAt: new Date("2026-08-17T10:00:00.000Z"),
      idempotencyKey: `memory_link_${harnessIndex}`,
    });
    await relationshipService.decideProposal(maya.id, proposal.proposal.id, {
      proposalVersion: 1,
      expectedVersion: 1,
      decision: "accept",
    });
    const accepted = await relationshipService.decideProposal(
      daniel.id,
      proposal.proposal.id,
      {
        proposalVersion: 1,
        expectedVersion: 1,
        decision: "accept",
      },
    );
    const relationshipId = accepted.proposal.relationshipId;
    if (!relationshipId) throw new Error("Expected linked Relationship.");
    const memory = createLivingMemoryService({
      database: connection.database,
      fixtureNamespace,
      enabled: true,
      now: () => currentTime,
    });
    return {
      daniel,
      fixtureNamespace,
      maya,
      memory,
      relationshipId,
      setTime(value: Date) {
        currentTime = value;
      },
    };
  }

  async function grant(
    memory: ReturnType<typeof createLivingMemoryService>,
    userId: string,
    key: string,
  ) {
    return memory.authority.decide(userId, {
      decision: "grant",
      contractVersion: "living_memory_service_consent.v1",
      idempotencyKey: key,
    });
  }

  function ownerAtom(
    overrides: Partial<LivingMemoryAtom> = {},
  ): LivingMemoryAtom {
    return {
      statement: "I prefer a short pause before suggestions.",
      supportImplication:
        "Acknowledge the current message before offering one bounded option.",
      memoryClass: "support_preference",
      sensitivity: "low",
      assertionAuthority: "owner_self_statement",
      timeHorizon: "semantic",
      confidencePermille: 1000,
      sourceDiversity: 1,
      purposes: ["private_support", "personal_model_maintenance"],
      consumers: ["private_support_compiler", "personal_model_compiler"],
      providerExposure: "eligible",
      reviewAt: null,
      expiresAt: null,
      ...overrides,
    };
  }

  async function privateSource(
    fixtureNamespace: string,
    ownerUserId: string,
  ): Promise<LivingMemoryDependency> {
    const privateConversation = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      privateLifecycleEnabled: true,
      cursorSecret:
        "mem001b-private-source-cursor-secret-with-sufficient-entropy",
    });
    const thread =
      await privateConversation.getOrCreateDailyThread(ownerUserId);
    const text = `Exact fictional owner source ${randomUUID()}.`;
    const appended = await privateConversation.appendHumanMessage(
      ownerUserId,
      thread.id,
      {
        text,
        clientMessageId: `mem001b-${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    return {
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
  }

  const ownerDirectOrigin = {
    kind: "owner_direct",
    privateModelRunId: null,
  } as const;

  it("keeps the runtime default-off and grants exact versioned authority idempotently", async () => {
    const { fixtureNamespace, maya } = await createHarness();
    const disabled = createLivingMemoryService({
      database: connection.database,
      fixtureNamespace,
      enabled: false,
    });
    expect(await disabled.readActor(maya.id)).toMatchObject({
      featureState: "disabled",
      items: [],
    });
    await expect(
      disabled.authority.decide(maya.id, {
        decision: "grant",
        contractVersion: "living_memory_service_consent.v1",
        idempotencyKey: "disabled_grant_memory",
      }),
    ).rejects.toMatchObject({
      code: "forbidden",
    } satisfies Partial<ApplicationError>);

    const enabled = createLivingMemoryService({
      database: connection.database,
      fixtureNamespace,
      enabled: true,
    });
    const first = await grant(enabled, maya.id, "authority_grant_maya");
    const replay = await grant(enabled, maya.id, "authority_grant_maya");
    expect(first.authority).toMatchObject({ state: "granted", version: 1 });
    expect(replay.receipt.idempotencyStatus).toBe("replayed");
  });

  it("[EMO-MEM-C1-001][EMO-MEM-C1-002] saves one exact human Private message and invalidates it in the same future-use withdrawal", async () => {
    const { fixtureNamespace, maya, memory } = await createHarness();
    await grant(memory, maya.id, "authority_grant_direct_save");
    const privateConversation = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      privateLifecycleEnabled: true,
      cursorSecret:
        "mem001c1-direct-save-cursor-secret-with-sufficient-entropy",
    });
    const thread = await privateConversation.getOrCreateDailyThread(maya.id);
    const text = "I prefer one question at a time when I feel overwhelmed.";
    const appended = await privateConversation.appendHumanMessage(
      maya.id,
      thread.id,
      {
        text,
        clientMessageId: "mem001c1-direct-save-message",
        expectedThreadVersion: thread.version,
      },
    );
    const message = appended.thread.messages.find(
      (candidate) => candidate.id === appended.messageId,
    );
    if (!message) throw new Error("Expected exact human Private message.");

    const saveInput = {
      expectedThreadId: appended.thread.id,
      expectedMessageVersion: message.version,
      expectedFutureModelUseVersion: message.futureModelUseVersion,
      expectedEligibilityEpoch: appended.thread.eligibilityEpoch,
      memoryClass: "support_preference" as const,
      sensitivity: "moderate" as const,
      timeHorizon: "semantic" as const,
      reviewAt: null,
      expiresAt: null,
      idempotencyKey: "mem001c1_save_exact_private_message",
    };
    const saved = await memory.direct.savePrivateMessage(
      maya.id,
      message.id,
      saveInput,
    );
    const replay = await memory.direct.savePrivateMessage(
      maya.id,
      message.id,
      saveInput,
    );
    expect(replay.receipt.idempotencyStatus).toBe("replayed");
    expect(saved.item).toMatchObject({
      state: "active",
      atom: {
        statement: text,
        assertionAuthority: "owner_self_statement",
        providerExposure: "eligible",
      },
      dependencies: [
        {
          sourceKind: "private_message",
          sourceId: message.id,
          sourceVersion: message.version,
        },
      ],
    });

    await privateConversation.withdrawMessageFutureUse(
      maya.id,
      message.id,
      {
        effectPreviewVersion:
          "private_message_future_use_withdrawal_effect_preview.v1",
        expectedThreadId: appended.thread.id,
        expectedMessageVersion: message.version,
        expectedFutureModelUseState: "eligible",
        expectedFutureModelUseVersion: message.futureModelUseVersion,
        expectedEligibilityEpoch: appended.thread.eligibilityEpoch,
      },
      "mem001c1_withdraw_exact_private_message",
    );
    expect(await memory.items.read(maya.id, saved.item.id)).toMatchObject({
      state: "invalidated",
      version: 2,
    });
  });

  it("[EMO-MEM-C1-002] keeps ordinary future-use withdrawal free of empty memory receipts", async () => {
    const { fixtureNamespace, maya } = await createHarness();
    const privateConversation = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      privateLifecycleEnabled: true,
      cursorSecret:
        "mem001c1-empty-closure-cursor-secret-with-sufficient-entropy",
    });
    const thread = await privateConversation.getOrCreateDailyThread(maya.id);
    const appended = await privateConversation.appendHumanMessage(
      maya.id,
      thread.id,
      {
        text: "This message has no living-memory dependent.",
        clientMessageId: "mem001c1-empty-source-message",
        expectedThreadVersion: thread.version,
      },
    );
    const message = appended.thread.messages.find(
      (candidate) => candidate.id === appended.messageId,
    );
    if (!message) throw new Error("Expected exact human Private message.");

    await privateConversation.withdrawMessageFutureUse(
      maya.id,
      message.id,
      {
        effectPreviewVersion:
          "private_message_future_use_withdrawal_effect_preview.v1",
        expectedThreadId: appended.thread.id,
        expectedMessageVersion: message.version,
        expectedFutureModelUseState: "eligible",
        expectedFutureModelUseVersion: message.futureModelUseVersion,
        expectedEligibilityEpoch: appended.thread.eligibilityEpoch,
      },
      "mem001c1_withdraw_without_memory",
    );
    const [memoryReceiptCount] = await connection.database
      .select({ value: count() })
      .from(operationReceipts)
      .where(
        and(
          eq(operationReceipts.fixtureNamespace, fixtureNamespace),
          eq(
            operationReceipts.commandType,
            "living_memory.source.invalidate_dependents",
          ),
          eq(operationReceipts.targetId, message.id),
        ),
      );
    expect(Number(memoryReceiptCount?.value)).toBe(0);
  });

  it("isolates owners and persists immutable correction versions", async () => {
    const { fixtureNamespace, maya, daniel, memory } = await createHarness();
    await grant(memory, maya.id, "authority_grant_owner_a");
    const source = await privateSource(fixtureNamespace, maya.id);
    await expect(
      memory.items.create(maya.id, {
        target: {
          scope: "owner_private",
          ownerUserId: maya.id,
          subjectUserId: maya.id,
          relationshipId: null,
        },
        state: "active",
        versionOrigin: ownerDirectOrigin,
        atom: ownerAtom(),
        dependencies: [{ ...source, sourceContentHash: "0".repeat(64) }],
        idempotencyKey: "memory_reject_unbound_hash",
      }),
    ).rejects.toMatchObject({
      code: "forbidden",
    } satisfies Partial<ApplicationError>);
    const created = await memory.items.create(maya.id, {
      target: {
        scope: "owner_private",
        ownerUserId: maya.id,
        subjectUserId: maya.id,
        relationshipId: null,
      },
      state: "active",
      versionOrigin: ownerDirectOrigin,
      atom: ownerAtom(),
      dependencies: [source],
      idempotencyKey: "memory_create_owner_a",
    });
    await expect(
      memory.items.read(daniel.id, created.item.id),
    ).rejects.toMatchObject({
      code: "not_found",
    } satisfies Partial<ApplicationError>);
    const corrected = await memory.items.change(maya.id, created.item.id, {
      action: "correct",
      expectedVersion: 1,
      atom: ownerAtom({
        statement: "I prefer acknowledgment before suggestions.",
      }),
      dependencies: [source],
      idempotencyKey: "memory_correct_owner_a",
    });
    expect(corrected.item).toMatchObject({ version: 2, state: "active" });
    const [versions] = await connection.database
      .select({ value: count() })
      .from(livingMemoryItemVersions)
      .where(eq(livingMemoryItemVersions.itemId, created.item.id));
    expect(Number(versions?.value)).toBe(2);
  });

  it("rejects model-extracted inference without one exact validated model run", async () => {
    const { fixtureNamespace, maya, memory } = await createHarness();
    await grant(memory, maya.id, "authority_grant_inference");
    const primary = await privateSource(fixtureNamespace, maya.id);
    const corroborating = {
      ...(await privateSource(fixtureNamespace, maya.id)),
      role: "corroborating_source" as const,
    };
    const atom = ownerAtom({
      assertionAuthority: "provisional_inference",
      confidencePermille: 700,
      sourceDiversity: 2,
    });
    await expect(
      memory.items.create(maya.id, {
        target: {
          scope: "owner_private",
          ownerUserId: maya.id,
          subjectUserId: maya.id,
          relationshipId: null,
        },
        state: "provisional",
        versionOrigin: {
          kind: "private_model_extracted",
          privateModelRunId: randomUUID(),
        },
        atom,
        dependencies: [primary, corroborating],
        idempotencyKey: "memory_create_inference",
      }),
    ).rejects.toMatchObject({
      code: "forbidden",
    } satisfies Partial<ApplicationError>);
  });

  it("rejects a historical Private AI message as living-memory source authority", async () => {
    const { fixtureNamespace, maya, memory } = await createHarness();
    await grant(memory, maya.id, "authority_grant_private_ai_source");
    const privateConversation = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      privateLifecycleEnabled: true,
      cursorSecret: "mem001b-private-ai-cursor-secret-with-sufficient-entropy",
    });
    const thread = await privateConversation.getOrCreateDailyThread(maya.id);
    const human = await privateConversation.appendHumanMessage(
      maya.id,
      thread.id,
      {
        text: "I want to understand this fictional event.",
        clientMessageId: "mem001b-private-ai-trigger",
        expectedThreadVersion: thread.version,
      },
    );
    const completed = await privateConversation.runPrivateReflection(
      maya.id,
      thread.id,
      human.messageId,
    );
    const privateAi = completed.messages.find(
      (message) => message.authorType === "private_ai",
    );
    if (!privateAi) throw new Error("Expected one fictional Private AI reply.");

    await expect(
      memory.items.create(maya.id, {
        target: {
          scope: "owner_private",
          ownerUserId: maya.id,
          subjectUserId: maya.id,
          relationshipId: null,
        },
        state: "active",
        versionOrigin: ownerDirectOrigin,
        atom: ownerAtom(),
        dependencies: [
          {
            sourceKind: "private_message",
            sourceId: privateAi.id,
            sourceVersion: privateAi.version,
            sourceContentHash: createHash("sha256")
              .update(privateAi.content, "utf8")
              .digest("hex"),
            sourceOwnerUserId: maya.id,
            relationshipId: null,
            role: "primary_source",
          },
        ],
        idempotencyKey: "memory_reject_private_ai_source",
      }),
    ).rejects.toMatchObject({
      code: "forbidden",
    } satisfies Partial<ApplicationError>);
  });

  it("adapts legacy memory without copying and deduplicates a shadowed dependency", async () => {
    const { fixtureNamespace, maya, memory } = await createHarness();
    await grant(memory, maya.id, "authority_grant_legacy");
    const personalContext = createPersonalContextService({
      database: connection.database,
      fixtureNamespace,
    });
    const preference = await personalContext.create(maya.id, {
      kind: "directness",
      value: "gentle",
      idempotencyKey: "legacy_context_directness",
    });
    const [legacyVersion] = await connection.database
      .select()
      .from(personalContextItemVersions)
      .where(
        and(
          eq(personalContextItemVersions.itemId, preference.item.id),
          eq(personalContextItemVersions.version, 1),
        ),
      )
      .limit(1);
    if (!legacyVersion) throw new Error("Expected legacy context version.");
    const initial = await memory.projections.rebuild(
      maya.id,
      {
        kind: "personal_model",
        ownerUserId: maya.id,
        relationshipId: null,
      },
      "projection_with_legacy",
    );
    expect(initial.projection.snapshot.entries).toContainEqual(
      expect.objectContaining({
        sourceAuthority: "legacy_personal_context",
        sourceId: preference.item.id,
      }),
    );

    await memory.items.create(maya.id, {
      target: {
        scope: "owner_private",
        ownerUserId: maya.id,
        subjectUserId: maya.id,
        relationshipId: null,
      },
      state: "active",
      versionOrigin: ownerDirectOrigin,
      atom: ownerAtom(),
      dependencies: [
        {
          sourceKind: "legacy_personal_context",
          sourceId: preference.item.id,
          sourceVersion: preference.item.version,
          sourceContentHash: legacyVersion.contentHash,
          sourceOwnerUserId: maya.id,
          relationshipId: null,
          role: "primary_source",
        },
      ],
      idempotencyKey: "memory_shadow_legacy",
    });
    const rebuilt = await memory.projections.rebuild(
      maya.id,
      {
        kind: "personal_model",
        ownerUserId: maya.id,
        relationshipId: null,
      },
      "projection_deduplicate_legacy",
    );
    expect(
      rebuilt.projection.snapshot.entries.filter(
        (entry) => entry.sourceId === preference.item.id,
      ),
    ).toHaveLength(0);
    expect(
      rebuilt.projection.snapshot.entries.filter(
        (entry) => entry.sourceAuthority === "living_memory",
      ),
    ).toHaveLength(1);
  });

  it("invalidates exact source dependents and makes derived projections stale", async () => {
    const { fixtureNamespace, maya, memory } = await createHarness();
    await grant(memory, maya.id, "authority_grant_invalidation");
    const source = await privateSource(fixtureNamespace, maya.id);
    const item = await memory.items.create(maya.id, {
      target: {
        scope: "owner_private",
        ownerUserId: maya.id,
        subjectUserId: maya.id,
        relationshipId: null,
      },
      state: "active",
      versionOrigin: ownerDirectOrigin,
      atom: ownerAtom(),
      dependencies: [source],
      idempotencyKey: "memory_for_source_invalidation",
    });
    const projection = await memory.projections.rebuild(
      maya.id,
      {
        kind: "personal_model",
        ownerUserId: maya.id,
        relationshipId: null,
      },
      "projection_before_invalidation",
    );
    const invalidated = await memory.items.invalidateForSourceMutation(
      maya.id,
      {
        sourceKind: source.sourceKind,
        sourceId: source.sourceId,
        previousVersion: source.sourceVersion,
        previousContentHash: source.sourceContentHash,
        mutation: "withdrawn",
        idempotencyKey: "invalidate_exact_source",
      },
    );
    expect(invalidated.invalidatedItemIds).toEqual([item.item.id]);
    expect(await memory.items.read(maya.id, item.item.id)).toMatchObject({
      state: "invalidated",
      version: 2,
    });
    expect(
      await memory.projections.read(maya.id, projection.projection.id),
    ).toMatchObject({ state: "stale", version: 2 });
  });

  it("requires bilateral authority for Relationship memory and closes owner data on withdrawal", async () => {
    const { fixtureNamespace, maya, daniel, memory, relationshipId } =
      await createHarness();
    await grant(memory, maya.id, "authority_grant_bilateral_a");
    const active = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now: new Date("2026-08-10T10:00:00.000Z"),
      keyPrefix: `mem001b-room-${harnessIndex}`,
      relationshipAlreadyLinked: true,
    });
    const mentionRoom = await active.room.getRoom(
      active.maya.id,
      active.caseId,
    );
    const proposed = await active.room.proposeCharter(
      active.maya.id,
      active.caseId,
      {
        mode: "guide",
        triggerIds: ["clarify_fact_perspective_boundary"],
        expectedRoomVersion: mentionRoom.roomVersion,
        expectedEffectiveCharterVersion: mentionRoom.charter.version,
        expectedPendingCharterVersion: null,
        idempotencyKey: `mem001b-guide-${harnessIndex}`,
      },
    );
    const guided = await active.room.decideCharter(
      active.daniel.id,
      active.caseId,
      proposed.room.pendingCharter!.version,
      {
        decision: "approve",
        expectedRoomVersion: proposed.room.roomVersion,
        expectedEffectiveCharterVersion: mentionRoom.charter.version,
        expectedPendingCharterVersion: proposed.room.pendingCharter!.version,
        idempotencyKey: `mem001b-guide-approve-${harnessIndex}`,
      },
    );
    const sharedText = "Let us pause before choosing the next shared step.";
    const sharedMessageId = randomUUID();
    await active.room.sendMessage(active.maya.id, active.caseId, {
      text: sharedText,
      clientMessageId: sharedMessageId,
      expectedRoomVersion: guided.room.roomVersion,
      facilitatorRequested: false,
      idempotencyKey: `mem001b-shared-source-${harnessIndex}`,
    });
    const sharedDependency: LivingMemoryDependency = {
      sourceKind: "room_message",
      sourceId: sharedMessageId,
      sourceVersion: 1,
      sourceContentHash: createHash("sha256")
        .update(sharedText, "utf8")
        .digest("hex"),
      sourceOwnerUserId: maya.id,
      relationshipId,
      role: "primary_source",
    };
    await expect(
      memory.items.create(maya.id, {
        target: {
          scope: "relationship",
          ownerUserId: null,
          subjectUserId: null,
          relationshipId,
        },
        state: "provisional",
        versionOrigin: ownerDirectOrigin,
        atom: ownerAtom({
          memoryClass: "relationship_support_pattern",
          assertionAuthority: "shared_visible_observation",
          purposes: ["relationship_model_maintenance"],
          consumers: ["relationship_model_compiler"],
        }),
        dependencies: [sharedDependency],
        idempotencyKey: "relationship_memory_one_consent",
      }),
    ).rejects.toMatchObject({
      code: "consent_required",
    } satisfies Partial<ApplicationError>);
    await grant(memory, daniel.id, "authority_grant_bilateral_b");
    const relationshipItem = await memory.items.create(maya.id, {
      target: {
        scope: "relationship",
        ownerUserId: null,
        subjectUserId: null,
        relationshipId,
      },
      state: "provisional",
      versionOrigin: ownerDirectOrigin,
      atom: ownerAtom({
        memoryClass: "relationship_support_pattern",
        assertionAuthority: "shared_visible_observation",
        purposes: ["relationship_model_maintenance"],
        consumers: ["relationship_model_compiler"],
      }),
      dependencies: [sharedDependency],
      idempotencyKey: "relationship_memory_two_consents",
    });
    expect(
      await memory.items.read(daniel.id, relationshipItem.item.id),
    ).toMatchObject({ scope: "relationship", state: "provisional" });

    const capsule = active.mayaPath.exactCapsule;
    const capsuleItem = await memory.items.create(maya.id, {
      target: {
        scope: "relationship",
        ownerUserId: null,
        subjectUserId: maya.id,
        relationshipId,
      },
      state: "provisional",
      versionOrigin: ownerDirectOrigin,
      atom: ownerAtom({
        memoryClass: "unresolved_hypothesis",
        assertionAuthority: "shared_visible_observation",
        purposes: ["relationship_model_maintenance"],
        consumers: ["relationship_model_compiler"],
      }),
      dependencies: [
        {
          sourceKind: "context_capsule",
          sourceId: capsule.id,
          sourceVersion: capsule.version,
          sourceContentHash: createHash("sha256")
            .update(capsule.exactText, "utf8")
            .digest("hex"),
          sourceOwnerUserId: maya.id,
          relationshipId,
          role: "primary_source",
        },
      ],
      idempotencyKey: "relationship_memory_capsule_source",
    });
    expect(capsuleItem.item).toMatchObject({
      scope: "relationship",
      state: "provisional",
    });

    const ownerItem = await memory.items.create(maya.id, {
      target: {
        scope: "owner_private",
        ownerUserId: maya.id,
        subjectUserId: maya.id,
        relationshipId: null,
      },
      state: "active",
      versionOrigin: ownerDirectOrigin,
      atom: ownerAtom(),
      dependencies: [await privateSource(fixtureNamespace, maya.id)],
      idempotencyKey: "owner_memory_before_withdrawal",
    });
    await memory.projections.rebuild(
      maya.id,
      {
        kind: "personal_model",
        ownerUserId: maya.id,
        relationshipId: null,
      },
      "owner_projection_before_withdrawal",
    );
    const withdrawn = await memory.authority.decide(maya.id, {
      decision: "withdraw",
      contractVersion: "living_memory_service_consent.v1",
      expectedVersion: 1,
      idempotencyKey: "authority_withdraw_owner_a",
    });
    expect(withdrawn).toMatchObject({
      authority: { state: "withdrawn", version: 2 },
      invalidatedItemCount: 1,
    });
    expect(await memory.items.read(maya.id, ownerItem.item.id)).toMatchObject({
      state: "invalidated",
    });
    const staleVersions = await connection.database
      .select({ value: count() })
      .from(livingMemoryProjectionVersions)
      .where(eq(livingMemoryProjectionVersions.state, "stale"));
    expect(Number(staleVersions[0]?.value)).toBeGreaterThan(0);
  });

  it("activates an actor-free Relationship support pattern only from two current exact-version decisions", async () => {
    const { fixtureNamespace, maya, daniel, memory, relationshipId } =
      await createHarness();
    await grant(memory, maya.id, `mem001d1a-grant-maya-${harnessIndex}`);
    await grant(memory, daniel.id, `mem001d1a-grant-daniel-${harnessIndex}`);
    const active = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now: new Date("2026-08-10T10:00:00.000Z"),
      keyPrefix: `mem001d1a-room-${harnessIndex}`,
      relationshipAlreadyLinked: true,
    });
    const room = await active.room.getRoom(active.maya.id, active.caseId);
    const exactText =
      "When plans change, pause and check what each person heard.";
    const messageId = randomUUID();
    await active.room.sendMessage(active.maya.id, active.caseId, {
      text: exactText,
      clientMessageId: messageId,
      expectedRoomVersion: room.roomVersion,
      facilitatorRequested: false,
      idempotencyKey: `mem001d1a-source-${harnessIndex}`,
    });
    const dependency: LivingMemoryDependency = {
      sourceKind: "room_message",
      sourceId: messageId,
      sourceVersion: 1,
      sourceContentHash: createHash("sha256")
        .update(exactText, "utf8")
        .digest("hex"),
      sourceOwnerUserId: maya.id,
      relationshipId,
      role: "primary_source",
    };
    const relationshipAtom = ownerAtom({
      statement: "When a shared plan changes, pause before proposing a fix.",
      supportImplication:
        "Invite both participants to check what changed before discussing options.",
      memoryClass: "relationship_support_pattern",
      assertionAuthority: "shared_visible_observation",
      purposes: ["relationship_model_maintenance", "shared_support_adaptation"],
      consumers: [
        "relationship_model_compiler",
        "shared_relationship_support_compiler",
        "relationship_support_advisor",
      ],
      reviewAt: "2026-11-10T10:00:00.000Z",
    });
    const created = await memory.items.create(maya.id, {
      target: {
        scope: "relationship",
        ownerUserId: null,
        subjectUserId: null,
        relationshipId,
      },
      state: "provisional",
      versionOrigin: ownerDirectOrigin,
      atom: relationshipAtom,
      dependencies: [dependency],
      idempotencyKey: `mem001d1a-create-${harnessIndex}`,
    });
    await expect(
      memory.items.change(maya.id, created.item.id, {
        action: "promote",
        expectedVersion: 1,
        idempotencyKey: `mem001d1a-generic-promote-${harnessIndex}`,
      }),
    ).rejects.toMatchObject({
      code: "invalid_transition",
    } satisfies Partial<ApplicationError>);
    await expect(
      memory.items.change(daniel.id, created.item.id, {
        action: "reject",
        expectedVersion: 1,
        idempotencyKey: `mem001d1a-generic-reject-${harnessIndex}`,
      }),
    ).rejects.toMatchObject({
      code: "invalid_transition",
    } satisfies Partial<ApplicationError>);
    const [relationship] = await connection.database
      .select({ version: relationships.version })
      .from(relationships)
      .where(eq(relationships.id, relationshipId))
      .limit(1);
    if (!relationship) throw new Error("Expected current Relationship.");

    const first = await memory.relationshipDecisions.decide(
      maya.id,
      created.item.id,
      {
        contractVersion: "living_memory_relationship_decision.v1",
        decision: "accept",
        expectedItemVersion: 1,
        expectedRelationshipVersion: relationship.version,
        idempotencyKey: `mem001d1a-accept-maya-v1-${harnessIndex}`,
      },
    );
    expect(first.governance).toMatchObject({
      item: { state: "provisional", version: 1 },
      resolution: null,
    });
    expect(first.governance.decisions).toHaveLength(1);

    await memory.authority.decide(maya.id, {
      decision: "withdraw",
      contractVersion: "living_memory_service_consent.v1",
      expectedVersion: 1,
      idempotencyKey: `mem001d1a-withdraw-maya-${harnessIndex}`,
    });
    await memory.authority.decide(maya.id, {
      decision: "regrant",
      contractVersion: "living_memory_service_consent.v1",
      expectedVersion: 2,
      idempotencyKey: `mem001d1a-regrant-maya-${harnessIndex}`,
    });
    const second = await memory.relationshipDecisions.decide(
      daniel.id,
      created.item.id,
      {
        contractVersion: "living_memory_relationship_decision.v1",
        decision: "accept",
        expectedItemVersion: 1,
        expectedRelationshipVersion: relationship.version,
        idempotencyKey: `mem001d1a-accept-daniel-${harnessIndex}`,
      },
    );
    expect(second.governance).toMatchObject({
      item: { state: "provisional", version: 1 },
      resolution: null,
    });

    const resolved = await memory.relationshipDecisions.decide(
      maya.id,
      created.item.id,
      {
        contractVersion: "living_memory_relationship_decision.v1",
        decision: "accept",
        expectedItemVersion: 1,
        expectedRelationshipVersion: relationship.version,
        idempotencyKey: `mem001d1a-accept-maya-v3-${harnessIndex}`,
      },
    );
    expect(resolved.governance).toMatchObject({
      item: { state: "active", version: 2 },
      resolution: {
        proposalVersion: 1,
        resultingVersion: 2,
        outcome: "accepted",
      },
    });
    expect(resolved.governance.resolution?.decisionIds).toHaveLength(2);
    await expect(
      memory.items.change(daniel.id, created.item.id, {
        action: "correct",
        expectedVersion: 2,
        atom: {
          ...relationshipAtom,
          statement: "One person changed the active joint pattern.",
        },
        dependencies: [dependency],
        idempotencyKey: `mem001d1a-active-correct-${harnessIndex}`,
      }),
    ).rejects.toMatchObject({
      code: "invalid_transition",
    } satisfies Partial<ApplicationError>);
    const replayed = await memory.relationshipDecisions.decide(
      maya.id,
      created.item.id,
      {
        contractVersion: "living_memory_relationship_decision.v1",
        decision: "accept",
        expectedItemVersion: 1,
        expectedRelationshipVersion: relationship.version,
        idempotencyKey: `mem001d1a-accept-maya-v3-${harnessIndex}`,
      },
    );
    expect(replayed.receipt.idempotencyStatus).toBe("replayed");

    const rejectedCandidate = await memory.items.create(daniel.id, {
      target: {
        scope: "relationship",
        ownerUserId: null,
        subjectUserId: null,
        relationshipId,
      },
      state: "provisional",
      versionOrigin: ownerDirectOrigin,
      atom: {
        ...relationshipAtom,
        statement: "Use a long checklist before discussing any change.",
      },
      dependencies: [dependency],
      idempotencyKey: `mem001d1a-create-decline-${harnessIndex}`,
    });
    const declined = await memory.relationshipDecisions.decide(
      maya.id,
      rejectedCandidate.item.id,
      {
        contractVersion: "living_memory_relationship_decision.v1",
        decision: "decline",
        expectedItemVersion: 1,
        expectedRelationshipVersion: relationship.version,
        idempotencyKey: `mem001d1a-decline-${harnessIndex}`,
      },
    );
    expect(declined.governance).toMatchObject({
      item: { state: "rejected", version: 2 },
      resolution: { outcome: "declined" },
    });
    expect(declined.governance.resolution?.decisionIds).toHaveLength(1);

    const projection = await memory.projections.rebuild(
      daniel.id,
      {
        kind: "relationship_model",
        ownerUserId: null,
        relationshipId,
      },
      `mem001d1a-projection-${harnessIndex}`,
    );
    expect(projection.projection.snapshot.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sourceId: created.item.id }),
      ]),
    );
    expect(
      projection.projection.snapshot.entries.some(
        (entry) => entry.sourceId === rejectedCandidate.item.id,
      ),
    ).toBe(false);

    const consentWithdrawal = await memory.authority.decide(daniel.id, {
      decision: "withdraw",
      contractVersion: "living_memory_service_consent.v1",
      expectedVersion: 1,
      idempotencyKey: `mem001d1a-withdraw-daniel-${harnessIndex}`,
    });
    expect(consentWithdrawal.staleRelationshipProjectionCount).toBe(1);
    expect(
      await memory.projections.read(daniel.id, projection.projection.id),
    ).toMatchObject({ state: "stale" });

    const withdrawn = await memory.items.change(maya.id, created.item.id, {
      action: "withdraw",
      expectedVersion: 2,
      idempotencyKey: `mem001d1a-withdraw-pattern-${harnessIndex}`,
    });
    expect(withdrawn.item).toMatchObject({ state: "withdrawn", version: 3 });
  });
});
