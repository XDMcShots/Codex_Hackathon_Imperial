import { randomUUID } from "node:crypto";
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
  personalContextDecisions,
  personalContextItems,
  personalContextItemVersions,
} from "@/server/data/schema";
import { createPersonalContextService } from "@/server/domain/personal-context/personal-context-service";
import type { ApplicationError } from "@/shared/contracts/application-error";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

describe("Personal Context C1 owner lifecycle", () => {
  let connection: DatabaseConnection;
  const environment = parseDatabaseEnvironment(process.env);
  const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-personal-context-service-${randomUUID()}`;
  let mayaId = "";
  let danielId = "";
  let currentTime = new Date("2026-07-26T12:00:00.000Z");

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
    const [maya, daniel] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!maya || !daniel) {
      throw new Error("Expected two fictional principals.");
    }
    mayaId = maya.id;
    danielId = daniel.id;
  });

  afterAll(async () => {
    await connection.close();
  });

  function service() {
    return createPersonalContextService({
      database: connection.database,
      fixtureNamespace,
      now: () => currentTime,
    });
  }

  it("[EMO-CONTEXT-C1-001][003] creates, lists, and replays one owner-only item", async () => {
    const personalContext = service();
    const created = await personalContext.create(mayaId, {
      kind: "response_length",
      value: "concise",
      idempotencyKey: "context_create_response_length",
    });

    expect(created.item).toMatchObject({
      kind: "response_length",
      value: "concise",
      lifecycle: "active_until_changed",
      status: "active",
      version: 1,
    });
    expect(created.receipt.idempotencyStatus).toBe("created");

    const replayed = await personalContext.create(mayaId, {
      kind: "response_length",
      value: "concise",
      idempotencyKey: "context_create_response_length",
    });
    expect(replayed.item).toEqual(created.item);
    expect(replayed.receipt.idempotencyStatus).toBe("replayed");

    await expect(
      personalContext.create(mayaId, {
        kind: "response_length",
        value: "detailed",
        idempotencyKey: "context_create_response_length",
      }),
    ).rejects.toMatchObject({
      code: "duplicate_mismatch",
    } satisfies Partial<ApplicationError>);

    expect(await personalContext.list(mayaId)).toEqual([created.item]);
    expect(await personalContext.list(danielId)).toEqual([]);
  });

  it("[EMO-CONTEXT-C1-004][005][006] persists across time and versions correction, withdrawal, and reactivation", async () => {
    const personalContext = service();
    const created = await personalContext.create(mayaId, {
      kind: "directness",
      value: "gentle",
      idempotencyKey: "context_create_directness",
    });

    currentTime = new Date("2028-07-26T12:00:00.000Z");
    expect(
      (await personalContext.list(mayaId)).find(
        (item) => item.id === created.item.id,
      ),
    ).toMatchObject({
      status: "active",
      value: "gentle",
      version: 1,
    });

    await expect(
      personalContext.change(mayaId, created.item.id, {
        action: "correct",
        expectedVersion: 1,
        value: "concise",
        idempotencyKey: "context_cross_kind_directness",
      }),
    ).rejects.toMatchObject({
      code: "invalid_request",
    } satisfies Partial<ApplicationError>);

    const corrected = await personalContext.change(mayaId, created.item.id, {
      action: "correct",
      expectedVersion: 1,
      value: "direct",
      idempotencyKey: "context_correct_directness",
    });
    expect(corrected.item).toMatchObject({
      status: "active",
      value: "direct",
      version: 2,
    });

    await expect(
      personalContext.change(mayaId, created.item.id, {
        action: "correct",
        expectedVersion: 1,
        value: "balanced",
        idempotencyKey: "context_stale_directness",
      }),
    ).rejects.toMatchObject({
      code: "stale_version",
      currentVersion: 2,
    } satisfies Partial<ApplicationError>);

    const withdrawn = await personalContext.change(mayaId, created.item.id, {
      action: "withdraw",
      expectedVersion: 2,
      idempotencyKey: "context_withdraw_directness",
    });
    expect(withdrawn.item).toMatchObject({
      status: "withdrawn",
      value: "direct",
      version: 2,
    });

    const reactivated = await personalContext.change(mayaId, created.item.id, {
      action: "reactivate",
      expectedVersion: 2,
      value: "balanced",
      idempotencyKey: "context_reactivate_directness",
    });
    expect(reactivated.item).toMatchObject({
      status: "active",
      value: "balanced",
      version: 3,
      withdrawnAt: null,
    });

    const [versionCount] = await connection.database
      .select({ value: count() })
      .from(personalContextItemVersions)
      .where(eq(personalContextItemVersions.itemId, created.item.id));
    const [decisionCount] = await connection.database
      .select({ value: count() })
      .from(personalContextDecisions)
      .where(eq(personalContextDecisions.itemId, created.item.id));
    expect(versionCount?.value).toBe(3);
    expect(decisionCount?.value).toBe(4);
  });

  it("[EMO-CONTEXT-C1-003] denies another principal before changing owner content", async () => {
    const personalContext = service();
    const created = await personalContext.create(mayaId, {
      kind: "support_mode",
      value: "listen_first",
      idempotencyKey: "context_create_support_mode",
    });

    await expect(
      personalContext.change(danielId, created.item.id, {
        action: "withdraw",
        expectedVersion: 1,
        idempotencyKey: "context_foreign_withdraw",
      }),
    ).rejects.toMatchObject({
      code: "not_found",
    } satisfies Partial<ApplicationError>);

    const [item] = await connection.database
      .select({
        status: personalContextItems.currentStatus,
        version: personalContextItems.currentVersion,
      })
      .from(personalContextItems)
      .where(
        and(
          eq(personalContextItems.fixtureNamespace, fixtureNamespace),
          eq(personalContextItems.id, created.item.id),
        ),
      );
    expect(item).toEqual({ status: "active", version: 1 });
  });

  it("[EMO-CONTEXT-C1-001] serializes competing creates into one stable owner-kind item", async () => {
    const personalContext = service();
    const results = await Promise.allSettled([
      personalContext.create(mayaId, {
        kind: "question_style",
        value: "exploratory",
        idempotencyKey: "context_race_question_a",
      }),
      personalContext.create(mayaId, {
        kind: "question_style",
        value: "practical",
        idempotencyKey: "context_race_question_b",
      }),
    ]);

    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === "rejected"),
    ).toHaveLength(1);
    expect(
      results.find((result) => result.status === "rejected"),
    ).toMatchObject({
      reason: {
        code: "conflict",
      },
    });
    const [itemCount] = await connection.database
      .select({ value: count() })
      .from(personalContextItems)
      .where(
        and(
          eq(personalContextItems.fixtureNamespace, fixtureNamespace),
          eq(personalContextItems.ownerUserId, mayaId),
          eq(personalContextItems.kind, "question_style"),
        ),
      );
    expect(itemCount?.value).toBe(1);
  });
});
