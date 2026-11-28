import Image from "next/image";
import { PublicFooter } from "../public-footer";
import { PublicStoryHeader } from "./public-story-header";
import styles from "./public-story.module.css";
import { StoryReadingGuide } from "./story-reading-guide";
import { BridgeBriefDemo } from "./bridge-brief-demo";

export function BridgeStory() {
  return (
    <div className={[styles.page, styles["research-page"]].join(" ")}>
      <PublicStoryHeader page="story" />
      <main id="main-content">
        <header className={styles["article-hero"]} id="story-top">
          <div className={styles["hero-story-copy"]}>
            <a className={styles["article-breadcrumb"]} href="/about#why">
              {"← Behind EMORAPY"}
            </a>
            <p className={styles["eyebrow"]}>{"The reason we are building"}</p>
            <h1>
              {"Why support should carry your "}
              <em>{"story forward."}</em>
            </h1>
            <p className={styles["article-deck"]}>
              {"The first conversation may last an hour."}
              <br />
              {" The life behind it has been unfolding for years."}
            </p>
            <a className={styles["begin-reading"]} href="#one-person">
              {"Begin the story "}
              <span aria-hidden="true">{"↓"}</span>
            </a>
          </div>
          <figure className={styles["hero-story-art"]}>
            <Image
              src="/brand-assets/brand004/story-reflection-v3.png"
              width={1448}
              height={1086}
              alt="Watercolour of one adult reflecting with a journal, surrounded by fragments of a life already lived."
              preload
              sizes="(max-width: 700px) 100vw, (max-width: 1100px) 50vw, 740px"
            />
            <figcaption>
              {"A whole life behind a first conversation."}
            </figcaption>
          </figure>
          <div className={styles["article-meta"]}>
            <span>{"EMORAPY · Our thinking"}</span>
            <span>{"8–10 minute read"}</span>
            <a href="#sources">
              {"7 primary sources "}
              <span aria-hidden="true">{"↗"}</span>
            </a>
            <span>{"Research checked 7 October 2026"}</span>
          </div>
        </header>

        <div
          className={styles["story-reading-key"]}
          aria-label="How to read this story"
        >
          <p>
            <span
              className={[styles["key-dot"], styles["story-dot"]].join(" ")}
              aria-hidden="true"
            ></span>
            <strong>{"The human experience"}</strong>
            <span>{"Illustrative scenarios"}</span>
          </p>
          <p>
            <span
              className={[styles["key-dot"], styles["evidence-dot"]].join(" ")}
              aria-hidden="true"
            ></span>
            <strong>{"What research tells us"}</strong>
            <span>{"Sources beside each finding"}</span>
          </p>
          <p>
            <span
              className={[styles["key-dot"], styles["future-dot"]].join(" ")}
              aria-hidden="true"
            ></span>
            <strong>{"What we want to build"}</strong>
            <span>{"Future direction, clearly marked"}</span>
          </p>
        </div>

        <div className={styles["article-layout"]}>
          <StoryReadingGuide />
          <article className={styles["article-body"]}>
            <section
              className={styles["article-section"]}
              id="one-person"
              aria-labelledby="one-person-title"
            >
              <p className={styles["eyebrow"]}>
                {"01 · The problem begins with one person"}
              </p>
              <h2 id="one-person-title">
                {"One appointment."}
                <br />
                <em>{"A whole life to explain."}</em>
              </h2>
              <div className={styles["scenario"]}>
                <p className={styles["scenario-label"]}>
                  {"An illustrative scenario"}
                </p>
                <p>
                  {
                    "Imagine you finally book the appointment. You have moved work around, set aside the money and found the courage to speak."
                  }
                </p>
                <p>
                  {
                    "You can describe what happened last week. Explaining why it matters is harder. There is an older experience behind it, a pattern you have noticed, something you tried, a worry you have never found the words for."
                  }
                </p>
                <p>{"You pause. Where do you begin?"}</p>
                <p className={styles["scenario-end"]}>
                  {"Your first session begins today."}
                  <br />
                  <strong>{"Your story did not."}</strong>
                </p>
              </div>
              <figure
                className={styles["context-map"]}
                aria-labelledby="context-map-title"
              >
                <div className={styles["visual-heading"]}>
                  <span
                    className={[
                      styles["claim-label"],
                      styles["scenario-claim"],
                    ].join(" ")}
                  >
                    {"Illustration"}
                  </span>
                  <h3 id="context-map-title">
                    {"What one appointment has to meet"}
                  </h3>
                </div>
                <div className={styles["context-map-flow"]}>
                  <div className={styles["life-context"]}>
                    <p className={styles["map-caption"]}>
                      {"A life unfolding over time"}
                    </p>
                    <ol>
                      <li>
                        <span
                          className={styles["context-node"]}
                          aria-hidden="true"
                        ></span>
                        <span>
                          {"Earlier"}
                          <br />
                          {"experiences"}
                        </span>
                      </li>
                      <li>
                        <span
                          className={styles["context-node"]}
                          aria-hidden="true"
                        ></span>
                        <span>
                          {"Recurring"}
                          <br />
                          {"patterns"}
                        </span>
                      </li>
                      <li>
                        <span
                          className={styles["context-node"]}
                          aria-hidden="true"
                        ></span>
                        <span>
                          {"What I"}
                          <br />
                          {"have tried"}
                        </span>
                      </li>
                      <li>
                        <span
                          className={styles["context-node"]}
                          aria-hidden="true"
                        ></span>
                        <span>
                          {"What happened"}
                          <br />
                          {"recently"}
                        </span>
                      </li>
                    </ol>
                  </div>
                  <div className={styles["first-conversation"]}>
                    <span aria-hidden="true">{"↗"}</span>
                    <p>
                      {"The first"}
                      <br />
                      <strong>{"conversation"}</strong>
                    </p>
                  </div>
                </div>
                <figcaption>
                  {
                    "Context has many layers. This is a conceptual map, not a clinical assessment or a measured timeline."
                  }
                </figcaption>
              </figure>
              <p>
                {
                  "Understanding takes work even when there is only one person in the room. A professional needs to hear what is happening, how it developed, how it affects daily life and what kind of help may fit. That understanding continues to develop as the person and professional work together."
                }
              </p>
              <p>
                {
                  "For one concrete example, NHS Somerset Talking Therapies asks people to allow 45–60 minutes for its telephone assessment. It is an individual-service example, not a fixed timetable for every form of care. "
                }
                <sup>
                  <a href="#source-1" aria-label="Source 1 NHS assessment">
                    {"[1]"}
                  </a>
                </sup>
              </p>
              <p>
                {
                  "The time spent assessing, listening and building trust is valuable care. Our question is whether useful history, already organised and reviewed by its owner, could make the conversation easier to begin and more informed."
                }
              </p>
              <figure
                className={styles["cost-example"]}
                aria-labelledby="cost-example-title"
              >
                <div className={styles["visual-heading"]}>
                  <span
                    className={[
                      styles["claim-label"],
                      styles["scenario-claim"],
                    ].join(" ")}
                  >
                    {"Illustrative scenario"}
                  </span>
                  <h3 id="cost-example-title">{"The commitment adds up."}</h3>
                </div>
                <p className={styles["visual-intro"]}>
                  {
                    "Assume £120 for a 60-minute appointment, across four appointments."
                  }
                </p>
                <ol
                  className={styles["appointment-receipts"]}
                  aria-label="Four assumed appointments"
                >
                  <li>
                    <span>{"Appointment 01"}</span>
                    <strong>{"£120"}</strong>
                    <span>{"60 minutes"}</span>
                  </li>
                  <li>
                    <span>{"Appointment 02"}</span>
                    <strong>{"£120"}</strong>
                    <span>{"60 minutes"}</span>
                  </li>
                  <li>
                    <span>{"Appointment 03"}</span>
                    <strong>{"£120"}</strong>
                    <span>{"60 minutes"}</span>
                  </li>
                  <li>
                    <span>{"Appointment 04"}</span>
                    <strong>{"£120"}</strong>
                    <span>{"60 minutes"}</span>
                  </li>
                </ol>
                <dl className={styles["cost-totals"]}>
                  <div>
                    <dt>{"Appointment fees"}</dt>
                    <dd>{"£480"}</dd>
                  </div>
                  <div>
                    <dt>{"Appointment time"}</dt>
                    <dd>{"4 hours"}</dd>
                  </div>
                </dl>
                <figcaption>
                  {
                    "An assumed example, not a typical fee, assessment duration or estimate of savings. These appointments may include both assessment and therapeutic work. Preparation, travel and time away from work are additional; NHS and insured access have different costs."
                  }
                </figcaption>
              </figure>
              <p className={styles["article-pullquote"]}>
                {"High-quality human expertise is precious."}
                <br />
                <em>{"We want useful context to meet it."}</em>
              </p>
            </section>
            <section
              className={styles["article-section"]}
              id="getting-there"
              aria-labelledby="getting-there-title"
            >
              <p className={styles["eyebrow"]}>
                {"02 · Before the appointment"}
              </p>
              <h2 id="getting-there-title">
                {"Some people never"}
                <br />
                <em>{"get this far."}</em>
              </h2>
              <p>
                {
                  "Cost and availability can stand in the way. So can the feeling that you should cope alone, fear of being labelled, mistrust, or simply not being ready to tell another person. The first step has a practical cost and, for some people, an emotional one."
                }
              </p>
              <figure
                className={[
                  styles["research-visual"],
                  styles["barrier-visual"],
                ].join(" ")}
                aria-labelledby="barrier-visual-title"
              >
                <div className={styles["visual-heading"]}>
                  <span
                    className={[
                      styles["claim-label"],
                      styles["research-claim"],
                    ].join(" ")}
                  >
                    {"Research finding"}
                  </span>
                  <a className={styles["source-chip"]} href="#source-2">
                    {"SAMHSA · 2025 "}
                    <span aria-hidden="true">{"↗"}</span>
                  </a>
                </div>
                <h3 id="barrier-visual-title">
                  {"The barriers are also felt from within."}
                </h3>
                <p className={styles["visual-population"]}>
                  {
                    "US adults with Any Mental Illness and perceived unmet treatment need"
                  }
                </p>
                <dl className={styles["horizontal-chart"]}>
                  <div className={styles["data-row"]}>
                    <dt>{"Felt they should handle it themselves"}</dt>
                    <dd>
                      <span className={styles["data-track"]} aria-hidden="true">
                        <span style={{ width: "72.9%" }}></span>
                      </span>
                      <strong>
                        {"72.9"}
                        <span>{"%"}</span>
                      </strong>
                    </dd>
                  </div>
                  <div className={styles["data-row"]}>
                    <dt>{"Expected treatment to cost too much"}</dt>
                    <dd>
                      <span className={styles["data-track"]} aria-hidden="true">
                        <span style={{ width: "61.4%" }}></span>
                      </span>
                      <strong>
                        {"61.4"}
                        <span>{"%"}</span>
                      </strong>
                    </dd>
                  </div>
                  <div className={styles["data-row"]}>
                    <dt>{"Were not ready to start treatment"}</dt>
                    <dd>
                      <span className={styles["data-track"]} aria-hidden="true">
                        <span style={{ width: "47.7%" }}></span>
                      </span>
                      <strong>
                        {"47.7"}
                        <span>{"%"}</span>
                      </strong>
                    </dd>
                  </div>
                </dl>
                <div className={styles["chart-axis"]}>
                  <span>{"0%"}</span>
                  <span>{"50%"}</span>
                  <span>{"100%"}</span>
                </div>
                <figcaption>
                  {
                    "Respondents could give more than one reason. This is a defined US mental-health population, not every person experiencing relationship difficulty."
                  }
                </figcaption>
                <details className={styles["source-context"]}>
                  <summary>
                    {"About this evidence "}
                    <span aria-hidden="true">{"+"}</span>
                  </summary>
                  <p>
                    {
                      "SAMHSA 2025 NSDUH, Table 5. These reported reasons can overlap; they are not shares of a whole. Updated survey methods limit comparisons with older publications. "
                    }
                    <a
                      href="https://www.samhsa.gov/blog/release-2025-nsduh-using-data-to-drive-great-american-recovery"
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {"Read the original source ↗"}
                    </a>
                  </p>
                </details>
              </figure>
              <p>
                {
                  "Our ambition starts here: an easier first step into reflection, with room to decide what to say and what happens next. Affordability matters alongside readiness, trust and access."
                }
              </p>
            </section>
            <section
              className={styles["article-section"]}
              id="opening-up"
              aria-labelledby="opening-up-title"
            >
              <p className={styles["eyebrow"]}>
                {"03 · A changing first step"}
              </p>
              <h2 id="opening-up-title">
                {"Sometimes the first words"}
                <br />
                <em>{"are spoken to AI."}</em>
              </h2>
              <p>
                {
                  "An always-available conversation can give someone a way to start putting thoughts into words. They may feel less exposed or less worried about another person's reaction. Those are plausible reasons to explore a private first step; they do not mean AI understands a person correctly or earns more trust than a professional."
                }
              </p>
              <figure
                className={[
                  styles["research-visual"],
                  styles["adoption-chart"],
                ].join(" ")}
                aria-labelledby="adoption-title"
              >
                <div className={styles["visual-heading"]}>
                  <span
                    className={[
                      styles["claim-label"],
                      styles["research-claim"],
                    ].join(" ")}
                  >
                    {"Research finding"}
                  </span>
                  <a className={styles["source-chip"]} href="#source-3">
                    {"JAMA Pediatrics "}
                    <span aria-hidden="true">{"↗"}</span>
                  </a>
                </div>
                <h3 id="adoption-title">{"An emerging place to begin."}</h3>
                <p className={styles["visual-population"]}>
                  {
                    "US ages 12–21 who reported ever using AI for mental-health advice"
                  }
                </p>
                <div className={styles["adoption-plot"]}>
                  <div className={styles["vertical-scale"]} aria-hidden="true">
                    <span>{"25%"}</span>
                    <span>{"12.5%"}</span>
                    <span>{"0%"}</span>
                  </div>
                  <div className={styles["adoption-columns"]}>
                    <div className={styles["survey-column"]}>
                      <strong>
                        {"13.1"}
                        <span>{"%"}</span>
                      </strong>
                      <div
                        className={styles["column-track"]}
                        aria-hidden="true"
                      >
                        <span
                          className={styles["column-bar"]}
                          style={{ height: "52.4%" }}
                        ></span>
                      </div>
                      <span>{"2024 survey"}</span>
                    </div>
                    <div className={styles["survey-column"]}>
                      <strong>
                        {"19.2"}
                        <span>{"%"}</span>
                      </strong>
                      <div
                        className={styles["column-track"]}
                        aria-hidden="true"
                      >
                        <span
                          className={[
                            styles["column-bar"],
                            styles["later-survey"],
                          ].join(" ")}
                          style={{ height: "76.8%" }}
                        ></span>
                      </div>
                      <span>{"2025 survey"}</span>
                    </div>
                  </div>
                </div>
                <figcaption>
                  {
                    "Two separate survey samples, with slightly different question wording. Usage does not establish clinical benefit, adult-market demand or a monthly growth trend."
                  }
                </figcaption>
                <details className={styles["source-context"]}>
                  <summary>
                    {"About these two surveys "}
                    <span aria-hidden="true">{"+"}</span>
                  </summary>
                  <p>
                    {
                      "The 2025 nationally representative survey was compared with a 2024 survey. These are youth data, not a claim about EMORAPY's intended age range. "
                    }
                    <a
                      href="https://jamanetwork.com/journals/jamapediatrics/fullarticle/2849307"
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {"Read the original research ↗"}
                    </a>
                  </p>
                </details>
              </figure>
              <aside
                className={styles["research-nuance"]}
                aria-labelledby="nuance-title"
              >
                <div>
                  <span
                    className={[
                      styles["claim-label"],
                      styles["research-claim"],
                    ].join(" ")}
                  >
                    {"A second perspective"}
                  </span>
                  <h3 id="nuance-title">
                    {"Less fear does not automatically mean more trust."}
                  </h3>
                </div>
                <p>
                  {
                    "A separate experiment with 286 participants found less fear of judgement with a chatbot, but no difference in self-reported disclosure intimacy; people trusted the human conversation partner more. It was a general disclosure experiment, not a comparison with therapy. "
                  }
                  <a className={styles["source-ref"]} href="#source-4">
                    {"Digital Confessions [4] ↗"}
                  </a>
                </p>
              </aside>
              <p className={styles["emphasis-paragraph"]}>
                {
                  "The opportunity is to help some people begin on their own terms, then preserve their choice about shared conversation or human support."
                }
              </p>
            </section>
            <section
              className={styles["article-section"]}
              id="two-people"
              aria-labelledby="two-people-title"
            >
              <p className={styles["eyebrow"]}>
                {"04 · A further layer of complexity"}
              </p>
              <h2 id="two-people-title">
                {"For a couple,"}
                <br />
                <em>{"there are two histories."}</em>
              </h2>
              <p>
                {
                  "One person already brings a life of experiences. A couple brings two, alongside a shared history that each may remember and interpret differently."
                }
              </p>
              <figure
                className={styles["two-perspectives"]}
                aria-labelledby="perspectives-title"
              >
                <p
                  className={[
                    styles["claim-label"],
                    styles["scenario-claim"],
                  ].join(" ")}
                >
                  {"Fictional example"}
                </p>
                <h3 id="perspectives-title">
                  {"The same moment. Two inner experiences."}
                </h3>
                <div className={styles["two-voices"]}>
                  <blockquote>
                    <span>{"One person"}</span>
                    <p>
                      {"“When we argue,"}
                      <br />
                      {"I feel shut out.”"}
                    </p>
                  </blockquote>
                  <blockquote>
                    <span>{"The other person"}</span>
                    <p>
                      {"“When we argue,"}
                      <br />
                      {"I feel overwhelmed.”"}
                    </p>
                  </blockquote>
                </div>
                <figcaption>
                  {
                    "Both accounts need room to be heard, questioned and understood. A shared event does not erase either person's private history."
                  }
                </figcaption>
              </figure>
              <p>
                {
                  "A short account of an argument can leave out a recurring commitment, a background constraint, or something that has already been tried. Understanding both people asks for more than hearing one account twice. It also asks for privacy, source clarity and space for genuine disagreement."
                }
              </p>
              <p>
                {
                  "Gottman's published training curriculum illustrates this work: an initial relationship narrative and history, individual interviews, then discussion of goals and treatment planning. The sequence is specific to that approach, not a universal number of sessions that software could remove. "
                }
                <sup>
                  <a
                    href="#source-5"
                    aria-label="Source 5 Gottman assessment curriculum"
                  >
                    {"[5]"}
                  </a>
                </sup>
              </p>
              <p>
                {
                  "Our founder's experience with relationship conversations gave EMORAPY its starting point. The wider continuity problem begins with individuals; couples add more context and more boundaries to respect."
                }
              </p>
            </section>
            <section
              className={[
                styles["article-section"],
                styles["bridge-section"],
              ].join(" ")}
              id="the-bridge"
              aria-labelledby="bridge-title"
            >
              <p className={styles["eyebrow"]}>
                {"05 · The bridge we want to build"}
              </p>
              <h2 id="bridge-title">
                {"A history you can shape."}
                <br />
                <em>{"A map you choose to share."}</em>
              </h2>
              <p>
                {
                  "EMORAPY's first product focuses on couples, with private reflection and deliberately shared conversation. Our longer-term ambition connects that beginning with an optional path into human support."
                }
              </p>
              <p>
                {
                  "If someone has reflected over time, reviewed recurring concerns, tried actions and recorded what happened, that context could become a useful starting point for a professional — if the person wants to carry it forward."
                }
              </p>
              <figure className={styles["human-continuity-art"]}>
                <Image
                  src="/brand-assets/brand004/story-conversation-v3.png"
                  width={1672}
                  height={941}
                  alt="Watercolour of two adults having a respectful conversation, with a small selected folder between them and other journals remaining on a shelf."
                  loading="lazy"
                  sizes="(max-width: 700px) 100vw, (max-width: 1100px) 50vw, 740px"
                />
                <figcaption>
                  {
                    "A future we want to explore: selected context meeting a human conversation. Conceptual illustration."
                  }
                </figcaption>
              </figure>
              <ol className={styles["bridge-steps"]}>
                <li>
                  <span className={styles["step-index"]} aria-hidden="true">
                    {"01"}
                  </span>
                  <div>
                    <h3>{"Begin where you are."}</h3>
                    <p>
                      {
                        "Make room for private reflection before deciding whether to involve anyone else."
                      }
                    </p>
                  </div>
                </li>
                <li>
                  <span className={styles["step-index"]} aria-hidden="true">
                    {"02"}
                  </span>
                  <div>
                    <h3>{"Keep understanding open to correction."}</h3>
                    <p>
                      {
                        "Review what is remembered, distinguish observations from interpretations, and record what you have tried."
                      }
                    </p>
                  </div>
                </li>
                <li>
                  <span className={styles["step-index"]} aria-hidden="true">
                    {"03"}
                  </span>
                  <div>
                    <h3>{"Choose whether human support comes next."}</h3>
                    <p>
                      {
                        "The decision and the destination remain yours; an AI conversation does not automatically trigger a referral."
                      }
                    </p>
                  </div>
                </li>
                <li>
                  <span className={styles["step-index"]} aria-hidden="true">
                    {"04"}
                  </span>
                  <div>
                    <h3>{"Review what travels with you."}</h3>
                    <p>
                      {
                        "Select and approve a concise brief for a chosen professional, with clear sources and uncertainty."
                      }
                    </p>
                  </div>
                </li>
              </ol>
              <BridgeBriefDemo />
              <p>
                {
                  "The professional must still verify the account, form their own understanding, assess what matters and build a human relationship. A useful brief would give them something to explore and question."
                }
              </p>
            </section>
            <section
              className={styles["article-section"]}
              id="professional-time"
              aria-labelledby="professional-time-title"
            >
              <p className={styles["eyebrow"]}>
                {"06 · Making human time count"}
              </p>
              <h2 id="professional-time-title">
                {"Make precious human"}
                <br />
                <em>{"time count."}</em>
              </h2>
              <p>
                {
                  "There is already evidence that information gathered before an assessment can have workflow value. A Limbic observational study covering 64,862 referrals across nine NHS services compared mean assessment times through its AI referral tool and other routes. Its findings give us a reason to investigate; they do not establish EMORAPY's effectiveness. "
                }
                <sup>
                  <a
                    href="#source-6"
                    aria-label="Source 6 Limbic observational study"
                  >
                    {"[6]"}
                  </a>
                </sup>
              </p>
              <figure
                className={[
                  styles["research-visual"],
                  styles["workflow-evidence"],
                ].join(" ")}
                aria-labelledby="workflow-title"
              >
                <div className={styles["visual-heading"]}>
                  <span
                    className={[
                      styles["claim-label"],
                      styles["research-claim"],
                    ].join(" ")}
                  >
                    {"External workflow evidence"}
                  </span>
                  <a className={styles["source-chip"]} href="#source-6">
                    {"JMIR AI · 2023 "}
                    <span aria-hidden="true">{"↗"}</span>
                  </a>
                </div>
                <h3 id="workflow-title">
                  {"A reason to investigate continuity."}
                </h3>
                <p className={styles["visual-population"]}>
                  {
                    "Mean assessment time in a Limbic observational study · 9 NHS services"
                  }
                </p>
                <dl
                  className={[
                    styles["horizontal-chart"],
                    styles["time-chart"],
                  ].join(" ")}
                >
                  <div className={styles["data-row"]}>
                    <dt>{"Other referral routes"}</dt>
                    <dd>
                      <span className={styles["data-track"]} aria-hidden="true">
                        <span style={{ width: "90.6667%" }}></span>
                      </span>
                      <strong>
                        {"54.4"}
                        <span>{"min"}</span>
                      </strong>
                    </dd>
                  </div>
                  <div className={styles["data-row"]}>
                    <dt>{"Limbic AI referral tool"}</dt>
                    <dd>
                      <span className={styles["data-track"]} aria-hidden="true">
                        <span style={{ width: "69.3333%" }}></span>
                      </span>
                      <strong>
                        {"41.6"}
                        <span>{"min"}</span>
                      </strong>
                    </dd>
                  </div>
                </dl>
                <div className={styles["chart-axis"]}>
                  <span>{"0 min"}</span>
                  <span>{"30 min"}</span>
                  <span>{"60 min"}</span>
                </div>
                <div className={styles["study-reduction"]}>
                  <strong>
                    {"12.7"}
                    <span>{"min"}</span>
                  </strong>
                  <p>
                    {"Study-reported reduction"}
                    <br />
                    <span>
                      {
                        "Another tool. A specific setting. Observational evidence."
                      }
                    </span>
                  </p>
                </div>
                <figcaption>
                  {
                    "The published means are rounded. This is not an EMORAPY saving, a minimum, or evidence that early sessions can be skipped. Several authors had company interests."
                  }
                </figcaption>
              </figure>
              <p>
                {
                  "NICE also identifies uncertainty about net time saved, information quality and the effects on clinical decisions. Reviewing, correcting and integrating a brief takes time too. "
                }
                <sup>
                  <a href="#source-7" aria-label="Source 7 NICE evidence gaps">
                    {"[7]"}
                  </a>
                </sup>
              </p>
              <p>
                {
                  "Our research question goes beyond a one-time intake form: can a person-controlled record of experiences, attempted actions and outcomes reduce repeated context reconstruction? We need to test whether it is accurate, trusted and useful, and whether it shifts time towards valuable human work."
                }
              </p>
              <p>
                {
                  "For consumers, the potential value is an easier beginning and a story they can carry forward. For professionals, it is a more informed starting point and continuity between appointments. Future institutional access could fund confidential use; professional software could support an authorised handoff. These are commercial hypotheses, not existing partnerships or revenue streams. We intend to charge for useful access and software, not sell personal data or leads."
                }
              </p>
              <figure
                className={styles["continuity-model"]}
                aria-labelledby="continuity-model-title"
              >
                <p
                  className={[
                    styles["claim-label"],
                    styles["future-claim"],
                  ].join(" ")}
                >
                  {"Future direction"}
                </p>
                <h3 id="continuity-model-title">
                  {"Two sides. One person's continuity."}
                </h3>
                <div className={styles["continuity-model-flow"]}>
                  <div>
                    <span>{"For people · B2C"}</span>
                    <strong>{"A place to begin"}</strong>
                    <p>
                      {
                        "Reflection, remembered context and everyday follow-through."
                      }
                    </p>
                  </div>
                  <div className={styles["continuity-centre"]}>
                    <span aria-hidden="true">{"↔"}</span>
                    <strong>
                      {"Person-controlled"}
                      <br />
                      {"context"}
                    </strong>
                  </div>
                  <div>
                    <span>{"For professionals · B2B"}</span>
                    <strong>{"A better starting point"}</strong>
                    <p>
                      {
                        "Reviewed context to explore, verify and build on together."
                      }
                    </p>
                  </div>
                </div>
                <figcaption>
                  {
                    "Proposed value and commercial direction, not an existing care network or partnership. The person chooses whether the connection happens."
                  }
                </figcaption>
              </figure>
              <div className={styles["article-ending"]}>
                <p className={styles["eyebrow"]}>
                  {"The future we are working towards"}
                </p>
                <p>
                  {"More people able to begin."}
                  <br />
                  {"More understanding carried forward."}
                  <br />
                  <em>{"Human help with a better starting point."}</em>
                </p>
                <p className={styles["ending-note"]}>
                  {
                    "Professional continuity remains a future direction. The evidence above supports the questions we are asking; it does not establish EMORAPY's effectiveness, time savings or readiness to deliver professional care."
                  }
                </p>
              </div>
            </section>
            <section
              className={styles["article-sources"]}
              id="sources"
              aria-labelledby="sources-title"
            >
              <p className={styles["eyebrow"]}>
                {"The evidence behind the questions"}
              </p>
              <h2 id="sources-title">{"Sources & scope"}</h2>
              <p>
                {
                  "Primary research and service descriptions checked on 7 October 2026. Populations, methods and service contexts differ. Illustrative scenarios are marked separately from reported findings."
                }
              </p>
              <ol>
                <li id="source-1">
                  <a
                    href="https://www.somersetft.nhs.uk/somerset-talking-therapies/assessment-process/"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {"NHS Somerset · Assessment process ↗"}
                  </a>
                  <p>
                    {
                      "Individual-service example of a 45–60 minute telephone assessment; not a price or universal treatment schedule."
                    }
                  </p>
                </li>
                <li id="source-2">
                  <a
                    href="https://www.samhsa.gov/blog/release-2025-nsduh-using-data-to-drive-great-american-recovery"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {"SAMHSA · 2025 NSDUH release, Table 5 ↗"}
                  </a>
                  <p>
                    {
                      "Reasons reported by US adults with AMI and perceived unmet treatment need. Multiple responses permitted. Updated survey methods limit comparisons with older publications."
                    }
                  </p>
                </li>
                <li id="source-3">
                  <a
                    href="https://jamanetwork.com/journals/jamapediatrics/fullarticle/2849307"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {
                      "JAMA Pediatrics · AI use for mental-health advice, 2025 survey ↗"
                    }
                  </a>
                  <p>
                    {
                      "Nationally representative ages 12–21 survey, with a comparison to a differently worded 2024 survey. Usage is distinct from deeper disclosure or clinical benefit. This is not a claim about the intended age range of EMORAPY."
                    }
                  </p>
                </li>
                <li id="source-4">
                  <a
                    href="https://academic.oup.com/iwc/article/36/5/279/7692197"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {"Interacting with Computers · Digital Confessions, 2024 ↗"}
                  </a>
                  <p>
                    {
                      "286-person general disclosure experiment. Less fear of judgement, equal self-reported disclosure intimacy and greater trust in the human partner; not a clinical trial."
                    }
                  </p>
                </li>
                <li id="source-5">
                  <a
                    href="https://www.gottman.com/professionals/training/university-outreach-program/curriculum/"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {"The Gottman Institute · Assessment curriculum ↗"}
                  </a>
                  <p>
                    {
                      "A particular couples-assessment structure. It does not quantify EMORAPY's potential savings or describe every professional's approach."
                    }
                  </p>
                </li>
                <li id="source-6">
                  <a
                    href="https://ai.jmir.org/2023/1/e44358"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {"JMIR AI · Limbic referral and assessment study, 2023 ↗"}
                  </a>
                  <p>
                    {
                      "Observational data from nine NHS services; company interests disclosed. Reported assessment-time difference is an external benchmark."
                    }
                  </p>
                </li>
                <li id="source-7">
                  <a
                    href="https://www.nice.org.uk/guidance/htg756/chapter/3-Committee-discussion"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {"NICE HTG756 · Committee discussion, 2025 ↗"}
                  </a>
                  <p>
                    {
                      "Evidence gaps include net time saved, information quality and clinical decision effects."
                    }
                  </p>
                </li>
              </ol>
              <a className={styles["article-return"]} href="/about#why">
                {"← Return to the story behind EMORAPY"}
              </a>
            </section>
          </article>
        </div>
      </main>
      <div className={styles["content-width"]}>
        <PublicFooter />
      </div>
    </div>
  );
}
