import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  livingMemoryEnvelopeGenerationAttempts,
  livingMemoryEnvelopeGenerationDependencies,
  livingMemoryEnvelopeGenerationEnvelopes,
  livingMemoryEnvelopeGenerationLanes,
  livingMemoryEnvelopeGenerationSets,
  repairCases,
} from "@/server/data/schema";
import { createLivingMemoryService } from "@/server/domain/living-memory/living-memory-service";
import { createLivingMemorySharedPersonalizationAuthorityService } from "@/server/domain/living-memory/living-memory-shared-personalization-authority-service";
import { createLivingMemorySupportEnvelopePreparationService } from "@/server/domain/living-memory/living-memory-support-envelope-preparation-service";
import { compileLivingMemorySupportEnvelopeSourceSet } from "@/server/domain/living-memory/living-memory-support-envelope-source-compiler";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import type {
  LivingMemoryAtom,
  LivingMemoryDependency,
} from "@/shared/contracts/living-memory";

import { createActiveRoomHarness } from "./support/active-room-harness";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

describe("MEM-001E1B2B1A support-envelope preparation persistence", () => {
  let connection: DatabaseConnection;
  const environment = parseDatabaseEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-mem-e1b2b1a-${randomUUID()}`;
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
    let currentTime = new Date("2026-08-10T12:00:00.000Z");
    const active = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now: currentTime,
      keyPrefix: `mem-e1b2b1a-${harnessIndex}`,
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
        idempotencyKey: `mem_e1b2b1a_memory_${harnessIndex}_${index}`,
      });
      await personalization.decide(userId, repairCase.relationshipId, {
        decision: "grant",
        contractVersion: "shared_personalization.v1",
        idempotencyKey: `mem_e1b2b1a_personalization_${harnessIndex}_${index}`,
      });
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
        `mem_e1b2b1a_personal_projection_${harnessIndex}_${index}`,
      );
    }
    await memory.projections.rebuild(
      active.maya.id,
      {
        kind: "relationship_model",
        ownerUserId: null,
        relationshipId: repairCase.relationshipId,
      },
      `mem_e1b2b1a_relationship_projection_${harnessIndex}`,
    );
    const compilerOptions = {
      database: connection.database,
      fixtureNamespace,
      authority: personalization,
    };
    return {
      ...active,
      compilerOptions,
      fixtureNamespace,
      memory,
      personalization,
      preparation: createLivingMemorySupportEnvelopePreparationService({
        ...base,
        authority: personalization,
      }),
      relationshipId: repairCase.relationshipId,
      currentTime() {
        return currentTime;
      },
      setTime(value: Date) {
        currentTime = value;
      },
    };
  }

  async function compile(harness: Awaited<ReturnType<typeof createHarness>>) {
    const result = await compileLivingMemorySupportEnvelopeSourceSet(
      harness.compilerOptions,
      harness.relationshipId,
      harness.currentTime(),
    );
    if (result.kind !== "compiled") throw new Error("Expected compilation.");
    return result.compilation;
  }

  function ownerAtom(statement: string): LivingMemoryAtom {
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
    };
  }

  async function addOwnerMemory(
    harness: Awaited<ReturnType<typeof createHarness>>,
    ownerUserId: string,
    statement: string,
  ) {
    const conversation = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      privateLifecycleEnabled: true,
      cursorSecret:
        "mem-e1b2b1a-private-source-cursor-secret-with-sufficient-entropy",
    });
    const thread = await conversation.getOrCreateDailyThread(ownerUserId);
    const message = await conversation.appendHumanMessage(
      ownerUserId,
      thread.id,
      {
        text: statement,
        clientMessageId: `mem-e1b2b1a-${randomUUID()}`,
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
    await harness.memory.items.create(ownerUserId, {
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
      idempotencyKey: `mem_e1b2b1a_owner_${harnessIndex}_${randomUUID()}`,
    });
    await harness.memory.projections.rebuild(
      ownerUserId,
      {
        kind: "personal_model",
        ownerUserId,
        relationshipId: null,
      },
      `mem_e1b2b1a_owner_projection_${harnessIndex}_${randomUUID()}`,
    );
  }

  it("[EMO-MEM-ENVELOPE-PREP-001] persists an all-neutral set as complete but never current or published", async () => {
    const harness = await createHarness();
    const compilation = await compile(harness);
    const reserved = await harness.preparation.reserve({
      compilation,
      idempotencyKey: `mem_e1b2b1a_neutral_${harnessIndex}`,
    });
    expect(reserved).toMatchObject({
      state: "complete_unpublished",
      idempotencyStatus: "created",
    });
    const [sets, lanes, envelopes, dependencies, attempts] = await Promise.all([
      connection.database
        .select()
        .from(livingMemoryEnvelopeGenerationSets)
        .where(
          eq(livingMemoryEnvelopeGenerationSets.id, reserved.generationSetId),
        ),
      connection.database
        .select()
        .from(livingMemoryEnvelopeGenerationLanes)
        .where(
          eq(
            livingMemoryEnvelopeGenerationLanes.generationSetId,
            reserved.generationSetId,
          ),
        ),
      connection.database
        .select()
        .from(livingMemoryEnvelopeGenerationEnvelopes)
        .where(
          eq(
            livingMemoryEnvelopeGenerationEnvelopes.generationSetId,
            reserved.generationSetId,
          ),
        ),
      connection.database
        .select()
        .from(livingMemoryEnvelopeGenerationDependencies)
        .innerJoin(
          livingMemoryEnvelopeGenerationLanes,
          eq(
            livingMemoryEnvelopeGenerationLanes.id,
            livingMemoryEnvelopeGenerationDependencies.laneId,
          ),
        )
        .where(
          eq(
            livingMemoryEnvelopeGenerationLanes.generationSetId,
            reserved.generationSetId,
          ),
        ),
      connection.database
        .select()
        .from(livingMemoryEnvelopeGenerationAttempts)
        .where(
          eq(
            livingMemoryEnvelopeGenerationAttempts.generationSetId,
            reserved.generationSetId,
          ),
        ),
    ]);
    expect(sets).toHaveLength(1);
    expect(
      lanes
        .sort((left, right) => left.ordinal - right.ordinal)
        .map((lane) => lane.state),
    ).toEqual(["neutral_complete", "neutral_complete", "neutral_complete"]);
    expect(envelopes).toHaveLength(3);
    expect(dependencies).toHaveLength(0);
    expect(attempts).toHaveLength(0);
    expect(JSON.stringify({ sets, lanes, envelopes })).not.toContain(
      "statement",
    );
  });

  it("[EMO-MEM-ENVELOPE-PREP-002] stores exact identities without raw text and terminalizes a failed pre-dispatch attempt", async () => {
    const harness = await createHarness();
    const privateText =
      "Please never reveal this exact private source sentence outside its owner lane.";
    await addOwnerMemory(harness, harness.maya.id, privateText);
    const compilation = await compile(harness);
    const reserved = await harness.preparation.reserve({
      compilation,
      idempotencyKey: `mem_e1b2b1a_non_neutral_${harnessIndex}`,
    });
    expect(reserved.state).toBe("preparing");
    const participantIndex = compilation.participantBundles.findIndex(
      (bundle) => bundle.ownerUserId === harness.maya.id,
    ) as 0 | 1;
    const attempt = await harness.preparation.reserveAttempt({
      generationSetId: reserved.generationSetId,
      laneOrdinal: participantIndex,
      requestDigest: createHash("sha256")
        .update("content-free-advisor-request", "utf8")
        .digest("hex"),
    });
    expect(attempt).toMatchObject({
      state: "reserved",
      idempotencyStatus: "created",
    });
    const failed = await harness.preparation.failAttemptBeforeDispatch(
      attempt.attemptId,
      "advisor_unavailable",
    );
    expect(failed.state).toBe("failed_before_dispatch");
    const replay = await harness.preparation.failAttemptBeforeDispatch(
      attempt.attemptId,
      "advisor_unavailable",
    );
    expect(replay.idempotencyStatus).toBe("replayed");
    const [set] = await connection.database
      .select()
      .from(livingMemoryEnvelopeGenerationSets)
      .where(
        eq(livingMemoryEnvelopeGenerationSets.id, reserved.generationSetId),
      );
    const rows = await connection.database
      .select()
      .from(livingMemoryEnvelopeGenerationDependencies)
      .innerJoin(
        livingMemoryEnvelopeGenerationLanes,
        eq(
          livingMemoryEnvelopeGenerationLanes.id,
          livingMemoryEnvelopeGenerationDependencies.laneId,
        ),
      )
      .where(
        eq(
          livingMemoryEnvelopeGenerationLanes.generationSetId,
          reserved.generationSetId,
        ),
      );
    expect(set?.state).toBe("terminal_failed");
    expect(rows).toHaveLength(1);
    expect(JSON.stringify({ set, rows, attempt, failed })).not.toContain(
      privateText,
    );
  });

  it("[EMO-MEM-ENVELOPE-PREP-003] replays the exact key and converges a second key on the same generation", async () => {
    const harness = await createHarness();
    const compilation = await compile(harness);
    const first = await harness.preparation.reserve({
      compilation,
      idempotencyKey: `mem_e1b2b1a_replay_${harnessIndex}`,
    });
    const replay = await harness.preparation.reserve({
      compilation,
      idempotencyKey: `mem_e1b2b1a_replay_${harnessIndex}`,
    });
    const sameGeneration = await harness.preparation.reserve({
      compilation,
      idempotencyKey: `mem_e1b2b1a_same_generation_${harnessIndex}`,
    });
    expect(replay).toMatchObject({
      generationSetId: first.generationSetId,
      idempotencyStatus: "replayed",
    });
    expect(sameGeneration.generationSetId).toBe(first.generationSetId);
    const rows = await connection.database
      .select()
      .from(livingMemoryEnvelopeGenerationSets)
      .where(
        and(
          eq(
            livingMemoryEnvelopeGenerationSets.fixtureNamespace,
            harness.fixtureNamespace,
          ),
          eq(
            livingMemoryEnvelopeGenerationSets.relationshipId,
            harness.relationshipId,
          ),
        ),
      );
    expect(rows).toHaveLength(1);

    await addOwnerMemory(
      harness,
      harness.maya.id,
      "A later exact generation must not reuse the earlier command identity.",
    );
    const changedCompilation = await compile(harness);
    await expect(
      harness.preparation.reserve({
        compilation: changedCompilation,
        idempotencyKey: `mem_e1b2b1a_replay_${harnessIndex}`,
      }),
    ).rejects.toMatchObject({ code: "duplicate_mismatch" });
  });

  it("[EMO-MEM-ENVELOPE-PREP-004] rejects authority drift after compilation", async () => {
    const harness = await createHarness();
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
        idempotencyKey: `mem_e1b2b1a_withdraw_${harnessIndex}`,
      },
    );
    await expect(
      harness.preparation.reserve({
        compilation,
        idempotencyKey: `mem_e1b2b1a_stale_authority_${harnessIndex}`,
      }),
    ).rejects.toMatchObject({ code: "consent_required" });
  });

  it("[EMO-MEM-ENVELOPE-PREP-005] rejects an exact projection replaced after compilation", async () => {
    const harness = await createHarness();
    const compilation = await compile(harness);
    await harness.memory.projections.rebuild(
      harness.maya.id,
      {
        kind: "personal_model",
        ownerUserId: harness.maya.id,
        relationshipId: null,
      },
      `mem_e1b2b1a_projection_drift_${harnessIndex}`,
    );
    await expect(
      harness.preparation.reserve({
        compilation,
        idempotencyKey: `mem_e1b2b1a_stale_projection_${harnessIndex}`,
      }),
    ).rejects.toMatchObject({ code: "stale_version" });
  });

  it("[EMO-MEM-ENVELOPE-PREP-006] serializes concurrent exact generation reservations", async () => {
    const harness = await createHarness();
    const compilation = await compile(harness);
    const [first, second] = await Promise.all([
      harness.preparation.reserve({
        compilation,
        idempotencyKey: `mem_e1b2b1a_race_a_${harnessIndex}`,
      }),
      harness.preparation.reserve({
        compilation,
        idempotencyKey: `mem_e1b2b1a_race_b_${harnessIndex}`,
      }),
    ]);
    expect(second.generationSetId).toBe(first.generationSetId);
  });

  it("[EMO-MEM-ENVELOPE-PREP-007] remains constructor-only and fail-closed when disabled", async () => {
    const harness = await createHarness();
    const compilation = await compile(harness);
    const disabled = createLivingMemorySupportEnvelopePreparationService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      enabled: false,
      authority: harness.personalization,
    });
    await expect(
      disabled.reserve({
        compilation,
        idempotencyKey: `mem_e1b2b1a_disabled_${harnessIndex}`,
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
  });

  it("[EMO-MEM-ENVELOPE-PREP-008] exposes no publication table and no plaintext-oriented columns", async () => {
    const result = await connection.database.execute<{
      table_name: string;
      column_name: string;
    }>(sql`
      select table_name, column_name
      from information_schema.columns
      where table_schema = 'public'
        and table_name like 'living_memory_envelope_generation_%'
      order by table_name, ordinal_position
    `);
    const columns = result.rows.map(
      (row) => `${row.table_name}.${row.column_name}`,
    );
    expect(columns.some((column) => column.includes("publication"))).toBe(
      false,
    );
    expect(
      columns.some((column) =>
        /(statement|support_implication|prompt|request_payload|raw_text)/.test(
          column,
        ),
      ),
    ).toBe(false);
  });

  it("[EMO-MEM-ENVELOPE-PREP-009] refuses a new attempt after current authority is withdrawn", async () => {
    const harness = await createHarness();
    await addOwnerMemory(
      harness,
      harness.maya.id,
      "Use one question at a time when the conversation feels overloaded.",
    );
    const compilation = await compile(harness);
    const reserved = await harness.preparation.reserve({
      compilation,
      idempotencyKey: `mem_e1b2b1a_attempt_authority_${harnessIndex}`,
    });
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
        idempotencyKey: `mem_e1b2b1a_attempt_withdraw_${harnessIndex}`,
      },
    );
    const participantIndex = compilation.participantBundles.findIndex(
      (bundle) => bundle.ownerUserId === harness.maya.id,
    ) as 0 | 1;
    await expect(
      harness.preparation.reserveAttempt({
        generationSetId: reserved.generationSetId,
        laneOrdinal: participantIndex,
        requestDigest: createHash("sha256")
          .update("authority-withdrawn", "utf8")
          .digest("hex"),
      }),
    ).rejects.toMatchObject({ code: "consent_required" });
  });
});
