import styles from "./start.module.css";

export default function ProductEntryLoading() {
  return (
    <main id="main-content" className={styles.shell}>
      <header className={styles.header}>
        <span className={styles.wordmark}>EMORAPY</span>
        <span className={styles.previewLabel}>Private by default</span>
      </header>
      <section className={styles.routeState} aria-live="polite" role="status">
        <p className={styles.eyebrow}>A private place to begin</p>
        <h1>Preparing secure account access…</h1>
        <p>
          We are checking only the account state needed to continue. No private
          conversation is opened on this page.
        </p>
        <span aria-hidden="true" className={styles.loadingMark} />
      </section>
    </main>
  );
}
