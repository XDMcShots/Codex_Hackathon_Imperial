import { fileURLToPath } from "node:url";

import { and, count, eq, inArray } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  fictionalPrincipalsForNamespace,
  seedFictionalPrincipals,
} from "@/server/data/fixtures/fictional-principals";
import { applicationSessions, users } from "@/server/data/schema";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

describe("PostgreSQL harness", () => {
  let connection: DatabaseConnection;
  const environment = parseDatabaseEnvironment(process.env);

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  it("reapplies committed migrations without changing schema state", async () => {
    await expect(
      migrate(connection.database, { migrationsFolder }),
    ).resolves.toBeUndefined();
  });

  it("seeds the exact fictional principals idempotently", async () => {
    const expectedPrincipals = fictionalPrincipalsForNamespace(
      environment.DEMO_FIXTURE_NAMESPACE,
    );
    const firstSeed = await seedFictionalPrincipals(
      connection.database,
      environment.DEMO_FIXTURE_NAMESPACE,
    );
    const secondSeed = await seedFictionalPrincipals(
      connection.database,
      environment.DEMO_FIXTURE_NAMESPACE,
    );

    expect(firstSeed).toEqual(secondSeed);
    expect(secondSeed).toEqual(
      expectedPrincipals.map(({ id, fixtureKey, displayName, avatarKey }) => ({
        id,
        fixtureKey,
        displayName,
        avatarKey,
      })),
    );

    const [result] = await connection.database
      .select({ value: count() })
      .from(users)
      .where(
        and(
          eq(users.fixtureNamespace, environment.DEMO_FIXTURE_NAMESPACE),
          inArray(
            users.fixtureKey,
            expectedPrincipals.map((principal) => principal.fixtureKey),
          ),
        ),
      );

    expect(result?.value).toBe(2);
  });

  it("isolates deterministic principals across fixture namespaces", async () => {
    const parallelNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-parallel`;
    const primaryPrincipals = fictionalPrincipalsForNamespace(
      environment.DEMO_FIXTURE_NAMESPACE,
    );
    const parallelPrincipals = await seedFictionalPrincipals(
      connection.database,
      parallelNamespace,
    );

    expect(parallelPrincipals.map((principal) => principal.id)).not.toEqual(
      primaryPrincipals.map((principal) => principal.id),
    );

    const [result] = await connection.database
      .select({ value: count() })
      .from(users)
      .where(eq(users.fixtureNamespace, parallelNamespace));

    expect(result?.value).toBe(2);
  });

  it("rejects a session outside the enumerated environment", async () => {
    const [maya] = fictionalPrincipalsForNamespace(
      environment.DEMO_FIXTURE_NAMESPACE,
    );

    await expect(
      connection.database.insert(applicationSessions).values({
        id: "00000000-0000-4000-8000-000000000101",
        userId: maya!.id,
        environment: "production",
        issuedAt: new Date("2026-07-19T12:00:00.000Z"),
        expiresAt: new Date("2026-07-19T13:00:00.000Z"),
        fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
      }),
    ).rejects.toThrow();
  });

  it("rejects a session that expires before it is issued", async () => {
    const [maya] = fictionalPrincipalsForNamespace(
      environment.DEMO_FIXTURE_NAMESPACE,
    );

    await expect(
      connection.database.insert(applicationSessions).values({
        id: "00000000-0000-4000-8000-000000000102",
        userId: maya!.id,
        environment: "test",
        issuedAt: new Date("2026-07-19T12:00:00.000Z"),
        expiresAt: new Date("2026-07-19T11:00:00.000Z"),
        fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
      }),
    ).rejects.toThrow();

    const [result] = await connection.database
      .select({ value: count() })
      .from(applicationSessions)
      .where(
        eq(applicationSessions.id, "00000000-0000-4000-8000-000000000102"),
      );

    expect(result?.value).toBe(0);
  });
});
