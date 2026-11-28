import Image from "next/image";
import styles from "./public-pages.module.css";

const barriers = [
  {
    title: "Fear of escalation",
    body: "You may worry that one wrong sentence will make things worse.",
  },
  {
    title: "Unclear words",
    body: "Strong feelings can make it hard to separate what happened from what it seemed to mean.",
  },
  {
    title: "Different perspectives",
    body: "Two people can experience the same moment differently without either account becoming the whole truth.",
  },
  {
    title: "Fear of being misunderstood",
    body: "It can feel risky to speak when you are unsure you will be heard accurately.",
  },
] as const;

const journey = [
  {
    title: "Reflect privately",
    body: "Name what happened, how it affected you, and what remains uncertain.",
  },
  {
    title: "Choose what crosses",
    body: "Share only exact content you review and approve for a stated purpose.",
  },
  {
    title: "See both perspectives",
    body: "Keep facts, interpretations, impact, intent, and unknowns visibly distinct.",
  },
  {
    title: "Decide how AI participates",
    body: "Both people can see and control when the shared facilitator may speak.",
  },
  {
    title: "Choose what happens next",
    body: "Agree on a practical step, preserve a boundary or disagreement, pause, or stop.",
  },
  {
    title: "Follow up privately",
    body: "Reflect separately on what helped, what did not, and what—if anything—may be remembered.",
  },
] as const;

const principles = [
  {
    title: "Your private space stays yours.",
    body: "What you reflect on, write, and feel is private and owner-controlled unless you approve an exact use.",
  },
  {
    title: "Both people control the shared space.",
    body: "Nothing private becomes shared merely because a Relationship or Room exists.",
  },
  {
    title: "AI follows visible rules.",
    body: "The shared facilitator acts only under the current Room's visible, jointly accepted rules.",
  },
  {
    title: "Human help remains human.",
    body: "EMORAPY is not therapy, diagnosis, crisis response, or a substitute for professional support.",
  },
] as const;

export function BrandDetails() {
  return (
    <details id="principles" className={styles.evidenceDetails}>
      <summary>
        Our process, trust boundaries and fictional product captures
      </summary>
      <section aria-labelledby="barrier-title">
        <h2 id="barrier-title">
          Why difficult conversations are hard to begin
        </h2>
        <div className={styles.boundaryGrid}>
          {barriers.map((item) => (
            <article key={item.title}>
              <h3>{item.title}</h3>
              <p>{item.body}</p>
            </article>
          ))}
        </div>
      </section>
      <section id="journey" aria-labelledby="journey-title">
        <h2 id="journey-title">A process built around both people’s choices</h2>
        <ol className={styles.boundaryGrid}>
          {journey.map((item) => (
            <li key={item.title}>
              <h3>{item.title}</h3>
              <p>{item.body}</p>
            </li>
          ))}
        </ol>
      </section>
      <section aria-labelledby="trust-title">
        <h2 id="trust-title">Clear boundaries from the beginning.</h2>
        <div className={styles.boundaryGrid}>
          {principles.map((item) => (
            <article key={item.title}>
              <h3>{item.title}</h3>
              <p>{item.body}</p>
            </article>
          ))}
        </div>
      </section>
      <section aria-labelledby="proof-title">
        <h2 id="proof-title">See the boundaries in action</h2>
        <p>
          Historical fictional product captures. These illustrate the
          private-to-shared boundaries; they do not establish current hosted
          feature availability.
        </p>
        <div className={styles.proofGrid}>
          <figure>
            <Image
              src="/brand-assets/proof-private.webp"
              alt="Fictional product capture showing Maya’s owner-private conversation with no partner content."
              width={1440}
              height={1080}
              sizes="(max-width: 768px) 90vw, 600px"
            />
            <figcaption>
              <strong>Private Companion</strong> — private reflection stays
              owner-private.
            </figcaption>
          </figure>
          <figure>
            <Image
              src="/brand-assets/proof-review.webp"
              alt="Fictional product capture showing exact private wording separated into reviewable items before sharing."
              width={1440}
              height={3223}
              sizes="(max-width: 768px) 90vw, 600px"
            />
            <figcaption>
              <strong>Selective sharing</strong> — review exact wording and keep
              uncertain material visibly separate.
            </figcaption>
          </figure>
        </div>
        <p>
          <strong>Shared Repair Room</strong> — both participants see shared
          context and the rules governing when AI may speak.
        </p>
        <p>
          <strong>A practical next step</strong> — an agreement or Repair Plan
          exists only after the required choices are made.
        </p>
      </section>
    </details>
  );
}
