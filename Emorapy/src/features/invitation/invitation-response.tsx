"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

import type { InvitationRecipientReadModel } from "@/shared/contracts/invitation";

import styles from "./invitation.module.css";

type ErrorEnvelope = Readonly<{ error?: Readonly<{ message?: string }> }>;

// EMO-ACTIVE-042 disclosure elements. A joinable invitation shows them beside
// each choice; history that can no longer be joined shows them as one
// paragraph built from the same sentences.
const reviewApprovesNothing =
  "Looking at this page does not join the Room or approve anything.";
const mentionChoiceMeaning =
  "approves this Room's starting setting: either of you can ask Emorapy by writing @Emorapy.";
const humanOnlyChoiceMeaning = "starts without Emorapy replies.";
const neitherChoiceShares =
  "Neither choice shares anything private or approves later changes";
const progressiveHistoryDisclosure = `${reviewApprovesNothing} Choosing Join with Emorapy on request ${mentionChoiceMeaning} Choosing Join, just the two of us ${humanOnlyChoiceMeaning} ${neitherChoiceShares}, and you can decline without giving a reason.`;

function sentenceCase(text: string) {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

export function InvitationResponse({
  initial,
}: Readonly<{ initial: InvitationRecipientReadModel }>) {
  const router = useRouter();
  const keys = useRef(new Map<string, string>());
  const [pendingDecision, setPendingDecision] = useState<
    "join_mention" | "join_human_only" | "join" | "decline" | null
  >(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function keyFor(
    decision: "join_mention" | "join_human_only" | "join" | "decline",
  ) {
    const identity = `${decision}_${initial.version}`;
    const existing = keys.current.get(identity);
    if (existing) return existing;
    const created = `case_invitation_${identity}_${crypto.randomUUID()}`;
    keys.current.set(identity, created);
    return created;
  }

  async function decide(
    decision: "join_mention" | "join_human_only" | "join" | "decline",
  ) {
    setSubmitting(true);
    setError(null);
    try {
      const response = await fetch(`/api/invitations/${initial.id}/decisions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": keyFor(decision),
        },
        body: JSON.stringify({
          invitationVersion: initial.version,
          decision: decision.startsWith("join") ? "join" : "decline",
          ...(decision === "join_mention" ? { roomMode: "mention" } : {}),
          ...(decision === "join_human_only" ? { roomMode: "human_only" } : {}),
        }),
      });
      if (!response.ok) {
        const payload = (await response
          .json()
          .catch(() => ({}))) as ErrorEnvelope;
        throw new Error(
          payload.error?.message ?? "Your decision did not finish.",
        );
      }
      setPendingDecision(null);
      setSubmitting(false);
      router.refresh();
    } catch (decisionError) {
      setError(
        decisionError instanceof Error && !(decisionError instanceof TypeError)
          ? decisionError.message
          : "Your decision did not finish. Review the current invitation before trying again.",
      );
      setSubmitting(false);
    }
  }

  const terminalCopy = {
    joined: initial.initialRoomMode
      ? "You joined the Room. Human conversation is available now; private preparation remains optional."
      : "You joined this case. This decision did not share private content or open the shared room.",
    declined:
      "You declined this invitation. No reason was requested or shared.",
    expired:
      "This invitation expired. Expiry is administrative and is not treated as a decline.",
    withdrawn:
      "The initiator withdrew this invitation. No private activity or reason is shown.",
    sent: null,
  }[initial.status];
  const currentStateCopy =
    initial.relationshipStatus === "paused"
      ? "Shared activity is paused. This invitation is available only as history until both people resume the relationship."
      : terminalCopy;
  const joined = initial.status === "joined";
  const progressiveChoice =
    initial.availableActions.includes("join") && initial.initialRoomMode;

  return (
    <section className={styles.card} aria-labelledby="review-title">
      <p className={styles.eyebrow}>Invitation review</p>
      <h1 id="review-title">
        {joined
          ? initial.initialRoomMode
            ? "You joined the Room."
            : "You joined."
          : `${initial.inviter.displayName} invited you to talk in a shared Room.`}
      </h1>
      {joined ? null : (
        <p className={styles.lead}>
          {initial.relationshipStatus === "paused"
            ? "Reviewing this history does not resume shared activity or change participation. No private reason for the pause is shown."
            : initial.initialRoomMode
              ? progressiveChoice
                ? reviewApprovesNothing
                : progressiveHistoryDisclosure
              : "Reviewing this page does not join the case or approve any private sharing. Joining changes participation only; declining never requires a reason."}
        </p>
      )}
      <dl className={styles.facts}>
        <div>
          <dt>Neutral topic</dt>
          <dd>{initial.neutralTopic}</dd>
        </div>
        {initial.status === "sent" ? (
          <div>
            <dt>Expires</dt>
            <dd>
              {new Date(initial.expiresAt).toLocaleString("en-GB", {
                dateStyle: "long",
                timeStyle: "short",
                timeZone: "UTC",
              })}{" "}
              UTC
            </dd>
          </div>
        ) : null}
        {currentStateCopy ? (
          <div>
            <dt>Current state</dt>
            <dd>{currentStateCopy}</dd>
          </div>
        ) : null}
      </dl>
      {joined ? null : (
        <section className={styles.boundaries} aria-labelledby="privacy-title">
          <h2 id="privacy-title">Your boundaries</h2>
          <ul>
            <li>
              You will not see {initial.inviter.displayName}&apos;s private
              notes or conversations with their companion, and they will not see
              yours.
            </li>
            <li>
              Joining does not share anything private. Sharing is always a
              separate choice.
            </li>
            <li>
              {initial.initialRoomMode
                ? "You choose whether Emorapy can be asked in this Room."
                : "Joining does not approve an Emorapy setting, an agreement, or Room access."}
            </li>
          </ul>
        </section>
      )}
      {progressiveChoice ? (
        <div className={styles.choices}>
          <div className={styles.choice}>
            <button
              className={styles.primaryButton}
              type="button"
              disabled={submitting}
              onClick={() => setPendingDecision("join_mention")}
            >
              Join with Emorapy on request
            </button>
            <p>{sentenceCase(mentionChoiceMeaning)}</p>
          </div>
          <div className={styles.choice}>
            <button
              className={styles.primaryButton}
              type="button"
              disabled={submitting}
              onClick={() => setPendingDecision("join_human_only")}
            >
              Join, just the two of us
            </button>
            <p>{sentenceCase(humanOnlyChoiceMeaning)}</p>
          </div>
          <p className={styles.choiceNote}>{neitherChoiceShares}.</p>
        </div>
      ) : null}
      <div className={styles.actions}>
        {initial.status === "joined" ? (
          <Link
            className={styles.primaryLink}
            href={
              initial.initialRoomMode
                ? `/cases/${initial.caseId}/room`
                : `/cases/${initial.caseId}/prepare`
            }
          >
            {initial.initialRoomMode
              ? "Open Room"
              : "Begin private preparation"}
          </Link>
        ) : null}
        {progressiveChoice ? null : initial.availableActions.includes(
            "join",
          ) ? (
          <button
            className={styles.primaryButton}
            type="button"
            disabled={submitting}
            onClick={() => setPendingDecision("join")}
          >
            Join this process
          </button>
        ) : null}
        {initial.availableActions.includes("decline") ? (
          <button
            className={styles.secondaryButton}
            type="button"
            disabled={submitting}
            onClick={() => setPendingDecision("decline")}
          >
            Decline without a reason
          </button>
        ) : null}
      </div>
      {pendingDecision ? (
        <section
          className={styles.confirmation}
          aria-labelledby="decision-confirmation"
        >
          <h2 id="decision-confirmation">
            Confirm {pendingDecision.startsWith("join") ? "joining" : "decline"}
          </h2>
          <p>
            {pendingDecision === "join_mention"
              ? "You approve this Room's starting setting, Emorapy on request. You can start talking right away. Emorapy replies only when one of you writes @Emorapy and may read this Room's recent messages; ordinary messages are never sent to Emorapy. Either of you can turn Emorapy off at any time."
              : pendingDecision === "join_human_only"
                ? "You can start talking right away, and Emorapy will not reply in this Room. Either of you can later suggest letting Emorapy help; it changes only if both of you agree."
                : pendingDecision === "join"
                  ? "You will become a participant and can begin your own private preparation later. No content is shared now."
                  : "The case will show only a neutral declined state. You will not be asked for a reason."}
          </p>
          <div className={styles.actions}>
            <button
              className={styles.primaryButton}
              type="button"
              disabled={submitting}
              onClick={() => void decide(pendingDecision)}
            >
              {submitting ? "Saving…" : "Confirm decision"}
            </button>
            <button
              className={styles.secondaryButton}
              type="button"
              disabled={submitting}
              onClick={() => setPendingDecision(null)}
            >
              Cancel
            </button>
          </div>
        </section>
      ) : null}
      <div className={styles.notice} aria-live="polite">
        {error}
      </div>
    </section>
  );
}
