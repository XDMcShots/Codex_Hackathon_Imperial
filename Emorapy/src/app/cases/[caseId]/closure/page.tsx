import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";

import { ClosureView } from "@/features/closure/closure-view";
import styles from "@/features/closure/closure.module.css";
import { AuthenticatedHeader } from "@/features/navigation/authenticated-header";
import { resolveCurrentPrincipal } from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";
import { getAuthEnvironment } from "@/server/config/auth-environment";
import { getClosureRuntime } from "@/server/domain/closure/closure-runtime";
import { ApplicationError } from "@/shared/contracts/application-error";

export const dynamic = "force-dynamic";

type Props = Readonly<{ params: Promise<Readonly<{ caseId: string }>> }>;

export default async function ClosurePage({ params }: Props) {
  const cookieStore = await cookies();
  const principal = await resolveCurrentPrincipal(
    cookieStore.get(sessionCookieName)?.value,
  );
  if (!principal) redirect("/start");
  const authEnvironment = getAuthEnvironment();
  const caseId = (await params).caseId;
  let closure;
  try {
    closure = await getClosureRuntime().service.getClosure(
      principal.id,
      caseId,
    );
  } catch (error) {
    if (error instanceof ApplicationError && error.code === "not_found") {
      notFound();
    }
    throw error;
  }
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
      <ClosureView closure={closure} />
    </main>
  );
}
