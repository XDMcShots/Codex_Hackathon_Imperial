import { describe, expect, it, vi } from "vitest";

import { createAnalyticsPreferenceService } from "@/server/analytics/analytics-preference-service";
import { analyticsPreferences } from "@/server/data/schema";

const fixtureNamespace = "analytics-unit-fictional";
const principalId = "0a0a0a0a-1111-4111-8111-111111111111";
const subject = "user_fictional_ana";
const effectiveAt = new Date("2026-10-23T09:30:00.000Z");

type FakeDatabaseOptions = Readonly<{
  selectRows?: readonly (readonly Record<string, unknown>[])[];
  selectErrors?: readonly unknown[];
  writeRows?: readonly Record<string, unknown>[];
  transactionError?: unknown;
}>;

function fakeDatabase(options: FakeDatabaseOptions = {}) {
  const rows = [...(options.selectRows ?? [])];
  const errors = [...(options.selectErrors ?? [])];
  const queries: Array<Record<string, ReturnType<typeof vi.fn>>> = [];
  let insertedValues: unknown;
  let conflictConfig: unknown;
  const writeRows = options.writeRows ?? [];

  const database: Record<string, ReturnType<typeof vi.fn>> = {};
  database.select = vi.fn(() => {
    const query: Record<string, ReturnType<typeof vi.fn>> = {};
    query.from = vi.fn(() => query);
    query.leftJoin = vi.fn(() => query);
    query.where = vi.fn(() => query);
    query.for = vi.fn(() => query);
    query.limit = vi.fn(async () => {
      const error = errors.shift();
      if (error !== undefined) throw error;
      return rows.shift() ?? [];
    });
    queries.push(query);
    return query;
  });
  database.transaction = vi.fn(async (callback: (tx: unknown) => unknown) => {
    if (options.transactionError !== undefined) throw options.transactionError;
    return callback(database);
  });
  database.insert = vi.fn(() => ({
    values: vi.fn((values: unknown) => {
      insertedValues = values;
      return {
        onConflictDoUpdate: vi.fn((conflict: unknown) => {
          conflictConfig = conflict;
          return { returning: vi.fn(async () => writeRows) };
        }),
      };
    }),
  }));

  return {
    database,
    queries,
    get insertedValues() {
      return insertedValues;
    },
    get conflictConfig() {
      return conflictConfig;
    },
  };
}

function actorRow(
  overrides: Partial<Record<string, unknown>> = {},
): Record<string, unknown> {
  return {
    principalId,
    authProvider: "clerk",
    authSubject: subject,
    status: "active",
    choice: "granted",
    policyVersion: "account-v4",
    updatedAt: effectiveAt,
    ...overrides,
  };
}

function createService(options: FakeDatabaseOptions = {}) {
  const fake = fakeDatabase(options);
  const service = createAnalyticsPreferenceService({
    database: fake.database as never,
    fixtureNamespace,
    now: () => new Date("2026-10-23T10:00:00.000Z"),
  });
  return {
    database: fake.database,
    queries: fake.queries,
    get insertedValues() {
      return fake.insertedValues;
    },
    get conflictConfig() {
      return fake.conflictConfig;
    },
    service,
  };
}

describe("[EMO-ANA-CHOICE-001][NFR-PRIV-002] current account analytics preference", () => {
  it("returns the same canonical actor and exact grant through principal and Clerk lookups", async () => {
    const byPrincipal = createService({ selectRows: [[actorRow()]] });
    const bySubject = createService({ selectRows: [[actorRow()]] });

    const principalActor =
      await byPrincipal.service.readForPrincipal(principalId);
    const clerkActor = await bySubject.service.readForClerkSubject(subject);

    expect(principalActor).toEqual({
      canonicalIdentity: `clerk:${subject}`,
      preferenceRead: {
        status: "available",
        choice: {
          status: "granted",
          grant: {
            purpose: "product_analytics",
            lane: "account_activity",
            profileVersion: "account-v4",
          },
        },
      },
      preferenceEffectiveAt: "2026-10-23T09:30:00.000Z",
    });
    expect(clerkActor).toEqual(principalActor);
  });

  it("keeps an absent preference explicitly unset with no effective timestamp", async () => {
    const { service } = createService({
      selectRows: [
        [
          actorRow({
            choice: null,
            policyVersion: null,
            updatedAt: null,
          }),
        ],
      ],
    });

    await expect(service.readForPrincipal(principalId)).resolves.toEqual({
      canonicalIdentity: `clerk:${subject}`,
      preferenceRead: {
        status: "available",
        choice: { status: "unset" },
      },
      preferenceEffectiveAt: null,
    });
  });

  it("preserves a denial as the resolver choice and exposes only flat UI state", async () => {
    const actor = createService({
      selectRows: [
        [actorRow({ choice: "denied" })],
        [actorRow({ choice: "denied" })],
      ],
    });

    await expect(
      actor.service.readForClerkSubject(subject),
    ).resolves.toMatchObject({
      preferenceRead: {
        status: "available",
        choice: { status: "denied" },
      },
    });
    const uiChoice = await actor.service.readChoice(principalId);
    expect(uiChoice).toEqual({
      choice: "denied",
      policyVersion: "account-v4",
      updatedAt: "2026-10-23T09:30:00.000Z",
    });
    expect(JSON.stringify(uiChoice)).not.toContain(subject);
  });

  it("returns an unset webhook actor when no mapped principal exists without provisioning", async () => {
    const { database, service } = createService({ selectRows: [[]] });

    await expect(service.readForClerkSubject(subject)).resolves.toEqual({
      canonicalIdentity: `clerk:${subject}`,
      preferenceRead: {
        status: "available",
        choice: { status: "unset" },
      },
      preferenceEffectiveAt: null,
    });
    expect(database.transaction).not.toHaveBeenCalled();
    expect(database.insert).not.toHaveBeenCalled();
  });

  it("returns null for disabled or non-Clerk mapped principals", async () => {
    const disabled = createService({
      selectRows: [[actorRow({ status: "disabled" })]],
    });
    const nonClerk = createService({
      selectRows: [[actorRow({ authProvider: null, authSubject: null })]],
    });

    await expect(
      disabled.service.readForClerkSubject(subject),
    ).resolves.toBeNull();
    await expect(
      nonClerk.service.readForPrincipal(principalId),
    ).resolves.toBeNull();
  });

  it("treats invalid principal and subject inputs as absent without reading the database", async () => {
    const { database, service } = createService();

    await expect(service.readForPrincipal("not-a-uuid")).resolves.toBeNull();
    await expect(service.readChoice("not-a-uuid")).resolves.toBeNull();
    await expect(
      service.readForClerkSubject("bad subject/email@example.test"),
    ).resolves.toBeNull();
    await expect(
      service.setChoice("not-a-uuid", {
        choice: "denied",
        policyVersion: "account-v4",
      }),
    ).resolves.toBeNull();
    expect(database.select).not.toHaveBeenCalled();
    expect(database.insert).not.toHaveBeenCalled();
  });

  it("propagates database read failures instead of converting them to unset", async () => {
    const databaseError = new Error("fictional database unavailable");
    const byPrincipal = createService({ selectErrors: [databaseError] });
    const bySubject = createService({ selectErrors: [databaseError] });
    const byUi = createService({ selectErrors: [databaseError] });

    await expect(
      byPrincipal.service.readForPrincipal(principalId),
    ).rejects.toBe(databaseError);
    await expect(bySubject.service.readForClerkSubject(subject)).rejects.toBe(
      databaseError,
    );
    await expect(byUi.service.readChoice(principalId)).rejects.toBe(
      databaseError,
    );
  });

  it("upserts an own active principal's choice with a fresh effective time", async () => {
    const fake = createService({
      selectRows: [
        [actorRow({ choice: null, policyVersion: null, updatedAt: null })],
      ],
      writeRows: [
        {
          choice: "granted",
          policyVersion: "account-v5",
          updatedAt: new Date("2026-10-23T10:00:00.000Z"),
        },
      ],
    });

    await expect(
      fake.service.setChoice(principalId, {
        choice: "granted",
        policyVersion: "account-v5",
      }),
    ).resolves.toEqual({
      choice: "granted",
      policyVersion: "account-v5",
      updatedAt: "2026-10-23T10:00:00.000Z",
    });
    expect(fake.database.transaction).toHaveBeenCalledOnce();
    expect(fake.queries).toHaveLength(1);
    expect(fake.queries[0]?.for).toHaveBeenCalledWith("update");
    expect(fake.insertedValues).toEqual({
      fixtureNamespace,
      principalId,
      choice: "granted",
      policyVersion: "account-v5",
      updatedAt: new Date("2026-10-23T10:00:00.000Z"),
    });
    expect(fake.conflictConfig).toMatchObject({
      target: [
        analyticsPreferences.fixtureNamespace,
        analyticsPreferences.principalId,
      ],
      set: {
        choice: "granted",
        policyVersion: "account-v5",
        updatedAt: new Date("2026-10-23T10:00:00.000Z"),
      },
    });
  });

  it("does not write a preference for a principal that is not active and Clerk-mapped", async () => {
    const disabled = createService({
      selectRows: [[]],
    });

    await expect(
      disabled.service.setChoice(principalId, {
        choice: "denied",
        policyVersion: "account-v5",
      }),
    ).resolves.toBeNull();
    expect(disabled.database.insert).not.toHaveBeenCalled();
  });

  it.each([
    { choice: "other", policyVersion: "account-v5" },
    { choice: "granted", policyVersion: "../secret" },
    { choice: "granted", policyVersion: "x".repeat(65) },
    { choice: "denied", policyVersion: "contains\u0000control" },
  ])(
    "rejects malformed preference updates before database work: %#",
    async (input) => {
      const { database, service } = createService();

      await expect(
        service.setChoice(principalId, input as never),
      ).rejects.toThrow("Invalid analytics preference input.");
      expect(database.select).not.toHaveBeenCalled();
      expect(database.insert).not.toHaveBeenCalled();
    },
  );

  it("preserves DB transaction failures for the caller to suppress", async () => {
    const error = new Error("fictional transaction failure");
    const { service, database } = createService({ transactionError: error });

    await expect(
      service.setChoice(principalId, {
        choice: "denied",
        policyVersion: "account-v5",
      }),
    ).rejects.toBe(error);
    expect(database.insert).not.toHaveBeenCalled();
  });
});
