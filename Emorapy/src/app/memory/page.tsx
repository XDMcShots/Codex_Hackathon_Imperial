import { cookies } from "next/headers";
import type { Route } from "next";
import { redirect } from "next/navigation";

import { ContextMemoryOverview } from "@/features/context-memory/context-memory-overview";
import styles from "@/features/context-memory/context-memory.module.css";
import { AuthenticatedHeader } from "@/features/navigation/authenticated-header";
import { AuthenticatedPageFreshnessGuard } from "@/features/session/authenticated-page-freshness-guard";
import { resolveCurrentPrincipal } from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";
import { getAuthEnvironment } from "@/server/config/auth-environment";
import { getPrivateCaseRuntime } from "@/server/domain/case/private-case-runtime";
import { getRelationshipOverview } from "@/server/domain/relationship/relationship-overview";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function ContextMemoryPage() {
  const cookieStore = await cookies();
  const principal = await resolveCurrentPrincipal(
    cookieStore.get(sessionCookieName)?.value,
  );
  if (!principal) redirect("/start");

  const authEnvironment = getAuthEnvironment();
  const [relationshipRead, caseRead] = await Promise.allSettled([
    getRelationshipOverview(principal.id),
    getPrivateCaseRuntime().service.listActiveCaseSummaries(principal.id),
  ]);
  const sharedVerificationFailed =
    relationshipRead.status === "rejected" || caseRead.status === "rejected";
  const relationship =
    relationshipRead.status === "fulfilled" ? relationshipRead.value : null;
  const linkedRelationship =
    !sharedVerificationFailed && relationship?.lifecycle?.status === "linked"
      ? relationship.lifecycle
      : null;
  const caseSummaries =
    !sharedVerificationFailed && caseRead.status === "fulfilled"
      ? caseRead.value
      : [];
  const currentRoom = caseSummaries.find(
    (summary) => summary.archivedAt === null && summary.roomId !== null,
  );
  const sharedContext = sharedVerificationFailed
    ? {
        destination: "/memory" as Route,
        label: "Check Shared context again",
        participantName: null,
        status: "verification_failed" as const,
      }
    : currentRoom
      ? {
          destination:
            `/rooms/${currentRoom.roomId}#mobile-room-support-context-panel` as Route,
          label: "Open Trust Ledger",
          participantName:
            linkedRelationship?.otherParticipant.displayName ?? null,
          status: "room_available" as const,
        }
      : linkedRelationship
        ? {
            destination: "/relationship" as Route,
            label: "Review relationship",
            participantName: linkedRelationship.otherParticipant.displayName,
            status: "relationship_only" as const,
          }
        : {
            destination: "/relationship" as Route,
            label: "Review relationship",
            participantName: null,
            status: "unavailable" as const,
          };

  return (
    <main id="main-content" className={styles.page}>
      <AuthenticatedPageFreshnessGuard expectedPrincipalId={principal.id} />
      <AuthenticatedHeader
        accountUtilityCurrent
        authProvider={principal.authProvider}
        clerkPublishableKey={
          authEnvironment.provider === "clerk"
            ? authEnvironment.publishableKey
            : null
        }
        current={null}
        displayName={principal.displayName}
      />
      <ContextMemoryOverview
        principalId={principal.id}
        displayName={principal.displayName}
        sharedContext={sharedContext}
      />
    </main>
  );
}
