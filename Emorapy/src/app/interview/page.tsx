import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";

import { productName } from "@/features/mental-support/brand";
import { MentalSupportIdentity } from "@/features/mental-support/identity";
import theme from "@/features/mental-support/mental-support.module.css";
import { AdaptiveInterview } from "@/features/personal-interview/adaptive-interview";
import { PersonalInterview } from "@/features/personal-interview/personal-interview";
import styles from "@/features/personal-interview/personal-interview.module.css";
import { AuthenticatedPageFreshnessGuard } from "@/features/session/authenticated-page-freshness-guard";
import { resolveCurrentPrincipal } from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";
import { canPlayInterviewVoice } from "@/features/avatar-playback/interview-voice-access";
import { localInterviewAccessForPrincipal } from "@/server/domain/private/interview/personal-interview-policy";

export const dynamic = "force-dynamic";

export const metadata = { title: `Personal Interview | ${productName}` };

export default async function InterviewPage({
  searchParams,
}: Readonly<{
  searchParams: Promise<Readonly<{ from?: string | string[] }>>;
}>) {
  const cookieStore = await cookies();
  const principal = await resolveCurrentPrincipal(
    cookieStore.get(sessionCookieName)?.value,
  );
  if (!principal) redirect("/start");
  const requestHeaders = await headers();
  const adaptiveEnabled = localInterviewAccessForPrincipal(
    requestHeaders,
    principal,
  );
  const { from } = await searchParams;
  if (
    (Array.isArray(from) ? from.includes("chat") : from === "chat") &&
    !adaptiveEnabled
  )
    notFound();

  return (
    <main id="main-content" className={theme.theme}>
      <AuthenticatedPageFreshnessGuard expectedPrincipalId={principal.id} />
      <header className={theme.publicHeader}>
        <MentalSupportIdentity />
      </header>
      <div className={styles.frame}>
        <h1>Personal Interview</h1>
        {adaptiveEnabled ? (
          <AdaptiveInterview
            key={principal.id}
            principalId={principal.id}
            voiceAvailable={canPlayInterviewVoice(requestHeaders, principal)}
          />
        ) : (
          <PersonalInterview key={principal.id} principalId={principal.id} />
        )}
      </div>
    </main>
  );
}
