import { cookies } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";

import { MentalSupportAccountShell } from "@/features/mental-support/identity";
import { DemoSessionChooser } from "@/features/session/demo-session-chooser";
import styles from "@/features/session/session.module.css";
import { resolveCurrentPrincipal } from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";
import { getAuthEnvironment } from "@/server/config/auth-environment";
import { getCoreEnvironment } from "@/server/config/environment";

export const dynamic = "force-dynamic";

type LocalSessionIntent = "sign-in" | "create-account";

type Props = Readonly<{
  searchParams: Promise<
    Readonly<Record<string, string | string[] | undefined>>
  >;
}>;

export default async function LocalSessionHarnessPage({ searchParams }: Props) {
  const environment = getCoreEnvironment();
  const authEnvironment = getAuthEnvironment();

  if (
    authEnvironment.provider !== "demo" ||
    (environment.APP_ENV !== "local" && environment.APP_ENV !== "test")
  ) {
    notFound();
  }

  const cookieStore = await cookies();
  const currentPrincipal = await resolveCurrentPrincipal(
    cookieStore.get(sessionCookieName)?.value,
  );
  const currentPrincipalName =
    currentPrincipal?.displayName === "Maya" ||
    currentPrincipal?.displayName === "Daniel"
      ? currentPrincipal.displayName
      : null;
  const { intent: requestedIntent, next } = await searchParams;
  const entryIntent: LocalSessionIntent =
    requestedIntent === "create-account" ? "create-account" : "sign-in";

  if (next === "dashboard" || next === "private") {
    return (
      <MentalSupportAccountShell>
        <DemoSessionChooser
          destination={`/${next}`}
          currentPrincipalName={currentPrincipalName}
          entryIntent={entryIntent}
        />
      </MentalSupportAccountShell>
    );
  }

  return (
    <main id="main-content" className={styles.testHarnessShell}>
      <header className={styles.testHarnessHeader}>
        <Link href="/start">EMORAPY</Link>
        <span>Internal local/test harness</span>
      </header>
      <section
        aria-label="Synthetic account session"
        className={styles.testHarnessPanel}
      >
        <DemoSessionChooser
          destination="/home"
          currentPrincipalName={currentPrincipalName}
          entryIntent={entryIntent}
        />
      </section>
    </main>
  );
}
