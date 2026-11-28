import styles from "@/features/room/repair-plan.module.css";

export default function RepairPlanLoading() {
  return (
    <main id="main-content" className={styles.page}>
      <header className={styles.siteHeader}>
        <span className={styles.wordmark}>EMORAPY</span>
        <span className={styles.privateLabel}>Private planning</span>
      </header>
      <section
        className={styles.unavailable}
        aria-busy="true"
        aria-labelledby="repair-plan-loading-title"
        aria-live="polite"
      >
        <p className={styles.eyebrow}>Optional shared next step</p>
        <h1 id="repair-plan-loading-title">Preparing your Repair Plan…</h1>
        <p>
          We are checking the permitted planning state. No private selection is
          shared while this is loading.
        </p>
      </section>
    </main>
  );
}
