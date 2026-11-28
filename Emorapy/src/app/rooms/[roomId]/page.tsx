import { cookies } from "next/headers";
import type { Viewport } from "next";
import Link from "next/link";
import { ConversationList } from "@/features/chats/conversation-list";
import { ConversationWorkspace } from "@/features/chats/conversation-workspace";
import chatStyles from "@/features/chats/chats.module.css";
import { notFound, redirect } from "next/navigation";

import { getConversationOverview } from "@/server/domain/navigation/conversation-overview";
import { RepairRoom } from "@/features/room/repair-room";
import { EndedRoomUnavailable } from "@/features/room/ended-room-unavailable";
import { AuthenticatedHeader } from "@/features/navigation/authenticated-header";
import { AuthenticatedPageFreshnessGuard } from "@/features/session/authenticated-page-freshness-guard";
import styles from "@/features/room/room.module.css";
import { SafetyHoldUnavailable } from "@/features/safety/safety-hold-unavailable";
import { resolveCurrentPrincipal } from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";
import { getAuthEnvironment } from "@/server/config/auth-environment";
import { getSharedMemoryRuntime } from "@/server/domain/memory/shared-memory-runtime";
import { getRelationshipRuntime } from "@/server/domain/relationship/relationship-runtime";
import { getRoomRuntime } from "@/server/domain/room/room-runtime";
import { getSafetyRuntime } from "@/server/domain/safety/safety-runtime";
import { ApplicationError } from "@/shared/contracts/application-error";
import type { RepairPlanDesignReadModel } from "@/shared/contracts/repair-plan-design";

export const dynamic = "force-dynamic";
export const viewport: Viewport = { interactiveWidget: "resizes-content" };

type Props = Readonly<{ params: Promise<Readonly<{ roomId: string }>> }>;

export default async function RelationshipRoomPage({ params }: Props) {
  const cookieStore = await cookies();
  const principal = await resolveCurrentPrincipal(
    cookieStore.get(sessionCookieName)?.value,
  );
  if (!principal) redirect("/start");
  const environment = getAuthEnvironment();
  const header = (
    <>
      <AuthenticatedPageFreshnessGuard expectedPrincipalId={principal.id} />
      <AuthenticatedHeader
        compactOnNarrow
        current="chats"
        displayName={principal.displayName}
        authProvider={principal.authProvider}
        clerkPublishableKey={
          environment.provider === "clerk" ? environment.publishableKey : null
        }
      />
    </>
  );
  const roomId = (await params).roomId;
  const runtime = getRoomRuntime();
  const principalId = principal.id;
  const endedRoom = (
    <main id="main-content" className={styles.page}>
      {header}
      <EndedRoomUnavailable />
    </main>
  );
  async function handleRoomReadError(error: unknown) {
    if (error instanceof ApplicationError && error.code === "case_closed") {
      return endedRoom;
    }
    if (error instanceof ApplicationError && error.code === "safety_hold") {
      const caseId = await runtime.service.resolveCaseIdForRoom(
        principalId,
        roomId,
      );
      const heldSafety = await getSafetyRuntime().service.getSafety(
        principalId,
        caseId,
      );
      return (
        <main id="main-content" className={styles.page}>
          {header}
          <SafetyHoldUnavailable safety={heldSafety} />
        </main>
      );
    }
    if (
      error instanceof ApplicationError &&
      ["not_found", "relationship_unlinked", "invalid_request"].includes(
        error.code,
      )
    ) {
      notFound();
    }
    throw error;
  }
  let room;

  try {
    room = await runtime.service.getRoomById(principal.id, roomId);
  } catch (error) {
    return handleRoomReadError(error);
  }

  const [
    safetyResult,
    memoryResult,
    lifecycleResult,
    repairPlanDesignResult,
    indexResult,
  ] = await Promise.allSettled([
    getSafetyRuntime().service.getSafety(principal.id, room.caseId),
    getSharedMemoryRuntime().service.getMemory(principal.id, room.caseId),
    getRelationshipRuntime().lifecycleService.getLifecycle(
      principal.id,
      room.relationshipId,
    ),
    runtime.repairPlanDesignService.read(principal.id, room.caseId),
    getConversationOverview(principal.id),
  ]);
  let lifecycle =
    lifecycleResult.status === "fulfilled" ? lifecycleResult.value : null;

  if (
    room.interaction === "active" &&
    lifecycle &&
    lifecycle.status !== "linked"
  ) {
    try {
      room = await runtime.service.getRoomById(principal.id, roomId);
    } catch (error) {
      return handleRoomReadError(error);
    }
    lifecycle = await getRelationshipRuntime().lifecycleService.getLifecycle(
      principal.id,
      room.relationshipId,
    );
  }

  const unavailableSupport = [
    ...(safetyResult.status === "rejected" ? (["safety"] as const) : []),
    ...(memoryResult.status === "rejected" ? (["shared_memory"] as const) : []),
    ...(lifecycleResult.status === "rejected"
      ? (["relationship"] as const)
      : []),
  ];
  const initialRepairPlanDesign: RepairPlanDesignReadModel | null =
    repairPlanDesignResult.status === "fulfilled"
      ? repairPlanDesignResult.value
      : null;
  const initialRepairPlanDesignUnavailable =
    repairPlanDesignResult.status === "rejected";

  return (
    <ConversationWorkspace key={`${principal.id}:${roomId}`} roomId={roomId}>
      <main
        id="main-content"
        className={`${styles.page} ${styles.fullHeightPage}`}
      >
        {header}
        <div
          className={`${chatStyles.workspace} ${chatStyles.roomWorkspace} ${chatStyles.conversationWorkspace}`}
        >
          {indexResult.status === "fulfilled" ? (
            <ConversationList
              index={indexResult.value}
              actorUserId={principal.id}
              archiveReloadRisk="room"
              selectedRoomId={roomId}
              compact
              collapsibleOnNarrow
            />
          ) : (
            <Link href="/chats" prefetch={false}>
              All chats
            </Link>
          )}
          <RepairRoom
            key={`${principal.id}:${roomId}`}
            initialRoom={room}
            initialSafety={
              safetyResult.status === "fulfilled" ? safetyResult.value : null
            }
            initialSharedMemory={
              memoryResult.status === "fulfilled" ? memoryResult.value : null
            }
            initialLifecycle={lifecycle}
            initialRepairPlanDesign={initialRepairPlanDesign}
            initialRepairPlanDesignUnavailable={
              initialRepairPlanDesignUnavailable
            }
            unavailableSupport={unavailableSupport}
          />
        </div>
      </main>
    </ConversationWorkspace>
  );
}
