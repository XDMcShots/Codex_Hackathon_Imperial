import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createAnalyticsPreferenceService } from "@/server/analytics/analytics-preference-service";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { analyticsPreferences, users } from "@/server/data/schema";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const databaseEnvironment = parseTestDatabaseEnvironment(process.env);
const fixtureNamespace = `analytics-pref-${randomUUID().replaceAll("-", "").slice(0, 32)}`;
const alternateNamespace = `${fixtureNamespace}-other`;
const activePrincipalId = randomUUID();
const fencedPrincipalId = randomUUID();
const disabledPrincipalId = randomUUID();
const activeSubject = `user_analytics_${randomUUID().replaceAll("-", "")}`;
const fencedSubject = `user_analytics_${randomUUID().replaceAll("-", "")}`;
const disabledSubject = `user_analytics_${randomUUID().replaceAll("-", "")}`;
const effectiveAt = new Date("2026-10-23T11:00:00.000Z");

function fictionalPrincipal(
  id: string,
  authSubject: string,
  status: "active" | "disabled",
) {
  return {
    id,
    fixtureKey: null,
    authProvider: "clerk",
    authSubject,
    connectionCode: null,
    displayName: "Fictional Analytics Principal",
    avatarKey: "participant",
    status,
    createdAt: effectiveAt,
    updatedAt: effectiveAt,
    version: 1,
    fixtureNamespace,
  } as const;
}

describe("[EMO-ANA-CHOICE-002][NFR-PRIV-002] SQL account preference service", () => {
  let connection: DatabaseConnection;

  beforeAll(async () => {
    connection = createDatabaseConnection(databaseEnvironment);
    await migrate(connection.database, { migrationsFolder });
    await connection.database
      .insert(users)
      .values([
        fictionalPrincipal(activePrincipalId, activeSubject, "active"),
        fictionalPrincipal(fencedPrincipalId, fencedSubject, "active"),
        fictionalPrincipal(disabledPrincipalId, disabledSubject, "disabled"),
      ]);
  });

  afterAll(async () => {
    await connection.close();
  });

  it("shares one active Clerk actor identity across principal and webhook reads", async () => {
    const service = createAnalyticsPreferenceService({
      database: connection.database,
      fixtureNamespace,
      now: () => effectiveAt,
    });

    const byPrincipal = await service.readForPrincipal(activePrincipalId);
    const bySubject = await service.readForClerkSubject(activeSubject);

    expect(byPrincipal).toEqual(bySubject);
    expect(byPrincipal).toEqual({
      canonicalIdentity: `clerk:${activeSubject}`,
      preferenceRead: {
        status: "available",
        choice: { status: "unset" },
      },
      preferenceEffectiveAt: null,
    });
  });

  it("upserts current choices and returns the grant's effective timestamp", async () => {
    const service = createAnalyticsPreferenceService({
      database: connection.database,
      fixtureNamespace,
      now: () => effectiveAt,
    });

    await expect(
      service.setChoice(activePrincipalId, {
        choice: "denied",
        policyVersion: "account-v1",
      }),
    ).resolves.toEqual({
      choice: "denied",
      policyVersion: "account-v1",
      updatedAt: effectiveAt.toISOString(),
    });
    await expect(
      service.setChoice(activePrincipalId, {
        choice: "granted",
        policyVersion: "account-v2",
      }),
    ).resolves.toEqual({
      choice: "granted",
      policyVersion: "account-v2",
      updatedAt: effectiveAt.toISOString(),
    });

    await expect(service.readChoice(activePrincipalId)).resolves.toEqual({
      choice: "granted",
      policyVersion: "account-v2",
      updatedAt: effectiveAt.toISOString(),
    });
    await expect(service.readForClerkSubject(activeSubject)).resolves.toEqual({
      canonicalIdentity: `clerk:${activeSubject}`,
      preferenceRead: {
        status: "available",
        choice: {
          status: "granted",
          grant: {
            purpose: "product_analytics",
            lane: "account_activity",
            profileVersion: "account-v2",
          },
        },
      },
      preferenceEffectiveAt: effectiveAt.toISOString(),
    });
  });

  it("fences principal reads and writes to the configured fixture namespace", async () => {
    const otherService = createAnalyticsPreferenceService({
      database: connection.database,
      fixtureNamespace: alternateNamespace,
      now: () => effectiveAt,
    });

    await expect(
      otherService.readForPrincipal(fencedPrincipalId),
    ).resolves.toBeNull();
    await expect(
      otherService.readForClerkSubject(fencedSubject),
    ).resolves.toEqual({
      canonicalIdentity: `clerk:${fencedSubject}`,
      preferenceRead: {
        status: "available",
        choice: { status: "unset" },
      },
      preferenceEffectiveAt: null,
    });
    await expect(
      otherService.setChoice(fencedPrincipalId, {
        choice: "denied",
        policyVersion: "account-v2",
      }),
    ).resolves.toBeNull();

    const ownerPreference = await connection.database
      .select({ choice: analyticsPreferences.choice })
      .from(analyticsPreferences)
      .where(
        and(
          eq(analyticsPreferences.fixtureNamespace, fixtureNamespace),
          eq(analyticsPreferences.principalId, fencedPrincipalId),
        ),
      );
    expect(ownerPreference).toEqual([]);
  });

  it("does not expose disabled mappings, provision unknown subjects, or leak subjects to UI reads", async () => {
    const service = createAnalyticsPreferenceService({
      database: connection.database,
      fixtureNamespace,
      now: () => effectiveAt,
    });
    const unknownSubject = `user_analytics_unknown_${randomUUID().replaceAll("-", "")}`;

    await expect(
      service.readForPrincipal(disabledPrincipalId),
    ).resolves.toBeNull();
    await expect(
      service.readForClerkSubject(disabledSubject),
    ).resolves.toBeNull();
    await expect(service.readForClerkSubject(unknownSubject)).resolves.toEqual({
      canonicalIdentity: `clerk:${unknownSubject}`,
      preferenceRead: {
        status: "available",
        choice: { status: "unset" },
      },
      preferenceEffectiveAt: null,
    });
    await expect(
      service.setChoice(disabledPrincipalId, {
        choice: "denied",
        policyVersion: "account-v2",
      }),
    ).resolves.toBeNull();

    const uiRead = await service.readChoice(activePrincipalId);
    expect(uiRead).not.toHaveProperty("canonicalIdentity");
    expect(JSON.stringify(uiRead)).not.toContain(activeSubject);
    const principals = await connection.database
      .select({ id: users.id })
      .from(users)
      .where(eq(users.fixtureNamespace, fixtureNamespace));
    expect(principals).toHaveLength(3);
  });

  it("enforces the SQL policy-version check and namespace-scoped principal foreign key", async () => {
    await expect(
      connection.database.insert(analyticsPreferences).values({
        fixtureNamespace,
        principalId: fencedPrincipalId,
        choice: "denied",
        policyVersion: "../invalid",
        updatedAt: effectiveAt,
      }),
    ).rejects.toBeDefined();

    await expect(
      connection.database.insert(analyticsPreferences).values({
        fixtureNamespace: alternateNamespace,
        principalId: activePrincipalId,
        choice: "denied",
        policyVersion: "account-v2",
        updatedAt: effectiveAt,
      }),
    ).rejects.toBeDefined();
  });

  it("restricts principal deletion while an analytics objection is retained", async () => {
    const service = createAnalyticsPreferenceService({
      database: connection.database,
      fixtureNamespace,
      now: () => effectiveAt,
    });
    await service.setChoice(activePrincipalId, {
      choice: "denied",
      policyVersion: "account-v2",
    });

    await expect(
      connection.database
        .delete(users)
        .where(
          and(
            eq(users.fixtureNamespace, fixtureNamespace),
            eq(users.id, activePrincipalId),
          ),
        ),
    ).rejects.toBeDefined();
    await expect(
      service.readForClerkSubject(activeSubject),
    ).resolves.toMatchObject({
      preferenceRead: {
        status: "available",
        choice: { status: "denied" },
      },
    });
  });
});
