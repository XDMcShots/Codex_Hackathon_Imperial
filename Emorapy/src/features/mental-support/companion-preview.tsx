"use client";

import { ChatCircleDotsIcon } from "@phosphor-icons/react";
import { useId, useState } from "react";

import { CompanionAvatar } from "@/features/companion/companion-avatar";
import { companionPets, type CompanionPet } from "@/shared/contracts/companion";

import styles from "./homepage.module.css";

const examples = {
  cat: {
    name: "Cat",
    reply:
      "That sounds like a lot to hold. Want to name the one thing that’s weighing on you most?",
  },
  capybara: {
    name: "Capybara",
    reply:
      "It makes sense that you feel worn out. Want to pick one thing that can wait until tomorrow?",
  },
} satisfies Record<CompanionPet, { name: string; reply: string }>;

export function CompanionPreview() {
  const id = useId();
  const [pet, setPet] = useState<CompanionPet>("cat");
  const { name, reply } = examples[pet];

  return (
    <section
      aria-labelledby={`${id}-title`}
      className={styles.preview}
      data-pet={pet}
    >
      <div className={styles.previewHeader}>
        <h2 id={`${id}-title`}>
          <ChatCircleDotsIcon size={21} aria-hidden="true" />
          Example conversation
        </h2>
        <fieldset className={styles.options}>
          <legend className="sr-only">Preview companion</legend>
          {companionPets.map((option) => (
            <label className={styles.option} key={option}>
              <input
                className="sr-only"
                type="radio"
                name={`${id}-companion`}
                value={option}
                checked={pet === option}
                onChange={() => setPet(option)}
              />
              <CompanionAvatar className={styles.thumbnail} pet={option} />
              {examples[option].name}
            </label>
          ))}
        </fieldset>
      </div>
      <div className={styles.scene}>
        <div className={styles.illustration} aria-hidden="true">
          <CompanionAvatar
            key={pet}
            className={styles.portrait}
            pet={pet}
            animate
          />
        </div>
        <div className={styles.conversation}>
          <div className={styles.prompt}>
            <span>You</span>
            <p>Everything felt like too much today.</p>
          </div>
          <div className={styles.reply} aria-live="polite" aria-atomic="true">
            <span>{name}</span>
            <p>{reply}</p>
          </div>
        </div>
      </div>
    </section>
  );
}
