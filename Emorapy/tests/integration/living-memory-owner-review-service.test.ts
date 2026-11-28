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
  operationReceipts,
  privateMessages,
  privateModelRuns,
} from "@/server/data/schema";
import { createLivingMemoryService } from "@/server/domain/living-memory/living-memory-service";
import { createPersonalContextService } from "@/server/domain/personal-context/personal-context-service";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import type { ApplicationError } from "@/shared/contracts/application-error";
import type {
  LivingMemoryAtom,
  LivingMemoryDependency,
} from "@/shared/contracts/living-memory";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

describe("MEM-001C3A owner review and Personal Model projection", () => {
  let connection: DatabaseConnection;
  const environment = parseDatabaseEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-memory-review-${randomUUID()}`;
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
    if (!maya || !daniel) throw new Error("Expected fictional participants.");
    let currentTime = new Date("2026-08-10T14:00:00.000Z");
    const memory = createLivingMemoryService({
      database: connection.database,
      fixtureNamespace,
      enabled: true,
      now: () => currentTime,
    });
    await memory.authority.decide(maya.id, {
      decision: "grant",
      contractVersion: "living_memory_service_consent.v1",
      idempotencyKey: `memc3a_grant_${harnessIndex}`,
    });
    await memory.authority.decide(daniel.id, {
      decision: "grant",
      contractVersion: "living_memory_service_consent.v1",
      idempotencyKey: `memc3a_grant_daniel_${harnessIndex}`,
    });
    return {
      daniel,
      fixtureNamespace,
      maya,
      memory,
      setTime(value: Date) {
        currentTime = value;
      },
    };
  }

  async function privateSource(
    fixtureNamespace: string,
    ownerUserId: string,
    text: string,
  ): Promise<LivingMemoryDependency> {
    const privateConversation = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace,
      privateLifecycleEnabled: true,
      cursorSecret:
        "mem001c3a-private-source-cursor-secret-with-sufficient-entropy",
    });
    const thread =
      await privateConversation.getOrCreateDailyThread(ownerUserId);
    const appended = await privateConversation.appendHumanMessage(
      ownerUserId,
      thread.id,
      {
        text,
        clientMessageId: `memc3a-${randomUUID()}`,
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

  function atom(statement: string): LivingMemoryAtom {
    return {
      statement,
      supportImplication:
        "Pause and reflect the owner before offering options.",
      memoryClass: "support_preference",
      sensitivity: "moderate",
      assertionAuthority: "owner_self_statement",
      timeHorizon: "semantic",
      confidencePermille: 850,
      sourceDiversity: 1,
      purposes: ["private_support", "personal_model_maintenance"],
      consumers: ["private_support_compiler", "personal_model_compiler"],
      providerExposure: "eligible",
      reviewAt: null,
      expiresAt: null,
    };
  }

  async function provisional(
    harness: Awaited<ReturnType<typeof createHarness>>,
    label: string,
  ) {
    const statement = `Fictional provisional ${label}.`;
    return harness.memory.items.create(harness.maya.id, {
      target: {
        scope: "owner_private",
        ownerUserId: harness.maya.id,
        subjectUserId: harness.maya.id,
        relationshipId: null,
      },
      state: "provisional",
      versionOrigin: { kind: "owner_direct", privateModelRunId: null },
      atom: atom(statement),
      dependencies: [
        await privateSource(
          harness.fixtureNamespace,
          harness.maya.id,
          statement,
        ),
      ],
      idempotencyKey: `memc3a_create_${label}_${harnessIndex}`,
    });
  }

  async function inferredProvisional(
    harness: Awaited<ReturnType<typeof createHarness>>,
  ) {
    const primary = await privateSource(
      harness.fixtureNamespace,
      harness.maya.id,
      "I often need time before choosing a next step.",
    );
    const corroborating = {
      ...(await privateSource(
        harness.fixtureNamespace,
        harness.maya.id,
        "Today I also need a pause before deciding.",
      )),
      role: "corroborating_source" as const,
    };
    const [sourceMessage] = await connection.database
      .select({ threadId: privateMessages.threadId })
      .from(privateMessages)
      .where(eq(privateMessages.id, primary.sourceId))
      .limit(1);
    if (!sourceMessage) throw new Error("Expected inferred source message.");
    const runId = randomUUID();
    const completedAt = new Date("2026-08-10T14:00:00.000Z");
    await connection.database.insert(privateModelRuns).values({
      id: runId,
      threadId: sourceMessage.threadId,
      ownerUserId: harness.maya.id,
      sourceMessageId: primary.sourceId,
      taskId: "AI-PRI-MEMORY-001",
      taskVersion: "1.0.0",
      promptVersion: "p1",
      schemaVersion: "1",
      idempotencyKey: `memc3a_inferred_run_${harnessIndex}`,
      inputManifestHash: createHash("sha256")
        .update("memc3a-inferred-manifest", "utf8")
        .digest("hex"),
      status: "validated",
      failureKind: null,
      returnedModel: "fake/emorapy-memory-v1",
      latencyMs: 1,
      createdAt: completedAt,
      startedAt: completedAt,
      completedAt,
      fixtureNamespace: harness.fixtureNamespace,
    });
    return harness.memory.items.create(harness.maya.id, {
      target: {
        scope: "owner_private",
        ownerUserId: harness.maya.id,
        subjectUserId: harness.maya.id,
        relationshipId: null,
      },
      state: "provisional",
      versionOrigin: {
        kind: "private_model_extracted",
        privateModelRunId: runId,
      },
      atom: {
        ...atom("I may need a pause before making decisions."),
        assertionAuthority: "provisional_inference",
        confidencePermille: 650,
        sourceDiversity: 2,
      },
      dependencies: [primary, corroborating],
      idempotencyKey: `memc3a_inferred_item_${harnessIndex}`,
    });
  }

  it("[EMO-MEM-C3A-001] atomically confirms, corrects, and explicitly rejects owner proposals", async () => {
    const harness = await createHarness();
    const confirm = await provisional(harness, "confirm");
    const correct = await provisional(harness, "correct");
    const reject = await provisional(harness, "reject");
    const inferred = await inferredProvisional(harness);
    const projection = await harness.memory.projections.rebuild(
      harness.maya.id,
      {
        kind: "personal_model",
        ownerUserId: harness.maya.id,
        relationshipId: null,
      },
      "memc3a_projection_before_review",
    );
    expect(projection.projection).toMatchObject({
      state: "current",
      snapshot: { entries: [] },
    });

    const batch = {
      contractVersion: "living_memory_owner_review.v1" as const,
      decisions: [
        {
          itemId: confirm.item.id,
          expectedVersion: 1,
          decision: "confirm" as const,
        },
        {
          itemId: correct.item.id,
          expectedVersion: 1,
          decision: "correct" as const,
          statement: "I need a brief pause before practical suggestions.",
          supportImplication:
            "Reflect the feeling, allow a pause, then ask before suggesting.",
          memoryClass: "need" as const,
          timeHorizon: "semantic" as const,
          reviewAt: null,
          expiresAt: null,
        },
        {
          itemId: reject.item.id,
          expectedVersion: 1,
          decision: "reject" as const,
        },
        {
          itemId: inferred.item.id,
          expectedVersion: 1,
          decision: "confirm" as const,
        },
      ],
    };
    const reviewed = await harness.memory.ownerReview.reviewBatch(
      harness.maya.id,
      batch,
      "memc3a_review_three_proposals",
    );
    const replay = await harness.memory.ownerReview.reviewBatch(
      harness.maya.id,
      batch,
      "memc3a_review_three_proposals",
    );
    expect(reviewed.items.map((item) => item.state)).toEqual([
      "active",
      "active",
      "rejected",
      "active",
    ]);
    expect(reviewed.items[1]).toMatchObject({
      version: 3,
      versionOrigin: { kind: "owner_direct", privateModelRunId: null },
      atom: {
        statement: "I need a brief pause before practical suggestions.",
        memoryClass: "need",
        sensitivity: "moderate",
        assertionAuthority: "owner_self_statement",
        confidencePermille: 1_000,
      },
    });
    expect(replay.receipt.idempotencyStatus).toBe("replayed");
    expect(reviewed.items[3]).toMatchObject({
      version: 3,
      versionOrigin: { kind: "owner_direct", privateModelRunId: null },
      atom: {
        statement: "I may need a pause before making decisions.",
        assertionAuthority: "owner_self_statement",
        confidencePermille: 1_000,
      },
    });
    expect(
      await harness.memory.projections.read(
        harness.maya.id,
        projection.projection.id,
      ),
    ).toMatchObject({ state: "stale", version: 2 });
  });

  it("[EMO-MEM-C3A-002] rolls back the complete batch when one exact version is stale", async () => {
    const harness = await createHarness();
    const items = [
      await provisional(harness, "atomic-a"),
      await provisional(harness, "atomic-b"),
    ].sort((left, right) => left.item.id.localeCompare(right.item.id));
    await expect(
      harness.memory.ownerReview.reviewBatch(
        harness.maya.id,
        {
          contractVersion: "living_memory_owner_review.v1",
          decisions: [
            {
              itemId: items[0]!.item.id,
              expectedVersion: 1,
              decision: "confirm",
            },
            {
              itemId: items[1]!.item.id,
              expectedVersion: 99,
              decision: "confirm",
            },
          ],
        },
        "memc3a_atomic_stale_batch",
      ),
    ).rejects.toMatchObject({
      code: "stale_version",
    } satisfies Partial<ApplicationError>);
    for (const item of items) {
      expect(
        await harness.memory.items.read(harness.maya.id, item.item.id),
      ).toMatchObject({ state: "provisional", version: 1 });
    }
    const [batchReceipts] = await connection.database
      .select({ value: count() })
      .from(operationReceipts)
      .where(
        and(
          eq(operationReceipts.fixtureNamespace, harness.fixtureNamespace),
          eq(operationReceipts.commandType, "living_memory.owner_review.batch"),
        ),
      );
    expect(Number(batchReceipts?.value)).toBe(0);
  });

  it("[EMO-MEM-C3A-003] prefers exact living content while retaining non-identical legacy context", async () => {
    const harness = await createHarness();
    const personalContext = createPersonalContextService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
    });
    const duplicate = await personalContext.create(harness.maya.id, {
      kind: "directness",
      value: "gentle",
      idempotencyKey: "memc3a_legacy_duplicate",
    });
    const retained = await personalContext.create(harness.maya.id, {
      kind: "support_mode",
      value: "listen_first",
      idempotencyKey: "memc3a_legacy_retained",
    });
    await harness.memory.items.create(harness.maya.id, {
      target: {
        scope: "owner_private",
        ownerUserId: harness.maya.id,
        subjectUserId: harness.maya.id,
        relationshipId: null,
      },
      state: "active",
      versionOrigin: { kind: "owner_direct", privateModelRunId: null },
      atom: atom(duplicate.item.ownerFacingLabel),
      dependencies: [
        await privateSource(
          harness.fixtureNamespace,
          harness.maya.id,
          duplicate.item.ownerFacingLabel,
        ),
      ],
      idempotencyKey: "memc3a_exact_content_living_item",
    });
    const sidecarOnly = await harness.memory.items.create(harness.maya.id, {
      target: {
        scope: "owner_private",
        ownerUserId: harness.maya.id,
        subjectUserId: harness.maya.id,
        relationshipId: null,
      },
      state: "active",
      versionOrigin: { kind: "owner_direct", privateModelRunId: null },
      atom: {
        ...atom("Use this only in an owner-private Shared sidecar."),
        purposes: ["owner_private_shared_sidecar"],
        consumers: ["owner_private_sidecar"],
      },
      dependencies: [
        await privateSource(
          harness.fixtureNamespace,
          harness.maya.id,
          "Use this only in an owner-private Shared sidecar.",
        ),
      ],
      idempotencyKey: "memc3a_sidecar_only_living_item",
    });

    const rebuilt = await harness.memory.projections.rebuild(
      harness.maya.id,
      {
        kind: "personal_model",
        ownerUserId: harness.maya.id,
        relationshipId: null,
      },
      "memc3a_exact_content_projection",
    );
    expect(
      rebuilt.projection.snapshot.entries.filter(
        (entry) => entry.statement === duplicate.item.ownerFacingLabel,
      ),
    ).toEqual([expect.objectContaining({ sourceAuthority: "living_memory" })]);
    expect(rebuilt.projection.snapshot.entries).toContainEqual(
      expect.objectContaining({
        sourceAuthority: "legacy_personal_context",
        sourceId: retained.item.id,
      }),
    );
    expect(rebuilt.projection.snapshot.entries).not.toContainEqual(
      expect.objectContaining({
        sourceAuthority: "living_memory",
        sourceId: sidecarOnly.item.id,
      }),
    );
  });

  it("[EMO-MEM-C3A-004] blocks expired admission while preserving an explicit terminal rejection", async () => {
    const harness = await createHarness();
    const statement = "I may need this support only for this afternoon.";
    const item = await harness.memory.items.create(harness.maya.id, {
      target: {
        scope: "owner_private",
        ownerUserId: harness.maya.id,
        subjectUserId: harness.maya.id,
        relationshipId: null,
      },
      state: "provisional",
      versionOrigin: { kind: "owner_direct", privateModelRunId: null },
      atom: {
        ...atom(statement),
        timeHorizon: "episodic",
        reviewAt: "2026-08-10T14:30:00.000Z",
        expiresAt: "2026-08-10T15:00:00.000Z",
      },
      dependencies: [
        await privateSource(
          harness.fixtureNamespace,
          harness.maya.id,
          statement,
        ),
      ],
      idempotencyKey: `memc3a_expiring_item_${harnessIndex}`,
    });
    harness.setTime(new Date("2026-08-10T16:00:00.000Z"));

    await expect(
      harness.memory.ownerReview.reviewBatch(
        harness.maya.id,
        {
          contractVersion: "living_memory_owner_review.v1",
          decisions: [
            {
              itemId: item.item.id,
              expectedVersion: 1,
              decision: "confirm",
            },
          ],
        },
        "memc3a_expired_confirm",
      ),
    ).rejects.toMatchObject({
      code: "invalid_transition",
    } satisfies Partial<ApplicationError>);

    const rejected = await harness.memory.ownerReview.reviewBatch(
      harness.maya.id,
      {
        contractVersion: "living_memory_owner_review.v1",
        decisions: [
          {
            itemId: item.item.id,
            expectedVersion: 1,
            decision: "reject",
          },
        ],
      },
      "memc3a_expired_reject",
    );
    expect(rejected.items[0]).toMatchObject({ state: "rejected", version: 2 });
  });

  it("[EMO-MEM-C3A-005] rolls back when a batch contains an already-active item", async () => {
    const harness = await createHarness();
    const provisionalItem = await provisional(harness, "active-rollback");
    const activeStatement = "This memory is already active.";
    const activeItem = await harness.memory.items.create(harness.maya.id, {
      target: {
        scope: "owner_private",
        ownerUserId: harness.maya.id,
        subjectUserId: harness.maya.id,
        relationshipId: null,
      },
      state: "active",
      versionOrigin: { kind: "owner_direct", privateModelRunId: null },
      atom: atom(activeStatement),
      dependencies: [
        await privateSource(
          harness.fixtureNamespace,
          harness.maya.id,
          activeStatement,
        ),
      ],
      idempotencyKey: `memc3a_active_item_${harnessIndex}`,
    });

    await expect(
      harness.memory.ownerReview.reviewBatch(
        harness.maya.id,
        {
          contractVersion: "living_memory_owner_review.v1",
          decisions: [
            {
              itemId: provisionalItem.item.id,
              expectedVersion: 1,
              decision: "confirm",
            },
            {
              itemId: activeItem.item.id,
              expectedVersion: 1,
              decision: "confirm",
            },
          ],
        },
        "memc3a_active_member_rollback",
      ),
    ).rejects.toMatchObject({
      code: "stale_version",
    } satisfies Partial<ApplicationError>);
    expect(
      await harness.memory.items.read(harness.maya.id, provisionalItem.item.id),
    ).toMatchObject({ state: "provisional", version: 1 });
  });

  it("[EMO-MEM-C3A-006] does not reveal another owner's provisional item", async () => {
    const harness = await createHarness();
    const statement = "Daniel prefers a pause before suggestions.";
    const foreignItem = await harness.memory.items.create(harness.daniel.id, {
      target: {
        scope: "owner_private",
        ownerUserId: harness.daniel.id,
        subjectUserId: harness.daniel.id,
        relationshipId: null,
      },
      state: "provisional",
      versionOrigin: { kind: "owner_direct", privateModelRunId: null },
      atom: atom(statement),
      dependencies: [
        await privateSource(
          harness.fixtureNamespace,
          harness.daniel.id,
          statement,
        ),
      ],
      idempotencyKey: `memc3a_foreign_item_${harnessIndex}`,
    });

    await expect(
      harness.memory.ownerReview.reviewBatch(
        harness.maya.id,
        {
          contractVersion: "living_memory_owner_review.v1",
          decisions: [
            {
              itemId: foreignItem.item.id,
              expectedVersion: 1,
              decision: "confirm",
            },
          ],
        },
        "memc3a_foreign_owner_review",
      ),
    ).rejects.toMatchObject({
      code: "not_found",
    } satisfies Partial<ApplicationError>);
  });
});
