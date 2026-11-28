import { randomUUID } from "node:crypto";

import { and, eq, gt, isNull } from "drizzle-orm";
import { z } from "zod";

import type { CurrentPrincipal } from "@/server/auth/current-principal-contract";
import type { DemoSessionEnvironment } from "@/server/config/demo-session-environment";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  fictionalPrincipalsForReviewerRun,
  reviewerRunFixtureKey,
  reviewerRunIdFromFixtureKey,
  type FictionalPrincipalKey,
} from "@/server/data/fixtures/fictional-principals";
import { applicationSessions, users } from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";

const allowedFixtureKeys = new Set(["maya", "daniel"]);
const sessionLifetimeMs = 8 * 60 * 60 * 1000;

export const demoSessionRequestSchema = z
  .object({
    fictionalPrincipalKey: z.string().min(1).max(32),
  })
  .strict();

type ServiceOptions = Readonly<{
  database: EmorapyDatabase;
  environment: DemoSessionEnvironment;
  now?: () => Date;
  createId?: () => string;
  createReviewerRunId?: () => string;
}>;

type SessionDatabase = Pick<EmorapyDatabase, "select" | "insert" | "update">;

function principalReadModel(
  user: Readonly<{
    id: string;
    displayName: string;
    avatarKey: string;
  }>,
  expiresAt: Date,
): CurrentPrincipal {
  return {
    id: user.id,
    displayName: user.displayName,
    avatarKey: user.avatarKey,
    fictional: true,
    authProvider: "demo",
    connectionCode: null,
    sessionExpiresAt: expiresAt.toISOString(),
    availableActions: ["sign_out"],
  };
}

export function createDemoSessionService(options: ServiceOptions) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  async function createSessionUsing(
    database: SessionDatabase,
    fictionalPrincipalKey: string,
    persistedFixtureKey = fictionalPrincipalKey,
  ) {
    if (!allowedFixtureKeys.has(fictionalPrincipalKey)) {
      throw new ApplicationError("not_found");
    }

    const [user] = await database
      .select({
        id: users.id,
        displayName: users.displayName,
        avatarKey: users.avatarKey,
      })
      .from(users)
      .where(
        and(
          eq(
            users.fixtureNamespace,
            options.environment.DEMO_FIXTURE_NAMESPACE,
          ),
          eq(users.fixtureKey, persistedFixtureKey),
          eq(users.status, "active"),
        ),
      )
      .limit(1);

    if (!user) {
      throw new ApplicationError("not_found");
    }

    const issuedAt = now();
    const expiresAt = new Date(issuedAt.getTime() + sessionLifetimeMs);
    const sessionId = createId();

    await database.insert(applicationSessions).values({
      id: sessionId,
      userId: user.id,
      environment: options.environment.APP_ENV,
      issuedAt,
      expiresAt,
      fixtureNamespace: options.environment.DEMO_FIXTURE_NAMESPACE,
    });

    return {
      sessionId,
      principal: principalReadModel(user, expiresAt),
      expiresAt,
    };
  }

  async function seedReviewerRunUsing(
    database: SessionDatabase,
    reviewerRunId: string,
  ) {
    const currentTime = now();

    for (const principal of fictionalPrincipalsForReviewerRun(
      options.environment.DEMO_FIXTURE_NAMESPACE,
      reviewerRunId,
    )) {
      await database
        .insert(users)
        .values({
          ...principal,
          status: "active",
          createdAt: currentTime,
          updatedAt: currentTime,
          version: 1,
          fixtureNamespace: options.environment.DEMO_FIXTURE_NAMESPACE,
        })
        .onConflictDoUpdate({
          target: [users.fixtureNamespace, users.fixtureKey],
          set: {
            displayName: principal.displayName,
            avatarKey: principal.avatarKey,
            status: "active",
            updatedAt: currentTime,
          },
        });
    }
  }

  async function reviewerRunIdForSessionUsing(
    database: SessionDatabase,
    sessionId: string,
  ) {
    const [result] = await database
      .select({ fixtureKey: users.fixtureKey })
      .from(applicationSessions)
      .innerJoin(users, eq(applicationSessions.userId, users.id))
      .where(
        and(
          eq(applicationSessions.id, sessionId),
          eq(applicationSessions.environment, options.environment.APP_ENV),
          eq(
            applicationSessions.fixtureNamespace,
            options.environment.DEMO_FIXTURE_NAMESPACE,
          ),
          eq(
            users.fixtureNamespace,
            options.environment.DEMO_FIXTURE_NAMESPACE,
          ),
          eq(users.status, "active"),
          isNull(applicationSessions.revokedAt),
          gt(applicationSessions.expiresAt, now()),
        ),
      )
      .limit(1);

    return reviewerRunIdFromFixtureKey(result?.fixtureKey ?? null);
  }

  async function createReviewerRunSessionUsing(
    database: SessionDatabase,
    fictionalPrincipalKey: string,
    reviewerRunId: string,
  ) {
    if (!allowedFixtureKeys.has(fictionalPrincipalKey)) {
      throw new ApplicationError("not_found");
    }

    await seedReviewerRunUsing(database, reviewerRunId);

    return createSessionUsing(
      database,
      fictionalPrincipalKey,
      reviewerRunFixtureKey(
        reviewerRunId,
        fictionalPrincipalKey as FictionalPrincipalKey,
      ),
    );
  }

  async function createSession(fictionalPrincipalKey: string) {
    return createSessionUsing(options.database, fictionalPrincipalKey);
  }

  async function resolveSession(sessionId: string): Promise<CurrentPrincipal> {
    const currentTime = now();
    const [result] = await options.database
      .select({
        id: users.id,
        displayName: users.displayName,
        avatarKey: users.avatarKey,
        fixtureKey: users.fixtureKey,
        expiresAt: applicationSessions.expiresAt,
      })
      .from(applicationSessions)
      .innerJoin(users, eq(applicationSessions.userId, users.id))
      .where(
        and(
          eq(applicationSessions.id, sessionId),
          eq(applicationSessions.environment, options.environment.APP_ENV),
          eq(
            applicationSessions.fixtureNamespace,
            options.environment.DEMO_FIXTURE_NAMESPACE,
          ),
          eq(
            users.fixtureNamespace,
            options.environment.DEMO_FIXTURE_NAMESPACE,
          ),
          eq(users.status, "active"),
          isNull(applicationSessions.revokedAt),
          gt(applicationSessions.expiresAt, currentTime),
        ),
      )
      .limit(1);

    if (!result) {
      throw new ApplicationError("unauthenticated");
    }

    const isolatesReviewerRun =
      options.environment.APP_ENV === "preview" ||
      options.environment.APP_ENV === "hosted_demo";

    if (
      isolatesReviewerRun &&
      !reviewerRunIdFromFixtureKey(result.fixtureKey)
    ) {
      throw new ApplicationError("unauthenticated");
    }

    return principalReadModel(result, result.expiresAt);
  }

  async function revokeSessionUsing(
    database: SessionDatabase,
    sessionId: string,
  ) {
    await database
      .update(applicationSessions)
      .set({ revokedAt: now() })
      .where(
        and(
          eq(applicationSessions.id, sessionId),
          eq(applicationSessions.environment, options.environment.APP_ENV),
          eq(
            applicationSessions.fixtureNamespace,
            options.environment.DEMO_FIXTURE_NAMESPACE,
          ),
          isNull(applicationSessions.revokedAt),
        ),
      );
  }

  async function revokeSession(sessionId: string) {
    await revokeSessionUsing(options.database, sessionId);
  }

  async function replaceSession(
    existingSessionId: string | null,
    fictionalPrincipalKey: string,
  ) {
    return options.database.transaction(async (transaction) => {
      const createdSession = await createSessionUsing(
        transaction,
        fictionalPrincipalKey,
      );

      if (existingSessionId) {
        await revokeSessionUsing(transaction, existingSessionId);
      }

      return createdSession;
    });
  }

  async function replaceReviewerRunSession(
    existingSessionId: string | null,
    fictionalPrincipalKey: string,
  ) {
    return options.database.transaction(async (transaction) => {
      const existingReviewerRunId = existingSessionId
        ? await reviewerRunIdForSessionUsing(transaction, existingSessionId)
        : null;
      const reviewerRunId =
        existingReviewerRunId ?? (options.createReviewerRunId ?? randomUUID)();
      const createdSession = await createReviewerRunSessionUsing(
        transaction,
        fictionalPrincipalKey,
        reviewerRunId,
      );

      if (existingSessionId) {
        await revokeSessionUsing(transaction, existingSessionId);
      }

      return createdSession;
    });
  }

  return {
    createSession,
    replaceReviewerRunSession,
    replaceSession,
    resolveSession,
    revokeSession,
  };
}
