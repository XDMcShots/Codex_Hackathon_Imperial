import Link from "next/link";

import styles from "./session.module.css";

export function LocalEntryActions() {
  return (
    <div className={styles.entryChooser} aria-labelledby="account-access-title">
      <div className={styles.entryIntro}>
        <p className={styles.chooserLabel} id="account-access-title">
          Welcome to EMORAPY
        </p>
        <p className={styles.chooserHint}>
          Sign in to continue, or create an account to begin privately.
        </p>
      </div>
      <div className={styles.entryActions}>
        <Link
          aria-describedby="account-access-boundary"
          aria-label="Sign in"
          className={`${styles.entryButton} ${styles.entryButtonPrimary}`}
          href="/local/session?intent=sign-in"
        >
          <span>Sign in</span>
          <span aria-hidden="true" className={styles.entryButtonHint}>
            Existing account
          </span>
        </Link>
        <Link
          aria-describedby="account-access-boundary"
          aria-label="Create account"
          className={`${styles.entryButton} ${styles.entryButtonSecondary}`}
          href="/local/session?intent=create-account"
        >
          <span>Create account</span>
          <span aria-hidden="true" className={styles.entryButtonHint}>
            Begin privately
          </span>
        </Link>
      </div>
      <p className={styles.entryBoundary} id="account-access-boundary">
        Authentication identifies your account; it never creates shared access
        or relationship authority by itself.
      </p>
    </div>
  );
}
