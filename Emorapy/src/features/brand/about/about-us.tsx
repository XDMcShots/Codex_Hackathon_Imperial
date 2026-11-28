import Image from "next/image";
import { PublicFooter } from "../public-footer";
import { PublicStoryHeader } from "./public-story-header";
import styles from "./public-story.module.css";

export function AboutUs() {
  return (
    <div className={styles.page}>
      <PublicStoryHeader page="about" />
      <main id="main-content">
        <section className={styles["hero"]} aria-labelledby="hero-title">
          <div className={styles["hero-copy"]}>
            <p className={styles["eyebrow"]}>
              {"Our story. Our reason. Our next chapter."}
            </p>
            <h1 id="hero-title">
              {"Care deserves"}
              <br />
              {"a "}
              <em>{"way forward."}</em>
            </h1>
            <p className={styles["hero-lede"]}>
              {"We began with a personal struggle to be understood."}
              <br className={styles["desktop-break"]} />
              {
                " We are building towards a future where support is easier to begin."
              }
            </p>
            <a className={styles["story-link"]} href="#origin">
              {"This is why we started "}
              <span aria-hidden="true">{"↓"}</span>
            </a>
          </div>
          <figure className={styles["hero-art"]}>
            <Image
              src="/brand-assets/brand004/bridge-hero.png"
              alt="Watercolour illustration of two adults and a small companion walking side by side across a garden bridge."
              width={1774}
              height={887}
              preload
              sizes="100vw"
            />
          </figure>
          <div className={styles["hero-baseline"]}>
            <span>{"For the relationships that matter."}</span>
            <span>{"Human connection, carried forward."}</span>
          </div>
        </section>

        <section
          className={[
            styles["chapter"],
            styles["origin"],
            styles["content-width"],
          ].join(" ")}
          id="origin"
          aria-labelledby="origin-title"
        >
          <div className={styles["chapter-label"]}>
            <span className={styles["chapter-number"]}>{"01"}</span>
            <p className={styles["eyebrow"]}>{"It began close to home"}</p>
          </div>
          <div className={styles["origin-grid"]}>
            <div className={styles["origin-heading"]}>
              <h2 id="origin-title">
                {"The care was there."}
                <br />
                <em>{"The words were harder."}</em>
              </h2>
              <p className={styles["margin-note"]}>
                {"A personal beginning."}
                <br />
                {"A question worth building around."}
              </p>
            </div>
            <div className={styles["prose"]}>
              <p className={styles["lead-paragraph"]}>
                {
                  "EMORAPY began in our founder’s own relationship. Two people who cared deeply about each other could still struggle to understand each other."
                }
              </p>
              <p>
                {
                  "Different backgrounds. Different assumptions. Different ways of saying what mattered. Sometimes, the distance between what one person meant and what the other person heard became the hardest part of the conversation."
                }
              </p>
              <p>
                {
                  "Bringing AI into a shared conversation offered a glimpse of something useful: another voice could sometimes slow things down and make a perspective easier to hear."
                }
              </p>
              <p>
                {
                  "But a helpful conversation was only a beginning. We still needed to carry our understanding into what happened next — the choices, the commitments, the small things we would try differently."
                }
              </p>
              <p className={styles["closing-line"]}>
                {"That was the question that stayed with us:"}
                <br />
                <strong>
                  {"What if support could continue beyond the conversation?"}
                </strong>
              </p>
            </div>
          </div>
        </section>

        <section
          className={styles["the-gap"]}
          id="why"
          aria-labelledby="gap-title"
        >
          <div
            className={[styles["content-width"], styles["gap-grid"]].join(" ")}
          >
            <div className={styles["chapter-label"]}>
              <span className={styles["chapter-number"]}>{"02"}</span>
              <p className={styles["eyebrow"]}>
                {"The space we could not ignore"}
              </p>
            </div>
            <div className={styles["gap-heading"]}>
              <h2 id="gap-title">
                {"Your life has a history."}
                <br />
                <em>{"Support should carry it forward."}</em>
              </h2>
            </div>
            <div className={[styles["gap-body"], styles["prose"]].join(" ")}>
              <p>
                {
                  "The first appointment arrives long after the story begins. Even one person may need time to explain the experiences, recurring difficulties and attempts to cope that brought them there. For two people, there are two histories and different perspectives to understand."
                }
              </p>
              <p>
                {
                  "Before that appointment, cost, stigma or the difficulty of opening up may keep someone facing things alone. After it, building understanding still takes time, attention and, in private care, an ongoing budget."
                }
              </p>
              <p>
                {
                  "Our ambition is to connect these stages: help people begin privately, then, if they choose human support, carry useful context with them — reviewed and shared on their own terms."
                }
              </p>
              <a
                className={styles["research-story-link"]}
                href="/stories/the-bridge"
              >
                <span>{"Read the research behind the bridge"}</span>
                <span aria-hidden="true">{"→"}</span>
              </a>
              <p className={styles["research-story-caption"]}>
                {
                  "The real-life questions, the evidence, and the future we are working towards."
                }
              </p>
            </div>
            <div className={styles["gap-pullquote"]}>
              <p>
                {"Between carrying it alone"}
                <br />
                {"and finding human help,"}
                <br />
                <em>{"there is a beginning to build."}</em>
              </p>
            </div>
          </div>
        </section>

        <section
          className={[
            styles["chapter"],
            styles["building"],
            styles["content-width"],
          ].join(" ")}
          id="building"
          aria-labelledby="building-title"
        >
          <div className={styles["chapter-label"]}>
            <span className={styles["chapter-number"]}>{"03"}</span>
            <p className={styles["eyebrow"]}>{"Where we are starting"}</p>
          </div>
          <div className={styles["section-intro"]}>
            <h2 id="building-title">
              {"One mission."}
              <br />
              <em>{"Two ways to show up."}</em>
            </h2>
            <p>
              {
                "We are starting with relationships: the everyday care, the difficult conversations, and the effort it takes to follow through."
              }
            </p>
          </div>
          <div className={styles["product-grid"]}>
            <article
              className={[styles["product-panel"], styles["repair-panel"]].join(
                " ",
              )}
            >
              <div className={styles["product-caption"]}>
                <span className={styles["eyebrow"]}>{"EMORAPY"}</span>
                <span className={styles["status"]}>{"Early access"}</span>
              </div>
              <h3>
                {"Find the words."}
                <br />
                {"Make room for each other."}
              </h3>
              <p>
                {
                  "Designed around private reflection, deliberate sharing and a shared space for difficult conversations. A way to work towards a chosen next step, while leaving room for boundaries, disagreement and pause."
                }
              </p>
              <a className={styles["text-link"]} href="/start">
                {"Explore EMORAPY "}
                <span aria-hidden="true">{"↗"}</span>
              </a>
              <Image
                src="/brand-assets/emorapy-product-watercolor.webp"
                alt="Illustration of two adults making room for both perspectives."
                width={1000}
                height={667}
                loading="lazy"
                sizes="(max-width: 700px) 100vw, (max-width: 1100px) 50vw, 740px"
              />
            </article>
            <article
              className={[styles["product-panel"], styles["ally-panel"]].join(
                " ",
              )}
            >
              <div className={styles["product-caption"]}>
                <span className={styles["eyebrow"]}>{"Emorapy Ally"}</span>
                <span className={styles["status"]}>{"In development"}</span>
              </div>
              <h3>
                {"Remember what matters."}
                <br />
                {"Turn care into action."}
              </h3>
              <p>
                {
                  "A separate private companion being developed for the important details, thoughtful preparation and personal commitments that can get lost in a busy life."
                }
              </p>
              <p className={styles["ally-line"]}>
                {"Because caring also lives in what we remember to do."}
              </p>
              <Image
                src="/brand-assets/ally-product-watercolor.webp"
                alt="Illustration of a person reflecting privately with a companion beside them."
                width={1000}
                height={667}
                loading="lazy"
                sizes="(max-width: 700px) 100vw, (max-width: 1100px) 50vw, 740px"
              />
            </article>
          </div>
          <p className={styles["availability-note"]}>
            {
              "EMORAPY is in early access. Features depend on the current enabled build; shared AI and Repair Plan are not currently available."
            }
          </p>
        </section>

        <section
          className={styles["future"]}
          id="future"
          aria-labelledby="future-title"
        >
          <div
            className={[styles["content-width"], styles["future-grid"]].join(
              " ",
            )}
          >
            <div className={styles["chapter-label"]}>
              <span className={styles["chapter-number"]}>{"04"}</span>
              <p className={styles["eyebrow"]}>{"Our ambition"}</p>
            </div>
            <div className={styles["future-copy"]}>
              <h2 id="future-title">
                {"A wider doorway"}
                <br />
                {"to "}
                <em>{"human support."}</em>
              </h2>
              <p className={styles["future-lede"]}>
                {"Relationships are our starting point."}
                <br />
                {"The ambition reaches further."}
              </p>
              <p>
                {
                  "We want to make meaningful support easier to begin before cost, timing or the difficulty of opening up leaves someone facing it alone."
                }
              </p>
              <p>
                {
                  "If someone chooses professional support, we want them to be able to carry useful context with them: what they want understood, what they have tried, and what happened afterwards — reviewed and shared on their own terms."
                }
              </p>
              <p>
                {
                  "Over time, we aim to work with professionals and organisations to make that continuity useful and confidential access more widely available."
                }
              </p>
              <p className={styles["future-conclusion"]}>
                {"This is the future we are working towards:"}
                <br />
                <strong>
                  {
                    "more people able to begin, and more understanding carried forward."
                  }
                </strong>
              </p>
            </div>
            <figure className={styles["door-art"]}>
              <Image
                src="/brand-assets/mission-bridge-watercolor.webp"
                alt="An open doorway leading to a winding path through a quiet landscape, representing the future we are working towards."
                width={1280}
                height={854}
                loading="lazy"
                sizes="(max-width: 700px) 100vw, (max-width: 1100px) 50vw, 740px"
              />
              <figcaption>
                {"A first step. More possibilities ahead."}
              </figcaption>
            </figure>
            <div className={styles["future-boundary"]}>
              <span className={styles["small-rule"]} aria-hidden="true"></span>
              <p>
                {
                  "Professional continuity is a future direction. Qualified human care remains essential; EMORAPY does not replace it."
                }
              </p>
            </div>
          </div>
        </section>

        <section
          className={[
            styles["chapter"],
            styles["principles"],
            styles["content-width"],
          ].join(" ")}
          id="principles"
          aria-labelledby="principles-title"
        >
          <div className={styles["chapter-label"]}>
            <span className={styles["chapter-number"]}>{"05"}</span>
            <p className={styles["eyebrow"]}>{"What will guide us"}</p>
          </div>
          <div className={styles["principles-grid"]}>
            <h2 id="principles-title">
              {"A bigger future."}
              <br />
              <em>{"Built on human terms."}</em>
            </h2>
            <div className={styles["beliefs"]}>
              <article>
                <span className={styles["belief-number"]} aria-hidden="true">
                  {"I."}
                </span>
                <div>
                  <h3>{"People keep the choice."}</h3>
                  <p>
                    {
                      "Technology should make room for human judgement, boundaries and disagreement. The decisions about a relationship belong to the people in it."
                    }
                  </p>
                </div>
              </article>
              <article>
                <span className={styles["belief-number"]} aria-hidden="true">
                  {"II."}
                </span>
                <div>
                  <h3>{"Your story. Your choice."}</h3>
                  <p>
                    {
                      "Our design starts with deliberate, reviewable sharing. Connecting people should never become a reason to take control of their personal stories."
                    }
                  </p>
                </div>
              </article>
              <article>
                <span className={styles["belief-number"]} aria-hidden="true">
                  {"III."}
                </span>
                <div>
                  <h3>{"Understanding should lead somewhere."}</h3>
                  <p>
                    {
                      "A useful next step may be an action, a clearer boundary, a pause or human help. We want support that matters after the screen closes."
                    }
                  </p>
                </div>
              </article>
            </div>
          </div>
        </section>

        <section className={styles["closing"]} aria-labelledby="closing-title">
          <div className={styles["closing-inner"]}>
            <p className={styles["eyebrow"]}>{"The reason we keep building"}</p>
            <h2 id="closing-title">
              {"For the words we cannot find."}
              <br />
              {"For the people we care about."}
              <br />
              <em>{"For the next step."}</em>
            </h2>
            <p>
              {"Care in the everyday."}
              <br />
              {"Understanding in the difficult moments."}
            </p>
            <a className={styles["button-primary"]} href="/start">
              {"Find your starting point "}
              <span aria-hidden="true">{"↗"}</span>
            </a>
            <a className={styles["back-to-top"]} href="#hero-title">
              {"Back to the beginning ↑"}
            </a>
          </div>
        </section>
      </main>
      <div className={styles["content-width"]}>
        <PublicFooter />
      </div>
    </div>
  );
}
