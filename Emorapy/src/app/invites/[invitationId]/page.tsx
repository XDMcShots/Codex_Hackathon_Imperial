import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";

import styles from "@/features/invitation/invitation.module.css";
import { AuthenticatedHeader } from "@/features/navigation/authenticated-header";
import { resolveCurrentPrincipal } from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";
import { getAuthEnvironment } from "@/server/config/auth-environment";
import { getInvitationRuntime } from "@/server/domain/invitation/invitation-runtime";
import { ApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
type Props = Readonly<{ params: Promise<Readonly<{ invitationId: string }>> }>;

export default async function InvitationRecipientPage({ params }: Props) {
  const cookieStore = await cookies();
  const principal = await resolveCurrentPrincipal(
    cookieStore.get(sessionCookieName)?.value,
  );
  if (!principal) redirect("/start");
  const authEnvironment = getAuthEnvironment();
  let invitation;
  try {
    invitation = await getInvitationRuntime().service.getForRecipient(
      principal.id,
      (await params).invitationId,
    );
  } catch (error) {
    if (
      error instanceof ApplicationError &&
      error.code === "relationship_unlinked"
    )
      redirect("/home");
    if (error instanceof ApplicationError && error.code === "not_found")
      notFound();
    throw error;
  }
  return (
    <main id="main-content" className={styles.shell}>
      <AuthenticatedHeader
        audience="Participation is voluntary"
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
      <InvitationResponse initial={invitation} />
    </main>
  );
}
import { InvitationResponse } from "@/features/invitation/invitation-response";
