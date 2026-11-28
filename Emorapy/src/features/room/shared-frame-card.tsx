"use client";

import { useState, type FormEvent } from "react";

import {
  capsuleClaimTypes,
  type CapsuleClaimType,
} from "@/shared/contracts/context-capsule";
import type {
  SharedFrameReadModel,
  SharedFrameSourceReadModel,
} from "@/shared/contracts/room";

import styles from "./room.module.css";
import {
  capsuleClaimTypeLabel,
  sharedSourceRevisionLabel,
} from "./shared-labels";

export function SharedFrameCard({
  frame,
  currentUserId,
  busyClaimId,
  onCorrect,
  onWithdraw,
}: Readonly<{
  frame: SharedFrameReadModel;
  currentUserId: string;
  busyClaimId: string | null;
  onCorrect: (
    source: SharedFrameSourceReadModel,
    exactText: string,
    claimType: CapsuleClaimType,
  ) => void;
  onWithdraw: (source: SharedFrameSourceReadModel) => void;
}>) {
  const [editingSourceId, setEditingSourceId] = useState<string | null>(null);
  const [correctionText, setCorrectionText] = useState("");
  const [correctionClaimType, setCorrectionClaimType] =
    useState<CapsuleClaimType>("perspective");
  const [withdrawingSourceId, setWithdrawingSourceId] = useState<string | null>(
    null,
  );
  const groups = [
    ["Shared facts", frame.frame.facts],
    ["Attributed perspectives", frame.frame.perspectives],
    ["Disputes", frame.frame.disputes],
  ] as const;

  function beginCorrection(source: SharedFrameSourceReadModel) {
    setWithdrawingSourceId(null);
    setEditingSourceId(source.sourceId);
    setCorrectionText(source.text);
    setCorrectionClaimType(source.claimType);
  }

  function submitCorrection(
    event: FormEvent<HTMLFormElement>,
    source: SharedFrameSourceReadModel,
  ) {
    event.preventDefault();
    onCorrect(source, correctionText, correctionClaimType);
  }

  return (
    <section
      className={styles.sharedFrame}
      aria-labelledby="shared-frame-title"
    >
      <div className={styles.sharedFrameHeader}>
        <div>
          <p className={styles.eyebrow}>Optional shared summary</p>
          <h2 id="shared-frame-title">What is currently represented</h2>
        </div>
        <span>Frame v{frame.version}</span>
      </div>
      <p>{frame.frame.summary}</p>

      <div className={styles.frameGroups}>
        {groups.map(([label, items]) => (
          <section key={label}>
            <h3>{label}</h3>
            {items.length ? (
              <ul>
                {items.map((item, index) => (
                  <li key={`${label}-${index}`}>
                    <strong>{item.attribution}</strong>
                    <span>{item.text}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p>None in this summary.</p>
            )}
          </section>
        ))}
        <section>
          <h3>Unknowns</h3>
          {frame.frame.unknowns.length ? (
            <ul>
              {frame.frame.unknowns.map((unknown, index) => (
                <li key={`unknown-${index}`}>
                  <strong>{unknown.attribution}</strong>
                  <span>{unknown.text}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p>No unknown was added.</p>
          )}
        </section>
      </div>

      {frame.frame.representationQuestions.length ? (
        <section className={styles.frameSynthesis}>
          <h3>Questions to check together</h3>
          <ul>
            {frame.frame.representationQuestions.map((question) => (
              <li key={question.questionId}>{question.text}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {frame.frame.synthesis ? (
        <section className={styles.frameSynthesis}>
          <h3>Provisional synthesis</h3>
          <p>{frame.frame.synthesis.text}</p>
          <ul>
            {frame.frame.synthesis.limitations.map((limitation) => (
              <li key={limitation}>{limitation}</li>
            ))}
          </ul>
        </section>
      ) : null}

      <details>
        <summary>See where each point came from</summary>
        <div className={styles.frameSources}>
          {frame.sources.map((source) => (
            <article key={source.sourceId}>
              <strong>{source.sourceDisplayName}</strong>
              <span>{capsuleClaimTypeLabel(source.claimType)}</span>
              <p>{source.text}</p>
              <small>
                {[
                  "Attributed perspective",
                  sharedSourceRevisionLabel(source.sourceVersion),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </small>
              {source.sourceUserId === currentUserId ? (
                <div className={styles.sourceActions}>
                  <button
                    type="button"
                    disabled={busyClaimId !== null}
                    onClick={() => beginCorrection(source)}
                  >
                    Correct my source
                  </button>
                  <button
                    type="button"
                    disabled={busyClaimId !== null}
                    onClick={() => {
                      setEditingSourceId(null);
                      setWithdrawingSourceId(source.sourceId);
                    }}
                  >
                    Withdraw future use
                  </button>
                </div>
              ) : null}
              {editingSourceId === source.sourceId ? (
                <form
                  className={styles.sourceCorrectionForm}
                  onSubmit={(event) => submitCorrection(event, source)}
                >
                  <label>
                    Exact corrected wording
                    <textarea
                      rows={4}
                      minLength={1}
                      maxLength={1_500}
                      required
                      value={correctionText}
                      onChange={(event) =>
                        setCorrectionText(event.target.value)
                      }
                    />
                  </label>
                  <label>
                    Source label
                    <select
                      value={correctionClaimType}
                      onChange={(event) =>
                        setCorrectionClaimType(
                          event.target.value as CapsuleClaimType,
                        )
                      }
                    >
                      {capsuleClaimTypes.map((claimType) => (
                        <option key={claimType} value={claimType}>
                          {capsuleClaimTypeLabel(claimType)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p>
                    Saving explicitly approves this exact replacement for the
                    same current-case repair effect. Dependent AI output will be
                    removed before a new frame can be requested.
                  </p>
                  <div className={styles.sourceActions}>
                    <button
                      type="submit"
                      disabled={
                        busyClaimId !== null || correctionText.trim().length < 1
                      }
                    >
                      {busyClaimId === source.claimId
                        ? "Saving correction..."
                        : "Save exact correction"}
                    </button>
                    <button
                      type="button"
                      disabled={busyClaimId !== null}
                      onClick={() => setEditingSourceId(null)}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : null}
              {withdrawingSourceId === source.sourceId ? (
                <div className={styles.sourceWithdrawalConfirm}>
                  <p>
                    Future model use and current dependent AI output will stop.
                    This cannot make another person forget content already seen.
                  </p>
                  <div className={styles.sourceActions}>
                    <button
                      type="button"
                      disabled={busyClaimId !== null}
                      onClick={() => onWithdraw(source)}
                    >
                      {busyClaimId === source.claimId
                        ? "Withdrawing..."
                        : "Confirm withdrawal"}
                    </button>
                    <button
                      type="button"
                      disabled={busyClaimId !== null}
                      onClick={() => setWithdrawingSourceId(null)}
                    >
                      Keep source current
                    </button>
                  </div>
                </div>
              ) : null}
            </article>
          ))}
          <small>
            Manifest {frame.manifestHash.slice(0, 12)}… · exact case-limited
            source approval · no source is promoted to shared fact.
          </small>
        </div>
      </details>
    </section>
  );
}
