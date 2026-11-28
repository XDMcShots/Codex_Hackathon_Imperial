import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";

import { SafetyPrivateView } from "@/features/safety/safety-private-view";
import { ConversationWorkspace } from "@/features/chats/conversation-workspace";
import styles from "@/features/safety/safety.module.css";
import { AuthenticatedHeader } from "@/features/navigation/authenticated-header";
import { resolveCurrentPrincipal } from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";
import { getAuthEnvironment } from "@/server/config/auth-environment";
import { getSafetyRuntime } from "@/server/domain/safety/safety-runtime";
import { ApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";

type Props = Readonly<{ params: Promise<Readonly<{ caseId: string }>> }>;

export default async function PrivateSafetyPage({ params }: Props) {
  const cookieStore = await cookies();
  const principal = await resolveCurrentPrincipal(
    cookieStore.get(sessionCookieName)?.value,
  );
  if (!principal) redirect("/start");
  const authEnvironment = getAuthEnvironment();
  const caseId = (await params).caseId;
  let safety;
  try {
    safety = await getSafetyRuntime().service.getSafety(principal.id, caseId);
  } catch (error) {
    if (error instanceof ApplicationError && error.code === "not_found") {
      notFound();
    }
    throw error;
  }
  return (
    <ConversationWorkspace key={principal.id}>
      <main id="main-content" className={styles.page}>
        <AuthenticatedHeader
          audience={`Private to ${principal.displayName}`}
          authProvider={principal.authProvider}
          clerkPublishableKey={
            authEnvironment.provider === "clerk"
              ? authEnvironment.publishableKey
              : null
          }
          current={null}
          displayName={principal.displayName}
          variant="focus"
        />
        <SafetyPrivateView initialSafety={safety} actorUserId={principal.id} />
      </main>
    </ConversationWorkspace>
  );
}
