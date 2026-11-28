import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { NewRoomWorkspace } from "@/features/private-case/new-room-workspace";
import { AuthenticatedHeader } from "@/features/navigation/authenticated-header";
import { resolveCurrentPrincipal } from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";
import { getAuthEnvironment } from "@/server/config/auth-environment";
import { getRelationshipOverview } from "@/server/domain/relationship/relationship-overview";

export const dynamic = "force-dynamic";

export default async function NewPrivateCasePage() {
  const cookieStore = await cookies();
  const principal = await resolveCurrentPrincipal(
    cookieStore.get(sessionCookieName)?.value,
  );

  if (!principal) redirect("/start");
  const authEnvironment = getAuthEnvironment();
  const relationship = await getRelationshipOverview(principal.id);
  const canStart = relationship.lifecycle?.status === "linked";
  const blockedReason =
    relationship.lifecycle?.status === "paused"
      ? "paused"
      : relationship.lifecycle?.status === "unlinked"
        ? "unlinked"
        : "not_linked";

  return (
    <NewRoomWorkspace
      key={principal.id}
      actorUserId={principal.id}
      canStart={canStart}
      blockedReason={blockedReason}
      header={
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
      }
    />
  );
}
