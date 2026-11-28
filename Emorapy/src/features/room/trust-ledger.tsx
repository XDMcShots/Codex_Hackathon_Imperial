"use client";

import { useState, type FormEvent, type Ref } from "react";

import type {
  RoomCharterMode,
  RoomCharterReadModel,
  RoomCharterTriggerId,
  RoomAiOperationAvailabilityReadModel,
  RoomTrustLedgerReadModel,
} from "@/shared/contracts/room";

import { roomModeLabel } from "@/features/ai-naming/ai-names";

import styles from "./room.module.css";

export function TrustLedger({
  ledger,
  charter,
  directConversationAvailability,
  pendingCharter,
  canDecide,
  canPropose,
  canGenerateFrame,
  regeneratingFrame,
  busy,
  frameBusy,
  notice,
  frameNotice,
  onDecision,
  onPropose,
  onGenerateFrame,
  headingId,
  headingRef,
}: Readonly<{
  ledger: RoomTrustLedgerReadModel;
  charter: RoomCharterReadModel;
  directConversationAvailability: RoomAiOperationAvailabilityReadModel;
  pendingCharter: RoomCharterReadModel | null;
  canDecide: boolean;
  canPropose: boolean;
  canGenerateFrame: boolean;
  regeneratingFrame: boolean;
  busy: boolean;
  frameBusy: boolean;
  notice: string | null;
  frameNotice: string | null;
  onDecision: (decision: "approve" | "reject") => void;
  onPropose: (
    mode: RoomCharterMode,
    triggerIds: readonly RoomCharterTriggerId[],
  ) => void;
  onGenerateFrame: () => void;
  headingId: string;
  headingRef?: Ref<HTMLHeadingElement>;
}>) {
  const [proposedMode, setProposedMode] = useState<RoomCharterMode>(
    charter.mode,
  );
  const [proposedTriggers, setProposedTriggers] = useState<
    readonly RoomCharterTriggerId[]
  >(
    charter.triggers.some(
      ({ id }) => id === "clarify_fact_perspective_boundary",
    )
      ? ["clarify_fact_perspective_boundary"]
      : [],
  );

  const modeRank = { listen: 0, mention: 1, guide: 2 } as const;
  const currentTriggerIds = charter.triggers.map(({ id }) => id);
  const sameTriggers =
    [...proposedTriggers].sort().join("|") ===
    [...currentTriggerIds].sort().join("|");
  const equivalent = proposedMode === charter.mode && sameTriggers;
  const strictGuideSubset =
    proposedMode === "guide" &&
    charter.mode === "guide" &&
    proposedTriggers.length < currentTriggerIds.length &&
    proposedTriggers.every((trigger) => currentTriggerIds.includes(trigger));
  const immediateReduction =
    modeRank[proposedMode] < modeRank[charter.mode] || strictGuideSubset;
  const invalidGuide =
    proposedMode === "guide" && proposedTriggers.length === 0;

  function submitProposal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!equivalent && !invalidGuide) {
      onPropose(proposedMode, proposedMode === "guide" ? proposedTriggers : []);
    }
  }

  return (
    <section className={styles.ledger} aria-labelledby={headingId}>
      <p className={styles.eyebrow}>Trust Ledger</p>
      <h2
        id={headingId}
        ref={headingRef}
        tabIndex={headingRef ? -1 : undefined}
      >
        What Emorapy can do here
      </h2>
      <p className={styles.ledgerIntro}>
        What Emorapy can do and see in this Room.
      </p>

      <div className={styles.disclosures}>
        <details open>
          <summary>Room setting</summary>
          <div className={styles.disclosureBody}>
            <div className={styles.modeLine}>
              <span>Current setting</span>
              <strong>{roomModeLabel(charter.mode)}</strong>
            </div>
            <p>{ledger.aiAuthority.boundary}</p>
            <p>
              {ledger.aiAuthority.sourceLabel}.{" "}
              {charter.outputAvailability === "unavailable_until_shared_ai"
                ? "Emorapy cannot reply in this setting."
                : charter.outputAvailability === "shared_frame_only"
                  ? "Either of you can ask for a shared summary."
                  : charter.outputAvailability ===
                      "shared_frame_and_direct_mention"
                    ? "Either of you can write @Emorapy to ask for a reply."
                    : "Either of you can write @Emorapy, or ask Emorapy to clarify one selected message. Ordinary messages are never checked."}
            </p>
            <p>
              {directConversationAvailability.state === "available"
                ? "Emorapy can be asked now. A reply is not guaranteed."
                : directConversationAvailability.state === "not_authorized"
                  ? "This setting does not allow @Emorapy requests."
                  : "This setting allows requests, but Emorapy is not available right now. You can keep talking."}
            </p>
            {charter.triggers.length > 0 ? (
              <ul>
                {charter.triggers.map((trigger) => (
                  <li key={trigger.id}>{trigger.description}</li>
                ))}
              </ul>
            ) : null}

            {pendingCharter ? (
              <section
                className={styles.charterPending}
                aria-label="Proposed setting change"
              >
                <strong>
                  Proposed change: {roomModeLabel(pendingCharter.mode)}
                </strong>
                <p>
                  Proposed by {pendingCharter.proposerDisplayName}, which counts
                  as their approval.
                </p>
                {pendingCharter.triggers.length > 0 ? (
                  <ul>
                    {pendingCharter.triggers.map((trigger) => (
                      <li key={trigger.id}>{trigger.description}</li>
                    ))}
                  </ul>
                ) : null}
                <ul>
                  {pendingCharter.decisions.map((decision) => (
                    <li key={decision.participantUserId}>
                      {decision.participantDisplayName}:{" "}
                      {decision.decision === "approve"
                        ? "approved"
                        : "declined"}
                    </li>
                  ))}
                </ul>
                {canDecide ? (
                  <div className={styles.charterActions}>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onDecision("approve")}
                    >
                      Approve this change
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onDecision("reject")}
                    >
                      Decline (no reason needed)
                    </button>
                  </div>
                ) : null}
              </section>
            ) : null}

            {canPropose ? (
              <form className={styles.charterForm} onSubmit={submitProposal}>
                <fieldset disabled={busy}>
                  <legend>Change how Emorapy works here</legend>
                  <label>
                    Setting
                    <select
                      value={proposedMode}
                      onChange={(event) => {
                        const mode = event.target.value as RoomCharterMode;
                        setProposedMode(mode);
                        if (mode !== "guide") setProposedTriggers([]);
                      }}
                    >
                      <option value="listen">{roomModeLabel("listen")}</option>
                      <option value="mention">
                        {roomModeLabel("mention")}
                      </option>
                      <option value="guide">{roomModeLabel("guide")}</option>
                    </select>
                  </label>
                  {proposedMode === "guide" ? (
                    <div className={styles.triggerChoices}>
                      <span>What Emorapy may help with</span>
                      <label>
                        <input
                          type="checkbox"
                          checked={proposedTriggers.includes(
                            "clarify_fact_perspective_boundary",
                          )}
                          onChange={(event) =>
                            setProposedTriggers(
                              event.target.checked
                                ? ["clarify_fact_perspective_boundary"]
                                : [],
                            )
                          }
                        />
                        Let either of you ask Emorapy to clarify one selected
                        message
                      </label>
                    </div>
                  ) : null}
                </fieldset>
                <p className={styles.effectPreview} role="status">
                  {equivalent
                    ? "Choose a different setting."
                    : invalidGuide
                      ? "Choose at least one thing Emorapy may help with."
                      : immediateReduction
                        ? "This gives Emorapy less to do and takes effect right away."
                        : "This gives Emorapy more to do. Your proposal counts as your approval; it starts only when the other person approves too."}
                </p>
                <button
                  type="submit"
                  disabled={busy || equivalent || invalidGuide}
                >
                  {busy ? "Saving…" : "Propose this change"}
                </button>
              </form>
            ) : null}
            {notice ? <p role="status">{notice}</p> : null}
          </div>
        </details>

        <details>
          <summary>What Emorapy can see</summary>
          <div className={styles.disclosureBody}>
            <strong>
              {ledger.context.status === "assembled_for_shared_frame"
                ? "A shared summary is ready."
                : ledger.context.status === "unavailable"
                  ? "The shared summary cannot be checked right now."
                  : "No shared summary has been prepared."}
            </strong>
            <p>Emorapy may use:</p>
            <ul className={styles.sourceList}>
              {ledger.context.eligibleSharedSources.map((source) => (
                <li key={source.key}>
                  <strong>{source.label}</strong>
                  <span>{source.ownership}</span>
                  <span>{source.scope}</span>
                  <span>{source.currentUse}</span>
                </li>
              ))}
            </ul>
          </div>
        </details>

        <details>
          <summary>What stays private</summary>
          <div className={styles.disclosureBody}>
            <ul>
              {ledger.privateBoundary.categories.map((category) => (
                <li key={category}>{category}</li>
              ))}
            </ul>
            <p>{ledger.privateBoundary.explanation}</p>
          </div>
        </details>

        <details>
          <summary>What a shared summary uses</summary>
          <div className={styles.disclosureBody}>
            <strong>
              {ledger.decisionCore.status === "assembled"
                ? "Prepared"
                : ledger.decisionCore.status === "unavailable"
                  ? "Cannot be checked right now"
                  : "Not prepared"}
            </strong>
            <p>{ledger.decisionCore.explanation}</p>
            {ledger.decisionCore.manifestHash ? (
              <p>Based on {ledger.decisionCore.sourceCount} shared sources</p>
            ) : null}
            {canGenerateFrame ? (
              <button
                type="button"
                disabled={frameBusy}
                onClick={onGenerateFrame}
              >
                {frameBusy
                  ? regeneratingFrame
                    ? "Preparing a fresh shared summary…"
                    : "Preparing a shared summary…"
                  : regeneratingFrame
                    ? "Prepare a fresh shared summary"
                    : "Prepare a shared summary"}
              </button>
            ) : null}
            {frameNotice ? <p role="status">{frameNotice}</p> : null}
          </div>
        </details>

        <details>
          <summary>What you&apos;ve shared</summary>
          <div className={styles.disclosureBody}>
            <dl className={styles.scopeList}>
              <div>
                <dt>Applies to</dt>
                <dd>This Room only</dd>
              </div>
              <div>
                <dt>Private words in use</dt>
                <dd>
                  {ledger.consent.privateSourceStatus ===
                  "exact_source_approved_capsules_in_use"
                    ? "Words their authors approved"
                    : ledger.consent.privateSourceStatus === "unavailable"
                      ? "Cannot be checked right now"
                      : "None"}
                </dd>
              </div>
            </dl>
            <p>{ledger.consent.explanation}</p>
          </div>
        </details>
      </div>
    </section>
  );
}
