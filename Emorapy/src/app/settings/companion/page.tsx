import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";

import { CompanionSettings } from "@/features/companion/companion-settings";
import styles from "@/features/companion/companion.module.css";
import { productName } from "@/features/mental-support/brand";
import { MentalSupportIdentity } from "@/features/mental-support/identity";
import theme from "@/features/mental-support/mental-support.module.css";
import { AuthenticatedPageFreshnessGuard } from "@/features/session/authenticated-page-freshness-guard";
import { resolveCurrentPrincipal } from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";

export const dynamic = "force-dynamic";

export const metadata = { title: `Companion Settings | ${productName}` };

export default async function CompanionSettingsPage() {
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
        <Link
          className={theme.dashboardLink}
          href="/dashboard"
          prefetch={false}
        >
          Dashboard
        </Link>
      </header>
      <div className={styles.frame}>
        <h1 id="companion-title">Choose your companion</h1>
        <CompanionSettings key={principal.id} principalId={principal.id} />
      </div>
    </main>
  );
}
