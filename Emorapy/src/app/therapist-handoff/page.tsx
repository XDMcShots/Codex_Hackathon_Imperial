import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";

import { productName } from "@/features/mental-support/brand";
import { MentalSupportIdentity } from "@/features/mental-support/identity";
import theme from "@/features/mental-support/mental-support.module.css";
import { TherapistHandoffPanel } from "@/features/therapist-handoff/therapist-handoff-panel";
import styles from "@/features/therapist-handoff/therapist-handoff.module.css";
import { resolveCurrentSession } from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";
import { therapistHandoffSessionBinding } from "@/server/domain/therapist-handoff/session-binding";

export const dynamic = "force-dynamic";

export const metadata = { title: `Therapist Handoff | ${productName}` };

export default async function TherapistHandoffPage() {
  const cookieStore = await cookies();
  const session = await resolveCurrentSession(
    cookieStore.get(sessionCookieName)?.value,
  );
  if (!session) redirect("/start");

  const binding = therapistHandoffSessionBinding(session);
  return (
    <main id="main-content" className={`${theme.theme} ${styles.page}`}>
      <header className={`${theme.publicHeader} ${styles.screenOnly}`}>
        <MentalSupportIdentity />
        <Link href="/dashboard" prefetch={false}>
          Dashboard
        </Link>
      </header>
      <div className={styles.frame}>
        <h1 className={`${styles.title} ${styles.screenOnly}`}>
          Therapist Handoff
        </h1>
        <TherapistHandoffPanel
          key={binding}
          principalId={session.principal.id}
          sessionBinding={binding}
        />
      </div>
    </main>
  );
}
