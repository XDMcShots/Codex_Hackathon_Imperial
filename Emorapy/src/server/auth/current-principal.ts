import { auth, currentUser } from "@clerk/nextjs/server";

import { createClerkPrincipalService } from "@/server/auth/clerk-principal-service";
import type {
  CurrentPrincipal,
  CurrentSession,
} from "@/server/auth/current-principal-contract";
import { getDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import { getAuthEnvironment } from "@/server/config/auth-environment";
import { getDatabaseEnvironment } from "@/server/config/database-environment";
import { getDatabaseConnection } from "@/server/data/database";
import { createDemoSessionService } from "@/server/auth/demo-session-service";
import { verifySessionReference } from "@/server/auth/session-cookie";
import { ApplicationError } from "@/shared/contracts/application-error";

export async function resolveCurrentSession(cookieValue: string | undefined) {
  const authEnvironment = getAuthEnvironment();

  if (authEnvironment.provider === "disabled") return null;

  if (authEnvironment.provider === "clerk") {
    const currentAuth = await auth();
    if (!currentAuth.userId || !currentAuth.sessionId) return null;
    const tokenExpiry = currentAuth.sessionClaims?.exp;
    if (
      typeof tokenExpiry !== "number" ||
      !Number.isSafeInteger(tokenExpiry * 1000) ||
      tokenExpiry * 1000 <= Date.now()
    )
      return null;
    const authenticationExpiresAt = tokenExpiry * 1000;

    const databaseEnvironment = getDatabaseEnvironment();
    const service = createClerkPrincipalService({
      database: getDatabaseConnection().database,
      fixtureNamespace: databaseEnvironment.DEMO_FIXTURE_NAMESPACE,
      environment: authEnvironment,
    });
    const existingPrincipal = await service.resolveExisting(currentAuth.userId);
    if (existingPrincipal) {
      return {
        sessionId: currentAuth.sessionId,
        principal: existingPrincipal,
        authenticationExpiresAt,
      } satisfies CurrentSession;
    }

    const isPreparedJudge =
      currentAuth.userId === authEnvironment.mayaUserId ||
      currentAuth.userId === authEnvironment.danielUserId;
    const clerkUser = isPreparedJudge ? null : await currentUser();
    if (!isPreparedJudge && !clerkUser) return null;
    const displayName = clerkUser
      ? [clerkUser.firstName, clerkUser.lastName].filter(Boolean).join(" ") ||
        clerkUser.username ||
        "Guest participant"
      : "Prepared judge";

    return {
      sessionId: currentAuth.sessionId,
      principal: await service.provision(currentAuth.userId, displayName),
      authenticationExpiresAt,
    } satisfies CurrentSession;
  }

  const environment = getDemoSessionEnvironment();
  const sessionId = verifySessionReference(
    cookieValue,
    environment.APP_ENV,
    environment.SESSION_SIGNING_SECRET,
  );

  if (!sessionId) {
    return null;
  }

  const service = createDemoSessionService({
    database: getDatabaseConnection().database,
    environment,
  });

  try {
    return {
      sessionId,
      principal: await service.resolveSession(sessionId),
      authenticationExpiresAt: null,
    };
  } catch (error) {
    if (error instanceof ApplicationError && error.code === "unauthenticated") {
      return null;
    }

    throw error;
  }
}

export async function resolveCurrentPrincipal(
  cookieValue: string | undefined,
): Promise<CurrentPrincipal | null> {
  return (await resolveCurrentSession(cookieValue))?.principal ?? null;
}

export async function requireCurrentSession(cookieValue: string | undefined) {
  const session = await resolveCurrentSession(cookieValue);

  if (!session) {
    throw new ApplicationError("unauthenticated");
  }

  return session satisfies CurrentSession;
}

export async function requireCurrentPrincipal(
  cookieValue: string | undefined,
): Promise<CurrentPrincipal> {
  return (await requireCurrentSession(cookieValue)).principal;
}
