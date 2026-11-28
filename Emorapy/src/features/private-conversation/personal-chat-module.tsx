"use client";

import { useEffect, useRef, useState } from "react";

import { FactCollection } from "@/features/fun-facts/fact-collection";
import { SupportDirectory } from "@/features/support-around-you/support-directory";
import type { PersonalChatModule } from "@/shared/contracts/personal-chat-module";

import styles from "./private-conversation.module.css";

type SupportChoice = "england" | "outside_england" | "declined";

export function PersonalChatModuleView({
  module,
  canRespond,
  focusComposer,
  revealInTranscript,
}: Readonly<{
  module: PersonalChatModule;
  canRespond: boolean;
  focusComposer: () => void;
  revealInTranscript: (element: HTMLElement) => void;
}>) {
  const [choice, setChoice] = useState<SupportChoice | null>(null);
  const result = useRef<HTMLElement>(null);

  useEffect(() => {
    if (
      (choice === "england" || choice === "outside_england") &&
      result.current
    ) {
      result.current.focus({ preventScroll: true });
      revealInTranscript(result.current);
    }
  }, [choice, revealInTranscript]);

  if (module === "fun_fact") {
    return (
      <section className={styles.chatModule} aria-label="Fun Facts">
        <FactCollection compact />
      </section>
    );
  }

  if (module === "england_support" || choice === "england") {
    return (
      <section
        ref={result}
        tabIndex={-1}
        className={styles.chatModule}
        aria-label="Support Around You"
      >
        <SupportDirectory compact />
      </section>
    );
  }

  if (choice === "outside_england") {
    return (
      <section
        ref={result}
        tabIndex={-1}
        className={styles.chatModule}
        role="status"
      >
        This directory covers England. Options outside England are unavailable
        here.
      </section>
    );
  }

  if (choice === "declined" || (!canRespond && module === "support_offer")) {
    return null;
  }

  return (
    <div className={styles.chatModule}>
      <div
        className={styles.chatModuleChoices}
        role="group"
        aria-label="Choose whether to see human support options"
      >
        <button type="button" onClick={() => setChoice("england")}>
          Show England options
        </button>
        <button type="button" onClick={() => setChoice("outside_england")}>
          I’m outside England
        </button>
        <button
          type="button"
          onClick={() => {
            setChoice("declined");
            focusComposer();
          }}
        >
          No thanks
        </button>
      </div>
    </div>
  );
}
