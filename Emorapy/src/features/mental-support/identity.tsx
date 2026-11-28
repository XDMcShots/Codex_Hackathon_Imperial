import Link from "next/link";
import type { ReactNode } from "react";

import styles from "./mental-support.module.css";

export const mentalSupportName = "Mental Support";
export const mentalSupportMission =
  "Make mental health support more accessible and more affordable.";

export function MentalSupportIdentity() {
  return (
    <Link className={styles.wordmark} href="/">
      <span className={styles.mark} aria-hidden="true" />
      {mentalSupportName}
    </Link>
  );
}

export function MentalSupportAccountShell({
  children,
}: Readonly<{ children: ReactNode }>) {
  return (
    <main id="main-content" className={`${styles.theme} ${styles.account}`}>
      <header className={styles.publicHeader}>
        <MentalSupportIdentity />
      </header>
      <section className={styles.accountPanel}>{children}</section>
    </main>
  );
}
