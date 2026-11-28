import { cookies } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import styles from "@/features/private-case/private-case.module.css";
import { PrivateCasePreparation } from "@/features/private-case/private-case-preparation";
import { AuthenticatedHeader } from "@/features/navigation/authenticated-header";
import { resolveCurrentPrincipal } from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";
import { getAuthEnvironment } from "@/server/config/auth-environment";
import { getPrivateCaseRuntime } from "@/server/domain/case/private-case-runtime";
import { getCaseReadinessRuntime } from "@/server/domain/case/case-readiness-runtime";
import { getStructuredReflectionRuntime } from "@/server/domain/case/structured-reflection-runtime";
import { getContextCapsuleRuntime } from "@/server/domain/consent/context-capsule-runtime";
import { getModelProcessingProvider } from "@/server/runtime/model-runtime";
import { ApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";

type Props = Readonly<{ params: Promise<Readonly<{ caseId: string }>> }>;

export default async function PrivateCasePreparationPage({ params }: Props) {
  const cookieStore = await cookies();
  const principal = await resolveCurrentPrincipal(
    cookieStore.get(sessionCookieName)?.value,
  );

  if (!principal) redirect("/start");
  const authEnvironment = getAuthEnvironment();

  let privateCase;
  let structuredReview;
  let capsuleReview;
  let readiness = null;
  try {
    const caseId = (await params).caseId;
    privateCase = await getPrivateCaseRuntime().service.getCase(
      principal.id,
      caseId,
    );
    [structuredReview, capsuleReview, readiness] = await Promise.all([
      getStructuredReflectionRuntime().service.getReview(principal.id, caseId),
      getContextCapsuleRuntime().service.getReview(principal.id, caseId),
      privateCase.status === "partner_preparing" ||
      privateCase.status === "room_ready"
        ? getCaseReadinessRuntime().service.getReadiness(principal.id, caseId)
        : Promise.resolve(null),
    ]);
  } catch (error) {
    if (error instanceof ApplicationError && error.code === "not_found") {
      notFound();
    }
    throw error;
  }

  if (
    privateCase.status !== "private_draft" &&
    privateCase.status !== "awaiting_partner" &&
    privateCase.status !== "partner_preparing" &&
    privateCase.status !== "room_ready" &&
    privateCase.status !== "room_active"
  )
    notFound();

  return (
    <main id="main-content" className={styles.shell}>
      <AuthenticatedHeader
        audience={`Private to ${principal.displayName}`}
        authProvider={principal.authProvider}
        back={
          privateCase.status === "room_active"
            ? { href: `/cases/${privateCase.id}/room`, label: "Return to Room" }
            : undefined
        }
        clerkPublishableKey={
          authEnvironment.provider === "clerk"
            ? authEnvironment.publishableKey
            : null
        }
        current={null}
        displayName={principal.displayName}
        variant="focus"
      />
      <PrivateCasePreparation
        initialCase={privateCase}
        initialStructuredReview={structuredReview}
        initialCapsuleReview={capsuleReview}
        initialReadiness={readiness}
        modelProvider={getModelProcessingProvider()}
      />
      {privateCase.status !== "room_active" &&
      privateCase.caseRole === "creator" ? (
        <p>
          <Link href={`/cases/${privateCase.id}/invite`}>
            Review neutral invitation
          </Link>
        </p>
      ) : null}
    </main>
  );
}
