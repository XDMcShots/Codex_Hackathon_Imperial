import {
  CaretRight,
  ChatCircle,
  ChatCircleDots,
  FileText,
  PawPrint,
} from "@phosphor-icons/react/ssr";
import { cookies, headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";

import { productName } from "@/features/mental-support/brand";
import { MentalSupportIdentity } from "@/features/mental-support/identity";
import styles from "@/features/mental-support/mental-support.module.css";
import { mentalSupportTools } from "@/features/mental-support/tool-links";
import { canDictatePrivateDraft } from "@/features/private-conversation/private-dictation-access";
import { AuthenticatedPageFreshnessGuard } from "@/features/session/authenticated-page-freshness-guard";
import { ClerkLogoutButton } from "@/features/session/clerk-logout-button";
import { LogoutButton } from "@/features/session/logout-button";
import { resolveCurrentPrincipal } from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";
import { getAuthEnvironment } from "@/server/config/auth-environment";

export const dynamic = "force-dynamic";

export const metadata = { title: `Dashboard | ${productName}` };

const features = [
  { href: "/private", label: "Chat Room", Icon: ChatCircle },
  { href: "/settings/companion", label: "Companion settings", Icon: PawPrint },
  { href: "/interview", label: "Personal Interview", Icon: ChatCircleDots },
  { href: "/therapist-handoff", label: "Therapist Handoff", Icon: FileText },
  ...mentalSupportTools,
] as const;

export default async function DashboardPage() {
  const cookieStore = await cookies();
  const principal = await resolveCurrentPrincipal(
    cookieStore.get(sessionCookieName)?.value,
  );
  if (!principal) redirect("/start");

  const environment = getAuthEnvironment();
  const chatNeedsDocument = canDictatePrivateDraft(await headers(), principal);

  return (
    <main id="main-content" className={styles.theme}>
      <AuthenticatedPageFreshnessGuard expectedPrincipalId={principal.id} />
      <header className={styles.publicHeader}>
        <MentalSupportIdentity />
        {principal.authProvider === "clerk" &&
        environment.provider === "clerk" ? (
          <ClerkLogoutButton publishableKey={environment.publishableKey} />
        ) : (
          <LogoutButton />
        )}
      </header>
      <div className={styles.dashboard}>
        <h1 id="dashboard-title">Your dashboard</h1>
        <nav aria-labelledby="dashboard-title">
          <ul className={styles.featureList}>
            {features.map(({ href, label, Icon }) => {
              const tile = (
                <>
                  <span className={styles.featureIcon} aria-hidden="true">
                    <Icon size={24} />
                  </span>
                  {label}
                  <CaretRight aria-hidden="true" size={16} />
                </>
              );
              return (
                <li key={href}>
                  {href === "/private" && chatNeedsDocument ? (
                    // Microphone policy is set only on the Chat Room document.
                    <a href="/private">{tile}</a>
                  ) : (
                    <Link href={href} prefetch={false}>{tile}</Link>
                  )}
                </li>
              );
            })}
          </ul>
        </nav>
      </div>
    </main>
  );
}
