import { fileURLToPath } from "node:url";

import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createDemoSessionService } from "@/server/auth/demo-session-service";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { createRelationshipService } from "@/server/domain/relationship/relationship-service";
import { ApplicationError } from "@/shared/contracts/application-error";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

describe("demo session service", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
    await seedFictionalPrincipals(
      connection.database,
      environment.DEMO_FIXTURE_NAMESPACE,
    );
  });

  afterAll(async () => {
    await connection.close();
  });

  it("[EMO-REL-SESSION-001][FR-REL-001][FR-REL-004] creates and resolves distinct Maya and Daniel sessions", async () => {
    const service = createDemoSessionService({
      database: connection.database,
      environment,
    });
    const maya = await service.createSession("maya");
    const daniel = await service.createSession("daniel");

    expect(maya.sessionId).not.toBe(daniel.sessionId);
    expect(maya.principal.id).not.toBe(daniel.principal.id);
    await expect(service.resolveSession(maya.sessionId)).resolves.toEqual(
      maya.principal,
    );
    await expect(service.resolveSession(daniel.sessionId)).resolves.toEqual(
      daniel.principal,
    );
  });

  it("[EMO-REL-SESSION-002][FR-REL-001] rejects unknown fixture identities", async () => {
    const service = createDemoSessionService({
      database: connection.database,
      environment,
    });

    await expect(service.createSession("unknown")).rejects.toMatchObject({
      code: "not_found",
    } satisfies Partial<ApplicationError>);
  });

  it("[EMO-REL-SESSION-003][FR-REL-001] rejects an expired session", async () => {
    let currentTime = new Date("2026-07-19T12:00:00.000Z");
    const service = createDemoSessionService({
      database: connection.database,
      environment,
      now: () => currentTime,
    });
    const session = await service.createSession("maya");
    currentTime = new Date("2026-07-19T21:00:00.000Z");

    await expect(
      service.resolveSession(session.sessionId),
    ).rejects.toMatchObject({
      code: "unauthenticated",
    } satisfies Partial<ApplicationError>);
  });

  it("[EMO-REL-SESSION-004][FR-REL-001] blocks replay after revocation", async () => {
    const service = createDemoSessionService({
      database: connection.database,
      environment,
    });
    const session = await service.createSession("daniel");

    await service.revokeSession(session.sessionId);

    await expect(
      service.resolveSession(session.sessionId),
    ).rejects.toMatchObject({
      code: "unauthenticated",
    } satisfies Partial<ApplicationError>);
  });

  it("[EMO-REL-SESSION-005][FR-REL-001][FR-REL-004] atomically replaces the current session", async () => {
    const service = createDemoSessionService({
      database: connection.database,
      environment,
    });
    const maya = await service.createSession("maya");
    const daniel = await service.replaceSession(maya.sessionId, "daniel");

    await expect(service.resolveSession(maya.sessionId)).rejects.toMatchObject({
      code: "unauthenticated",
    } satisfies Partial<ApplicationError>);
    await expect(service.resolveSession(daniel.sessionId)).resolves.toEqual(
      daniel.principal,
    );
  });

  it("[EMO-REL-SESSION-006][FR-REL-001] keeps the current session when replacement fails", async () => {
    const service = createDemoSessionService({
      database: connection.database,
      environment,
    });
    const maya = await service.createSession("maya");

    await expect(
      service.replaceSession(maya.sessionId, "unknown"),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(service.resolveSession(maya.sessionId)).resolves.toEqual(
      maya.principal,
    );
  });

  it("[EMO-REL-SESSION-008][NFR-PRIV-001] isolates reviewer runs while preserving one paired Maya and Daniel path", async () => {
    const service = createDemoSessionService({
      database: connection.database,
      environment,
    });
    const firstMaya = await service.replaceReviewerRunSession(null, "maya");
    const secondMaya = await service.replaceReviewerRunSession(null, "maya");

    expect(firstMaya.principal.id).not.toBe(secondMaya.principal.id);

    const firstDaniel = await service.replaceReviewerRunSession(
      firstMaya.sessionId,
      "daniel",
    );
    expect(firstDaniel.principal.id).not.toBe(firstMaya.principal.id);
    await expect(
      service.resolveSession(firstMaya.sessionId),
    ).rejects.toMatchObject({ code: "unauthenticated" });
    await expect(
      service.resolveSession(firstDaniel.sessionId),
    ).resolves.toEqual(firstDaniel.principal);

    const privateService = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
    });
    const firstThread = await privateService.getOrCreateDailyThread(
      firstMaya.principal.id,
    );
    await privateService.appendHumanMessage(
      firstMaya.principal.id,
      firstThread.id,
      {
        text: "FIRST_REVIEWER_PRIVATE_CANARY",
        clientMessageId: "reviewer_run_message_001",
        expectedThreadVersion: firstThread.version,
      },
    );
    await expect(
      privateService.getThread(secondMaya.principal.id, firstThread.id),
    ).rejects.toMatchObject({ code: "not_found" });

    const relationshipService = createRelationshipService({
      database: connection.database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
    });
    await expect(
      relationshipService.createProposal(firstMaya.principal.id, {
        inviteeUserId: secondMaya.principal.id,
        neutralLabel: "Cross-run pair must fail",
        expiresAt: new Date("2099-08-01T23:59:59.000Z"),
        idempotencyKey: "reviewer_cross_run_001",
      }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    await expect(
      relationshipService.createProposal(firstMaya.principal.id, {
        inviteeUserId: firstDaniel.principal.id,
        neutralLabel: "Reviewer-local fictional pair",
        expiresAt: new Date("2099-08-01T23:59:59.000Z"),
        idempotencyKey: "reviewer_same_run_001",
      }),
    ).resolves.toMatchObject({
      proposal: {
        initiator: { id: firstMaya.principal.id },
        invitee: { id: firstDaniel.principal.id },
      },
    });
  });

  it("[EMO-REL-SESSION-009][NFR-PRIV-001] rejects legacy fixed-persona sessions in hosted environments", async () => {
    const hostedService = createDemoSessionService({
      database: connection.database,
      environment: { ...environment, APP_ENV: "hosted_demo" },
    });
    const legacySession = await hostedService.createSession("maya");

    await expect(
      hostedService.resolveSession(legacySession.sessionId),
    ).rejects.toMatchObject({ code: "unauthenticated" });

    const isolatedSession = await hostedService.replaceReviewerRunSession(
      legacySession.sessionId,
      "maya",
    );
    await expect(
      hostedService.resolveSession(isolatedSession.sessionId),
    ).resolves.toEqual(isolatedSession.principal);
  });
});
