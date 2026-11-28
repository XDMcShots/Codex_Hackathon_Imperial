import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import type {
  RegistryDatabase,
  RegistryReadInput,
} from "@/server/domain/context-registry/registry-read-contract";
import { readSharedMemoryRegistryUsing } from "@/server/domain/memory/shared-memory-registry";
import { readPrivateMemoryRegistryUsing } from "@/server/domain/memory/private-memory-registry";
import { readPersonalContextRegistryUsing } from "@/server/domain/personal-context/personal-context-registry";

const actors = [
  "00000000-0000-4000-8000-000000000001",
  "00000000-0000-4000-8000-000000000002",
] as const;
const authority = {
  id: "00000000-0000-4000-8000-000000000003",
  version: 1,
  participantDigest: "fictional",
};
const proposalId = "00000000-0000-4000-8000-000000000004";
const row = {
  id: proposalId,
  version: 4,
  status: "awaiting_partner",
  createdAt: "2026-01-01T00:00:00.000Z",
  caseId: "00000000-0000-4000-8000-000000000005",
  caseStatus: "room_active",
  target: "case_limited_perspective",
  authority: null as string | null,
  acknowledgment: null,
  purpose: "repair_conversation",
  scope: "current_case",
  duration: "30_days_or_case_end",
  reviewAt: null,
  expiresAt: new Date("2026-02-01T00:00:00.000Z"),
};
function input(actorUserId: string): RegistryReadInput {
  return {
    actorUserId,
    fixtureNamespace: "fictional-registry",
    now: new Date("2026-01-02T00:00:00.000Z"),
    through: "2026-01-02T00:00:00.000Z",
    after: null,
    onlyId: null,
    limit: 7,
  };
}
function fakeDatabase(value: typeof row) {
  let query: { sql: string; params: unknown[] } | null = null;
  const database = {
    execute: async (statement: Parameters<PgDialect["sqlToQuery"]>[0]) => {
      query = new PgDialect().sqlToQuery(statement);
      return { rows: [value] };
    },
  } as unknown as RegistryDatabase;
  return { database, getQuery: () => query };
}

describe("[ACTIVE-086] Shared Memory Registry projection privacy", () => {
  for (const actor of actors) {
    for (const status of ["awaiting_partner", "active"] as const) {
      it(`omits internal proposal revision for actor ${actor} in ${status}`, async () => {
        const { database } = fakeDatabase({ ...row, status });
        const [projected] = await readSharedMemoryRegistryUsing(
          database,
          input(actor),
          authority,
          true,
        );
        expect.soft(projected?.record).not.toHaveProperty("version");
        expect.soft(projected?.record.sourceReference).not.toMatch(/\bv\d+\b/);
        expect(projected?.record).toMatchObject({ id: proposalId, status });
      });
    }
  }

  it("retains the independent item revision", async () => {
    const { database } = fakeDatabase({
      ...row,
      status: "active",
      authority: "shared_perspective",
    });
    const [projected] = await readSharedMemoryRegistryUsing(
      database,
      input(actors[0]),
      authority,
      false,
    );
    expect(projected?.record.version).toBe(4);
    expect(projected?.record.sourceReference).toContain(" · v4 · ");
  });

  it("preserves actual versions in other Registry domain projections", async () => {
    const privateDatabase = {
      execute: async () => ({
        rows: [
          {
            id: proposalId,
            version: 7,
            status: "active",
            createdAt: row.createdAt,
            caseId: row.caseId,
            sourceId: "fictional-outcome",
            sourceVersion: 2,
            currentSourceVersion: 2,
            currentSourceStatus: "submitted",
            reviewable: true,
          },
        ],
      }),
    } as unknown as RegistryDatabase;
    for (const proposals of [true, false]) {
      const [privateRow] = await readPrivateMemoryRegistryUsing(
        privateDatabase,
        input(actors[0]),
        proposals,
      );
      expect(privateRow?.record.version).toBe(7);
      expect(privateRow?.record.sourceReference).toContain(" · v7 · ");
    }
    const preferenceDatabase = {
      execute: async () => ({
        rows: [
          {
            id: proposalId,
            version: 3,
            status: "active",
            kind: "tone",
            createdAt: row.createdAt,
          },
        ],
      }),
    } as unknown as RegistryDatabase;
    const [preference] = await readPersonalContextRegistryUsing(
      preferenceDatabase,
      input(actors[0]),
    );
    expect(preference?.record.version).toBe(3);
    expect(preference?.record.sourceReference).toContain(" · v3");
  });

  it("keeps partner and active case-limited publication predicates in the query", async () => {
    const { database, getQuery } = fakeDatabase(row);
    await readSharedMemoryRegistryUsing(
      database,
      input(actors[1]),
      authority,
      true,
    );
    const query = getQuery();
    expect(query?.sql).toContain("i.current_status = 'awaiting_partner'");
    expect(query?.sql).toContain(
      "i.current_status = 'active' and i.target = 'case_limited_perspective'",
    );
    expect(query?.sql).toContain("i.source_user_id <>");
    expect(query?.sql).toContain("and not exists");
    expect(query?.sql).toContain("and exists");
    expect(query?.params).toContain(actors[1]);
  });
});
