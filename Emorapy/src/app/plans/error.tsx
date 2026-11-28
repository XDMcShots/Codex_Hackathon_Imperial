"use client";

import Link from "next/link";
import { useEffect } from "react";

import styles from "./plans.module.css";

export default function RepairPlanHubError({
  error,
  reset,
}: Readonly<{ error: Error & { digest?: string }; reset: () => void }>) {
  useEffect(() => {
    console.error("Repair Plan Hub render failed", {
      digest: error.digest ?? "unavailable",
    });
  }, [error.digest]);

  return (
    <main id="main-content" className={styles.errorPage}>
      <section
        className={styles.unavailable}
        aria-labelledby="page-error-title"
      >
        <p className={styles.eyebrow}>Repair Plans unavailable</p>
        <h1 id="page-error-title">Your conversations are unaffected.</h1>
        <p>
          Your plans couldn&apos;t load right now. This doesn&apos;t mean you
          have none. Try again, or open your Rooms from Chats.
        </p>
        <div className={styles.errorActions}>
          <button
            className={styles.primaryButton}
            onClick={reset}
            type="button"
          >
            Try again
          </button>
          <Link className={styles.quietLink} href="/chats">
            Go to Chats
            <span aria-hidden="true">→</span>
          </Link>
        </div>
      </section>
    </main>
  );
}
