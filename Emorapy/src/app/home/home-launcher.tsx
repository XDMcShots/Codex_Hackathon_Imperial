"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

import { useAutoGrowChatInput } from "@/features/chats/use-chat-viewport";
import { launcherSuggestions } from "@/features/home/home-launcher";
import { carryPrivateDraft } from "@/features/private-conversation/carried-draft";
import { usePrivateNavigationProtection } from "@/features/private-conversation/use-private-navigation-protection";

import styles from "./home.module.css";

// UX-010C (D4): a launcher only. It sends nothing, creates nothing and calls
// no model; Private's own Send does, after the person checks the text there.
export function HomeLauncher({
  principalId,
}: Readonly<{ principalId: string }>) {
  const router = useRouter();
  const [text, setText] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  useAutoGrowChatInput(field, text);
  usePrivateNavigationProtection(
    text,
    false,
    () => setText(""),
    "Discard what you started writing and leave Home?",
  );
  const hasText = text.trim().length > 0;

  function open() {
    if (!hasText) return;
    carryPrivateDraft(text, principalId);
    router.push("/private#new-conversation");
  }

  function suggest(opening: string) {
    setText(opening);
    window.requestAnimationFrame(() => {
      const element = field.current;
      if (!element) return;
      element.focus();
      element.setSelectionRange(opening.length, opening.length);
    });
  }

  return (
    <section className={styles.launcher} aria-labelledby="launcher-label">
      <div className={styles.launcherHead}>
        <label id="launcher-label" htmlFor="launcher-text">
          Start a private chat
        </label>
        <span className={styles.onlyYou}>
          <span className={styles.onlyYouMark} aria-hidden="true" />
          Only you
        </span>
      </div>
      <textarea
        ref={field}
        id="launcher-text"
        className={styles.launcherField}
        value={text}
        maxLength={4_000}
        rows={2}
        placeholder="What's on your mind?"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey))
            return;
          event.preventDefault();
          open();
        }}
      />
      <div className={styles.launcherFoot}>
        <div className={styles.suggestions}>
          {text
            ? null
            : launcherSuggestions.map((suggestion) => (
                <button
                  key={suggestion.label}
                  className={styles.suggestion}
                  type="button"
                  onClick={() => suggest(suggestion.text)}
                >
                  {suggestion.label}
                </button>
              ))}
        </div>
        <button
          className={styles.launcherOpen}
          type="button"
          disabled={!hasText}
          onClick={open}
        >
          Open private chat
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M5 12h14M13 6l6 6-6 6" />
          </svg>
        </button>
      </div>
      <p className={styles.launcherStatus} role="status">
        {hasText
          ? "Nothing is sent yet. You'll check it and press Send in the chat."
          : ""}
      </p>
    </section>
  );
}
