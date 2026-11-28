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
          <h1 id="mission">
            A place to <br />
            put it into words.
          </h1>
          <p>
            Talk things through with an AI companion. Our goal is to make mental
            health support more accessible and more affordable.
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
