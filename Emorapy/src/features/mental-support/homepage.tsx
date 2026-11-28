import Link from "next/link";
import { ArrowRightIcon } from "@phosphor-icons/react/dist/ssr";

import { CompanionPreview } from "./companion-preview";
import { MentalSupportIdentity } from "./identity";
import styles from "./homepage.module.css";

export function MentalSupportHomepage() {
  return (
    <main id="main-content" className={styles.homepage}>
      <header className={styles.header}>
        <MentalSupportIdentity />
      </header>
      <section className={styles.hero} aria-labelledby="mission">
        <div className={styles.copy}>
          <h1 id="mission">A place to talk it through.</h1>
          <p>
            AI-powered mental support, built to be easier to access and afford.
          </p>
          <Link href="/start" className={styles.getStarted} prefetch={false}>
            Get started
            <ArrowRightIcon size={19} weight="bold" aria-hidden="true" />
          </Link>
        </div>
        <CompanionPreview />
      </section>
    </main>
  );
}
