"use client";

import { useState } from "react";

import styles from "./public-story.module.css";

const fragments = [
  {
    id: "concern",
    title: "My concern",
    text: "I often shut down when a conversation feels tense.",
  },
  {
    id: "history",
    title: "Relevant history",
    text: "I noticed this during a stressful move.",
  },
  {
    id: "tried",
    title: "What I tried",
    text: "I tried pausing before replying. It helped once.",
  },
  {
    id: "questions",
    title: "My question",
    text: "What helps me stay present without feeling overwhelmed?",
  },
] as const;

export function BridgeBriefDemo() {
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(["concern", "tried", "questions"]),
  );
  const [situation, setSituation] = useState("individual");
  const toggle = (id: string) =>
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div
      className={[styles["handoff-demo"], styles["demo-ready"]].join(" ")}
      id="handoff-demo"
      aria-labelledby="handoff-title"
    >
      <div className={styles["visual-heading"]}>
        <span
          className={[styles["claim-label"], styles["future-claim"]].join(" ")}
        >
          Illustrative future concept
        </span>
        <span className={styles["demo-note"]}>Fictional content only</span>
      </div>
      <h3 id="handoff-title">Your history. Your choice.</h3>
      <p className={styles["visual-intro"]}>
        A brief could carry only the fragments its owner has chosen and
        reviewed.
      </p>
      <fieldset className={styles["situation-switch"]}>
        <legend>Explore the situation</legend>
        {[
          { value: "individual", label: "One person" },
          { value: "couple", label: "Two people" },
        ].map((option) => (
          <label key={option.value}>
            <input
              type="radio"
              name="bridge-example-situation"
              value={option.value}
              checked={situation === option.value}
              onChange={() => setSituation(option.value)}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </fieldset>
      <div className={styles["handoff-columns"]}>
        <div className={styles["context-selection"]}>
          <p className={styles["panel-caption"]}>Your private context</p>
          <p className={styles["selection-help"]}>
            Choose what appears in the example brief.
          </p>
          <div className={styles["fragment-options"]}>
            {fragments.map((fragment) => (
              <label key={fragment.id}>
                <input
                  type="checkbox"
                  data-fragment={fragment.id}
                  checked={selected.has(fragment.id)}
                  onChange={() => toggle(fragment.id)}
                />
                <span>
                  <strong>{fragment.title}</strong>
                  <span>{fragment.text}</span>
                </span>
              </label>
            ))}
          </div>
          <div className={styles["unselected-note"]}>
            <svg
              width={16}
              height={18}
              viewBox="0 0 16 18"
              fill="none"
              aria-hidden="true"
            >
              <rect
                x={2}
                y={8}
                width={12}
                height={8}
                rx={1}
                stroke="currentColor"
              />
              <path d="M4.5 8V5a3.5 3.5 0 0 1 7 0v3" stroke="currentColor" />
            </svg>
            <span>Other private notes stay outside this brief.</span>
          </div>
          <div
            className={styles["other-person-context"]}
            data-couple-only
            hidden={situation !== "couple"}
          >
            <p className={styles["panel-caption"]}>
              The other person&apos;s private context
            </p>
            <p>
              They choose and approve their own contribution. You cannot select
              their private history for them.
            </p>
          </div>
        </div>
        <div className={styles["brief-preview"]}>
          <div className={styles["brief-paper"]}>
            <p className={styles["panel-caption"]}>A brief you would review</p>
            <h4>What I want you to understand</h4>
            <p className={styles["brief-destination"]}>
              For a professional you choose
            </p>
            <dl>
              {fragments.map((fragment) => (
                <div
                  key={fragment.id}
                  data-preview-fragment={fragment.id}
                  hidden={!selected.has(fragment.id)}
                >
                  <dt>{fragment.title}</dt>
                  <dd>{fragment.text}</dd>
                </div>
              ))}
            </dl>
            <p className={styles["brief-empty"]} hidden={selected.size !== 0}>
              You have chosen no fragments. Your history can remain private.
            </p>
            <div className={styles["brief-review-line"]}>
              <span aria-hidden="true">✓</span>
              <span>
                Review the exact content, purpose and recipient before sharing.
              </span>
            </div>
          </div>
          <p
            className={styles["demo-selection-status"]}
            id="demo-selection-status"
            aria-live="polite"
          >
            {selected.size} of 4 fictional fragments selected. Nothing is sent.
          </p>
        </div>
      </div>
      <p className={styles["figure-note"]}>
        An interactive illustration of a future format, not an available export,
        referral or AI diagnosis. Nothing is sent. Each person controls their
        own contribution. One partner cannot disclose the other&apos;s private
        history.
      </p>
    </div>
  );
}
