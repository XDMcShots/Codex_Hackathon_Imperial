"use client";

import { useEffect, useRef, useState } from "react";

import { focusAuthenticatedPage } from "@/features/session/focus-authenticated-page";
import type { SafetyReadModel } from "@/shared/contracts/safety";

import styles from "./safety.module.css";

export function SafetyHoldUnavailable({
  safety,
  draft = "",
  onClearDraft,
}: Readonly<{
  safety: SafetyReadModel;
  draft?: string;
  onClearDraft?: () => void;
}>) {
  const [notice, setNotice] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (headingRef.current) return focusAuthenticatedPage(headingRef.current);
  }, []);

  return (
    <section className={styles.unavailable} aria-labelledby="safety-hold-title">
      <p className={styles.eyebrow}>Shared space unavailable</p>
      <h1
        ref={headingRef}
        id="safety-hold-title"
        className={styles.focusTarget}
        tabIndex={-1}
      >
        This shared space is unavailable.
      </h1>
      <p>{safety.sharedCopy}</p>
      <p>
        No further room content is being delivered. No reason or participant
        identity is available here.
      </p>
      {draft ? (
        <section className={styles.draft}>
          <label htmlFor="preserved-safety-draft">Preserved unsent draft</label>
          <textarea
            id="preserved-safety-draft"
            value={draft}
            readOnly
            rows={4}
          />
          <div className={styles.actions}>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard
                  .writeText(draft)
                  .then(() => setNotice("Draft copied."))
                  .catch(() =>
                    setNotice(
                      "Copy was unavailable. Select the draft text manually.",
                    ),
                  );
              }}
            >
              Copy draft
            </button>
            {onClearDraft ? (
              <button
                type="button"
                onClick={() => {
                  onClearDraft();
                  setNotice("Local draft cleared.");
                }}
              >
                Clear draft
              </button>
            ) : null}
          </div>
        </section>
      ) : null}
      {notice ? <p role="status">{notice}</p> : null}
      <div className={styles.limitations}>
        <strong>What EMORAPY can and cannot do</strong>
        <ul>
          {safety.limitations.map((limitation) => (
            <li key={limitation}>{limitation}</li>
          ))}
        </ul>
      </div>
      <div className={styles.links}>
        <a href="/private">Continue in your private companion</a>
        <a href="/home">Return home</a>
      </div>
      <p>
        <a
          className={styles.contactLink}
          href="/privacy#support"
          referrerPolicy="no-referrer"
        >
          Contact and privacy information
        </a>
      </p>
    </section>
  );
}
