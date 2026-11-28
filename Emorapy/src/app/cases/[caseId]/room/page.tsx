import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";

import { RoomAuthorityUnavailable } from "@/features/room/room-authority-unavailable";
import { ConversationWorkspace } from "@/features/chats/conversation-workspace";
import { EndedRoomUnavailable } from "@/features/room/ended-room-unavailable";
import styles from "@/features/room/room.module.css";
import { SafetyHoldUnavailable } from "@/features/safety/safety-hold-unavailable";
import { AuthenticatedHeader } from "@/features/navigation/authenticated-header";
import { resolveCurrentPrincipal } from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";
import { getAuthEnvironment } from "@/server/config/auth-environment";
import { getRoomRuntime } from "@/server/domain/room/room-runtime";
import { getRelationshipRuntime } from "@/server/domain/relationship/relationship-runtime";
import { getSafetyRuntime } from "@/server/domain/safety/safety-runtime";
import { ApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";

type Props = Readonly<{ params: Promise<Readonly<{ caseId: string }>> }>;

export default async function RepairRoomPage({ params }: Props) {
  const cookieStore = await cookies();
  const principal = await resolveCurrentPrincipal(
    cookieStore.get(sessionCookieName)?.value,
  );
  if (!principal) redirect("/start");
  const authEnvironment = getAuthEnvironment();
  const caseId = (await params).caseId;
  try {
    const room = await getRoomRuntime().service.getRoom(principal.id, caseId);
    redirect(`/rooms/${room.roomId}`);
  } catch (error) {
    if (error instanceof ApplicationError && error.code === "case_closed") {
      return (
        <main id="main-content" className={styles.page}>
          <AuthenticatedHeader
            authProvider={principal.authProvider}
            clerkPublishableKey={
              authEnvironment.provider === "clerk"
                ? authEnvironment.publishableKey
                : null
            }
            current="rooms"
            displayName={principal.displayName}
          />
          <EndedRoomUnavailable />
        </main>
      );
    }
    if (error instanceof ApplicationError && error.code === "not_found") {
      notFound();
    }
    if (
      error instanceof ApplicationError &&
      ["relationship_paused", "relationship_unlinked"].includes(error.code)
    ) {
      const unavailableLifecycle =
        await getRelationshipRuntime().lifecycleService.getLifecycleForCase(
          principal.id,
          caseId,
        );
      return (
        <ConversationWorkspace key={`${principal.id}:${caseId}`}>
          <main id="main-content" className={styles.page}>
            <AuthenticatedHeader
              authProvider={principal.authProvider}
              clerkPublishableKey={
                authEnvironment.provider === "clerk"
                  ? authEnvironment.publishableKey
                  : null
              }
              current="rooms"
              displayName={principal.displayName}
            />
            <RoomAuthorityUnavailable
              lifecycle={unavailableLifecycle}
              actorUserId={principal.id}
            />
          </main>
        </ConversationWorkspace>
      );
    }
    if (error instanceof ApplicationError && error.code === "safety_hold") {
      const heldSafety = await getSafetyRuntime().service.getSafety(
        principal.id,
        caseId,
      );
      return (
        <main id="main-content" className={styles.page}>
          <AuthenticatedHeader
            authProvider={principal.authProvider}
            clerkPublishableKey={
              authEnvironment.provider === "clerk"
                ? authEnvironment.publishableKey
                : null
            }
            current="rooms"
            displayName={principal.displayName}
          />
          <SafetyHoldUnavailable safety={heldSafety} />
        </main>
      );
    }
    throw error;
  }
}
