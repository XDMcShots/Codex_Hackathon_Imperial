import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { MentalSupportIdentity } from "@/features/mental-support/identity";
import theme from "@/features/mental-support/mental-support.module.css";
import { AdaptiveInterview } from "@/features/personal-interview/adaptive-interview";
import { PersonalInterview } from "@/features/personal-interview/personal-interview";
import styles from "@/features/personal-interview/personal-interview.module.css";
import { AuthenticatedPageFreshnessGuard } from "@/features/session/authenticated-page-freshness-guard";
import { resolveCurrentPrincipal } from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";
import { localInterviewEnabled } from "@/server/domain/private/interview/personal-interview-policy";

export const dynamic = "force-dynamic";

export const metadata = { title: "Personal Interview | Mental Support" };

export default async function InterviewPage() {
  const cookieStore = await cookies();
  const principal = await resolveCurrentPrincipal(
    cookieStore.get(sessionCookieName)?.value,
  );
  if (!principal) redirect("/start");

  return (
    <main id="main-content" className={theme.theme}>
      <AuthenticatedPageFreshnessGuard expectedPrincipalId={principal.id} />
      <header className={theme.publicHeader}>
        <MentalSupportIdentity />
      </header>
      <div className={styles.frame}>
        <h1>Personal Interview</h1>
        {principal.fictional && localInterviewEnabled() ? (
          <AdaptiveInterview key={principal.id} principalId={principal.id} />
        ) : (
          <PersonalInterview key={principal.id} principalId={principal.id} />
        )}
      </div>
    </main>
  );
}
