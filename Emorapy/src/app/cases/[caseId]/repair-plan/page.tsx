import { cookies } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";

import { AuthenticatedHeader } from "@/features/navigation/authenticated-header";
import { AuthenticatedPageFreshnessGuard } from "@/features/session/authenticated-page-freshness-guard";
import { RepairPlanSurface } from "@/features/room/repair-plan-surface";
import { EndedRoomUnavailable } from "@/features/room/ended-room-unavailable";
import styles from "@/features/room/repair-plan.module.css";
import { resolveCurrentPrincipal } from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";
import { getAuthEnvironment } from "@/server/config/auth-environment";
import { getRoomRuntime } from "@/server/domain/room/room-runtime";
import { ApplicationError } from "@/shared/contracts/application-error";
import type { RepairPlanSurfaceReadModel } from "@/shared/contracts/room";
import type { RepairPlanDesignReadModel } from "@/shared/contracts/repair-plan-design";

export const dynamic = "force-dynamic";

type Props = Readonly<{ params: Promise<Readonly<{ caseId: string }>> }>;

export default async function RepairPlanPage({ params }: Props) {
  const cookieStore = await cookies();
  const principal = await resolveCurrentPrincipal(
    cookieStore.get(sessionCookieName)?.value,
  );
  if (!principal) redirect("/start");
  const authEnvironment = getAuthEnvironment();
  const clerkPublishableKey =
    authEnvironment.provider === "clerk"
      ? authEnvironment.publishableKey
      : null;
  const parsedCaseId = z
    .string()
    .uuid()
    .safeParse((await params).caseId);
  if (!parsedCaseId.success) notFound();

  let surface: RepairPlanSurfaceReadModel;
  try {
    surface = await getRoomRuntime().service.getRepairPlan(
      principal.id,
      parsedCaseId.data,
    );
  } catch (error) {
    if (error instanceof ApplicationError && error.code === "case_closed") {
      return (
        <main id="main-content" className={styles.page}>
          <AuthenticatedHeader
            authProvider={principal.authProvider}
            clerkPublishableKey={clerkPublishableKey}
            current={null}
            displayName={principal.displayName}
            variant="focus"
          />
          <EndedRoomUnavailable />
        </main>
      );
    }
    if (
      error instanceof ApplicationError &&
      ["not_found", "relationship_unlinked"].includes(error.code)
    ) {
      notFound();
    }
    if (
      error instanceof ApplicationError &&
      ["safety_hold", "internal_failure"].includes(error.code)
    ) {
      return (
        <main id="main-content" className={styles.page}>
          <AuthenticatedHeader
            authProvider={principal.authProvider}
            clerkPublishableKey={clerkPublishableKey}
            current={null}
            displayName={principal.displayName}
            variant="focus"
          />
          <section className={styles.unavailable}>
            <p className={styles.eyebrow}>Not available right now</p>
            <h1>Repair Plan is not available here.</h1>
            <p>
              {error.code === "safety_hold"
                ? "Shared artifacts are hidden while the safety boundary is active. Use the available private continuation path."
                : "Your Room conversation is not affected. Reload this page later or return to the Room."}
            </p>
            <Link href="/home">Return home</Link>
          </section>
        </main>
      );
    }
    throw error;
  }

  let design: RepairPlanDesignReadModel | null = null;
  let designUnavailable = false;
  const participants = surface.participants;
  try {
    const candidateDesign = await getRoomRuntime().repairPlanDesignService.read(
      principal.id,
      parsedCaseId.data,
    );
    if (candidateDesign.readiness !== "temporarily_unavailable") {
      design = candidateDesign;
    }
  } catch (error) {
    if (!(error instanceof ApplicationError)) throw error;
    designUnavailable = true;
  }

  return (
    <main id="main-content" className={styles.page}>
      <AuthenticatedPageFreshnessGuard expectedPrincipalId={principal.id} />
      <AuthenticatedHeader
        audience="Your choices here are private"
        authProvider={principal.authProvider}
        back={{ href: surface.roomHref, label: "Return to conversation" }}
        clerkPublishableKey={clerkPublishableKey}
        current={null}
        displayName={principal.displayName}
        variant="focus"
      />
      <RepairPlanSurface
        actorUserId={principal.id}
        initialSurface={surface}
        initialDesign={design}
        initialDesignUnavailable={designUnavailable}
        participants={participants}
      />
    </main>
  );
}
