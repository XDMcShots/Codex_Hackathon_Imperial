"use client";

import Link from "next/link";

import styles from "./start.module.css";

type Props = Readonly<{
  reset: () => void;
}>;

export default function ProductEntryError({ reset }: Props) {
  return (
    <main id="main-content" className={styles.shell}>
      <header className={styles.header}>
        <Link className={styles.wordmarkLink} href="/">
          EMORAPY
        </Link>
        <span className={styles.previewLabel}>Private by default</span>
      </header>
      <section className={styles.routeState} role="alert">
        <p className={styles.eyebrow}>Account access paused</p>
        <h1>We could not open account access safely.</h1>
        <p>
          No account or conversation data was opened. You can try again, or
          return to the EMORAPY homepage.
        </p>
        <div className={styles.routeStateActions}>
          <button onClick={reset} type="button">
            Try again
          </button>
          <Link href="/">Return to homepage</Link>
        </div>
      </section>
    </main>
  );
}
