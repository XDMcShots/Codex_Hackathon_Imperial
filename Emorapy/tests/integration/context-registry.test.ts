import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { readContextRegistryUsing } from "@/server/application/context-registry";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  structuredReflectionItems,
  privateOutcomes,
  repairCases,
  relationships,
  relationshipParticipants,
} from "@/server/data/schema";
import { createSharedMemoryService } from "@/server/domain/memory/shared-memory-service";
import { createPersonalContextService } from "@/server/domain/personal-context/personal-context-service";
import { createContextCapsuleService } from "@/server/domain/consent/context-capsule-service";
import { createRelationshipService } from "@/server/domain/relationship/relationship-service";
import { createSharedLongHistoryCharterService } from "@/server/domain/room/shared-long-history-charter-service";
import {
  registryCollections,
  type RegistryCollection,
} from "@/shared/contracts/context-registry";

import { createRegistryMemoryFixture } from "./support/context-registry-fixture";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const secret = "fictional-registry-test-secret-with-sufficient-entropy";

describe("UX-004B2 domain-owned metadata registry", () => {
  let connection: DatabaseConnection;
  const environment = parseTestDatabaseEnvironment(process.env);
  const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-registry-${randomUUID()}`;
  const fixtures: Awaited<ReturnType<typeof createRegistryMemoryFixture>>[] =
    [];
  const now = new Date();
  let relationshipId = "";

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
    // Real domain transitions qualify both actor boundaries before retained
    // inventory is tested beyond either model compiler's selection cap.
    for (let index = 0; index < 34; index += 1) {
      const fixture = await createRegistryMemoryFixture({
        connection,
        fixtureNamespace,
        now,
        keyPrefix: `registry-${index}`,
        relationshipAlreadyLinked: index > 0,
      });
      fixtures.push(fixture);
      const memory = createSharedMemoryService({
        database: connection.database,
        fixtureNamespace,
        now: () => now,
      });
      const created = await memory.createProposal(
        fixture.maya.id,
        fixture.caseId,
        {
          expectedPrivateProposalVersion:
            fixture.mayaLearning.approvedProposal.version,
          target: "case_limited_perspective",
          idempotencyKey: `registry-${index}-shared-proposal`,
        },
      );
      const proposal = created.memory.private.proposal!;
      if (index !== 33)
        await memory.decideProposal(
          fixture.maya.id,
          fixture.caseId,
          proposal.id,
          {
            expectedProposalVersion: proposal.version,
            decision: "source_approve",
            idempotencyKey: `registry-${index}-shared-approve`,
          },
        );
      await createSharedLongHistoryCharterService({
        database: connection.database,
        fixtureNamespace,
        now: () => now,
      }).propose(fixture.maya.id, fixture.caseId, {
        retrospectiveGrant: null,
        expiresAt: new Date(now.getTime() + 86_400_000),
        reviewAt: null,
        idempotencyKey: `registry-${index}-long-history`,
      });
    }
    const result = await connection.database.execute<{ id: string }>(
      sql`select relationship_id as id from repair_cases where id = ${fixtures[0]!.caseId}::uuid`,
    );
    relationshipId = result.rows[0]!.id;
  }, 120_000);

  afterAll(async () => {
    if (connection) await connection.close();
  });

  function read(
    collection: RegistryCollection,
    actor = fixtures[0]!.maya.id,
    cursor: string | null = null,
    time = new Date(),
  ) {
    return readContextRegistryUsing({
      database: connection.database,
      fixtureNamespace,
      actorUserId: actor,
      secret,
      collection,
      cursor,
      longHistoryRuntimeEnabled: false,
      now: time,
    });
  }

  it("[EMO-UX-004B][NFR-PRIV-001] independently bounds all seven classes and excludes exact wording/private partner sources", async () => {
    for (const actor of [fixtures[0]!.maya.id, fixtures[0]!.daniel.id]) {
      for (const collection of registryCollections) {
        const page = await read(collection, actor);
        expect(page.state).toBe("verified");
        expect(page.records.length).toBeLessThanOrEqual(6);
        const payload = JSON.stringify(page);
        expect(payload).not.toMatch(
          /CANARY|exactText|privateReflection|Clear updates about changed plans matter/,
        );
        if (collection === "capsules")
          expect(payload).not.toContain(
            actor === fixtures[0]!.maya.id
              ? fixtures[0]!.danielPath.exactCapsule.id
              : fixtures[0]!.mayaPath.exactCapsule.id,
          );
        if (
          collection === "shared_proposals" ||
          collection === "shared_memories"
        ) {
          expect(payload).not.toContain(
            fixtures[0]!.mayaLearning.outcome.outcomeId!,
          );
          expect(payload).not.toContain(
            fixtures[0]!.mayaLearning.privateProposal.id,
          );
        }
      }
    }
  });

  it("[EMO-UX-004B] discovers all 34 retained memories and proposals beyond compiler caps without duplicate pages", async () => {
    for (const collection of [
      "private_memories",
      "private_proposals",
      "capsules",
      "long_history",
    ] as const) {
      const ids: string[] = [];
      let cursor: string | null = null;
      do {
        const page = await read(collection, fixtures[0]!.maya.id, cursor);
        ids.push(...page.records.map((row) => row.id));
        cursor = page.nextCursor;
      } while (cursor);
      expect(ids).toHaveLength(34);
      expect(new Set(ids).size).toBe(34);
    }
    const partner = await read("private_memories", fixtures[0]!.daniel.id);
    expect(partner.records.map((row) => row.id)).not.toContain(
      fixtures[0]!.mayaLearning.memory.id,
    );
  });

  it("[EMO-UX-004B] keeps query count constant for first and later pages and profiles representative SQL", async () => {
    for (const collection of [
      "private_memories",
      "capsules",
      "shared_memories",
      "long_history",
    ] as const) {
      const spy = vi.spyOn(Client.prototype, "query");
      const page = await read(collection, fixtures[0]!.daniel.id);
      const firstCalls = [...spy.mock.calls];
      const firstCount = firstCalls.length;
      spy.mockClear();
      await read(collection, fixtures[0]!.daniel.id, page.nextCursor);
      expect(spy.mock.calls.length).toBe(firstCount + 1);
      expect(firstCount).toBeLessThanOrEqual(7);
      spy.mockRestore();
      const query = firstCalls
        .map((call): unknown => call[0])
        .findLast(
          (value) =>
            typeof value === "object" &&
            value !== null &&
            "text" in value &&
            typeof (value as { text: unknown }).text === "string" &&
            (value as { text: string }).text.includes("order by i.created_at"),
        ) as { text: string; values: unknown[] };
      const profile = await connection.pool.query(
        `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${query.text}`,
        query.values,
      );
      const result = profile.rows[0]["QUERY PLAN"][0];
      expect(result.Plan["Actual Rows"]).toBeLessThanOrEqual(7);
      expect(result["Execution Time"]).toBeLessThan(1500);
      process.stdout.write(
        JSON.stringify({
          event: "registry_query_profile",
          collection,
          firstQueryCount: firstCount,
          plan: result.Plan["Node Type"],
          rows: result.Plan["Actual Rows"],
          executionMs: result["Execution Time"],
        }) + "\n",
      );
    }
  });

  it("[NFR-PRIV-001] denies wrong actor/class/namespace traversal and returns neutral unavailable for no current Shared boundary", async () => {
    const page = await read("private_memories");
    await expect(
      read("private_memories", fixtures[0]!.daniel.id, page.nextCursor),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      read("private_proposals", fixtures[0]!.maya.id, page.nextCursor),
    ).rejects.toMatchObject({ code: "forbidden" });
    const stranger = randomUUID();
    expect((await read("private_memories", stranger)).records).toEqual([]);
    expect(await read("shared_memories", stranger)).toMatchObject({
      state: "unavailable",
      records: [],
      nextCursor: null,
    });
    const otherNamespace = await readContextRegistryUsing({
      database: connection.database,
      fixtureNamespace: `${fixtureNamespace}-other`,
      actorUserId: fixtures[0]!.maya.id,
      secret,
      collection: "private_memories",
      longHistoryRuntimeEnabled: false,
    });
    expect(otherNamespace.records).toEqual([]);
    await expect(
      read(
        "private_memories",
        fixtures[0]!.maya.id,
        page.nextCursor,
        new Date(Date.now() + 61_000),
      ),
    ).rejects.toMatchObject({ code: "stale_version" });
  });

  it("[EMO-UX-004B] lists finite preferences and retained withdrawal without exact values", async () => {
    const service = createPersonalContextService({
      database: connection.database,
      fixtureNamespace,
    });
    const created = await service.create(fixtures[0]!.maya.id, {
      kind: "directness",
      value: "gentle",
      idempotencyKey: "registry-preference-create",
    });
    const page = await read("preferences");
    expect(page.records).toHaveLength(1);
    expect(page.nextCursor).toBeNull();
    expect(page.records[0]).toMatchObject({
      status: "active",
      detailHref: "/private/context",
    });
    expect(JSON.stringify(page)).not.toContain("gentle");
    await service.change(fixtures[0]!.maya.id, created.item.id, {
      action: "withdraw",
      expectedVersion: created.item.version,
      idempotencyKey: "registry-preference-withdraw",
    });
    expect((await read("preferences")).records[0]?.status).toBe("withdrawn");
    expect((await read("preferences", fixtures[0]!.daniel.id)).records).toEqual(
      [],
    );
  });

  it("[EMO-UX-004B] preserves canonical public proposal visibility including recipient-only active perspectives", async () => {
    expect((await read("shared_proposals")).records).toEqual([]);
    const partner = await read("shared_proposals", fixtures[0]!.daniel.id);
    expect(partner.records).toHaveLength(6);
    expect(partner.records.every((row) => row.status === "active")).toBe(true);
    // The final source-private draft is never present in any recipient page.
    const all: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await read(
        "shared_proposals",
        fixtures[0]!.daniel.id,
        cursor,
      );
      all.push(...page.records.map((row) => row.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(all).toHaveLength(33);
  });

  it("[EMO-UX-004B] rechecks boundary mutations committed after an earlier snapshot and suppresses stale source links", async () => {
    const initial = await read("private_memories");
    const boundary = initial.records.at(-1)!;
    const writer = await connection.pool.connect();
    let page;
    try {
      await writer.query("begin");
      await writer.query(
        "update private_memory_items set current_status = 'withdrawn', withdrawn_at = now() where id = $1",
        [boundary.id],
      );
      page = await read("private_memories");
      expect(page.records.at(-1)).toMatchObject({
        id: boundary.id,
        status: "active",
      });
      await writer.query("commit");
    } finally {
      await writer.query("rollback");
      writer.release();
    }
    await expect(
      read("private_memories", fixtures[0]!.maya.id, page.nextCursor),
    ).rejects.toMatchObject({ code: "stale_version" });
    const fixture = fixtures.find(
      (item) => item.mayaLearning.memory.id === boundary.id,
    )!;
    await connection.database
      .update(repairCases)
      .set({ status: "private_draft" })
      .where(eq(repairCases.id, fixture.caseId));
    const refreshed = await read("private_memories");
    expect(
      refreshed.records.find((record) => record.id === boundary.id),
    ).toMatchObject({ status: "withdrawn", detailHref: null });
  });

  it("[EMO-UX-004B] verifies Capsule sources and preserves withdrawal while excluding unsupported historical preparation", async () => {
    const current = (await read("capsules")).records[0]!;
    const fixture = fixtures.find(
      (item) => item.mayaPath.exactCapsule.id === current.id,
    )!;
    await connection.database
      .update(structuredReflectionItems)
      .set({ currentVersion: 99 })
      .where(
        and(
          eq(structuredReflectionItems.caseId, fixture.caseId),
          eq(structuredReflectionItems.ownerUserId, fixture.maya.id),
        ),
      );
    expect(
      (await read("capsules")).records.find((row) => row.id === current.id)
        ?.status,
    ).toBe("source_changed");
    const capsules = createContextCapsuleService({
      database: connection.database,
      fixtureNamespace,
    });
    if (typeof current.version !== "number")
      throw new Error("Expected a capsule Registry version.");
    await capsules.decide(fixture.maya.id, fixture.caseId, current.id, {
      expectedVersion: current.version,
      action: "withdraw",
      idempotencyKey: "registry-capsule-withdraw",
    });
    expect(
      (await read("capsules")).records.find((row) => row.id === current.id)
        ?.status,
    ).toBe("withdrawn");
    await connection.database
      .update(repairCases)
      .set({ status: "closed" })
      .where(eq(repairCases.id, fixture.caseId));
    expect((await read("capsules")).records.map((row) => row.id)).not.toContain(
      current.id,
    );
  });

  it("[EMO-UX-004B] separates effective long-history permission from disabled runtime and current participant authority", async () => {
    const record = (await read("long_history")).records[0]!;
    const source = await connection.pool.query<{ case_id: string }>(
      "select case_id from room_shared_long_history_charters where id = $1",
      [record.id],
    );
    const fixture = fixtures.find(
      (item) => item.caseId === source.rows[0]!.case_id,
    )!;
    const service = createSharedLongHistoryCharterService({
      database: connection.database,
      fixtureNamespace,
      now: () => now,
    });
    const current = (await service.getCurrent(
      fixture.maya.id,
      fixture.caseId,
    ))!;
    for (const actor of [fixture.maya.id, fixture.daniel.id])
      await service.decide(actor, fixture.caseId, current.id, {
        charterVersion: current.version,
        proposalHash: current.proposalHash,
        decision: "approve",
        idempotencyKey: `registry-history-approve-${actor.slice(0, 6)}`,
      });
    const page = await read("long_history");
    expect(page.records.find((row) => row.id === record.id)).toMatchObject({
      status: "effective",
      futureEffect: expect.stringContaining("runtime is currently unavailable"),
    });
  });

  it("[EMO-UX-004B] separates invalid source, correction, expiry and perspective/dispute from current eligible authority", async () => {
    const current = (await read("private_memories")).records.find(
      (row) => row.status === "active",
    )!;
    const fixture = fixtures.find(
      (item) => item.mayaLearning.memory.id === current.id,
    )!;
    await connection.database
      .update(privateOutcomes)
      .set({ currentVersion: 99 })
      .where(eq(privateOutcomes.id, fixture.mayaLearning.outcome.outcomeId!));
    expect(
      (await read("private_memories")).records.find(
        (row) => row.id === fixture.mayaLearning.memory.id,
      )?.status,
    ).toBe("source_changed");
    const sharedRecord = (await read("shared_memories")).records[0]!;
    await connection.database.execute(
      sql`update shared_memory_item_versions set authority = 'shared_dispute', acknowledgment = 'disputed' where item_id = ${sharedRecord.id}::uuid`,
    );
    const shared = await read("shared_memories");
    expect(
      shared.records.find((row) => row.id === sharedRecord.id)?.title,
    ).toBe("shared dispute");
    const expired = await read(
      "shared_memories",
      fixture.maya.id,
      null,
      new Date("2100-01-01T00:00:00Z"),
    );
    expect(expired.records.every((row) => row.status === "expired")).toBe(true);
    const history = await read(
      "long_history",
      fixture.maya.id,
      null,
      new Date(now.getTime() + 2 * 86_400_000),
    );
    expect(history.records.every((row) => row.status === "expired")).toBe(true);
  });

  it("[EMO-UX-004B] invalidates pending long-history permission after participant authority changes", async () => {
    await connection.database
      .update(relationshipParticipants)
      .set({ version: 2 })
      .where(
        and(
          eq(relationshipParticipants.relationshipId, relationshipId),
          eq(relationshipParticipants.userId, fixtures[0]!.maya.id),
        ),
      );
    expect(
      (await read("long_history")).records.every(
        (row) => row.status === "stale_participant_set",
      ),
    ).toBe(true);
  });

  it("[NFR-PRIV-001] suppresses all Shared records after pause/unlink while owner-private memory stays available", async () => {
    for (const status of ["paused", "unlinked"] as const) {
      await connection.database
        .update(relationships)
        .set({ status })
        .where(eq(relationships.id, relationshipId));
      for (const collection of [
        "capsules",
        "shared_proposals",
        "shared_memories",
        "long_history",
      ] as const)
        expect(await read(collection)).toMatchObject({
          state: "unavailable",
          records: [],
          nextCursor: null,
        });
      expect((await read("private_memories")).records).toHaveLength(6);
    }
  });

  it("[NFR-PRIV-001] never inherits old records after establishing a replacement Relationship", async () => {
    await connection.database
      .update(relationshipParticipants)
      .set({ accessEndedAt: new Date() })
      .where(eq(relationshipParticipants.relationshipId, relationshipId));
    const service = createRelationshipService({
      database: connection.database,
      fixtureNamespace,
    });
    const proposal = await service.createProposal(fixtures[0]!.maya.id, {
      inviteeUserId: fixtures[0]!.daniel.id,
      neutralLabel: "Replacement fictional boundary",
      expiresAt: new Date(Date.now() + 86_400_000),
      idempotencyKey: "registry-replacement-boundary",
    });
    for (const actor of [fixtures[0]!.maya.id, fixtures[0]!.daniel.id])
      await service.decideProposal(actor, proposal.proposal.id, {
        proposalVersion: 1,
        expectedVersion: 1,
        decision: "accept",
      });
    for (const collection of [
      "capsules",
      "shared_proposals",
      "shared_memories",
      "long_history",
    ] as const)
      expect(await read(collection)).toMatchObject({
        state: "verified",
        records: [],
        nextCursor: null,
      });
    expect((await read("private_memories")).records).toHaveLength(6);
  });
});

describe("[EMO-ACTIVE-071] correction proposal registry privacy", () => {
  let connection: DatabaseConnection;
  const environment = parseTestDatabaseEnvironment(process.env);
  const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-correction-registry-${randomUUID()}`;
  const now = new Date();

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    if (connection) await connection.close();
  });

  it("does not publish unapproved correction version metadata and restores approved proposals", async () => {
    const fixture = await createRegistryMemoryFixture({
      connection,
      fixtureNamespace,
      now,
      keyPrefix: "correction-registry",
    });
    const memory = createSharedMemoryService({
      database: connection.database,
      fixtureNamespace,
      now: () => now,
      decisionTokenSecret: secret,
      decisionTokenEnvironment: "test",
    });
    const partnerDecisionToken = async (
      actorId: string,
      proposalId: string,
    ) => {
      const { shared } = await memory.getMemory(actorId, fixture.caseId);
      const token = shared.proposals.find(
        (row) => row.id === proposalId,
      )?.decisionToken;
      if (!token) throw new Error("Expected a partner decision token.");
      return token;
    };
    const records = (actorUserId: string) =>
      readContextRegistryUsing({
        database: connection.database,
        fixtureNamespace,
        actorUserId,
        secret,
        collection: "shared_proposals",
        cursor: null,
        longHistoryRuntimeEnabled: false,
        now,
      });

    for (const [source, partner, learning, suffix] of [
      [fixture.maya, fixture.daniel, fixture.mayaLearning, "maya"],
      [fixture.daniel, fixture.maya, fixture.danielLearning, "daniel"],
    ] as const) {
      const created = await memory.createProposal(source.id, fixture.caseId, {
        expectedPrivateProposalVersion: learning.approvedProposal.version,
        target: "durable_shared_fact",
        idempotencyKey: `registry-correction-${suffix}-create`,
      });
      const proposal = created.memory.private.proposal!;
      await memory.decideProposal(source.id, fixture.caseId, proposal.id, {
        expectedProposalVersion: proposal.version,
        decision: "source_approve",
        idempotencyKey: `registry-correction-${suffix}-approve`,
      });
      for (const actor of [source, partner]) {
        expect((await records(actor.id)).records).toContainEqual(
          expect.objectContaining({
            id: proposal.id,
            status: "awaiting_partner",
          }),
        );
      }
      const activated = await memory.decideProposal(
        partner.id,
        fixture.caseId,
        proposal.id,
        {
          decisionToken: await partnerDecisionToken(partner.id, proposal.id),
          decision: "accept",
          idempotencyKey: `registry-correction-${suffix}-accept`,
        },
      );
      let item = activated.memory.shared.items.find(
        (row) => row.sourceUserId === source.id,
      )!;
      expect(item.status).toBe("active");

      for (const [author, label] of [
        [partner, "partner"],
        [source, "source"],
      ] as const) {
        const corrected = await memory.correctItem(
          author.id,
          fixture.caseId,
          item.id,
          {
            expectedItemVersion: item.version,
            exactText: `Fictional ${suffix} ${label} correction.`,
            idempotencyKey: `registry-correction-${suffix}-${label}-correct`,
          },
        );
        const correction = corrected.memory.shared.proposals.find(
          (row) => row.id === proposal.id,
        )!;
        const sourceCorrectionVersion = (
          await memory.getMemory(source.id, fixture.caseId)
        ).private.proposal!.version;
        expect(correction.status).toBe("correction_pending");
        for (const actor of [source, partner]) {
          expect
            .soft((await records(actor.id)).records.map((row) => row.id))
            .not.toContain(proposal.id);
        }

        const edited = await memory.editProposal(
          source.id,
          fixture.caseId,
          proposal.id,
          {
            expectedProposalVersion: sourceCorrectionVersion,
            exactText: `Fictional ${suffix} ${label} source-private revision.`,
            idempotencyKey: `registry-correction-${suffix}-${label}-edit`,
          },
        );
        const editedProposal = edited.memory.private.proposal!;
        expect(editedProposal.version).toBe(sourceCorrectionVersion + 1);
        for (const actor of [source, partner]) {
          expect
            .soft((await records(actor.id)).records.map((row) => row.id))
            .not.toContain(proposal.id);
        }

        await memory.decideProposal(source.id, fixture.caseId, proposal.id, {
          expectedProposalVersion: editedProposal.version,
          decision: "source_approve",
          idempotencyKey: `registry-correction-${suffix}-${label}-reapprove`,
        });
        for (const actor of [source, partner]) {
          const visible = (await records(actor.id)).records.find(
            (entry) => entry.id === proposal.id,
          );
          expect(visible).toMatchObject({ status: "awaiting_partner" });
          expect(visible).not.toHaveProperty("version");
          expect(visible?.sourceReference).not.toMatch(/\bv\d+\b/);
        }
        const reactivated = await memory.decideProposal(
          partner.id,
          fixture.caseId,
          proposal.id,
          {
            decisionToken: await partnerDecisionToken(partner.id, proposal.id),
            decision: "accept",
            idempotencyKey: `registry-correction-${suffix}-${label}-reaccept`,
          },
        );
        item = reactivated.memory.shared.items.find(
          (row) => row.id === item.id,
        )!;
        expect(item.status).toBe("active");
      }
    }
  }, 120_000);
});
