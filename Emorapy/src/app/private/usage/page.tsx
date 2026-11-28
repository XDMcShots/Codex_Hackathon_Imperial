import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { AccountUsagePanel } from "@/features/usage/account-usage-panel";
import styles from "@/features/usage/account-usage-panel.module.css";
import { AuthenticatedHeader } from "@/features/navigation/authenticated-header";
import { AuthenticatedPageFreshnessGuard } from "@/features/session/authenticated-page-freshness-guard";
import { resolveCurrentPrincipal } from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";
import { getAuthEnvironment } from "@/server/config/auth-environment";
import { getAccountUsageDisplayRuntime } from "@/server/usage-metering/account-display-runtime";
import { isLocalDemoUsageAvailable } from "@/shared/contracts/usage-display";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function UsagePage() {
  const cookieStore = await cookies();
  const principal = await resolveCurrentPrincipal(
    cookieStore.get(sessionCookieName)?.value,
  );
  if (!principal) redirect("/start");
  if (
    !isLocalDemoUsageAvailable({
      appEnv: process.env.APP_ENV,
      authProvider: process.env.AUTH_PROVIDER,
      databaseTarget: process.env.DATABASE_TARGET,
    }) &&
    (await getAccountUsageDisplayRuntime().read(principal.id, "private"))
      .status !== "available"
  )
    redirect("/home");

  const authEnvironment = getAuthEnvironment();

  return (
    <main className={styles.page} id="main-content">
      <AuthenticatedPageFreshnessGuard expectedPrincipalId={principal.id} />
      <AuthenticatedHeader
        authProvider={principal.authProvider}
        clerkPublishableKey={
          authEnvironment.provider === "clerk"
            ? authEnvironment.publishableKey
            : null
        }
        current="usage"
        displayName={principal.displayName}
      />
      <header className={styles.hero}>
        <h1>Usage</h1>
      </header>
      <AccountUsagePanel actorId={principal.id} key={principal.id} />
    </main>
  );
}
