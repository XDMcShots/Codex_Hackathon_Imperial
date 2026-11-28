import styles from "@/features/room/room.module.css";

export default function RelationshipRoomLoading() {
  return (
    <main id="main-content" className={styles.page}>
      <header className={styles.siteHeader}>
        <span className={styles.wordmark}>EMORAPY</span>
        <span>Relationship Room</span>
      </header>
      <section
        className={styles.loadingState}
        aria-busy="true"
        aria-labelledby="room-loading-title"
        aria-live="polite"
      >
        <p className={styles.eyebrow}>Relationship Room</p>
        <h1 id="room-loading-title">Opening your Room…</h1>
        <p>
          This takes a moment. Neither person&apos;s private conversations are
          shown here.
        </p>
      </section>
    </main>
  );
}
