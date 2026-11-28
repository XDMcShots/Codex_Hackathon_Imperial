"use client";

import Link from "next/link";
import { useState, useSyncExternalStore } from "react";

import styles from "./private-conversation.module.css";

const subscribe = () => () => {};
const hideUntilHydrated = () => true;

export function PersonalChatInterview({
  principalId,
  messageId,
  focusComposer,
}: Readonly<{
  principalId: string;
  messageId: string;
  focusComposer: () => void;
}>) {
  const key = `personal-interview-dismissal:${principalId}:${messageId}`;
  const [dismissed, setDismissed] = useState(false);
  const dismissedInTab = useSyncExternalStore(
    subscribe,
    () => {
      try {
        return sessionStorage.getItem(key) === "1";
      } catch {
        return false;
      }
    },
    hideUntilHydrated,
  );
  if (dismissed || dismissedInTab) return null;

  return (
    <div className={styles.chatModule}>
      <div
        className={styles.chatModuleChoices}
        role="group"
        aria-label="Personal Interview invitation"
      >
        <Link
          className={styles.chatModuleLink}
          href="/interview?from=chat"
          prefetch={false}
        >
          Open Personal Interview
        </Link>
        <button
          type="button"
          onClick={() => {
            setDismissed(true);
            try {
              sessionStorage.setItem(key, "1");
            } catch {
              // The current view can still dismiss the invitation.
            }
            focusComposer();
          }}
        >
          No thanks
        </button>
      </div>
    </div>
  );
}
