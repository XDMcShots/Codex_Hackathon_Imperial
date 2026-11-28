import { ArrowLeft } from "@phosphor-icons/react/dist/ssr";
import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";

import { resolveCurrentPrincipal } from "@/server/auth/current-principal";
import { sessionCookieName } from "@/server/auth/session-cookie";

import styles from "./resource-page.module.css";

type Props = Readonly<{
  title: string;
  description: string;
  children: ReactNode;
  appearance?: "support-directory";
}>;

export async function ResourcePage({
  title,
  description,
  children,
  appearance,
}: Props) {
  const cookieStore = await cookies();
  const principal = await resolveCurrentPrincipal(
    cookieStore.get(sessionCookieName)?.value,
  );

  if (!principal) redirect("/start");

  return (
    <main
      className={appearance ? `${styles.page} ${styles.support}` : styles.page}
      id="main-content"
    >
      <div className={styles.container}>
        <Link className={styles.back} href="/private">
          <ArrowLeft aria-hidden="true" size={17} weight="bold" />
          Back to chat
        </Link>
        <header className={styles.heading}>
          <h1>{title}</h1>
          <p>{description}</p>
        </header>
        {children}
      </div>
    </main>
  );
}
