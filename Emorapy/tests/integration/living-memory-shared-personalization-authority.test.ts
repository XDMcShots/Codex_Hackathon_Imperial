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
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import {
  memoryProcessingAuthorities,
  relationshipParticipants,
  relationships,
  sharedPersonalizationAuthorityVersions,
} from "@/server/data/schema";
import { createLivingMemoryAuthorityService } from "@/server/domain/living-memory/living-memory-authority-service";
import { createLivingMemorySharedPersonalizationAuthorityService } from "@/server/domain/living-memory/living-memory-shared-personalization-authority-service";
import { createRelationshipService } from "@/server/domain/relationship/relationship-service";
import type { ApplicationError } from "@/shared/contracts/application-error";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

describe("MEM-001E1A Shared-personalization authority", () => {
  let connection: DatabaseConnection;
  const environment = parseDatabaseEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-mem-e1a-${randomUUID()}`;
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
    let currentTime = new Date("2026-08-10T12:00:00.000Z");
    const relationshipService = createRelationshipService({
      database: connection.database,
      fixtureNamespace,
      now: () => currentTime,
    });
    const proposal = await relationshipService.createProposal(maya.id, {
      inviteeUserId: daniel.id,
      neutralLabel: "Maya and Daniel",
      expiresAt: new Date("2026-08-17T12:00:00.000Z"),
      idempotencyKey: `mem_e1a_relationship_${harnessIndex}`,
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
    const base = {
      database: connection.database,
      fixtureNamespace,
      enabled: true,
      now: () => currentTime,
    };
    const memoryAuthority = createLivingMemoryAuthorityService(base);
    const personalization =
      createLivingMemorySharedPersonalizationAuthorityService(base);
    return {
      daniel,
      fixtureNamespace,
      maya,
      memoryAuthority,
      personalization,
      relationshipId,
      setTime(value: Date) {
        currentTime = value;
      },
    };
  }

  async function grantMemory(
    harness: Awaited<ReturnType<typeof createHarness>>,
    userId: string,
    key: string,
  ) {
    return harness.memoryAuthority.decide(userId, {
      decision: "grant",
      contractVersion: "living_memory_service_consent.v1",
      idempotencyKey: key,
    });
  }

  async function grantPersonalization(
    harness: Awaited<ReturnType<typeof createHarness>>,
    userId: string,
    key: string,
  ) {
    return harness.personalization.decide(userId, harness.relationshipId, {
      decision: "grant",
      contractVersion: "shared_personalization.v1",
      idempotencyKey: key,
    });
  }

  it("[EMO-MEM-SHARED-AUTH-001] stays independently default-off and requires both current owners", async () => {
    const harness = await createHarness();
    const disabled = createLivingMemorySharedPersonalizationAuthorityService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      enabled: false,
    });
    expect(await disabled.resolve(harness.relationshipId)).toEqual({
      kind: "unavailable",
      reason: "feature_disabled",
    });
    await expect(
      disabled.decide(harness.maya.id, harness.relationshipId, {
        decision: "grant",
        contractVersion: "shared_personalization.v1",
        idempotencyKey: "mem_e1a_disabled",
      }),
    ).rejects.toMatchObject({
      code: "forbidden",
    } satisfies Partial<ApplicationError>);

    await grantMemory(harness, harness.maya.id, "mem_e1a_memory_maya");
    await grantMemory(harness, harness.daniel.id, "mem_e1a_memory_daniel");
    await grantPersonalization(harness, harness.maya.id, "mem_e1a_maya");
    expect(
      await harness.personalization.resolve(harness.relationshipId),
    ).toEqual({
      kind: "unavailable",
      reason: "authority_incomplete",
    });
    await grantPersonalization(harness, harness.daniel.id, "mem_e1a_daniel");
    const available = await harness.personalization.resolve(
      harness.relationshipId,
    );
    expect(available).toMatchObject({ kind: "available" });
    if (available.kind !== "available") throw new Error("Expected authority.");
    expect(available.compilation).toMatchObject({
      contractVersion: "shared_personalization.v1",
      purpose: "shared_support_adaptation",
      dataClassPolicyVersion: "shared_personalization_data_classes.v1",
      providerPolicyVersion: "shared_personalization_provider_policy.v1",
    });
    expect(
      available.compilation.participants.map((item) => item.ownerUserId),
    ).toEqual([harness.maya.id, harness.daniel.id].sort());
    expect(
      available.compilation.participants.every(
        (item) =>
          item.memoryAuthorityId.length > 0 &&
          item.sharedPersonalizationAuthorityId.length > 0,
      ),
    ).toBe(true);
    expect(available.compilation.authorityDigest).toMatch(/^[a-f0-9]{64}$/);
  });

  it("[EMO-MEM-SHARED-AUTH-002] provides command-scoped idempotency and rejects fingerprint drift", async () => {
    const harness = await createHarness();
    await grantMemory(harness, harness.maya.id, "mem_e1a_replay_memory");
    const first = await grantPersonalization(
      harness,
      harness.maya.id,
      "mem_e1a_replay",
    );
    const replay = await grantPersonalization(
      harness,
      harness.maya.id,
      "mem_e1a_replay",
    );
    expect(first.receipt.idempotencyStatus).toBe("created");
    expect(replay.receipt.idempotencyStatus).toBe("replayed");
    await expect(
      harness.personalization.decide(harness.maya.id, harness.relationshipId, {
        decision: "grant",
        contractVersion: "shared_personalization.v1",
        expectedVersion: 1,
        idempotencyKey: "mem_e1a_replay",
      }),
    ).rejects.toMatchObject({
      code: "duplicate_mismatch",
    } satisfies Partial<ApplicationError>);
  });

  it("[EMO-MEM-SHARED-AUTH-003] requires the exact separately versioned Shared-personalization contract", async () => {
    const harness = await createHarness();
    await grantMemory(harness, harness.maya.id, "mem_e1a_contract_memory");
    await expect(
      harness.personalization.decide(harness.maya.id, harness.relationshipId, {
        decision: "grant",
        idempotencyKey: "mem_e1a_contract_missing",
      } as never),
    ).rejects.toMatchObject({
      code: "invalid_request",
    } satisfies Partial<ApplicationError>);
    await expect(
      harness.personalization.decide(harness.maya.id, harness.relationshipId, {
        decision: "grant",
        contractVersion: "living_memory_service_consent.v1",
        idempotencyKey: "mem_e1a_contract_wrong",
      } as never),
    ).rejects.toMatchObject({
      code: "invalid_request",
    } satisfies Partial<ApplicationError>);
  });

  it("[EMO-MEM-SHARED-AUTH-004] fails closed on memory-authority drift and requires explicit regrant", async () => {
    const harness = await createHarness();
    const mayaMemory = await grantMemory(
      harness,
      harness.maya.id,
      "mem_e1a_drift_memory_maya",
    );
    await grantMemory(
      harness,
      harness.daniel.id,
      "mem_e1a_drift_memory_daniel",
    );
    await grantPersonalization(harness, harness.maya.id, "mem_e1a_drift_maya");
    await grantPersonalization(
      harness,
      harness.daniel.id,
      "mem_e1a_drift_daniel",
    );
    const before = await harness.personalization.resolve(
      harness.relationshipId,
    );
    if (before.kind !== "available") throw new Error("Expected authority.");
    await harness.memoryAuthority.decide(harness.maya.id, {
      decision: "withdraw",
      contractVersion: "living_memory_service_consent.v1",
      expectedVersion: mayaMemory.authority.version,
      idempotencyKey: "mem_e1a_drift_memory_withdraw",
    });
    expect(
      await harness.personalization.resolve(harness.relationshipId),
    ).toEqual({
      kind: "unavailable",
      reason: "authority_stale",
    });
    expect(
      await harness.personalization.reauthorize(
        harness.relationshipId,
        before.compilation,
      ),
    ).toBe(false);
    const regrantedMemory = await harness.memoryAuthority.decide(
      harness.maya.id,
      {
        decision: "regrant",
        contractVersion: "living_memory_service_consent.v1",
        expectedVersion: 2,
        idempotencyKey: "mem_e1a_drift_memory_regrant",
      },
    );
    expect(regrantedMemory.authority.version).toBe(3);
    await harness.personalization.decide(
      harness.maya.id,
      harness.relationshipId,
      {
        decision: "withdraw",
        contractVersion: "shared_personalization.v1",
        expectedVersion: 1,
        idempotencyKey: "mem_e1a_drift_withdraw",
      },
    );
    await harness.personalization.decide(
      harness.maya.id,
      harness.relationshipId,
      {
        decision: "regrant",
        contractVersion: "shared_personalization.v1",
        expectedVersion: 2,
        idempotencyKey: "mem_e1a_drift_regrant",
      },
    );
    expect(
      await harness.personalization.resolve(harness.relationshipId),
    ).toMatchObject({
      kind: "available",
    });
  });

  it("[EMO-MEM-SHARED-AUTH-005] allows lifecycle reduction after pause while denying all new use", async () => {
    const harness = await createHarness();
    await grantMemory(harness, harness.maya.id, "mem_e1a_pause_memory_maya");
    await grantMemory(
      harness,
      harness.daniel.id,
      "mem_e1a_pause_memory_daniel",
    );
    await grantPersonalization(harness, harness.maya.id, "mem_e1a_pause_maya");
    await grantPersonalization(
      harness,
      harness.daniel.id,
      "mem_e1a_pause_daniel",
    );
    await connection.database
      .update(relationships)
      .set({ status: "paused", version: sql`${relationships.version} + 1` })
      .where(
        and(
          eq(relationships.fixtureNamespace, harness.fixtureNamespace),
          eq(relationships.id, harness.relationshipId),
        ),
      );
    expect(
      await harness.personalization.resolve(harness.relationshipId),
    ).toEqual({
      kind: "unavailable",
      reason: "relationship_unavailable",
    });
    const withdrawn = await harness.personalization.decide(
      harness.maya.id,
      harness.relationshipId,
      {
        decision: "withdraw",
        contractVersion: "shared_personalization.v1",
        expectedVersion: 1,
        idempotencyKey: "mem_e1a_pause_withdraw",
      },
    );
    expect(withdrawn.authority.state).toBe("withdrawn");
  });

  it("[EMO-MEM-SHARED-AUTH-006] fails closed on either participant epoch and remains role-symmetric", async () => {
    const results = [];
    for (const role of ["maya", "daniel"] as const) {
      const harness = await createHarness();
      await grantMemory(
        harness,
        harness.maya.id,
        `mem_e1a_symmetry_memory_maya_${role}`,
      );
      await grantMemory(
        harness,
        harness.daniel.id,
        `mem_e1a_symmetry_memory_daniel_${role}`,
      );
      await grantPersonalization(
        harness,
        harness.maya.id,
        `mem_e1a_symmetry_maya_${role}`,
      );
      await grantPersonalization(
        harness,
        harness.daniel.id,
        `mem_e1a_symmetry_daniel_${role}`,
      );
      await connection.database
        .update(relationshipParticipants)
        .set({ version: sql`${relationshipParticipants.version} + 1` })
        .where(
          and(
            eq(
              relationshipParticipants.fixtureNamespace,
              harness.fixtureNamespace,
            ),
            eq(relationshipParticipants.relationshipId, harness.relationshipId),
            eq(relationshipParticipants.userId, harness[role].id),
          ),
        );
      results.push(
        await harness.personalization.resolve(harness.relationshipId),
      );
    }
    expect(results).toEqual([
      { kind: "unavailable", reason: "authority_stale" },
      { kind: "unavailable", reason: "authority_stale" },
    ]);
  });

  it("[EMO-MEM-SHARED-AUTH-007] denies use after unlink while retaining each owner's withdrawal right", async () => {
    const harness = await createHarness();
    await grantMemory(harness, harness.maya.id, "mem_e1a_unlink_memory_maya");
    await grantMemory(
      harness,
      harness.daniel.id,
      "mem_e1a_unlink_memory_daniel",
    );
    await grantPersonalization(harness, harness.maya.id, "mem_e1a_unlink_maya");
    await grantPersonalization(
      harness,
      harness.daniel.id,
      "mem_e1a_unlink_daniel",
    );
    const unlinkedAt = new Date("2026-08-10T13:00:00.000Z");
    await connection.database.transaction(async (transaction) => {
      await transaction
        .update(relationships)
        .set({
          status: "unlinked",
          version: sql`${relationships.version} + 1`,
          updatedAt: unlinkedAt,
        })
        .where(
          and(
            eq(relationships.fixtureNamespace, harness.fixtureNamespace),
            eq(relationships.id, harness.relationshipId),
          ),
        );
      await transaction
        .update(relationshipParticipants)
        .set({
          accessEndedAt: unlinkedAt,
          version: sql`${relationshipParticipants.version} + 1`,
        })
        .where(
          and(
            eq(
              relationshipParticipants.fixtureNamespace,
              harness.fixtureNamespace,
            ),
            eq(relationshipParticipants.relationshipId, harness.relationshipId),
          ),
        );
    });
    expect(
      await harness.personalization.resolve(harness.relationshipId),
    ).toEqual({
      kind: "unavailable",
      reason: "relationship_unavailable",
    });
    for (const [index, userId] of [
      harness.maya.id,
      harness.daniel.id,
    ].entries()) {
      const withdrawn = await harness.personalization.decide(
        userId,
        harness.relationshipId,
        {
          decision: "withdraw",
          contractVersion: "shared_personalization.v1",
          expectedVersion: 1,
          idempotencyKey: `mem_e1a_unlink_withdraw_${index}`,
        },
      );
      expect(withdrawn.authority.state).toBe("withdrawn");
    }
  });

  it("[EMO-MEM-SHARED-AUTH-008] binds immutable decision versions to exact relationship, participant, and memory epochs", async () => {
    const harness = await createHarness();
    await grantMemory(harness, harness.maya.id, "mem_e1a_epoch_memory");
    await grantMemory(
      harness,
      harness.daniel.id,
      "mem_e1a_epoch_memory_daniel",
    );
    await grantPersonalization(harness, harness.maya.id, "mem_e1a_epoch_grant");
    const versions = await connection.database
      .select()
      .from(sharedPersonalizationAuthorityVersions)
      .where(
        and(
          eq(
            sharedPersonalizationAuthorityVersions.fixtureNamespace,
            harness.fixtureNamespace,
          ),
          eq(
            sharedPersonalizationAuthorityVersions.relationshipId,
            harness.relationshipId,
          ),
          eq(
            sharedPersonalizationAuthorityVersions.ownerUserId,
            harness.maya.id,
          ),
        ),
      );
    const memories = await connection.database
      .select()
      .from(memoryProcessingAuthorities)
      .where(
        and(
          eq(
            memoryProcessingAuthorities.fixtureNamespace,
            harness.fixtureNamespace,
          ),
        ),
      );
    const memory = memories.find(
      (authority) => authority.ownerUserId === harness.maya.id,
    );
    const otherMemory = memories.find(
      (authority) => authority.ownerUserId === harness.daniel.id,
    );
    if (!memory || !otherMemory) {
      throw new Error("Expected both owner memory authorities.");
    }
    const [participant] = await connection.database
      .select()
      .from(relationshipParticipants)
      .where(
        and(
          eq(relationshipParticipants.relationshipId, harness.relationshipId),
          eq(relationshipParticipants.userId, harness.maya.id),
        ),
      );
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({
      decision: "grant",
      relationshipVersion: 1,
      participantVersion: participant?.version,
      memoryAuthorityId: memory?.id,
      memoryAuthorityVersion: memory?.currentVersion,
      contractVersion: "shared_personalization.v1",
      purpose: "shared_support_adaptation",
      dataClassPolicyVersion: "shared_personalization_data_classes.v1",
      providerPolicyVersion: "shared_personalization_provider_policy.v1",
    });
    await expect(
      connection.database
        .update(sharedPersonalizationAuthorityVersions)
        .set({ memoryAuthorityId: otherMemory.id })
        .where(
          and(
            eq(
              sharedPersonalizationAuthorityVersions.fixtureNamespace,
              harness.fixtureNamespace,
            ),
            eq(
              sharedPersonalizationAuthorityVersions.relationshipId,
              harness.relationshipId,
            ),
            eq(
              sharedPersonalizationAuthorityVersions.ownerUserId,
              harness.maya.id,
            ),
          ),
        ),
    ).rejects.toBeDefined();
  });
});
