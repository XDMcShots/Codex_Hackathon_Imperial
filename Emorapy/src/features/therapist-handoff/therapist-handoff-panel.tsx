"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { productName } from "@/features/mental-support/brand";
import theme from "@/features/mental-support/mental-support.module.css";
import {
  handoffSectionTitles,
  therapistHandoffConsent,
  therapistHandoffSessionHeader,
  type TherapistHandoff,
} from "@/shared/contracts/therapist-handoff";

import {
  downloadTherapistHandoff,
  handoffDocumentAttribution,
  handoffDocumentDate,
  handoffDocumentTitle,
} from "./handoff-document";
import styles from "./therapist-handoff.module.css";

const endpoint = "/api/therapist-handoff";
const sessionError =
  "We couldn’t verify your session. Return to the dashboard and open Therapist Handoff again.";

export function TherapistHandoffPanel({
  principalId,
  sessionBinding,
}: {
  principalId: string;
  sessionBinding: string;
}) {
  const [brief, setBrief] = useState<TherapistHandoff | null>(null);
  const [editing, setEditing] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [checking, setChecking] = useState(false);
  const [outputPending, setOutputPending] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const consentButton = useRef<HTMLButtonElement>(null);
  const hasBrief = brief !== null;

  const call = useCallback(
    (method: "POST" | "HEAD", signal: AbortSignal) =>
      fetch(endpoint, {
        method,
        signal,
        cache: "no-store",
        credentials: "same-origin",
        headers: {
          "X-Emorapy-Expected-Principal": principalId,
          [therapistHandoffSessionHeader]: sessionBinding,
          ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
        },
        ...(method === "POST"
          ? { body: JSON.stringify(therapistHandoffConsent) }
          : {}),
      }),
    [principalId, sessionBinding],
  );

  const discard = useCallback((message = "") => {
    pending.current?.abort();
    pending.current = null;
    setBrief(null);
    setPreparing(false);
    setEditing(false);
    setChecking(false);
    setOutputPending(false);
    setError(message);
  }, []);

  useEffect(() => {
    const leave = () => flushSync(() => discard());
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      pending.current?.abort();
    };
  }, [discard]);

  useEffect(() => {
    if (!hasBrief) return;
    let validation: AbortController | undefined;
    let suspended = false;

    async function verify() {
      if (document.visibilityState !== "visible") return;
      validation?.abort();
      const attempt = new AbortController();
      validation = attempt;
      setChecking(true);
      const response = await call("HEAD", attempt.signal).catch(() => null);
      if (attempt.signal.aborted) return;
      if (response?.ok) {
        suspended = false;
        setChecking(false);
      } else {
        discard(sessionError);
      }
    }

    function visibilityChanged() {
      if (document.visibilityState === "hidden") {
        validation?.abort();
        suspended = true;
        setChecking(true);
      } else if (suspended) {
        void verify();
      }
    }

    window.addEventListener("focus", verify);
    document.addEventListener("visibilitychange", visibilityChanged);
    if (document.visibilityState === "hidden") visibilityChanged();
    return () => {
      validation?.abort();
      window.removeEventListener("focus", verify);
      document.removeEventListener("visibilitychange", visibilityChanged);
    };
  }, [call, discard, hasBrief]);

  async function prepare() {
    if (pending.current) return;
    const request = new AbortController();
    pending.current = request;
    setPreparing(true);
    setError("");
    try {
      const response = await call("POST", request.signal);
      if (request.signal.aborted) return;
      if (response.status === 401) return discard(sessionError);
      if (!response.ok) throw new Error("Brief preparation failed");
      const payload = (await response.json()) as { data: TherapistHandoff };
      if (request.signal.aborted) return;
      flushSync(() => setBrief(payload.data));
      reviewHeading.current?.focus();
    } catch {
      if (!request.signal.aborted)
        setError("The brief could not be prepared. Try preparing it again.");
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setPreparing(false);
      }
    }
  }

  async function output(format: "html" | "print") {
    if (!brief || pending.current || checking) return;
    const request = new AbortController();
    pending.current = request;
    setOutputPending(true);
    setError("");
    try {
      const response = await call("HEAD", request.signal);
      if (request.signal.aborted) return;
      if (response.status === 401) return discard(sessionError);
      if (!response.ok) throw new Error("Session could not be checked");
      if (format === "html") downloadTherapistHandoff(brief);
      else window.print();
    } catch {
      if (!request.signal.aborted)
        setError("The file could not be opened. Try again.");
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setOutputPending(false);
      }
    }
  }

  if (!brief) {
    return (
      <section
        className={`${styles.paper} ${styles.screenOnly}`}
        aria-labelledby="handoff-consent"
      >
        <h2 id="handoff-consent">Prepare a brief for your therapist</h2>
        <p id="handoff-consent-purpose">
          By agreeing, you allow {productName} to use the following information
          from your account, which may include sensitive personal or health
          details, to prepare a brief for your therapist.
        </p>
        <ul id="handoff-consent-sources" className={styles.sourceList}>
          <li>
            Your Profile, including preferences and approved Interview notes
          </li>
          <li>Past experiences and other notes saved in Memory</li>
          <li>Personal Case Briefs</li>
          <li>
            Eligible messages from active and archived Chat threads, which may
            include preset text from earlier Chat shortcuts
          </li>
        </ul>
        <p>
          You can review, edit, or remove text before downloading or printing.
          You decide whether to share the brief.
        </p>
        <div className={styles.actions}>
          <button
            ref={consentButton}
            type="button"
            className={theme.primary}
            aria-describedby="handoff-consent-purpose handoff-consent-sources"
            disabled={preparing}
            onClick={() => void prepare()}
          >
            I agree, prepare brief
          </button>
          {preparing ? (
            <button
              type="button"
              className={theme.secondary}
              onClick={() => {
                discard();
                requestAnimationFrame(() => consentButton.current?.focus());
              }}
            >
              Cancel preparation
            </button>
          ) : (
            <Link
              href="/dashboard"
              prefetch={false}
              className={theme.secondary}
            >
              Skip for now
            </Link>
          )}
        </div>
        {preparing && <p role="status">Preparing your brief…</p>}
        {error && (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        )}
      </section>
    );
  }

  const hasText = brief.sections.some(({ text }) => text.trim());
  return (
    <section aria-labelledby="handoff-review">
      <div className={`${styles.review} ${styles.screenOnly}`}>
        <h2 id="handoff-review" ref={reviewHeading} tabIndex={-1}>
          {editing ? "Edit your brief" : "Review your brief"}
        </h2>
        <p>
          {editing
            ? "Edit or remove any text you don't want to share."
            : "Check the text below before you download or print it."}
        </p>
        <div className={styles.actions}>
          <button
            type="button"
            className={theme.primary}
            disabled={checking || outputPending}
            onClick={() => setEditing(!editing)}
          >
            {editing ? "Done editing" : "Edit brief"}
          </button>
          <button
            type="button"
            className={styles.discard}
            onClick={() => {
              discard();
              requestAnimationFrame(() => consentButton.current?.focus());
            }}
          >
            Discard brief
          </button>
        </div>
        {checking && <p role="status">Checking your session…</p>}
      </div>
      <article
        className={`${styles.paper} ${editing ? styles.screenOnly : ""}`}
        hidden={checking}
      >
        <header>
          <h2>{handoffDocumentTitle}</h2>
          <p className={styles.scope}>
            {handoffDocumentDate(brief.preparedAt)}
          </p>
          <p>{handoffDocumentAttribution}</p>
        </header>
        {brief.sections.map(({ source, scope, text }) => (
          <section key={source} className={styles.source}>
            <h3>
              {editing ? (
                <label htmlFor={`handoff-${source}`}>
                  {handoffSectionTitles[source]}
                </label>
              ) : (
                handoffSectionTitles[source]
              )}
            </h3>
            <p id={`handoff-${source}-scope`} className={styles.scope}>
              {scope}
            </p>
            {editing ? (
              <textarea
                id={`handoff-${source}`}
                aria-describedby={`handoff-${source}-scope`}
                value={text}
                autoComplete="off"
                spellCheck={false}
                rows={source === "chat" ? 12 : 6}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  setBrief(
                    (current) =>
                      current && {
                        ...current,
                        sections: current.sections.map((section) =>
                          section.source === source
                            ? { ...section, text: value }
                            : section,
                        ),
                      },
                  );
                }}
              />
            ) : (
              text.trim() && <p className={styles.excerpt}>{text}</p>
            )}
          </section>
        ))}
      </article>
      {editing ? null : (
        <div className={styles.screenOnly}>
          <div className={styles.actions}>
            <button
              type="button"
              className={theme.secondary}
              disabled={checking || outputPending || !hasText}
              onClick={() => void output("html")}
            >
              Download HTML
            </button>
            <button
              type="button"
              className={theme.secondary}
              disabled={checking || outputPending || !hasText}
              onClick={() => void output("print")}
            >
              Print / Save as PDF
            </button>
          </div>
          {error && (
            <p role="alert" className={styles.error}>
              {error}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
