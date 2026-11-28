import { fileURLToPath } from "node:url";

import { and, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createClerkPrincipalService,
  createConnectionCode,
} from "@/server/auth/clerk-principal-service";
import { parseAuthEnvironment } from "@/server/config/auth-environment";
import { parseDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import { users } from "@/server/data/schema";
import { findRelationshipCandidateByCode } from "@/server/domain/relationship/relationship-overview";
import { createRelationshipService } from "@/server/domain/relationship/relationship-service";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

describe("Clerk principal service", () => {
  let connection: DatabaseConnection;
  const databaseEnvironment = parseDatabaseEnvironment(process.env);
  const authEnvironment = parseAuthEnvironment({
    AUTH_PROVIDER: "clerk",
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_example",
    CLERK_SECRET_KEY: "sk_test_example",
    CLERK_JUDGE_MAYA_USER_ID: "user_preparedMaya",
    CLERK_JUDGE_DANIEL_USER_ID: "user_preparedDaniel",
  });
  const productionAuthEnvironment = parseAuthEnvironment({
    APP_ENV: "production",
    AUTH_PROVIDER: "clerk",
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_synthetic",
    CLERK_SECRET_KEY: "sk_live_synthetic",
  });

  if (
    authEnvironment.provider !== "clerk" ||
    productionAuthEnvironment.provider !== "clerk"
  ) {
    throw new Error("Expected the Clerk test environment.");
  }

  beforeAll(async () => {
    connection = createDatabaseConnection(databaseEnvironment);
    await migrate(connection.database, { migrationsFolder });
    await seedFictionalPrincipals(
      connection.database,
      databaseEnvironment.DEMO_FIXTURE_NAMESPACE,
    );
  });

  afterAll(async () => {
    await connection.close();
  });

  it("creates a twelve-character high-entropy connection-code shape", () => {
    expect(createConnectionCode()).toMatch(/^[A-HJ-NP-Z2-9]{12}$/);
  });

  it("maps one prepared judge under concurrent first login", async () => {
    const fixtureNamespace = `clerk-prepared-concurrent-${Date.now()}`;
    await seedFictionalPrincipals(connection.database, fixtureNamespace);
    const service = createClerkPrincipalService({
      database: connection.database,
      fixtureNamespace,
      environment: authEnvironment,
    });

    const principals = await Promise.all(
      Array.from({ length: 8 }, () =>
        service.provision(authEnvironment.mayaUserId!, "Ignored"),
      ),
    );

    expect(principals).toHaveLength(8);
    expect(
      principals.every((principal) => principal.id === principals[0]?.id),
    ).toBe(true);
    expect(principals[0]).toMatchObject({
      displayName: "Maya",
      authProvider: "clerk",
    });
  });

  it("maps the two configured judge subjects to stable Maya and Daniel principals", async () => {
    const service = createClerkPrincipalService({
      database: connection.database,
      fixtureNamespace: databaseEnvironment.DEMO_FIXTURE_NAMESPACE,
      environment: authEnvironment,
    });
    const maya = await service.provision(
      authEnvironment.mayaUserId!,
      "Ignored",
    );
    const daniel = await service.provision(
      authEnvironment.danielUserId!,
      "Ignored",
    );

    expect(maya).toMatchObject({ displayName: "Maya", authProvider: "clerk" });
    expect(daniel).toMatchObject({
      displayName: "Daniel",
      authProvider: "clerk",
    });
    expect(maya.id).not.toBe(daniel.id);
  });

  it("provisions one principal per Clerk subject under concurrent first login", async () => {
    const service = createClerkPrincipalService({
      database: connection.database,
      fixtureNamespace: databaseEnvironment.DEMO_FIXTURE_NAMESPACE,
      environment: authEnvironment,
    });
    const subject = `user_concurrent${Date.now()}`;
    const [first, second] = await Promise.all([
      service.provision(subject, "Alex One"),
      service.provision(subject, "Alex Two"),
    ]);

    expect(second).toEqual(first);
    expect(first).toMatchObject({
      authProvider: "clerk",
      displayName: expect.stringMatching(/^Alex /),
      fictional: true,
    });
    expect(first.connectionCode).toMatch(/^[A-HJ-NP-Z2-9]{12}$/);
  });

  it("provisions distinct real principals and never adopts a fictional judge", async () => {
    const namespace = `public-auth-${Date.now()}`;
    await seedFictionalPrincipals(connection.database, namespace);
    const environment = parseAuthEnvironment({
      APP_ENV: "production",
      AUTH_PROVIDER: "clerk",
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_synthetic",
      CLERK_SECRET_KEY: "sk_live_synthetic",
    });
    if (environment.provider !== "clerk") throw new Error("Expected Clerk");
    const service = createClerkPrincipalService({
      database: connection.database,
      fixtureNamespace: namespace,
      environment,
    });
    const [first, repeat, second] = await Promise.all([
      service.provision("user_publicOne", "Public One"),
      service.provision("user_publicOne", "Public One"),
      service.provision("user_publicTwo", "Public Two"),
    ]);
    expect(first.id).toBe(repeat.id);
    expect(first.id).not.toBe(second.id);
    expect(first).toMatchObject({
      fictional: false,
      displayName: "Public One",
    });
    expect(await service.resolveExisting("user_publicOne")).toEqual(first);
    expect(await service.resolveExisting("user_unknown")).toBeNull();

    const fixtureService = createClerkPrincipalService({
      database: connection.database,
      fixtureNamespace: namespace,
      environment: authEnvironment,
    });
    await fixtureService.provision(authEnvironment.mayaUserId!, "Ignored");
    await expect(
      service.resolveExisting(authEnvironment.mayaUserId!),
    ).rejects.toThrow();
  });

  it("allows two distinct Clerk principals to use the bilateral proposal contract", async () => {
    const service = createClerkPrincipalService({
      database: connection.database,
      fixtureNamespace: databaseEnvironment.DEMO_FIXTURE_NAMESPACE,
      environment: authEnvironment,
    });
    const identity = Date.now();
    const first = await service.provision(`user_pairA${identity}`, "Avery");
    const second = await service.provision(`user_pairB${identity}`, "Blair");
    await expect(
      findRelationshipCandidateByCode(first.id, second.connectionCode!),
    ).resolves.toMatchObject({ id: second.id, displayName: "Blair" });
    await expect(
      findRelationshipCandidateByCode(first.id, first.connectionCode!),
    ).resolves.toBeNull();
    await expect(
      findRelationshipCandidateByCode(first.id, "AAAAAAAAAAAA"),
    ).resolves.toBeNull();
    const relationship = createRelationshipService({
      database: connection.database,
      fixtureNamespace: databaseEnvironment.DEMO_FIXTURE_NAMESPACE,
    });

    const proposal = await relationship.createProposal(first.id, {
      inviteeUserId: second.id,
      neutralLabel: "Fictional practice partners",
      expiresAt: new Date("2099-08-01T23:59:59.000Z"),
      idempotencyKey: `clerk_pair_${identity}`,
    });
    expect(proposal).toMatchObject({
      proposal: {
        initiator: { id: first.id },
        invitee: { id: second.id },
        status: "proposed",
      },
    });
    await relationship.decideProposal(first.id, proposal.proposal.id, {
      proposalVersion: 1,
      expectedVersion: 1,
      decision: "accept",
    });
    await relationship.decideProposal(second.id, proposal.proposal.id, {
      proposalVersion: 1,
      expectedVersion: 1,
      decision: "accept",
    });
    await expect(
      findRelationshipCandidateByCode(first.id, second.connectionCode!),
    ).resolves.toBeNull();
  });

  it("[PB-001B] never resurrects or duplicates a disabled Production principal on return", async () => {
    const namespace = `clerk-disabled-${Date.now()}`;
    const service = createClerkPrincipalService({
      database: connection.database,
      fixtureNamespace: namespace,
      environment: productionAuthEnvironment,
    });
    const subject = "user_disabledReturn";
    const principal = await service.provision(subject, "Original participant");
    await connection.database
      .update(users)
      .set({ status: "disabled" })
      .where(eq(users.id, principal.id));

    await expect(service.resolveExisting(subject)).resolves.toBeNull();
    await Promise.all(
      ["First return", "Concurrent return"].map((displayName) =>
        expect(service.provision(subject, displayName)).rejects.toMatchObject({
          code: "internal_failure",
          message: "The request could not be completed.",
        }),
      ),
    );
    const retained = await connection.database
      .select({
        id: users.id,
        status: users.status,
        displayName: users.displayName,
        connectionCode: users.connectionCode,
      })
      .from(users)
      .where(
        and(
          eq(users.fixtureNamespace, namespace),
          eq(users.authProvider, "clerk"),
          eq(users.authSubject, subject),
        ),
      );
    expect(retained).toEqual([
      {
        id: principal.id,
        status: "disabled",
        displayName: "Original participant",
        connectionCode: principal.connectionCode,
      },
    ]);
  });

  it("[PB-001B][PB-001C] never merges different subjects that share a display name", async () => {
    const service = createClerkPrincipalService({
      database: connection.database,
      fixtureNamespace: `clerk-shared-name-${Date.now()}`,
      environment: productionAuthEnvironment,
    });
    const [first, second] = await Promise.all([
      service.provision("user_sharedNameFirst", "Same display name"),
      service.provision("user_sharedNameSecond", "Same display name"),
    ]);

    expect(first.id).not.toBe(second.id);
    expect(first.connectionCode).not.toBe(second.connectionCode);
    expect(first.displayName).toBe(second.displayName);
    await expect(
      service.provision("user_sharedNameFirst", "Changed provider profile"),
    ).resolves.toEqual(first);
    await expect(
      service.resolveExisting("user_sharedNameSecond"),
    ).resolves.toEqual(second);
  });

  it("[PB-001C] denies cross-namespace and disabled-principal connection-code discovery", async () => {
    const identity = Date.now();
    const local = createClerkPrincipalService({
      database: connection.database,
      fixtureNamespace: databaseEnvironment.DEMO_FIXTURE_NAMESPACE,
      environment: productionAuthEnvironment,
    });
    const outside = createClerkPrincipalService({
      database: connection.database,
      fixtureNamespace: `clerk-discovery-outside-${identity}`,
      environment: productionAuthEnvironment,
    });
    const actor = await local.provision(
      `user_discoveryActor${identity}`,
      "Actor",
    );
    const target = await local.provision(
      `user_discoveryTarget${identity}`,
      "Target",
    );
    const outsider = await outside.provision(
      `user_discoveryOutside${identity}`,
      "Outside",
    );

    await expect(
      findRelationshipCandidateByCode(actor.id, target.connectionCode!),
    ).resolves.toMatchObject({ id: target.id });
    await expect(
      findRelationshipCandidateByCode(actor.id, outsider.connectionCode!),
    ).resolves.toBeNull();
    await expect(
      findRelationshipCandidateByCode(outsider.id, target.connectionCode!),
    ).resolves.toBeNull();

    await connection.database
      .update(users)
      .set({ status: "disabled" })
      .where(eq(users.id, target.id));
    await expect(
      findRelationshipCandidateByCode(actor.id, target.connectionCode!),
    ).resolves.toBeNull();
    await expect(
      findRelationshipCandidateByCode(target.id, actor.connectionCode!),
    ).resolves.toBeNull();
  });
});
