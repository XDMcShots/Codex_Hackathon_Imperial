"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { isNeutralTopic } from "@/shared/contracts/neutral-topic";

import { isNewRoomCreateAcknowledgment } from "./new-room-create-acknowledgment";
import { NeutralTopicPicker } from "./neutral-topic-picker";
import styles from "./private-case.module.css";

type ErrorEnvelope = Readonly<{
  error?: Readonly<{ code?: string; message?: string }>;
}>;
type CreateOperation = Readonly<{
  actorUserId: string;
  topic: string;
  key: string;
}>;

type PrivateCaseFormProps = Readonly<{
  actorUserId: string;
  canStart: boolean;
  blockedReason?: "not_linked" | "paused" | "unlinked";
  onSessionDenied: () => void;
  isStopped: () => boolean;
}>;

export function PrivateCaseForm({
  actorUserId,
  canStart,
  blockedReason = "not_linked",
  onSessionDenied,
  isStopped,
}: PrivateCaseFormProps) {
  const router = useRouter();
  const operation = useRef<CreateOperation | null>(null);
  const inFlight = useRef(false);
  const wasUnknown = useRef(false);
  const unknownHeading = useRef<HTMLHeadingElement>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [topic, setTopic] = useState("");
  const [unknown, setUnknown] = useState<{ canRetry: boolean } | null>(null);

  useEffect(() => {
    if (unknown) unknownHeading.current?.focus();
  }, [unknown]);

  if (!canStart) {
    const relationshipPaused = blockedReason === "paused";

    return (
      <section className={styles.gateCard} aria-labelledby="case-gate-title">
        <p className={styles.eyebrow}>
          {relationshipPaused ? "Shared activity paused" : "Before you start"}
        </p>
        <h1 id="case-gate-title">
          {relationshipPaused
            ? "Shared activity is paused."
            : "Connect with your partner first."}
        </h1>
        <p>
          {relationshipPaused
            ? "New shared Rooms are unavailable while this relationship is paused. Your private space remains available; review the relationship if you want to propose resuming together."
            : "A Room is for the two of you, so you both confirm the connection first. Private conversations don't need it."}
        </p>
        <div className={styles.actions}>
          <Link className={styles.primaryLink} href="/relationship">
            {relationshipPaused
              ? "Review relationship"
              : "Connect with your partner"}
          </Link>
          <Link className={styles.secondaryLink} href="/private">
            Continue privately
          </Link>
        </div>
      </section>
    );
  }

  async function dispatch(current: CreateOperation) {
    if (isStopped() || inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    let navigating = false;

    try {
      const response = await fetch("/api/cases", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": current.key,
          "X-Emorapy-Expected-Principal": current.actorUserId,
        },
        body: JSON.stringify({
          entryMode: "progressive_room",
          neutralTopic: current.topic,
        }),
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
            `${payload.error.message ?? "The Room couldn't be created."} Your choice is still here.`,
          );
          return;
        }
        wasUnknown.current = true;
        setUnknown({
          canRetry:
            response.status >= 500 ||
            response.status === 408 ||
            response.status === 429,
        });
        return;
      }

      if (response.status !== 200) {
        wasUnknown.current = true;
        setUnknown({ canRetry: false });
        return;
      }

      const result: unknown = await response.json().catch(() => null);
      if (isStopped()) return;
      if (!isNewRoomCreateAcknowledgment(result, current.topic)) {
        wasUnknown.current = true;
        setUnknown({ canRetry: false });
        return;
      }
      router.push(`/cases/${result.data.id}/invite`);
      router.refresh();
      navigating = true;
    } catch {
      if (isStopped()) return;
      wasUnknown.current = true;
      setUnknown({ canRetry: true });
    } finally {
      if (!navigating) {
        inFlight.current = false;
        if (!isStopped()) setSubmitting(false);
      }
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isStopped() || inFlight.current || unknown || !isNeutralTopic(topic))
      return;
    if (!actorUserId) {
      onSessionDenied();
      return;
    }
    const current = {
      actorUserId,
      topic,
      key: `private_case_${crypto.randomUUID()}`,
    };
    operation.current = current;
    void dispatch(current);
  }

  return (
    <section className={styles.formCard} aria-labelledby="case-start-title">
      <div className={styles.intro}>
        <p className={styles.eyebrow}>New Room</p>
        <h1 id="case-start-title">What would you like to talk about?</h1>
        <p>
          Your partner won&apos;t see anything until you review and send the
          invitation.
        </p>
      </div>
      <form onSubmit={submit}>
        <NeutralTopicPicker
          id="neutral-topic"
          name="neutralTopic"
          editable
          disabled={submitting || unknown !== null}
          value={topic}
          onChange={setTopic}
        />

        <div className={styles.formFooter}>
          <button type="submit" disabled={submitting || unknown !== null}>
            {submitting ? "Creating Room…" : "Review invitation"}
          </button>
        </div>
      </form>
      {unknown ? (
        <section role="alert">
          <h2 ref={unknownHeading} tabIndex={-1}>
            Room creation could not be confirmed
          </h2>
          <p>
            Your Room draft may have been created. Retrying the same choice may
            create it if the first request did not. This action does not send an
            invitation.
          </p>
          <p>
            Reloading will lose your unsaved choice; an earlier request may
            still finish. Check your existing Room drafts before starting again.
          </p>
          {unknown.canRetry ? (
            <button
              type="button"
              disabled={submitting}
              onClick={() => {
                if (operation.current) void dispatch(operation.current);
              }}
            >
              Retry same choice
            </button>
          ) : null}
          <button
            type="button"
            disabled={submitting}
            onClick={() => window.location.reload()}
          >
            Reload
          </button>
        </section>
      ) : submitting ? (
        <p role="status">Creating Room. Your choice cannot be changed yet.</p>
      ) : null}
      <div className={styles.noticeSlot} aria-live="polite">
        {error ? <p className={styles.error}>{error}</p> : null}
      </div>
    </section>
  );
}
