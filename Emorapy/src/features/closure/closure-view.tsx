"use client";

import { useState } from "react";

import type { ClosureReadModel } from "@/shared/contracts/closure";

import { closureRecordSummary } from "./closure-record-summary";
import styles from "./closure.module.css";

const reasonCopy: Record<ClosureReadModel["reason"], string> = {
  administrative_close: "A participant ended the shared case.",
  paused_then_closed: "The paused shared case was ended.",
  closed_for_safety:
    "Shared activity remains unavailable under the private safety boundary.",
  declined: "The invitation was declined.",
  invitation_expired: "The invitation expired.",
  withdrawn: "The case was withdrawn.",
  relationship_unlinked: "Relationship-scoped processing ended.",
};

export function ClosureView({
  closure,
  draft = "",
  onClearDraft,
}: Readonly<{
  closure: ClosureReadModel;
  draft?: string;
  onClearDraft?: () => void;
}>) {
  const [notice, setNotice] = useState<string | null>(null);
  const recordSummary = closureRecordSummary(closure.shared.stageManifest);
  return (
    <section className={styles.closure} aria-labelledby="closure-title">
      <header className={styles.hero}>
        <p className={styles.eyebrow}>Shared case record</p>
        <h1 id="closure-title">{closure.neutralTopic}</h1>
        <p className={styles.status}>Case closed</p>
        <p>{reasonCopy[closure.reason]}</p>
        <p className={styles.boundary}>
          This is an administrative record. It does not say the relationship was
          repaired, that anyone agreed, or how either person felt.
        </p>
      </header>

      {closure.minimumView ? (
        <section className={styles.minimum} aria-labelledby="minimum-title">
          <h2 id="minimum-title">Minimum closure view</h2>
          <p>
            Prior shared content is not reopened after unlinking. Only the
            administrative end remains available here.
          </p>
        </section>
      ) : (
        <section className={styles.record} aria-labelledby="record-title">
          <div className={styles.sectionHeading}>
            <div>
              <p className={styles.eyebrow}>Shared record</p>
              <h2 id="record-title">What this Room left behind</h2>
            </div>
          </div>
          {closure.lineageStatus === "legacy_incomplete" ? (
            <p className={styles.boundary} role="status">
              This older closure predates complete shared-memory dependency
              capture. Its visible references may be incomplete and have not
              been reconstructed.
            </p>
          ) : null}
          <ul className={styles.stageList}>
            {recordSummary.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <details className={styles.references}>
            <summary>Record details</summary>
            <dl>
              <div>
                <dt>Shared summaries</dt>
                <dd>{closure.shared.sharedFrames.length}</dd>
              </div>
              <div>
                <dt>Agreement versions</dt>
                <dd>{closure.shared.agreements.length}</dd>
              </div>
              <div>
                <dt>Repair plan</dt>
                <dd>{closure.shared.repairPlan ? "Recorded" : "None"}</dd>
              </div>
              <div>
                <dt>Current shared-memory references</dt>
                <dd>{closure.shared.sharedMemory.length}</dd>
              </div>
              <div>
                <dt>Consent references at closure</dt>
                <dd>{closure.shared.consent.length}</dd>
              </div>
              <div>
                <dt>Unresolved references</dt>
                <dd>{closure.shared.unresolved.length}</dd>
              </div>
            </dl>
          </details>
        </section>
      )}

      {draft ? (
        <section className={styles.draft} aria-labelledby="closure-draft-title">
          <h2 id="closure-draft-title">Your unsent draft stayed local</h2>
          <textarea
            value={draft}
            readOnly
            rows={4}
            aria-labelledby="closure-draft-title"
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
          {notice ? <p role="status">{notice}</p> : null}
        </section>
      ) : null}

      <section className={styles.next} aria-labelledby="next-title">
        <p className={styles.eyebrow}>Your next step</p>
        <h2 id="next-title">Shared activity stays closed.</h2>
        <p>
          You can continue privately. A later shared conversation starts as a
          new Room and does not reopen this history.
        </p>
        {/* One filled next step (UI v1 section 5I); the rest stay quiet. */}
        <div className={styles.links}>
          {closure.privateFollowUp.href ? (
            <a href={closure.privateFollowUp.href}>Open private follow-up</a>
          ) : null}
          <a href="/private">Continue privately</a>
          {closure.availableActions.includes("start_new_case") ? (
            <a href="/cases/new">Start a new Room</a>
          ) : null}
          <a href="/home">Return home</a>
        </div>
      </section>

      <section className={styles.export} aria-labelledby="export-title">
        <div>
          <h2 id="export-title">{closure.export.label}</h2>
          <p>{closure.export.explanation}</p>
        </div>
        <button type="button" disabled>
          Export unavailable
        </button>
      </section>
    </section>
  );
}
