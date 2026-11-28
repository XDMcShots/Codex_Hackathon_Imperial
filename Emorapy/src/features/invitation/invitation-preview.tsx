"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import type {
  InvitationOwnerPreview,
  InvitationOwnerReadModel,
} from "@/shared/contracts/invitation";

import { invitationOwnerStatus } from "./invitation-owner-status";
import styles from "./invitation.module.css";
import {
  createOwnerInvitationRecovery,
  parseInitialInvitationAcknowledgment,
  parseInitialInvitationStatus,
} from "./owner-invitation-recovery";

type ErrorEnvelope = Readonly<{
  error?: Readonly<{ code?: string; message?: string }>;
}>;
type InitialSend = Readonly<{
  actor: string;
  caseId: string;
  key: string;
  body: string;
  expiresAt: string;
}>;

export function InvitationPreview({
  initial,
  actorUserId,
  onSessionDenied,
  isStopped,
}: Readonly<{
  initial: InvitationOwnerPreview | InvitationOwnerReadModel;
  actorUserId: string;
  onSessionDenied: () => void;
  isStopped: () => boolean;
}>) {
  const router = useRouter();
  const operation = useRef<InitialSend | null>(null);
  const inFlight = useRef(false);
  const wasUnknown = useRef(false);
  const [sending, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unknown, setUnknown] = useState<{
    canRetry: boolean;
    notice: string | null;
  } | null>(null);
  const [currentInvitation, setCurrentInvitation] =
    useState<InvitationOwnerReadModel | null>(null);
  const unknownHeading = useRef<HTMLHeadingElement>(null);
  const [recovery] = useState(() =>
    createOwnerInvitationRecovery(initial, {
      actorUserId,
      onSessionDenied,
      isStopped,
    }),
  );
  const state = useSyncExternalStore(
    recovery.subscribe,
    recovery.getSnapshot,
    recovery.getSnapshot,
  );
  const feedback = useRef<HTMLDivElement>(null);
  useEffect(() => recovery.connect(), [recovery]);
  useEffect(() => {
    if (!unknown) recovery.receiveInitial(initial);
  }, [initial, recovery, unknown]);
  useEffect(() => {
    if (unknown) unknownHeading.current?.focus();
  }, [unknown]);
  useEffect(() => {
    if (state.notice && state.phase !== "checking") feedback.current?.focus();
  }, [state.notice, state.phase]);
  const pendingAction = state.confirmation;
  const sentInvitation = state.invitation;
  const submitting = sending || state.phase === "working";
  const view = sentInvitation ?? initial;
  const ownerStatus = sentInvitation
    ? invitationOwnerStatus(sentInvitation)
    : null;

  async function send(retry = false) {
    if (
      isStopped() ||
      inFlight.current ||
      (!retry && ("id" in initial || sentInvitation || unknown))
    )
      return;
    if (!actorUserId) {
      onSessionDenied();
      return;
    }
    if (!retry && !("id" in initial)) {
      operation.current = Object.freeze({
        actor: actorUserId,
        caseId: initial.caseId,
        key: `case_invitation_${crypto.randomUUID()}`,
        body: JSON.stringify({
          expectedCaseVersion: initial.caseVersion,
          expiresAt: initial.expiresAt,
        }),
        expiresAt: initial.expiresAt,
      });
    }
    const current = operation.current;
    if (!current || (retry && !unknown?.canRetry)) return;
    if (retry && Date.parse(current.expiresAt) <= Date.now()) {
      setUnknown({
        canRetry: false,
        notice:
          "The original invitation request has expired. Check the current status before taking another action.",
      });
      return;
    }
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const response = await fetch(`/api/cases/${current.caseId}/invitations`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": current.key,
          "X-Emorapy-Expected-Principal": current.actor,
        },
        body: current.body,
        signal: AbortSignal.timeout(10_000),
      });
      if (isStopped()) return;
      if (response.status === 401) {
        onSessionDenied();
        return;
      }
      if (!response.ok) {
        const payload = (await response
          .json()
          .catch(() => ({}))) as ErrorEnvelope;
        if (isStopped()) return;
        if (
          !wasUnknown.current &&
          response.status === 403 &&
          payload.error?.code === "forbidden"
        ) {
          operation.current = null;
          setError(
            payload.error.message ?? "The invitation could not be sent.",
          );
          return;
        }
        wasUnknown.current = true;
        setUnknown({
          canRetry:
            response.status >= 500 ||
            response.status === 408 ||
            response.status === 429,
          notice: null,
        });
        return;
      }
      const payload: unknown = await response.json().catch(() => null);
      if (isStopped()) return;
      const invitation =
        response.status === 200
          ? parseInitialInvitationAcknowledgment(payload, current.caseId)
          : null;
      if (!invitation) {
        wasUnknown.current = true;
        setUnknown({ canRetry: false, notice: null });
        return;
      }
      recovery.adoptSent(invitation);
      setUnknown(null);
      router.refresh();
    } catch {
      if (isStopped()) return;
      wasUnknown.current = true;
      setUnknown({ canRetry: true, notice: null });
    } finally {
      inFlight.current = false;
      if (!isStopped()) setSubmitting(false);
    }
  }

  async function checkInitialStatus() {
    const current = operation.current;
    if (!current || inFlight.current || isStopped()) return;
    inFlight.current = true;
    setSubmitting(true);
    setCurrentInvitation(null);
    try {
      const response = await fetch(`/api/cases/${current.caseId}/invitation`, {
        headers: { "X-Emorapy-Expected-Principal": current.actor },
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
      });
      if (isStopped()) return;
      if (response.status === 401) {
        onSessionDenied();
        return;
      }
      const payload: unknown = await response.json().catch(() => null);
      if (isStopped()) return;
      const invitation =
        response.status === 200
          ? parseInitialInvitationStatus(payload, current.caseId)
          : null;
      setCurrentInvitation(invitation);
      setUnknown((previous) =>
        previous
          ? {
              ...previous,
              notice: invitation
                ? "Showing the current invitation; the earlier request remains unconfirmed."
                : "The current invitation could not be verified. An earlier request may still finish.",
            }
          : null,
      );
    } catch {
      if (!isStopped())
        setUnknown((previous) =>
          previous
            ? {
                ...previous,
                notice:
                  "The current invitation could not be verified. An earlier request may still finish.",
              }
            : null,
        );
    } finally {
      inFlight.current = false;
      if (!isStopped()) setSubmitting(false);
    }
  }

  if (unknown)
    return (
      <section
        className={styles.card}
        aria-labelledby="invitation-unknown-title"
      >
        <h1 id="invitation-unknown-title" ref={unknownHeading} tabIndex={-1}>
          Invitation status could not be confirmed
        </h1>
        <p>
          Your invitation may have been sent. Retry may send it for the first
          time if the original request did not. An earlier request may still
          finish.
        </p>
        <p>
          Leaving this page loses the original retry. Check your invitation
          before sending again.
        </p>
        {currentInvitation ? (
          <p>{invitationOwnerStatus(currentInvitation).heading}</p>
        ) : null}
        {unknown.notice ? <p role="status">{unknown.notice}</p> : null}
        <div className={styles.actions}>
          <button
            className={styles.primaryButton}
            type="button"
            disabled={sending}
            onClick={() => void checkInitialStatus()}
          >
            Check invitation status
          </button>
          {unknown.canRetry ? (
            <button
              className={styles.secondaryButton}
              type="button"
              disabled={sending}
              onClick={() => void send(true)}
            >
              Retry same invitation
            </button>
          ) : null}
          <Link className={styles.secondaryLink} href="/home">
            Return home
          </Link>
        </div>
      </section>
    );

  const awaitingAuthority =
    state.unknownAction !== null ||
    state.source !== initial ||
    !["ready", "working"].includes(state.phase);
  if (awaitingAuthority)
    return (
      <section
        className={styles.card}
        aria-labelledby="invitation-title"
        aria-busy={state.phase === "checking"}
      >
        <h1 id="invitation-title">
          {state.unknownAction
            ? "Invitation action could not be confirmed"
            : "Invitation status"}
        </h1>
        {state.unknownAction ? (
          <>
            <p>
              The earlier action may still finish. Retrying may{" "}
              {state.unknownAction === "remind"
                ? "send a reminder"
                : state.unknownAction === "renew"
                  ? "send a renewed invitation"
                  : "withdraw the invitation"}{" "}
              for the first time.
            </p>
            <p>
              Leaving this page loses the original retry; check the invitation
              before taking another action.
            </p>
            {state.invitation ? (
              <p>{invitationOwnerStatus(state.invitation).heading}</p>
            ) : null}
          </>
        ) : null}
        <div
          className={styles.notice}
          ref={feedback}
          tabIndex={-1}
          role="status"
        >
          {state.source !== initial
            ? "Checking the current invitation…"
            : state.notice}
        </div>
        <div className={styles.actions}>
          {state.phase !== "denied" ? (
            <button
              className={styles.primaryButton}
              type="button"
              disabled={
                state.phase === "checking" ||
                state.phase === "working" ||
                state.source !== initial
              }
              onClick={() => void recovery.check()}
            >
              {state.unknownAction ? "Check invitation status" : "Check status"}
            </button>
          ) : null}
          {state.unknownAction && state.retryAvailable ? (
            <button
              className={styles.secondaryButton}
              type="button"
              disabled={state.phase !== "unknown"}
              onClick={() => void recovery.retry()}
            >
              Retry same action
            </button>
          ) : null}
          <Link className={styles.secondaryLink} href="/home">
            Return home
          </Link>
        </div>
      </section>
    );

  return (
    <section className={styles.card} aria-labelledby="invitation-title">
      <p className={styles.eyebrow}>Neutral invitation</p>
      <h1 id="invitation-title">
        {ownerStatus
          ? ownerStatus.heading
          : `Here's what ${view.recipient.displayName} will see.`}
      </h1>
      <p className={styles.lead}>
        {sentInvitation
          ? sentInvitation.relationshipStatus === "paused"
            ? `Shared activity is paused. ${sentInvitation.recipient.displayName} can review this neutral invitation as history, but it cannot progress unless the relationship is resumed.`
            : sentInvitation.status === "sent"
              ? `${sentInvitation.recipient.displayName} can review this neutral process invitation in their own session.`
              : sentInvitation.status === "joined"
                ? "Human conversation is open in the Room."
                : "This invitation can no longer be answered."
          : `${view.recipient.displayName} will see only the topic and details below. Sending shares nothing private and decides nothing for them.`}
      </p>
      <dl className={styles.facts}>
        <div>
          <dt>Topic</dt>
          <dd>{view.neutralTopic}</dd>
        </div>
        <div>
          <dt>Recipient</dt>
          <dd>{view.recipient.displayName}</dd>
        </div>
        {ownerStatus && !ownerStatus.showExpiry ? null : (
          <div>
            <dt>Expires</dt>
            <dd>
              {new Date(view.expiresAt).toLocaleString("en-GB", {
                dateStyle: "long",
                timeStyle: "short",
                timeZone: "UTC",
              })}{" "}
              UTC
            </dd>
          </div>
        )}
        {ownerStatus ? (
          <div>
            <dt>Status</dt>
            <dd>{ownerStatus.status}</dd>
          </div>
        ) : (
          <div>
            <dt>Delivery</dt>
            <dd>Not sent</dd>
          </div>
        )}
        {ownerStatus?.delivery ? (
          <div>
            <dt>Delivery</dt>
            <dd>{ownerStatus.delivery}</dd>
          </div>
        ) : null}
        {ownerStatus?.relationship ? (
          <div>
            <dt>Shared activity</dt>
            <dd>{ownerStatus.relationship}</dd>
          </div>
        ) : null}
        {ownerStatus?.reminder ? (
          <div>
            <dt>Reminder</dt>
            <dd>{ownerStatus.reminder}</dd>
          </div>
        ) : null}
      </dl>
      <section className={styles.boundaries} aria-labelledby="boundary-title">
        <h2 id="boundary-title">What this does not share</h2>
        <ul>
          <li>
            Your private title, your notes on what happened, what you hope for,
            or anything your companion wrote.
          </li>
          <li>Any Context Capsule, safety check, diagnosis, or blame label.</li>
          <li>
            Any decision for {view.recipient.displayName}: joining, sharing,
            Room access, or agreements.
          </li>
        </ul>
      </section>
      {view.initialRoomMode ? (
        <section className={styles.boundaries} aria-labelledby="next-title">
          <h2 id="next-title">What happens next</h2>
          <p>
            {view.recipient.displayName} chooses whether Emorapy can be asked in
            this Room. Ordinary messages are never sent to Emorapy.
          </p>
        </section>
      ) : null}
      <div className={styles.actions}>
        {sentInvitation ? null : (
          <button
            className={styles.primaryButton}
            type="button"
            onClick={() => void send(false)}
            disabled={submitting}
          >
            {submitting ? "Sending…" : "Send invitation"}
          </button>
        )}
        {sentInvitation
          ? sentInvitation.availableActions.map((action) => (
              <button
                className={
                  action === "withdraw"
                    ? styles.secondaryButton
                    : styles.primaryButton
                }
                type="button"
                key={action}
                disabled={submitting}
                onClick={() => recovery.select(action)}
              >
                {action === "remind"
                  ? "Send one neutral reminder"
                  : action === "withdraw"
                    ? "Withdraw invitation"
                    : "Renew invitation"}
              </button>
            ))
          : null}
        {ownerStatus?.openRoom ? (
          <Link
            className={styles.primaryButton}
            href={`/cases/${view.caseId}/room`}
          >
            Open Room
          </Link>
        ) : null}
        <Link
          className={styles.secondaryLink}
          href={
            sentInvitation
              ? "/home"
              : view.initialRoomMode
                ? "/home"
                : `/cases/${view.caseId}/prepare`
          }
        >
          {sentInvitation || view.initialRoomMode
            ? "Return home"
            : "Return to private preparation"}
        </Link>
      </div>
      {pendingAction ? (
        <section
          className={styles.confirmation}
          aria-labelledby="owner-action-confirmation"
        >
          <h2 id="owner-action-confirmation">
            Confirm{" "}
            {pendingAction === "remind" ? "neutral reminder" : pendingAction}
          </h2>
          <p>
            {pendingAction === "remind"
              ? "This sends the only reminder allowed for this invitation."
              : pendingAction === "withdraw"
                ? "The current invitation action will close. No private partner state will be shown."
                : `This sends a new invitation. ${view.recipient.displayName} decides again; the earlier reminder or decision does not carry over.`}
          </p>
          <div className={styles.actions}>
            <button
              className={styles.primaryButton}
              type="button"
              disabled={submitting}
              onClick={() => void recovery.confirm()}
            >
              {submitting ? "Working…" : "Confirm action"}
            </button>
            <button
              className={styles.secondaryButton}
              type="button"
              disabled={submitting}
              onClick={() => recovery.cancel()}
            >
              Cancel
            </button>
          </div>
        </section>
      ) : null}
      <div
        className={styles.notice}
        aria-live="polite"
        ref={feedback}
        tabIndex={-1}
      >
        {error ?? state.notice}
      </div>
    </section>
  );
}
