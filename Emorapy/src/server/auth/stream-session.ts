import type {
  CurrentPrincipal,
  CurrentSession,
} from "@/server/auth/current-principal-contract";
import { ApplicationError } from "@/shared/contracts/application-error";

export async function assertStreamSession(
  session: CurrentSession,
  resolveDemoSession: (sessionId: string) => Promise<CurrentPrincipal>,
) {
  if (session.principal.authProvider === "clerk") {
    if (
      session.authenticationExpiresAt === null ||
      !Number.isSafeInteger(session.authenticationExpiresAt) ||
      session.authenticationExpiresAt <= Date.now()
    )
      throw new ApplicationError("unauthenticated");
    return;
  }

  const principal = await resolveDemoSession(session.sessionId);
  if (principal.id !== session.principal.id) {
    throw new ApplicationError("unauthenticated");
  }
}
