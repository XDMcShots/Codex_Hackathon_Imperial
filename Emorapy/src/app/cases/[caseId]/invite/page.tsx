import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";

import { InvitationOwnerWorkspace } from "@/features/invitation/invitation-owner-workspace";
import { AuthenticatedHeader } from "@/features/navigation/authenticated-header";
import { resolveCurrentPrincipal } from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";
import { getAuthEnvironment } from "@/server/config/auth-environment";
import { getInvitationRuntime } from "@/server/domain/invitation/invitation-runtime";
import { ApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";
type Props = Readonly<{ params: Promise<Readonly<{ caseId: string }>> }>;

export default async function InvitationOwnerPage({ params }: Props) {
  const cookieStore = await cookies();
  const principal = await resolveCurrentPrincipal(
    cookieStore.get(sessionCookieName)?.value,
  );
  if (!principal) redirect("/start");
  const authEnvironment = getAuthEnvironment();
  const caseId = (await params).caseId;
  let invitation;
  try {
    invitation = await getInvitationRuntime().service.getForOwner(
      principal.id,
      caseId,
    );
  } catch (error) {
    if (
      error instanceof ApplicationError &&
      error.code === "relationship_unlinked"
    )
      redirect("/home");
    if (!(error instanceof ApplicationError) || error.code !== "not_found")
      throw error;
    try {
      invitation = await getInvitationRuntime().service.previewForOwner(
        principal.id,
        caseId,
      );
    } catch (previewError) {
      if (
        previewError instanceof ApplicationError &&
        previewError.code === "not_found"
      )
        notFound();
      throw previewError;
    }
  }
  return (
    <InvitationOwnerWorkspace
      key={`${principal.id}:${caseId}`}
      actorUserId={principal.id}
      initial={invitation}
      header={
        <AuthenticatedHeader
          audience="Neutral process only"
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
      }
    />
  );
}
