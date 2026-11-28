"use client";

import Image from "next/image";
import { useId, useState } from "react";

import styles from "./homepage.module.css";

const examples = [
  {
    id: "too-much",
    label: "Overwhelmed",
    prompt: "Everything feels like too much today.",
    reply:
      "That sounds like a lot to carry. What’s the one thing you wish you could set down for tonight?",
  },
  {
    id: "argument",
    label: "After a fight",
    prompt: "I keep replaying what I said.",
    reply:
      "It can be hard to leave a conversation unfinished. Which part do you wish had gone differently?",
  },
  {
    id: "night",
    label: "Can’t switch off",
    prompt: "I’m tired, but my mind won’t stop.",
    reply:
      "You sound worn out. Want to put one of those thoughts into words before you try to rest?",
  },
] as const;

export function CompanionPreview() {
  const id = useId();
  const [example, setExample] = useState<(typeof examples)[number]>(
    examples[0],
  );

  return (
    <section
      aria-labelledby={`${id}-title`}
      className={styles.preview}
      data-moment={example.id}
    >
      <div className={styles.media} aria-hidden="true">
        {examples.map((scene, index) => (
          <Image
            key={scene.id}
            src={`/brand-assets/homepage/${scene.id}.webp`}
            alt=""
            fill
            unoptimized
            data-active={scene.id === example.id}
            data-scene={scene.id}
            loading={index === 0 ? "eager" : "lazy"}
            fetchPriority={index === 0 ? "high" : "low"}
          />
        ))}
      </div>
      <div className={styles.conversation}>
        <h2 id={`${id}-title`}>Example conversation</h2>
        <div aria-live="polite" aria-atomic="true">
          <div key={example.id} className={styles.exchange}>
            <p className={styles.prompt}>
              <span className="sr-only">You say </span>
              <q>{example.prompt}</q>
            </p>
            <div className={styles.reply}>
              <span className={styles.speaker}>
                <span className={styles.speakerMark} aria-hidden="true" />
                AI companion
              </span>
              <p>{example.reply}</p>
            </div>
          </div>
        </div>
      </div>
      <fieldset className={styles.options}>
        <legend className="sr-only">Choose an example conversation</legend>
        {examples.map((option) => (
          <label className={styles.option} key={option.id}>
            <input
              className="sr-only"
              type="radio"
              name={`${id}-moment`}
              value={option.id}
              checked={example.id === option.id}
              onChange={() => setExample(option)}
            />
            {option.label}
          </label>
        ))}
      </fieldset>
    </section>
  );
}
