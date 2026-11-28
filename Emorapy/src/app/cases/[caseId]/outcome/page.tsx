import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";

import { PrivateOutcome } from "@/features/outcome/private-outcome";
import styles from "@/features/outcome/outcome.module.css";
import {
  isSharedMemoryAuthorityUnavailableCode,
  type SharedMemoryPanelState,
} from "@/features/outcome/shared-memory-panel-state";
import { AuthenticatedHeader } from "@/features/navigation/authenticated-header";
import { AuthenticatedPageFreshnessGuard } from "@/features/session/authenticated-page-freshness-guard";
import { resolveCurrentPrincipal } from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";
import { getAuthEnvironment } from "@/server/config/auth-environment";
import { getOutcomeRuntime } from "@/server/domain/outcomes/outcome-runtime";
import { getPrivateLearningRuntime } from "@/server/domain/memory/private-learning-runtime";
import { getSharedMemoryRuntime } from "@/server/domain/memory/shared-memory-runtime";
import { getModelProcessingProvider } from "@/server/runtime/model-runtime";
import { ApplicationError } from "@/shared/contracts/application-error";
import type { PrivateLearningReadModel } from "@/shared/contracts/memory";
import type { PrivateOutcomeReadModel } from "@/shared/contracts/outcome";

export const dynamic = "force-dynamic";
type Props = Readonly<{ params: Promise<Readonly<{ caseId: string }>> }>;

export default async function PrivateOutcomePage({ params }: Props) {
  const cookieStore = await cookies();
  const principal = await resolveCurrentPrincipal(
    cookieStore.get(sessionCookieName)?.value,
  );
  if (!principal) redirect("/start");
  const authEnvironment = getAuthEnvironment();
  const caseId = (await params).caseId;
  let outcome: PrivateOutcomeReadModel;
  let learning: PrivateLearningReadModel;
  try {
    [outcome, learning] = await Promise.all([
      getOutcomeRuntime().service.getOutcome(principal.id, caseId),
      getPrivateLearningRuntime().service.getLearning(principal.id, caseId),
    ]);
  } catch (error) {
    if (error instanceof ApplicationError && error.code === "not_found") {
      notFound();
    }
    throw error;
  }

  let sharedMemoryState: SharedMemoryPanelState = { status: "not_loaded" };
  if (outcome.status === "submitted") {
    try {
      sharedMemoryState = {
        status: "available",
        memory: await getSharedMemoryRuntime().service.getMemory(
          principal.id,
          caseId,
        ),
      };
    } catch (error) {
      if (
        error instanceof ApplicationError &&
        isSharedMemoryAuthorityUnavailableCode(error.code)
      ) {
        sharedMemoryState = { status: "shared_access_unavailable" };
      } else {
        throw error;
      }
    }
  }

  return (
    <main id="main-content" className={styles.page}>
      <AuthenticatedPageFreshnessGuard expectedPrincipalId={principal.id} />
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
      <PrivateOutcome
        actorUserId={principal.id}
        initialOutcome={outcome}
        initialLearning={learning}
        initialSharedMemoryState={sharedMemoryState}
        modelProvider={getModelProcessingProvider()}
      />
    </main>
  );
}
