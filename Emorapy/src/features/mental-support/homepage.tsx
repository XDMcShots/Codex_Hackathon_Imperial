import Link from "next/link";
import { ArrowRightIcon } from "@phosphor-icons/react/dist/ssr";

import { CompanionPreview } from "./companion-preview";
import { HomepageMia } from "./homepage-mia";
import {
  HomepageMiaQuestions,
  readHomepageMiaQuestions,
} from "./homepage-mia-questions";
import { HomepageMiaStage } from "./homepage-mia-stage";
import { MentalSupportIdentity } from "./identity";
import styles from "./homepage.module.css";

export async function MentalSupportHomepage({
  localMiaCall = false,
}: {
  localMiaCall?: boolean;
}) {
  const questions = localMiaCall ? [] : await readHomepageMiaQuestions();
  const startLabel = (
    <>
      Get started
      <ArrowRightIcon size={19} weight="bold" aria-hidden="true" />
    </>
  );
  return (
    <main id="main-content" className={styles.homepage}>
      <header className={styles.header}>
        <MentalSupportIdentity fullPage={localMiaCall} />
      </header>
      <section className={styles.hero} aria-labelledby="mission">
        <div className={styles.copy}>
          <h1 id="mission">A place to talk it through.</h1>
          <p>
            AI-powered mental support, built to be easier to access and afford.
          </p>
          {localMiaCall ? (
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
        {localMiaCall ? (
          <HomepageMia />
        ) : (
          <section
            className={styles.miaPanel}
            aria-labelledby="mia-guide-title"
          >
            <HomepageMiaStage />
            <div className={styles.miaContent}>
              <h2 id="mia-guide-title">Mia, your AI product guide</h2>
              <p>
                {questions.length > 0
                  ? "Voice calls are currently unavailable."
                  : "Product questions are temporarily unavailable."}
              </p>
              {questions.length > 0 && (
                <a href="#mia-product-questions" className={styles.miaButton}>
                  Browse product questions
                </a>
              )}
            </div>
          </section>
        )}
        <CompanionPreview />
      </section>
      {questions.length > 0 && <HomepageMiaQuestions questions={questions} />}
    </main>
  );
}
