import Link from "next/link";

import styles from "./not-found.module.css";

export default function NotFound() {
  return (
    <main id="main-content" className={styles.page}>
      <header className={styles.header}>
        <Link className={styles.wordmark} href="/home">
          EMORAPY
        </Link>
      </header>
      <section className={styles.message} aria-labelledby="not-found-title">
        <h1 id="not-found-title">This page isn’t available.</h1>
        <p>
          The link may have changed, or this page isn’t shared with the account
          you are signed in with.
        </p>
        <Link className={styles.primaryAction} href="/home">
          Go to Home <span aria-hidden="true">→</span>
        </Link>
      </section>
    </main>
  );
}
