import Link from "next/link";

import { MentalSupportIdentity, mentalSupportMission } from "./identity";
import styles from "./mental-support.module.css";

export function MentalSupportHomepage() {
  return (
    <main id="main-content" className={`${styles.theme} ${styles.homepage}`}>
      <header className={styles.publicHeader}>
        <MentalSupportIdentity />
      </header>
      <section className={styles.homeHero} aria-labelledby="mission">
        <div className={styles.homeCopy}>
          <h1 id="mission">{mentalSupportMission}</h1>
          <p>
            A space to talk through what’s on your mind and find a next step.
          </p>
          <Link href="/start" className={styles.primary} prefetch={false}>
            Get started
          </Link>
        </div>
        <div className={styles.homeArt} aria-hidden="true">
          <div className={styles.echo} />
          <div className={styles.paper} />
        </div>
      </section>
    </main>
  );
}
