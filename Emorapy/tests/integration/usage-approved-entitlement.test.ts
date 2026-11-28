import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { NextRequest } from "next/server";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { POST as createDemoSession } from "@/app/api/demo/session/route";
import { GET as getPrivateUsage } from "@/app/api/private/usage/route";
import { sessionCookieName } from "@/server/auth/session-cookie";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  getDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import { approvedUsagePeriods } from "@/server/data/schema/usage-entitlements";
import { relationships } from "@/server/data/schema/relationship";
import {
  usageLedgerScopes,
  usageLedgerStorageAuthority,
} from "@/server/data/schema/usage-ledger";
import { createRelationshipService } from "@/server/domain/relationship/relationship-service";
import { createAccountUsageDisplayRuntime } from "@/server/usage-metering/account-display-runtime";
import { createApprovedUsageEntitlementResolver } from "@/server/usage-metering/approved-entitlement";
import { applyApprovedUsageGrantWithin } from "@/server/usage-metering/approved-entitlement-writer";
import { fraction } from "@/server/usage-metering/exact";
import {
  applyUsageLedgerCommandUsing,
  initializeUsageLedgerProjectionUsing,
} from "@/server/usage-metering/ledger-storage-repository";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const relationshipTime = new Date("2026-07-20T12:00:00.000Z");
const periodStart = new Date("2026-07-20T12:00:00.000Z");
const periodEnd = new Date("2026-08-20T12:00:00.000Z");

describe("approved usage entitlement authority", () => {
  let connection: DatabaseConnection;
  let appConnection: DatabaseConnection | undefined;
  const environment = parseDemoSessionEnvironment(process.env);
  let namespaceIndex = 0;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await appConnection?.close();
    await connection.close();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("[ECR-WP13-D7-APPROVED-ENTITLEMENT-001] returns only one current authorized pool binding", async () => {
    namespaceIndex += 1;
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-usage-entitlement-${namespaceIndex}-${randomUUID().slice(0, 8)}`;
    const [maya, daniel] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!maya || !daniel) throw new Error("Expected fictional principals.");

    const relationshipService = createRelationshipService({
      database: connection.database,
      fixtureNamespace,
      now: () => relationshipTime,
    });
    const proposal = await relationshipService.createProposal(maya.id, {
      inviteeUserId: daniel.id,
      neutralLabel: "Maya and Daniel",
      expiresAt: new Date("2026-07-26T12:00:00.000Z"),
      idempotencyKey: "entitlement-link-create-001",
    });
    await relationshipService.decideProposal(maya.id, proposal.proposal.id, {
      proposalVersion: 1,
      expectedVersion: 1,
      decision: "accept",
    });
    const linked = await relationshipService.decideProposal(
      daniel.id,
      proposal.proposal.id,
      {
        proposalVersion: 1,
        expectedVersion: 1,
        decision: "accept",
      },
    );
    const relationshipId = linked.proposal.relationshipId;
    if (!relationshipId) throw new Error("Expected a linked relationship.");

    const personalPeriod = {
      fixtureNamespace,
      id: "maya-own-private",
      actorUserId: maya.id,
      payerUserId: maya.id,
      relationshipId: null,
      poolKind: "private" as const,
      effectiveFrom: periodStart,
      effectiveUntil: periodEnd,
      revokedAt: null,
      accountId: "account-maya",
      cycleId: "cycle-current",
      ledgerId: "ledger-maya-private",
      grantId: "grant-maya-private",
      poolId: "pool-private",
      policyVersion: "policy-v1",
      approvalRef: "approval-maya-private",
    };
    const sharedPeriod = {
      fixtureNamespace,
      id: "maya-shared",
      actorUserId: maya.id,
      payerUserId: maya.id,
      relationshipId,
      poolKind: "shared" as const,
      effectiveFrom: periodStart,
      effectiveUntil: periodEnd,
      revokedAt: null,
      accountId: "account-maya",
      cycleId: "cycle-current",
      ledgerId: "ledger-maya-shared",
      grantId: "grant-maya-shared",
      poolId: "pool-shared",
      policyVersion: "policy-v1",
      approvalRef: "approval-maya-shared",
    };
    const danielSharedPeriod = {
      ...sharedPeriod,
      id: "daniel-shared",
      actorUserId: daniel.id,
      ledgerId: sharedPeriod.ledgerId,
      grantId: sharedPeriod.grantId,
      approvalRef: "approval-daniel-shared",
    };
    const beneficiaryPeriod = {
      ...personalPeriod,
      id: "daniel-beneficiary-private",
      actorUserId: daniel.id,
      relationshipId,
      accountId: "account-maya",
      ledgerId: "ledger-daniel-private",
      grantId: "grant-daniel-private",
      approvalRef: "approval-daniel-private",
    };
    await connection.database
      .insert(approvedUsagePeriods)
      .values([
        personalPeriod,
        sharedPeriod,
        danielSharedPeriod,
        beneficiaryPeriod,
      ]);

    const resolver = createApprovedUsageEntitlementResolver({
      fixtureNamespace,
      readerGeneration: 4,
    });
    async function read(
      actorId: string,
      kind: "private" | "shared",
      at: string,
      requestNamespace = fixtureNamespace,
    ) {
      return connection.database.transaction(
        (transaction) =>
          resolver(transaction, {
            actorId,
            fixtureNamespace: requestNamespace,
            kind,
            at,
          }),
        { isolationLevel: "read committed", accessMode: "read only" },
      );
    }

    const boundaryAtStart = await read(
      maya.id,
      "private",
      periodStart.toISOString(),
    );
    expect(boundaryAtStart).toEqual({
      status: "available",
      readerGeneration: 4,
      binding: {
        ledgerId: personalPeriod.ledgerId,
        grantId: personalPeriod.grantId,
        accountId: personalPeriod.accountId,
        cycleId: personalPeriod.cycleId,
        poolId: personalPeriod.poolId,
        kind: "private",
        policyVersion: personalPeriod.policyVersion,
        actorId: maya.id,
      },
    });
    const mayaShared = await read(maya.id, "shared", periodStart.toISOString());
    expect(mayaShared).toMatchObject({
      status: "available",
      binding: {
        kind: "shared",
        actorId: maya.id,
        grantId: sharedPeriod.grantId,
      },
    });
    const danielShared = await read(
      daniel.id,
      "shared",
      periodStart.toISOString(),
    );
    expect(danielShared).toMatchObject({
      status: "available",
      binding: {
        kind: "shared",
        actorId: daniel.id,
        grantId: danielSharedPeriod.grantId,
      },
    });
    expect(
      await read(daniel.id, "private", periodStart.toISOString()),
    ).toMatchObject({
      status: "available",
      binding: { actorId: daniel.id, grantId: beneficiaryPeriod.grantId },
    });
    expect(
      await read(randomUUID(), "private", periodStart.toISOString()),
    ).toEqual({ status: "unavailable" });
    expect(
      await read(
        maya.id,
        "private",
        periodStart.toISOString(),
        `${fixtureNamespace}-other`,
      ),
    ).toEqual({ status: "unavailable" });
    expect(
      await read(
        maya.id,
        "private",
        new Date(periodStart.getTime() - 1).toISOString(),
      ),
    ).toEqual({ status: "unavailable" });
    expect(await read(maya.id, "private", periodEnd.toISOString())).toEqual({
      status: "unavailable",
    });

    await connection.database
      .update(relationships)
      .set({ status: "paused", pausedAt: relationshipTime })
      .where(
        and(
          eq(relationships.id, relationshipId),
          eq(relationships.fixtureNamespace, fixtureNamespace),
        ),
      );
    expect(await read(maya.id, "shared", periodStart.toISOString())).toEqual({
      status: "unavailable",
    });
    expect(await read(daniel.id, "shared", periodStart.toISOString())).toEqual({
      status: "unavailable",
    });
    expect(await read(daniel.id, "private", periodStart.toISOString())).toEqual(
      { status: "unavailable" },
    );
    expect(
      await read(maya.id, "private", periodStart.toISOString()),
    ).toMatchObject({ status: "available" });
    await connection.database
      .update(relationships)
      .set({ status: "linked", pausedAt: null })
      .where(
        and(
          eq(relationships.id, relationshipId),
          eq(relationships.fixtureNamespace, fixtureNamespace),
        ),
      );

    await connection.database
      .update(approvedUsagePeriods)
      .set({ revokedAt: periodStart })
      .where(
        and(
          eq(approvedUsagePeriods.fixtureNamespace, fixtureNamespace),
          eq(approvedUsagePeriods.grantId, sharedPeriod.grantId),
        ),
      );
    expect(await read(maya.id, "shared", periodStart.toISOString())).toEqual({
      status: "unavailable",
    });
    expect(await read(daniel.id, "shared", periodStart.toISOString())).toEqual({
      status: "unavailable",
    });

    await connection.database.insert(approvedUsagePeriods).values({
      ...personalPeriod,
      id: "maya-own-private-overlap",
      ledgerId: "ledger-maya-private-overlap",
      grantId: "grant-maya-private-overlap",
      approvalRef: "approval-maya-private-overlap",
    });
    expect(await read(maya.id, "private", periodStart.toISOString())).toEqual({
      status: "unavailable",
    });
  });

  it("[ECR-WP13-D7-USAGE-ROUTE-001] serves only each signed demo session's approved pools", async () => {
    expect(["local", "test"]).toContain(environment.APP_ENV);
    expect(process.env.DATABASE_TARGET).toBeUndefined();
    vi.stubEnv("AUTH_PROVIDER", "demo");

    const fixtureNamespace = `usage-route-${randomUUID().slice(0, 8)}`;
    vi.stubEnv("DEMO_FIXTURE_NAMESPACE", fixtureNamespace);
    const [maya, daniel] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!maya || !daniel) throw new Error("Expected fictional principals.");

    const relationshipService = createRelationshipService({
      database: connection.database,
      fixtureNamespace,
      now: () => relationshipTime,
    });
    const proposal = await relationshipService.createProposal(maya.id, {
      inviteeUserId: daniel.id,
      neutralLabel: "Maya and Daniel",
      expiresAt: new Date("2026-07-26T12:00:00.000Z"),
      idempotencyKey: `usage-route-link-${randomUUID()}`,
    });
    await relationshipService.decideProposal(maya.id, proposal.proposal.id, {
      proposalVersion: 1,
      expectedVersion: 1,
      decision: "accept",
    });
    const linked = await relationshipService.decideProposal(
      daniel.id,
      proposal.proposal.id,
      {
        proposalVersion: 1,
        expectedVersion: 1,
        decision: "accept",
      },
    );
    const relationshipId = linked.proposal.relationshipId;
    if (!relationshipId) throw new Error("Expected a linked relationship.");

    const [originalAuthority] = await connection.database
      .select({
        paused: usageLedgerStorageAuthority.paused,
        writerGeneration: usageLedgerStorageAuthority.writerGeneration,
        minimumReaderGeneration:
          usageLedgerStorageAuthority.minimumReaderGeneration,
      })
      .from(usageLedgerStorageAuthority)
      .where(eq(usageLedgerStorageAuthority.singleton, true))
      .limit(1);
    if (!originalAuthority) {
      throw new Error("Expected usage ledger storage authority.");
    }
    const writerGeneration = originalAuthority.writerGeneration;
    const readerGeneration = Math.max(
      originalAuthority.minimumReaderGeneration,
      2,
    );
    const ledgerId = `usage-route-ledger-${randomUUID().slice(0, 8)}`;
    const accountId = "fictional-subscription";
    const cycleId = "fictional-current-cycle";
    const policyVersion = "fictional-policy-v1";
    const grants = [
      {
        id: `grant-maya-${randomUUID().slice(0, 8)}`,
        poolId: `pool-maya-${randomUUID().slice(0, 8)}`,
        actors: [maya.id],
        kind: "private" as const,
      },
      {
        id: `grant-daniel-${randomUUID().slice(0, 8)}`,
        poolId: `pool-daniel-${randomUUID().slice(0, 8)}`,
        actors: [daniel.id],
        kind: "private" as const,
      },
      {
        id: `grant-shared-${randomUUID().slice(0, 8)}`,
        poolId: `pool-shared-${randomUUID().slice(0, 8)}`,
        actors: [maya.id, daniel.id],
        kind: "shared" as const,
      },
    ];
    const generation = { readerGeneration, writerGeneration };
    const grantStart = "2020-01-01T00:00:00.000Z";
    const grantEnd = "2099-01-01T00:00:00.000Z";
    const approvedGrantInputs = grants.map((grant) => ({
      approvalRef: `approval-${grant.id}`,
      fixtureNamespace,
      ledgerId,
      payerUserId: maya.id,
      relationshipId:
        grant.kind === "private" && grant.actors[0] === maya.id
          ? null
          : relationshipId,
      ...generation,
      command: {
        type: "grant" as const,
        eventId: `usage-route-${grant.id}`,
        grant: {
          ...grant,
          accountId,
          cycleId,
          policyVersion,
          start: grantStart,
          end: grantEnd,
          amount: fraction(100),
        },
      },
    }));

    try {
      await connection.database
        .update(usageLedgerStorageAuthority)
        .set({ paused: false, minimumReaderGeneration: readerGeneration });
      await connection.database.transaction(async (transaction) => {
        await transaction.execute(
          sql`select pg_catalog.set_config(
            'emorapy.usage_ledger_writer_generation',
            ${String(writerGeneration)},
            true
          )`,
        );
        await transaction.insert(usageLedgerScopes).values({ ledgerId });
        await initializeUsageLedgerProjectionUsing(transaction, {
          ...generation,
          ledgerId,
        });
      });

      async function apply(command: unknown) {
        return connection.database.transaction((transaction) =>
          applyUsageLedgerCommandUsing(transaction, {
            ...generation,
            ledgerId,
            command,
          }),
        );
      }

      await apply({
        type: "policy",
        eventId: "usage-route-policy",
        policy: {
          version: policyVersion,
          classifications: { delivered: "charge" },
          weights: {
            "fixture/model-a/standard": {
              input: fraction(1),
              output: fraction(1),
            },
          },
        },
      });
      await apply({
        type: "rate",
        eventId: "usage-route-rate",
        rate: {
          version: "fictional-rates-v1",
          provider: "fixture",
          model: "model-a",
          tier: "standard",
          currency: "USD",
          nanoUsd: { input: fraction(1), output: fraction(1) },
        },
      });
      for (const approvedGrant of approvedGrantInputs) {
        const applied = await connection.database.transaction((transaction) =>
          applyApprovedUsageGrantWithin(transaction, approvedGrant),
        );
        expect(applied.status).toBe("applied");
        const replayed = await connection.database.transaction((transaction) =>
          applyApprovedUsageGrantWithin(transaction, approvedGrant),
        );
        expect(replayed).toMatchObject({
          status: "replayed",
          revision: applied.revision,
          result: applied.result,
        });
      }

      const [revisionBeforeInvalidActor] = await connection.database
        .select({ revision: usageLedgerScopes.revision })
        .from(usageLedgerScopes)
        .where(eq(usageLedgerScopes.ledgerId, ledgerId))
        .limit(1);
      if (!revisionBeforeInvalidActor) {
        throw new Error("Expected usage ledger revision.");
      }
      const unmappedGrantId = `grant-invalid-actor-${randomUUID().slice(0, 8)}`;
      let mappingFailure: unknown;
      try {
        await connection.database.transaction((transaction) =>
          applyApprovedUsageGrantWithin(transaction, {
            approvalRef: `approval-${unmappedGrantId}`,
            fixtureNamespace,
            ledgerId,
            payerUserId: maya.id,
            relationshipId,
            ...generation,
            command: {
              type: "grant",
              eventId: `usage-route-${unmappedGrantId}`,
              grant: {
                id: unmappedGrantId,
                poolId: `pool-${unmappedGrantId}`,
                actors: [maya.id, randomUUID()],
                kind: "shared",
                accountId,
                cycleId,
                policyVersion,
                start: grantStart,
                end: grantEnd,
                amount: fraction(100),
              },
            },
          }),
        );
      } catch (error) {
        mappingFailure = error;
      }
      const mappingFailureCause =
        typeof mappingFailure === "object" && mappingFailure !== null
          ? (mappingFailure as { cause?: unknown }).cause
          : undefined;
      const postgresFailure = [mappingFailure, mappingFailureCause].find(
        (candidate) =>
          typeof candidate === "object" &&
          candidate !== null &&
          "code" in candidate &&
          candidate.code === "23503",
      );
      expect(postgresFailure).toMatchObject({
        code: "23503",
        constraint: "usage_entitlements_approved_periods_actor_fk",
      });
      const [revisionAfterInvalidActor] = await connection.database
        .select({ revision: usageLedgerScopes.revision })
        .from(usageLedgerScopes)
        .where(eq(usageLedgerScopes.ledgerId, ledgerId))
        .limit(1);
      expect(revisionAfterInvalidActor?.revision).toBe(
        revisionBeforeInvalidActor.revision,
      );
      expect(
        await connection.database
          .select({ id: approvedUsagePeriods.id })
          .from(approvedUsagePeriods)
          .where(
            and(
              eq(approvedUsagePeriods.fixtureNamespace, fixtureNamespace),
              eq(approvedUsagePeriods.ledgerId, ledgerId),
              eq(approvedUsagePeriods.grantId, unmappedGrantId),
            ),
          ),
      ).toEqual([]);

      const now = new Date();
      const at = now.toISOString();
      const expiresAt = new Date(now.getTime() + 60 * 60 * 1000).toISOString();
      const usageCases = [
        {
          operationId: "op-maya-private",
          grant: grants[0]!,
          actorId: maya.id,
          used: 20,
        },
        {
          operationId: "op-daniel-private",
          grant: grants[1]!,
          actorId: daniel.id,
          used: 60,
        },
        {
          operationId: "op-shared",
          grant: grants[2]!,
          actorId: maya.id,
          used: 40,
        },
      ] as const;
      for (const [index, usage] of usageCases.entries()) {
        const { operationId, grant, actorId, used } = usage;
        const reserved = await apply({
          type: "reserve",
          eventId: `usage-route-reserve-${index}`,
          operationId,
          grantId: grant.id,
          actorId,
          amount: fraction(used),
          at,
          expiresAt,
        });
        expect(reserved.status).toBe("applied");
        const observed = await apply({
          type: "observe",
          eventId: `usage-route-observe-${index}`,
          observation: {
            version: "1",
            provider: "fixture",
            requestId: `request-${operationId}`,
            attemptId: `attempt-${operationId}`,
            operationId,
            model: "model-a",
            tier: "standard",
            sourceAt: at,
            sequence: 1,
            final: true,
            classification: "delivered",
            rateVersion: "fictional-rates-v1",
            input: used,
            cachedRead: 0,
            cacheWrites: {},
            output: 0,
            reasoning: 0,
            total: used,
            tools: {},
          },
        });
        expect(observed.status).toBe("applied");
        const settled = await apply({
          type: "settle",
          eventId: `usage-route-settle-${index}`,
          operationId,
          at,
          latePolicy: "original-cycle",
        });
        expect(settled.status).toBe("applied");
      }
    } finally {
      await connection.database
        .update(usageLedgerStorageAuthority)
        .set({ paused: originalAuthority.paused });
    }

    async function createSession(fictionalPrincipalKey: "maya" | "daniel") {
      const response = await createDemoSession(
        new NextRequest("http://127.0.0.1/api/demo/session", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fictionalPrincipalKey }),
        }),
      );
      expect(response.status).toBe(200);
      const cookie = response.cookies.get(sessionCookieName)?.value;
      if (!cookie)
        throw new Error("Demo sign-in did not set a session cookie.");
      return cookie;
    }

    async function readUsage(
      cookie: string,
      actorId: string,
      kind: "private" | "shared",
    ) {
      const response = await getPrivateUsage(
        new NextRequest(`http://127.0.0.1/api/private/usage?pool=${kind}`, {
          headers: {
            Cookie: `${sessionCookieName}=${cookie}`,
            "X-Emorapy-Expected-Principal": actorId,
          },
        }),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(response.headers.get("vary")).toContain(
        "X-Emorapy-Expected-Principal",
      );
      return response.json();
    }

    try {
      appConnection = getDatabaseConnection();
      const mayaCookie = await createSession("maya");
      const danielCookie = await createSession("daniel");

      const mayaPrivate = await readUsage(mayaCookie, maya.id, "private");
      const danielPrivate = await readUsage(danielCookie, daniel.id, "private");
      expect(mayaPrivate.data).toMatchObject({
        status: "available",
        display: { remainingPercent: "80.00" },
      });
      expect(danielPrivate.data).toMatchObject({
        status: "available",
        display: { remainingPercent: "40.00" },
      });

      const mayaShared = await readUsage(mayaCookie, maya.id, "shared");
      const danielShared = await readUsage(danielCookie, daniel.id, "shared");
      expect(mayaShared.data.display).toEqual(danielShared.data.display);
      expect(mayaShared.data.display.remainingPercent).toBe("60.00");

      const readerName = `d7_qa_display_${randomUUID().slice(0, 8)}`;
      const reader = sql.identifier(readerName);
      await connection.database.execute(sql`create role ${reader} nologin`);
      await connection.database.execute(sql`
        grant usage on schema public, usage_entitlements, usage_ledger to ${reader};
        grant select on public.users, public.relationships, public.relationship_participants,
          usage_entitlements.approved_periods, usage_ledger.storage_authority,
          usage_ledger.scopes, usage_ledger.projection_heads, usage_ledger.facts to ${reader};
      `);
      const scopedReader = createAccountUsageDisplayRuntime({
        database: {
          transaction: (callback, options) =>
            connection.database.transaction(async (transaction) => {
              await transaction.execute(sql`set local role ${reader}`);
              const {
                rows: [privileges],
              } = await transaction.execute<{
                is_reader: boolean;
                can_write: boolean;
              }>(sql`
                select current_user = ${readerName} as is_reader,
                  has_table_privilege('usage_ledger.facts', 'INSERT,UPDATE,DELETE')
                  or has_table_privilege('usage_entitlements.approved_periods', 'INSERT,UPDATE,DELETE') as can_write
              `);
              expect(privileges).toEqual({ is_reader: true, can_write: false });
              return callback(transaction);
            }, options),
        },
        fixtureNamespace,
        resolveEntitlementWithin: createApprovedUsageEntitlementResolver({
          fixtureNamespace,
          readerGeneration,
        }),
      });
      expect(await scopedReader.read(maya.id, "private")).toMatchObject({
        status: "available",
        display: mayaPrivate.data.display,
      });
      expect(await scopedReader.read(daniel.id, "shared")).toMatchObject({
        status: "available",
        display: danielShared.data.display,
      });
      for (const data of [
        mayaPrivate.data,
        danielPrivate.data,
        mayaShared.data,
      ]) {
        expect(Object.keys(data).sort()).toEqual([
          "display",
          "displayRevision",
          "status",
        ]);
        expect(Object.keys(data.display).sort()).toEqual([
          "capacityState",
          "notice",
          "remainingPercent",
          "resetAt",
        ]);
        expect(data).not.toHaveProperty("ledgerId");
        expect(data).not.toHaveProperty("grantId");
        expect(data).not.toHaveProperty("actorId");
      }

      await connection.database
        .update(approvedUsagePeriods)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(approvedUsagePeriods.fixtureNamespace, fixtureNamespace),
            eq(approvedUsagePeriods.grantId, grants[2]!.id),
          ),
        );
      expect((await readUsage(mayaCookie, maya.id, "shared")).data).toEqual({
        status: "unavailable",
      });
      expect((await readUsage(danielCookie, daniel.id, "shared")).data).toEqual(
        { status: "unavailable" },
      );
      expect(await scopedReader.read(daniel.id, "shared")).toEqual({
        status: "unavailable",
      });
      const revokedSharedMappings = await connection.database
        .select()
        .from(approvedUsagePeriods)
        .where(
          and(
            eq(approvedUsagePeriods.fixtureNamespace, fixtureNamespace),
            eq(approvedUsagePeriods.ledgerId, ledgerId),
            eq(approvedUsagePeriods.grantId, grants[2]!.id),
          ),
        );
      await connection.database
        .update(usageLedgerStorageAuthority)
        .set({ paused: false });
      try {
        const revokedReplay = await connection.database.transaction(
          (transaction) =>
            applyApprovedUsageGrantWithin(transaction, approvedGrantInputs[2]!),
        );
        expect(revokedReplay.status).toBe("replayed");
        expect(
          await connection.database
            .select()
            .from(approvedUsagePeriods)
            .where(
              and(
                eq(approvedUsagePeriods.fixtureNamespace, fixtureNamespace),
                eq(approvedUsagePeriods.ledgerId, ledgerId),
                eq(approvedUsagePeriods.grantId, grants[2]!.id),
              ),
            ),
        ).toEqual(revokedSharedMappings);
      } finally {
        await connection.database
          .update(usageLedgerStorageAuthority)
          .set({ paused: originalAuthority.paused });
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
