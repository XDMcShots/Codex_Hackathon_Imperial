import { randomUUID } from "node:crypto";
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
  livingMemoryEnvelopeGenerationSets,
  livingMemoryEnvelopePublicationPointers,
  livingMemoryEnvelopePublicationVersions,
  repairCases,
} from "@/server/data/schema";
import { createLivingMemoryService } from "@/server/domain/living-memory/living-memory-service";
import { createLivingMemorySharedPersonalizationAuthorityService } from "@/server/domain/living-memory/living-memory-shared-personalization-authority-service";
import { createLivingMemorySupportEnvelopePreparationService } from "@/server/domain/living-memory/living-memory-support-envelope-preparation-service";
import { createLivingMemorySupportEnvelopePublicationService } from "@/server/domain/living-memory/living-memory-support-envelope-publication-service";
import { compileLivingMemorySupportEnvelopeSourceSet } from "@/server/domain/living-memory/living-memory-support-envelope-source-compiler";

import { createActiveRoomHarness } from "./support/active-room-harness";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

describe("MEM-001E1B2B1B support-envelope publication and invalidation", () => {
  let connection: DatabaseConnection;
  const environment = parseDatabaseEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-mem-e1b2b1b-${randomUUID()}`;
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
    let currentTime = new Date("2026-08-10T16:00:00.000Z");
    const active = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now: currentTime,
      keyPrefix: `mem-e1b2b1b-${harnessIndex}`,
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
        idempotencyKey: `mem_e1b2b1b_memory_${harnessIndex}_${index}`,
      });
      await personalization.decide(userId, repairCase.relationshipId, {
        decision: "grant",
        contractVersion: "shared_personalization.v1",
        idempotencyKey: `mem_e1b2b1b_personalization_${harnessIndex}_${index}`,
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
        `mem_e1b2b1b_personal_projection_${harnessIndex}_${index}`,
      );
    }
    await memory.projections.rebuild(
      active.maya.id,
      {
        kind: "relationship_model",
        ownerUserId: null,
        relationshipId: repairCase.relationshipId,
      },
      `mem_e1b2b1b_relationship_projection_${harnessIndex}`,
    );

    const preparation = createLivingMemorySupportEnvelopePreparationService({
      ...base,
      authority: personalization,
    });
    const publication = createLivingMemorySupportEnvelopePublicationService({
      ...base,
      authority: personalization,
    });
    const compiled = await compileLivingMemorySupportEnvelopeSourceSet(
      {
        database: connection.database,
        fixtureNamespace,
        authority: personalization,
      },
      repairCase.relationshipId,
      currentTime,
    );
    if (compiled.kind !== "compiled") throw new Error("Expected compilation.");
    const prepared = await preparation.reserve({
      compilation: compiled.compilation,
      idempotencyKey: `mem_e1b2b1b_prepare_${harnessIndex}`,
    });
    if (prepared.state !== "complete_unpublished") {
      throw new Error("Expected all-neutral preparation.");
    }
    return {
      ...active,
      fixtureNamespace,
      memory,
      personalization,
      preparation,
      publication,
      generationSetId: prepared.generationSetId,
      relationshipId: repairCase.relationshipId,
      currentTime() {
        return currentTime;
      },
      setTime(value: Date) {
        currentTime = value;
      },
    };
  }

  async function publishNeutral(
    harness: Awaited<ReturnType<typeof createHarness>>,
    suffix = "publish",
  ) {
    return harness.publication.publish({
      generationSetId: harness.generationSetId,
      idempotencyKey: `mem_e1b2b1b_${suffix}_${harnessIndex}`,
    });
  }

  it("[EMO-MEM-ENVELOPE-PUB-001] publishes and resolves one exact neutral actor-free policy", async () => {
    const harness = await createHarness();
    const published = await publishNeutral(harness);
    expect(published).toMatchObject({
      kind: "published",
      publicationVersion: 1,
      idempotencyStatus: "created",
      policy: {
        role: "actor_free_non_evidence_room_policy",
        pacing: "standard",
      },
    });
    const resolved = await harness.publication.resolve(harness.relationshipId);
    expect(resolved).toMatchObject({
      kind: "available",
      publicationVersion: 1,
      policy: published.policy,
    });
    const transactionScoped = await connection.database.transaction(
      (transaction) =>
        harness.publication.resolveUsing(transaction, harness.relationshipId),
    );
    expect(transactionScoped).toEqual(resolved);
    const [set] = await connection.database
      .select({ state: livingMemoryEnvelopeGenerationSets.state })
      .from(livingMemoryEnvelopeGenerationSets)
      .where(
        eq(livingMemoryEnvelopeGenerationSets.id, harness.generationSetId),
      );
    expect(set?.state).toBe("published");
  });

  it("[EMO-MEM-ENVELOPE-PUB-002] rejects terminal or non-complete generation state", async () => {
    const harness = await createHarness();
    await connection.database
      .update(livingMemoryEnvelopeGenerationSets)
      .set({
        state: "terminal_failed",
        terminalReason: "advisor_unavailable",
        completedAt: harness.currentTime(),
      })
      .where(
        eq(livingMemoryEnvelopeGenerationSets.id, harness.generationSetId),
      );
    await expect(publishNeutral(harness)).rejects.toMatchObject({
      code: "invalid_transition",
    });
  });

  it("[EMO-MEM-ENVELOPE-PUB-003] replays or converges only while the exact publication remains current", async () => {
    const harness = await createHarness();
    const first = await publishNeutral(harness, "replay");
    const replay = await publishNeutral(harness, "replay");
    const converged = await publishNeutral(harness, "converged");
    expect(replay).toMatchObject({
      publicationVersion: first.publicationVersion,
      idempotencyStatus: "replayed",
    });
    expect(converged.publicationVersion).toBe(first.publicationVersion);
    await harness.memory.projections.rebuild(
      harness.maya.id,
      {
        kind: "personal_model",
        ownerUserId: harness.maya.id,
        relationshipId: null,
      },
      `mem_e1b2b1b_replay_invalidate_${harnessIndex}`,
    );
    await expect(publishNeutral(harness, "replay")).rejects.toMatchObject({
      code: "stale_version",
    });
  });

  it("[EMO-MEM-ENVELOPE-PUB-004] serializes concurrent publication commands to one pointer and version", async () => {
    const harness = await createHarness();
    const [first, second] = await Promise.all([
      publishNeutral(harness, "race_a"),
      publishNeutral(harness, "race_b"),
    ]);
    expect(first.publicationVersion).toBe(second.publicationVersion);
    const [pointers, versions] = await Promise.all([
      connection.database
        .select()
        .from(livingMemoryEnvelopePublicationPointers)
        .where(
          eq(
            livingMemoryEnvelopePublicationPointers.relationshipId,
            harness.relationshipId,
          ),
        ),
      connection.database
        .select()
        .from(livingMemoryEnvelopePublicationVersions)
        .where(
          and(
            eq(
              livingMemoryEnvelopePublicationVersions.relationshipId,
              harness.relationshipId,
            ),
            eq(livingMemoryEnvelopePublicationVersions.kind, "published"),
          ),
        ),
    ]);
    expect(pointers).toHaveLength(1);
    expect(versions).toHaveLength(1);
  });

  it("[EMO-MEM-ENVELOPE-PUB-005] synchronously invalidates through the central stale-projection path", async () => {
    const harness = await createHarness();
    await publishNeutral(harness);
    const authority = await harness.memory.authority.read(harness.maya.id);
    if (!authority) throw new Error("Expected memory authority.");
    await harness.memory.authority.decide(harness.maya.id, {
      decision: "withdraw",
      contractVersion: "living_memory_service_consent.v1",
      expectedVersion: authority.version,
      idempotencyKey: `mem_e1b2b1b_memory_withdraw_${harnessIndex}`,
    });
    const [pointer, latest] = await Promise.all([
      connection.database
        .select()
        .from(livingMemoryEnvelopePublicationPointers)
        .where(
          eq(
            livingMemoryEnvelopePublicationPointers.relationshipId,
            harness.relationshipId,
          ),
        )
        .then((rows) => rows[0]),
      connection.database
        .select()
        .from(livingMemoryEnvelopePublicationVersions)
        .where(
          eq(
            livingMemoryEnvelopePublicationVersions.relationshipId,
            harness.relationshipId,
          ),
        )
        .orderBy(sql`${livingMemoryEnvelopePublicationVersions.version} desc`)
        .limit(1)
        .then((rows) => rows[0]),
    ]);
    expect(pointer?.state).toBe("invalidated");
    expect(latest).toMatchObject({
      kind: "invalidated",
      invalidationReason: "projection_replaced",
    });
  });

  it("[EMO-MEM-ENVELOPE-PUB-006] rebuild invalidates only the pointer bound to the replaced exact projection", async () => {
    const affected = await createHarness();
    const unrelated = await createHarness();
    await publishNeutral(affected, "affected");
    await publishNeutral(unrelated, "unrelated");
    await affected.memory.projections.rebuild(
      affected.maya.id,
      {
        kind: "personal_model",
        ownerUserId: affected.maya.id,
        relationshipId: null,
      },
      `mem_e1b2b1b_exact_rebuild_${harnessIndex}`,
    );
    await expect(
      affected.publication.resolve(affected.relationshipId),
    ).resolves.toEqual({ kind: "unavailable" });
    await expect(
      unrelated.publication.resolve(unrelated.relationshipId),
    ).resolves.toMatchObject({ kind: "available" });
  });

  it("[EMO-MEM-ENVELOPE-PUB-007] lazily closes authority and validity drift before returning unavailable", async () => {
    const authorityHarness = await createHarness();
    await publishNeutral(authorityHarness, "authority");
    const authority = await authorityHarness.personalization.read(
      authorityHarness.relationshipId,
      authorityHarness.maya.id,
    );
    if (!authority) throw new Error("Expected personalization authority.");
    await authorityHarness.personalization.decide(
      authorityHarness.maya.id,
      authorityHarness.relationshipId,
      {
        decision: "withdraw",
        contractVersion: "shared_personalization.v1",
        expectedVersion: authority.version,
        idempotencyKey: `mem_e1b2b1b_personalization_withdraw_${harnessIndex}`,
      },
    );
    await expect(
      authorityHarness.publication.resolve(authorityHarness.relationshipId),
    ).resolves.toEqual({ kind: "unavailable" });

    const expiryHarness = await createHarness();
    const expiry = new Date(expiryHarness.currentTime().getTime() + 60_000);
    await connection.database
      .update(livingMemoryEnvelopeGenerationSets)
      .set({ validThrough: expiry })
      .where(
        eq(
          livingMemoryEnvelopeGenerationSets.id,
          expiryHarness.generationSetId,
        ),
      );
    await publishNeutral(expiryHarness, "expiry");
    expiryHarness.setTime(new Date(expiry.getTime() + 1));
    await expect(
      expiryHarness.publication.resolve(expiryHarness.relationshipId),
    ).resolves.toEqual({ kind: "unavailable" });
  });

  it("[EMO-MEM-ENVELOPE-PUB-008] publication racing exact projection replacement cannot leave a stale resolvable policy", async () => {
    const harness = await createHarness();
    const results = await Promise.allSettled([
      publishNeutral(harness, "projection_race"),
      harness.memory.projections.rebuild(
        harness.maya.id,
        {
          kind: "personal_model",
          ownerUserId: harness.maya.id,
          relationshipId: null,
        },
        `mem_e1b2b1b_projection_race_${harnessIndex}`,
      ),
    ]);
    expect(results.some((result) => result.status === "fulfilled")).toBe(true);
    await expect(
      harness.publication.resolve(harness.relationshipId),
    ).resolves.toEqual({ kind: "unavailable" });
  });

  it("[EMO-MEM-ENVELOPE-PUB-009] an invalidated pointer never returns its earlier publication", async () => {
    const harness = await createHarness();
    await publishNeutral(harness);
    await harness.memory.projections.rebuild(
      harness.maya.id,
      {
        kind: "personal_model",
        ownerUserId: harness.maya.id,
        relationshipId: null,
      },
      `mem_e1b2b1b_pointer_drift_${harnessIndex}`,
    );
    await expect(
      harness.publication.resolve(harness.relationshipId),
    ).resolves.toEqual({ kind: "unavailable" });
  });

  it("[EMO-MEM-ENVELOPE-PUB-010] neutral role directions produce one symmetric actor-free policy hash", async () => {
    const first = await createHarness();
    const second = await createHarness();
    const [left, right] = await Promise.all([
      publishNeutral(first, "symmetric_left"),
      publishNeutral(second, "symmetric_right"),
    ]);
    expect(left.policy).toEqual(right.policy);
    const hashes = await connection.database
      .select({ hash: livingMemoryEnvelopePublicationVersions.policyHash })
      .from(livingMemoryEnvelopePublicationVersions)
      .where(
        sql`${livingMemoryEnvelopePublicationVersions.relationshipId} in (${first.relationshipId}, ${second.relationshipId}) and ${livingMemoryEnvelopePublicationVersions.kind} = 'published'`,
      );
    expect(new Set(hashes.map((row) => row.hash)).size).toBe(1);
  });

  it("[EMO-MEM-ENVELOPE-PUB-011] keeps publication immutable and free of private inventory columns", async () => {
    const harness = await createHarness();
    const published = await publishNeutral(harness);
    const columns = await connection.database.execute<{ column_name: string }>(
      sql`
        select column_name
        from information_schema.columns
        where table_schema = 'public'
          and table_name like 'living_memory_envelope_publication_%'
        order by table_name, ordinal_position
      `,
    );
    expect(
      columns.rows.some((row) =>
        /(owner|lane|source|memory_class|statement|prompt|request_payload)/.test(
          row.column_name,
        ),
      ),
    ).toBe(false);
    const [publication] = await connection.database
      .select()
      .from(livingMemoryEnvelopePublicationVersions)
      .where(
        and(
          eq(
            livingMemoryEnvelopePublicationVersions.relationshipId,
            harness.relationshipId,
          ),
          eq(livingMemoryEnvelopePublicationVersions.kind, "published"),
        ),
      );
    await expect(
      connection.database
        .update(livingMemoryEnvelopePublicationVersions)
        .set({ policyHash: "0".repeat(64) })
        .where(eq(livingMemoryEnvelopePublicationVersions.id, publication!.id)),
    ).rejects.toThrow();
    const [unchanged] = await connection.database
      .select({
        policyHash: livingMemoryEnvelopePublicationVersions.policyHash,
      })
      .from(livingMemoryEnvelopePublicationVersions)
      .where(eq(livingMemoryEnvelopePublicationVersions.id, publication!.id));
    expect(unchanged?.policyHash).toBe(publication!.policyHash);
    expect(JSON.stringify(published)).not.toMatch(
      /owner|lane|source|memoryClass|withdrawal/,
    );
  });

  it("[EMO-MEM-ENVELOPE-PUB-012] remains default-off with no product or provider execution path", async () => {
    const harness = await createHarness();
    const disabled = createLivingMemorySupportEnvelopePublicationService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      enabled: false,
      authority: harness.personalization,
    });
    await expect(
      disabled.publish({
        generationSetId: harness.generationSetId,
        idempotencyKey: `mem_e1b2b1b_disabled_${harnessIndex}`,
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      disabled.resolve(harness.relationshipId),
    ).rejects.toMatchObject({
      code: "forbidden",
    });
  });
});
