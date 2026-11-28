import Link from "next/link";
import { ArrowRightIcon } from "@phosphor-icons/react/dist/ssr";

import { CompanionPreview } from "./companion-preview";
import { HomepageMia } from "./homepage-mia";
import { MentalSupportIdentity } from "./identity";
import styles from "./homepage.module.css";

export function MentalSupportHomepage({
  showMia = false,
}: {
  showMia?: boolean;
}) {
  const startLabel = (
    <>
      Get started
      <ArrowRightIcon size={19} weight="bold" aria-hidden="true" />
    </>
  );
  return (
    <main id="main-content" className={styles.homepage}>
      <header className={styles.header}>
        <MentalSupportIdentity fullPage={showMia} />
      </header>
      <section className={styles.hero} aria-labelledby="mission">
        <div className={styles.copy}>
          <h1 id="mission">A place to talk it through.</h1>
          <p>
            AI-powered mental support, built to be easier to access and afford.
          </p>
          {showMia ? (
            // A full navigation restores the destination's microphone policy.
            <a href="/start" className={styles.getStarted}>
              {startLabel}
            </a>
          ) : (
            <Link href="/start" className={styles.getStarted} prefetch={false}>
              {startLabel}
            </Link>
          )}
        </div>
        {showMia && <HomepageMia />}
        <CompanionPreview />
      </section>
    </main>
  );
}
