import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";

import { AuthenticatedPageFreshnessGuard } from "@/features/session/authenticated-page-freshness-guard";
import { resolveCurrentPrincipal } from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";

import styles from "./support-workspace.module.css";

export async function SupportWorkspacePage({
  title,
  children,
}: {
  title: string;
  children: (principalId: string) => ReactNode;
}) {
  const cookieStore = await cookies();
  const principal = await resolveCurrentPrincipal(
    cookieStore.get(sessionCookieName)?.value,
  );
  if (!principal) redirect("/start");

  return (
    <main id="main-content" className={styles.page}>
      <AuthenticatedPageFreshnessGuard expectedPrincipalId={principal.id} />
      <div className={styles.frame}>
        <header className={styles.header}>
          <Link href="/private" className={styles.back}>
            <span aria-hidden="true">←</span> Back to chat
          </Link>
          <h1 className={styles.title}>{title}</h1>
        </header>
        {children(principal.id)}
      </div>
    </main>
  );
}
