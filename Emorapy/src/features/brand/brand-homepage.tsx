import Link from "next/link";
import { preload } from "react-dom";

import { BrandDetails } from "./brand-details";
import { ProposalArtwork } from "./proposal-artwork";
import { PublicFooter } from "./public-footer";
import styles from "./public-pages.module.css";

export function BrandHomepage() {
  preload("/brand-assets/brand003/01-brand-home.png", { as: "image" });
  return (
    <main id="main-content" className={styles.page}>
      <header className={`${styles.header} ${styles.homepageHeader}`}>
        <Link className={styles.wordmark} href="/" aria-label="EMORAPY home">
          EMORAPY
        </Link>
        <nav aria-label="Homepage sections">
          <a href="#products">
            <span className={styles.navPrefix}>Our&nbsp;</span>products
          </a>
          <a href="#approach">
            <span className={styles.navPrefix}>Our&nbsp;</span>approach
          </a>
          <Link href="/about">About Us</Link>
          <Link href="/privacy#support">Support</Link>
        </nav>
        <Link className={styles.headerAction} href="/start">
          Sign in
        </Link>
      </header>
      <section className={styles.hero} aria-labelledby="brand-hero-title">
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}>For the relationships that matter</p>
          <h1 id="brand-hero-title">
            Care in the everyday.
            <br />
            Understanding in
            <br />
            the difficult moments.
          </h1>
          <p className={styles.lede}>
            Thoughtful AI tools for remembering what matters, understanding each
            other, and taking the next step.
          </p>
          <Link className={styles.primaryAction} href="/about">
            More About Us <span aria-hidden="true">→</span>
          </Link>
        </div>
        <ProposalArtwork
          page="brand"
          rect={[417, 55, 523, 408]}
          className={styles.heroArt}
          mask="linear-gradient(90deg,transparent,#000 12%)"
          clip="polygon(0 0,100% 0,100% 100%,0 100%,0 72%,14% 62%,14% 20%,0 20%)"
        />
      </section>
      <section
        id="products"
        className={styles.products}
        aria-labelledby="products-title"
      >
        <div className={styles.centerHeading}>
          <p className={styles.eyebrow}>Our products</p>
          <h2 id="products-title">Two ways to show up.</h2>
          <p>Choose what you need today.</p>
        </div>
        <nav className={styles.productChoices} aria-label="Product choices">
          <Link href="/start">EMORAPY</Link>
          <a href="#ally-information">Emorapy Ally · In development</a>
        </nav>
        <div className={styles.productGrid}>
          <article className={`${styles.productCard} ${styles.repairCard}`}>
            <ProposalArtwork
              page="brand"
              rect={[365, 713, 96, 127]}
              className={styles.cardScenery}
            />
            <div className={styles.cardCopy}>
              <p className={styles.eyebrow}>
                EMORAPY · Understand &amp; repair
              </p>
              <h3>
                When you want to
                <br />
                find the words.
              </h3>
              <p>
                Start with your own perspective. Make room for both sides. Work
                towards a next step you choose together.
              </p>
              <Link className={styles.primaryAction} href="/start">
                Explore EMORAPY
              </Link>
              <p className={styles.caption}>
                Begin on your own. Share by choice.
              </p>
            </div>
            <ProposalArtwork
              page="brand"
              rect={[32, 839, 430, 261]}
              className={styles.cardArt}
            />
          </article>
          <article
            id="ally"
            className={`${styles.productCard} ${styles.allyCard}`}
          >
            <ProposalArtwork
              page="brand"
              rect={[824, 708, 86, 100]}
              className={styles.cardScenery}
            />
            <div className={styles.cardCopy}>
              <p className={styles.eyebrow}>
                Emorapy Ally · Remember &amp; act
              </p>
              <h3>
                When the little
                <br />
                things matter.
              </h3>
              <p>
                Keep important dates, thoughtful ideas and relationship to-dos
                close, so care can become action.
              </p>
              <a className={styles.textAction} href="#ally-information">
                Discover Ally <span aria-hidden="true">→</span>
              </a>
              <p className={styles.caption} id="ally-information">
                In development. A separate private companion for remembering and
                acting on what matters.
              </p>
            </div>
            <ProposalArtwork
              page="brand"
              rect={[478, 839, 432, 261]}
              className={styles.cardArt}
            />
          </article>
        </div>
      </section>
      <section
        id="approach"
        className={styles.approach}
        aria-labelledby="human-title"
      >
        <div>
          <p className={styles.eyebrow}>A little more human</p>
          <h2 id="human-title">You care. Life gets complicated.</h2>
          <div className={styles.humanGrid}>
            <article>
              <h3>I meant to remember.</h3>
              <p>
                Life is full, and important things can slip through. It happens.
              </p>
            </article>
            <article>
              <h3>That isn’t what I meant.</h3>
              <p>
                Good people can see things differently. A calmer view can help.
              </p>
            </article>
            <article>
              <h3>I want us to move forward.</h3>
              <p>
                Even when it’s hard, there’s a next step to choose together.
              </p>
            </article>
          </div>
        </div>
        <ProposalArtwork
          page="brand"
          rect={[712, 1101, 228, 220]}
          className={styles.stillLife}
        />
      </section>
      <BrandDetails />
      <section
        id="mission"
        className={styles.manifesto}
        aria-labelledby="mission-title"
      >
        <ProposalArtwork
          page="brand"
          rect={[0, 1321, 249, 173]}
          className={styles.leftLeaves}
        />
        <div>
          <h2 id="mission-title">
            Technology should help us
            <br />
            show up for each other.
          </h2>
          <p>
            More room to understand. More intention in the everyday.
            <br />
            The choices stay with you.
          </p>
        </div>
        <ProposalArtwork
          page="brand"
          rect={[776, 1321, 164, 173]}
          className={styles.rightLeaves}
        />
      </section>
      <section className={styles.finalLinks} aria-labelledby="final-title">
        <p className={styles.eyebrow}>Get started</p>
        <h2 id="final-title">Start where you are.</h2>
        <div>
          <Link className={styles.textAction} href="/start">
            Explore EMORAPY <span aria-hidden="true">→</span>
          </Link>
          <a className={styles.textAction} href="#ally">
            Discover Ally <span aria-hidden="true">→</span>
          </a>
        </div>
        <p className={styles.caption}>Emorapy Ally is in development.</p>
      </section>
      <PublicFooter />
    </main>
  );
}
