"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import type { CaseReadinessReadModel } from "@/shared/contracts/case-readiness";

import styles from "./private-case.module.css";

type Envelope<T> = Readonly<{ data: T }>;
type ErrorPayload = Readonly<{
  error?: Readonly<{ code?: string; message?: string }>;
}>;

const blockerLabels = {
  preparation_not_started: "Start and save your private preparation.",
  preparation_not_ready: "Mark your private preparation ready for review.",
  no_source_approved_capsule:
    "Approve at least one current Context Capsule version.",
  readiness_stale:
    "Your private source changed. Review it and mark readiness again.",
} as const;

function operationKey(action: string) {
  return `case_readiness_${action}_${crypto.randomUUID()}`;
}

export function CaseReadinessPanel({
  initialReadiness,
  refreshRevision,
}: Readonly<{
  initialReadiness: CaseReadinessReadModel;
  refreshRevision: number;
}>) {
  const router = useRouter();
  const [readiness, setReadiness] = useState(initialReadiness);
  const [busy, setBusy] = useState(false);
  const [confirmAction, setConfirmAction] = useState<
    "mark_ready" | "return_to_preparation" | null
  >(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [entering, setEntering] = useState(false);
  const actionKey = useRef(operationKey("initial"));
  const confirmButtonRef = useRef<HTMLButtonElement>(null);
  const markReadyButtonRef = useRef<HTMLButtonElement>(null);
  const returnButtonRef = useRef<HTMLButtonElement>(null);
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const shouldFocusNotice = useRef(false);

  function beginConfirmation(action: "mark_ready" | "return_to_preparation") {
    actionKey.current = operationKey(action);
    setConfirmAction(action);
    setNotice(null);
  }

  const loadCurrent = useCallback(async () => {
    const response = await fetch(
      `/api/cases/${initialReadiness.caseId}/readiness`,
      { cache: "no-store" },
    );
    if (!response.ok) throw new Error("Readiness is unavailable.");
    const result = (await response.json()) as Envelope<CaseReadinessReadModel>;
    setReadiness(result.data);
  }, [initialReadiness.caseId]);

  useEffect(() => {
    if (refreshRevision === 0) return;
    const refresh = window.setTimeout(() => {
      void loadCurrent().catch(() => {
        setNotice(
          "Readiness could not refresh. Your private work remains saved.",
        );
      });
    }, 0);
    return () => window.clearTimeout(refresh);
  }, [loadCurrent, refreshRevision]);

  useEffect(() => {
    if (confirmAction) confirmButtonRef.current?.focus();
  }, [confirmAction]);

  useEffect(() => {
    if (notice && shouldFocusNotice.current) {
      noticeRef.current?.focus();
      shouldFocusNotice.current = false;
    }
  }, [notice]);

  async function submit(action: "mark_ready" | "return_to_preparation") {
    setBusy(true);
    setNotice(null);
    shouldFocusNotice.current = true;
    try {
      const response = await fetch(`/api/cases/${readiness.caseId}/readiness`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": actionKey.current,
        },
        body: JSON.stringify(
          action === "mark_ready"
            ? {
                action,
                expectedReadinessVersion: readiness.self.readinessVersion,
                expectedPreparationVersion: readiness.self.preparationVersion,
              }
            : {
                action,
                expectedReadinessVersion: readiness.self.readinessVersion,
              },
        ),
      });
      if (!response.ok) {
        const payload = (await response
          .json()
          .catch(() => ({}))) as ErrorPayload;
        if (payload.error?.code === "stale_version") await loadCurrent();
        throw new Error(
          payload.error?.code === "stale_version"
            ? "Readiness changed. The current neutral state has been loaded."
            : (payload.error?.message ?? "Readiness was not changed."),
        );
      }
      const result =
        (await response.json()) as Envelope<CaseReadinessReadModel>;
      setReadiness(result.data);
      setConfirmAction(null);
      setNotice(
        action === "mark_ready"
          ? "Your exact current private preparation and approved capsule set are ready."
          : "You returned to private preparation. Your partner sees only a neutral not-ready state.",
      );
    } catch (error) {
      setNotice(
        error instanceof Error && error.message !== "Failed to fetch"
          ? error.message
          : "Readiness was not changed. Your confirmation remains available.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function enterRoom() {
    if (!readiness.handoff) return;
    setEntering(true);
    setNotice(null);
    try {
      const response = await fetch(`/api/cases/${readiness.caseId}/room`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": `room_activate_${crypto.randomUUID()}`,
        },
        body: JSON.stringify({
          expectedSelfReadinessVersion: readiness.self.readinessVersion,
        }),
      });
      if (!response.ok) {
        const payload = (await response
          .json()
          .catch(() => ({}))) as ErrorPayload;
        const readinessChanged =
          payload.error?.code === "stale_version" ||
          payload.error?.code === "invalid_transition";
        if (readinessChanged) await loadCurrent();
        throw new Error(
          readinessChanged
            ? "Room readiness changed. The current neutral state has been loaded."
            : (payload.error?.message ?? "The room was not opened."),
        );
      }
      router.push(`/cases/${readiness.caseId}/room`);
      router.refresh();
    } catch (error) {
      setNotice(
        error instanceof Error && error.message !== "Failed to fetch"
          ? error.message
          : "The room was not opened. Your readiness remains unchanged.",
      );
      setEntering(false);
    }
  }

  function cancelConfirmation() {
    const cancelledAction = confirmAction;
    setConfirmAction(null);
    setNotice(null);
    window.setTimeout(() => {
      if (cancelledAction === "mark_ready") markReadyButtonRef.current?.focus();
      if (cancelledAction === "return_to_preparation")
        returnButtonRef.current?.focus();
    }, 0);
  }

  return (
    <section
      className={styles.readinessPanel}
      aria-labelledby="readiness-title"
    >
      <div>
        <p className={styles.eyebrow}>Integrated entry</p>
        <h2 id="readiness-title">Ready is exact, private, and reversible.</h2>
        <p>
          Your partner sees only ready or not ready. They never see your capsule
          count, wording, review history, timestamps, or reasons.
        </p>
      </div>

      <div className={styles.readinessStates} aria-label="Readiness states">
        <div>
          <span>Your state</span>
          <strong>
            {readiness.self.state === "ready" ? "Ready" : "Not ready"}
          </strong>
        </div>
        <div>
          <span>Partner state</span>
          <strong>
            {readiness.partnerState === "ready" ? "Ready" : "Not ready"}
          </strong>
        </div>
      </div>

      {readiness.self.blockers.length > 0 ? (
        <ul className={styles.readinessBlockers}>
          {readiness.self.blockers.map((blocker) => (
            <li key={blocker}>{blockerLabels[blocker]}</li>
          ))}
        </ul>
      ) : null}

      {readiness.handoff ? (
        <div className={styles.handoffCard} role="status">
          <strong>Room handoff ready</strong>
          <p>{readiness.handoff.message}</p>
          <button
            type="button"
            disabled={entering}
            onClick={() => void enterRoom()}
          >
            {entering ? "Opening shared room..." : "Enter shared room"}
          </button>
        </div>
      ) : null}

      {confirmAction ? (
        <div
          className={styles.confirmPanel}
          role="group"
          aria-label="Confirm readiness change"
        >
          <div>
            <strong>
              {confirmAction === "mark_ready"
                ? "Mark this exact private path ready?"
                : "Return to private preparation?"}
            </strong>
            <p>
              {confirmAction === "mark_ready"
                ? "Later private edits or source-consent changes automatically invalidate this readiness. No content is shared."
                : "The room-ready handoff, if present, will be withdrawn. No reason is shown to your partner."}
            </p>
          </div>
          <div className={styles.confirmActions}>
            <button
              ref={confirmButtonRef}
              type="button"
              disabled={busy}
              onClick={() => void submit(confirmAction)}
            >
              {busy ? "Saving..." : "Confirm"}
            </button>
            <button
              className={styles.secondaryButton}
              type="button"
              disabled={busy}
              onClick={cancelConfirmation}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className={styles.readinessActions}>
          {readiness.self.availableActions.includes("mark_ready") ? (
            <button
              ref={markReadyButtonRef}
              type="button"
              onClick={() => beginConfirmation("mark_ready")}
            >
              Mark this private path ready
            </button>
          ) : null}
          {readiness.self.availableActions.includes("return_to_preparation") ? (
            <button
              ref={returnButtonRef}
              className={styles.secondaryButton}
              type="button"
              onClick={() => beginConfirmation("return_to_preparation")}
            >
              Return to private preparation
            </button>
          ) : null}
        </div>
      )}

      <div className={styles.noticeSlot} aria-live="polite">
        {notice ? (
          <p ref={noticeRef} tabIndex={-1}>
            {notice}
          </p>
        ) : null}
      </div>
    </section>
  );
}
