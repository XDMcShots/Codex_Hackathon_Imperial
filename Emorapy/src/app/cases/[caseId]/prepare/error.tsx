"use client";

import styles from "@/features/private-case/private-case.module.css";

export default function PrivateCasePreparationError({
  reset,
}: Readonly<{ error: Error & { digest?: string }; reset: () => void }>) {
  return (
    <main id="main-content" className={styles.shell}>
      <section className={styles.gateCard} aria-labelledby="case-error-title">
        <p className={styles.eyebrow}>Private preparation unavailable</p>
        <h1 id="case-error-title">The draft could not be loaded.</h1>
        <p>
          This is not an empty draft and nothing has been reported as erased.
          Retry the owner-filtered read when the connection is available.
        </p>
        <button
          className={styles.secondaryButton}
          type="button"
          onClick={reset}
        >
          Retry private draft
        </button>
      </section>
    </main>
  );
}
