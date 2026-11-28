import Link from "next/link";
import { UserButton } from "@clerk/nextjs";
import { preload } from "react-dom";

import { ProposalArtwork } from "./proposal-artwork";
import {
  ProductAccountAction,
  type ProductAccount,
} from "./product-account-action";
import { PublicFooter } from "./public-footer";
import styles from "./public-pages.module.css";

type Props = Readonly<{ account: ProductAccount }>;

const steps = [
  {
    title: "Make sense of your side",
    body: "Untangle feelings, needs and what you want to say.",
    rect: [29, 798, 162, 128],
  },
  {
    title: "Choose what to share",
    body: "Review exact words and their intended use before bringing them into a shared conversation.",
    rect: [225, 798, 150, 128],
  },
  {
    title: "Talk with support",
    body: "Give both perspectives room. AI participation follows the current visible, jointly accepted rules.",
    rect: [399, 790, 180, 136],
  },
  {
    title: "Agree a small next step",
    body: "Choose an action together, then reflect on how it went. A boundary, pause or disagreement is also valid.",
    rect: [614, 790, 165, 136],
  },
] as const;

const boundaries = [
  {
    title: "Separate accounts",
    body: "Each person signs in separately. No account can choose or control another participant.",
  },
  {
    title: "Private by default",
    body: "Private reflection stays owner-controlled until an exact use is approved.",
  },
  {
    title: "Shared by explicit choice",
    body: "A Relationship never turns private work into shared content by itself.",
  },
  {
    title: "AI under visible rules",
    body: "AI acts only under the current rules both participants can see and accept.",
  },
] as const;

const questions = [
  [
    "Can I begin without my partner?",
    "Yes. Begin with your own reflection. A shared conversation is a separate choice. Each participant uses a separate account; relationship linking and room participation retain their own requirements.",
  ],
  [
    "What will my partner see?",
    "Your private conversations are not automatically shown to your partner. Review the exact content and intended use before approving sharing. Normal messages you send into a shared room are visible there. Connecting accounts does not itself share private history.",
  ],
  [
    "How does EMORAPY grow with us?",
    "You can review the context and memory choices available in your account. Private and shared context keep separate permissions; saved information is not automatically shared or a guarantee of complete recall. The privacy notice explains data requests and the limits of withdrawal and deletion.",
  ],
  [
    "What happens after we talk?",
    "You may choose a practical next step, preserve a boundary or disagreement, pause, or stop. An agreement or Repair Plan requires the applicable participant choices. Follow-up reflection stays private unless an exact later use is approved.",
  ],
] as const;

export function ProductEntry({ account }: Props) {
  const hasCurrentAccount =
    account.provider === "clerk" && Boolean(account.displayName);
  const entryLabel = hasCurrentAccount
    ? "Continue to your conversations"
    : "Begin privately";
  preload("/brand-assets/brand003/02-emorapy-product.png", { as: "image" });
  return (
    <main id="main-content" className={`${styles.page} ${styles.productPage}`}>
      <header className={styles.header}>
        <div className={styles.identity}>
          <Link className={styles.wordmark} href="/" aria-label="EMORAPY home">
            EMORAPY
          </Link>
          <span>Understand &amp; repair</span>
        </div>
        <nav aria-label="Product sections">
          <a href="#how">How it works</a>
          <a href="#growing">Growing with you</a>
          <a href="#questions">Questions</a>
        </nav>
        <div className={styles.headerAccount} id="account-access">
          {hasCurrentAccount ? (
            <>
              <span className={styles.accountStatus} role="status">
                Signed in as {account.displayName}
              </span>
              <UserButton />
            </>
          ) : (
            <ProductAccountAction
              account={account}
              intent="sign-in"
              placement="navigation"
              className={styles.headerAction}
            >
              Sign in
            </ProductAccountAction>
          )}
          <ProductAccountAction
            account={account}
            intent="create-account"
            placement="navigation"
            className={styles.primaryAction}
          >
            {entryLabel}
          </ProductAccountAction>
        </div>
      </header>
      <section className={styles.hero} aria-labelledby="product-entry-title">
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}>
            For couples, and the moments between you.
          </p>
          <h1 id="product-entry-title">
            Find the words.
            <br />
            Understand each other.
            <br />
            Choose a way forward.
          </h1>
          <p className={styles.lede}>
            An AI companion that helps you make sense of your own feelings, hear
            both perspectives, and turn a difficult conversation into a shared
            next step.
          </p>
          <div className={styles.actions}>
            <ProductAccountAction
              account={account}
              intent="create-account"
              placement="hero"
              className={styles.primaryAction}
            >
              {entryLabel}
            </ProductAccountAction>
            <a className={styles.textAction} href="#example">
              See an example <span aria-hidden="true">↓</span>
            </a>
          </div>
          <p className={styles.caption}>
            You can start on your own. You choose what to share.
          </p>
        </div>
        <ProposalArtwork
          page="product"
          rect={[326, 54, 470, 365]}
          className={styles.heroArt}
          mask="linear-gradient(90deg,transparent,#000 18%)"
          clip="polygon(15% 0,100% 0,100% 100%,0 100%,0 80%,15% 70%)"
        />
      </section>
      <section
        id="example"
        className={styles.example}
        aria-labelledby="example-title"
      >
        <div className={styles.centerHeading}>
          <p className={styles.eyebrow}>An illustrative example</p>
          <h2 id="example-title">One moment. Two different experiences.</h2>
          <p>The plan changed. The feelings were bigger than the plan.</p>
        </div>
        <div className={styles.perspectives}>
          <article className={styles.warmPerspective}>
            <ProposalArtwork page="product" rect={[18, 510, 130, 195]} />
            <div>
              <p className={styles.eyebrow}>One perspective</p>
              <blockquote>
                “I felt like
                <br />I didn’t matter.”
              </blockquote>
              <p>
                You might feel disappointed, uncertain, or worry that you’re not
                a priority.
              </p>
            </div>
          </article>
          <div className={styles.perspectiveNote}>
            <p>Understanding the difference is a place to begin.</p>
            <small>An example, not an assumption about your partner.</small>
          </div>
          <article className={styles.coolPerspective}>
            <div>
              <p className={styles.eyebrow}>The other perspective</p>
              <blockquote>
                “I needed time
                <br />
                to recharge.”
              </blockquote>
              <p>
                You might feel overwhelmed, need space, or be protecting your
                energy.
              </p>
            </div>
            <ProposalArtwork page="product" rect={[650, 510, 136, 195]} />
          </article>
        </div>
      </section>
      <section id="how" className={styles.workflow} aria-labelledby="how-title">
        <div className={styles.centerHeading}>
          <p className={styles.eyebrow}>How it works</p>
          <h2 id="how-title">
            A calmer path from difficult moments to what’s next.
          </h2>
        </div>
        <ol className={styles.steps}>
          {steps.map((step, index) => (
            <li key={step.title}>
              <span className={styles.stepNumber} aria-hidden="true">
                {String(index + 1).padStart(2, "0")}
              </span>
              <ProposalArtwork
                page="product"
                rect={step.rect}
                clip="polygon(22% 0,100% 0,100% 100%,0 100%,0 24%,22% 24%)"
              />
              <h3>{step.title}</h3>
              <p>{step.body}</p>
            </li>
          ))}
        </ol>
        <p className={styles.caption}>
          Shared AI availability depends on the current build and enabled mode.
          Human choices and the room’s visible rules remain authoritative.
        </p>
      </section>
      <section className={styles.nextStep} aria-labelledby="next-step-title">
        <div>
          <p className={styles.eyebrow}>Example of a shared next step</p>
          <h2 id="next-step-title">
            “If plans change, let’s check in before either of us assumes why.”
          </h2>
          <p>A specific action both people can agree to — and return to.</p>
        </div>
        <ProposalArtwork page="product" rect={[453, 1020, 328, 189]} />
      </section>
      <section
        id="growing"
        className={styles.growing}
        aria-labelledby="growing-title"
      >
        <div>
          <p className={styles.eyebrow}>Growing with you</p>
          <h2 id="growing-title">
            Your relationship has a history.
            <br />
            Your support should have context.
          </h2>
          <p>
            As you share more of your experiences, EMORAPY’s contextual support
            can help reflection and conversations fit your situation, within the
            context and memory choices available to you.
          </p>
          <p className={styles.caption}>
            Sharing and memory stay subject to your choices.
          </p>
        </div>
        <ProposalArtwork page="product" rect={[392, 1240, 404, 180]} />
      </section>
      <section className={styles.trust} aria-labelledby="choice-title">
        <h2 id="choice-title">Your pace. Your words. Your choice.</h2>
        <div className={styles.boundaryGrid}>
          {boundaries.map((item) => (
            <article key={item.title}>
              <h3>{item.title}</h3>
              <p>{item.body}</p>
            </article>
          ))}
        </div>
        <p className={styles.caption}>
          AI can make mistakes. EMORAPY is not therapy, diagnosis, crisis
          response, or professional support.
        </p>
      </section>
      <section
        id="questions"
        className={styles.questions}
        aria-labelledby="questions-title"
      >
        <div>
          <p className={styles.eyebrow}>Questions</p>
          <h2 id="questions-title">Common questions.</h2>
        </div>
        <div>
          {questions.map(([question, answer], index) => (
            <details key={question} open={index === 0}>
              <summary>{question}</summary>
              <p>{answer}</p>
            </details>
          ))}
        </div>
      </section>
      <section
        className={styles.manifesto}
        aria-labelledby="final-product-title"
      >
        <ProposalArtwork
          page="product"
          rect={[0, 1748, 204, 165]}
          className={styles.leftLeaves}
        />
        <div>
          <h2 id="final-product-title">
            You don’t need the perfect words
            <br />
            to begin.
          </h2>
          <ProductAccountAction
            account={account}
            intent="create-account"
            placement="footer"
            className={`${styles.primaryAction} ${styles.lightAction}`}
          >
            {entryLabel}
          </ProductAccountAction>
          <p>
            <ProductAccountAction
              account={account}
              intent="sign-in"
              placement="footer"
              className={styles.textAction}
            >
              {hasCurrentAccount
                ? "Your account"
                : "Already have an account? Sign in"}
            </ProductAccountAction>
          </p>
        </div>
        <ProposalArtwork
          page="product"
          rect={[602, 1748, 194, 165]}
          className={styles.rightLeaves}
        />
      </section>
      <div className={styles.familyLink}>
        <Link href="/">
          EMORAPY family <span aria-hidden="true">←</span>
        </Link>
      </div>
      <PublicFooter />
    </main>
  );
}
