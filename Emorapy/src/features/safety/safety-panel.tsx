"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";

import type { SafetyReadModel } from "@/shared/contracts/safety";

import styles from "./safety.module.css";

type Envelope<T> = Readonly<{ data: T }>;
type ErrorPayload = Readonly<{
  error?: Readonly<{ code?: string; message?: string }>;
}>;

type SafetyAttempt = Readonly<{
  actor: string;
  caseId: string;
  checkId: string;
  checkVersion: number;
  caseVersion: number;
  action: "dismiss" | "activate_hold";
  path: string;
  key: string;
  body: string;
}>;

const safetyReadSchema = z
  .object({
    caseId: z.uuid(),
    caseVersion: z.number().int().positive().safe(),
    neutralTopic: z.string(),
    state: z.enum(["ordinary_flow", "private_check", "safety_hold"]),
    check: z
      .object({ id: z.uuid(), version: z.number().int().positive().safe() })
      .nullable(),
    sharedCopy: z.string().nullable(),
    privacyBoundary: z.string(),
    limitations: z.array(z.string()),
    availableActions: z.array(
      z.enum([
        "open_private_check",
        "activate_hold",
        "dismiss",
        "open_private_continuation",
      ]),
    ),
  })
  .refine((value) =>
    value.state === "private_check"
      ? value.check !== null
      : value.check === null,
  );

const safetyActionResponseSchema = z.object({
  data: safetyReadSchema,
  receipt: z.object({
    operationId: z.uuid(),
    commandType: z.string(),
    targetId: z.uuid(),
    resultingVersion: z.number().int().positive().safe(),
    idempotencyStatus: z.enum(["created", "replayed"]),
    committedAt: z.iso.datetime(),
  }),
});

async function boundedSafetyResponse<T>(exchange: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      exchange,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Safety request timed out.")),
          10_000,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function SafetyPanel({
  initialSafety,
  onSafetyChange,
  onSessionDenied,
  actorUserId,
}: Readonly<{
  initialSafety: SafetyReadModel;
  onSafetyChange: (safety: SafetyReadModel) => void;
  onSessionDenied?: () => void;
  actorUserId: string | null;
}>) {
  const [safety, setSafety] = useState(initialSafety);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [dismissBusy, setDismissBusy] = useState(false);
  const [dismissUnknown, setDismissUnknown] = useState<string | null>(null);
  const [stopBusy, setStopBusy] = useState(false);
  const [stopUnknown, setStopUnknown] = useState(false);
  const [stopConflict, setStopConflict] = useState(false);
  const [stopMayComplete, setStopMayComplete] = useState(false);
  const [stopRetryLimitReached, setStopRetryLimitReached] = useState(false);
  const [revalidating, setRevalidating] = useState(false);
  const dismissAttempt = useRef<SafetyAttempt | null>(null);
  const stopAttempt = useRef<SafetyAttempt | null>(null);
  const conflictedStop = useRef<SafetyAttempt | null>(null);
  const firstUnconfirmedStop = useRef<SafetyAttempt | null>(null);
  const secondUnconfirmedStop = useRef<SafetyAttempt | null>(null);
  const stopRetryLimitRef = useRef(false);
  const stopConflictRef = useRef(false);
  const revalidatingRef = useRef(false);
  const stopGeneration = useRef(0);
  const operation = useRef<{ fingerprint: string; key: string } | null>(null);
  const decisionHeadingRef = useRef<HTMLHeadingElement>(null);
  const dismissedStateRef = useRef<HTMLParagraphElement>(null);
  const pendingFocus = useRef<"decision" | "dismissed" | null>(null);
  const mountedRef = useRef(true);
  const deniedRef = useRef(false);
  const scopeRef = useRef({ actorUserId, caseId: initialSafety.caseId });

  useLayoutEffect(() => {
    scopeRef.current = { actorUserId, caseId: initialSafety.caseId };
  }, [actorUserId, initialSafety.caseId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  function observeSessionDenial(response: Response) {
    if (
      response.status !== 401 ||
      !onSessionDenied ||
      scopeRef.current.actorUserId !== actorUserId ||
      scopeRef.current.caseId !== initialSafety.caseId
    )
      return false;
    deniedRef.current = true;
    onSessionDenied();
    return true;
  }

  function isCurrentView() {
    return (
      mountedRef.current &&
      !deniedRef.current &&
      scopeRef.current.actorUserId === actorUserId &&
      scopeRef.current.caseId === initialSafety.caseId
    );
  }

  useEffect(() => {
    if (
      pendingFocus.current === "decision" &&
      safety.state === "private_check"
    ) {
      decisionHeadingRef.current?.focus();
      pendingFocus.current = null;
    }
    if (
      pendingFocus.current === "dismissed" &&
      safety.state === "ordinary_flow"
    ) {
      dismissedStateRef.current?.focus();
      pendingFocus.current = null;
    }
  }, [safety.state]);

  function queueFocus(nextSafety: SafetyReadModel) {
    pendingFocus.current =
      nextSafety.state === "private_check"
        ? "decision"
        : nextSafety.state === "ordinary_flow"
          ? "dismissed"
          : null;
  }

  function idempotencyKey(fingerprint: string) {
    if (operation.current?.fingerprint === fingerprint) {
      return operation.current.key;
    }
    const next = {
      fingerprint,
      key: `safety_${crypto.randomUUID()}`,
    };
    operation.current = next;
    return next.key;
  }

  async function refreshSafety() {
    if (!actorUserId) {
      onSessionDenied?.();
      return null;
    }
    const response = await fetch(`/api/cases/${safety.caseId}/safety`, {
      cache: "no-store",
      headers: { "X-Emorapy-Expected-Principal": actorUserId },
    });
    if (observeSessionDenial(response)) return null;
    if (!response.ok) return null;
    const result = (await response.json()) as Envelope<SafetyReadModel>;
    if (!isCurrentView()) return null;
    queueFocus(result.data);
    setSafety(result.data);
    onSafetyChange(result.data);
    return result.data;
  }

  async function command(path: string, body: object) {
    if (!actorUserId) {
      onSessionDenied?.();
      return;
    }
    const commandFingerprint = JSON.stringify({ path, body });
    setBusy(true);
    setNotice(null);
    try {
      const response = await fetch(path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey(commandFingerprint),
          "X-Emorapy-Expected-Principal": actorUserId,
        },
        body: JSON.stringify(body),
      });
      if (observeSessionDenial(response)) return;
      if (!response.ok) {
        const payload = (await response
          .json()
          .catch(() => ({}))) as ErrorPayload;
        if (
          payload.error?.code &&
          [
            "conflict",
            "stale_version",
            "invalid_transition",
            "safety_hold",
          ].includes(payload.error.code)
        ) {
          await refreshSafety().catch(() => null);
        }
        throw new Error(
          payload.error?.message ?? "The private action was not confirmed.",
        );
      }
      const result = (await response.json()) as Envelope<SafetyReadModel>;
      if (!isCurrentView()) return;
      operation.current = null;
      queueFocus(result.data);
      setSafety(result.data);
      onSafetyChange(result.data);
      setNotice(
        result.data.state === "private_check"
          ? "Private check opened. Shared activity is unchanged."
          : result.data.state === "ordinary_flow"
            ? "Private check dismissed. Shared activity is unchanged."
            : "Shared activity is now unavailable.",
      );
    } catch (error) {
      if (!isCurrentView()) return;
      setNotice(
        error instanceof Error && error.message !== "Failed to fetch"
          ? error.message
          : "The private action was not confirmed. Try again if you wish.",
      );
    } finally {
      if (isCurrentView()) setBusy(false);
    }
  }

  function makeAttempt(action: SafetyAttempt["action"]): SafetyAttempt | null {
    if (!actorUserId) {
      onSessionDenied?.();
      return null;
    }
    if (!safety.check) return null;
    const body = {
      expectedCheckVersion: safety.check.version,
      expectedCaseVersion: safety.caseVersion,
      action,
    };
    return Object.freeze({
      actor: actorUserId,
      caseId: safety.caseId,
      checkId: safety.check.id,
      checkVersion: safety.check.version,
      caseVersion: safety.caseVersion,
      action,
      path: `/api/cases/${safety.caseId}/safety/checks/${safety.check.id}/actions`,
      key: `safety_${crypto.randomUUID()}`,
      body: JSON.stringify(body),
    });
  }

  async function sendSafetyAction(attempt: SafetyAttempt) {
    const response = await fetch(attempt.path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": attempt.key,
        "X-Emorapy-Expected-Principal": attempt.actor,
      },
      body: attempt.body,
    });
    if (observeSessionDenial(response)) return null;
    const payload: unknown = await response.json().catch(() => null);
    return { response, payload };
  }

  function confirmedAction(payload: unknown, attempt: SafetyAttempt) {
    const parsed = safetyActionResponseSchema.safeParse(payload);
    if (!parsed.success) return null;
    const { data, receipt } = parsed.data;
    const expectedCommand =
      attempt.action === "dismiss"
        ? "safety_check.dismiss"
        : "safety_hold.activate";
    if (
      data.caseId !== attempt.caseId ||
      receipt.commandType !== expectedCommand ||
      receipt.targetId !== attempt.checkId ||
      receipt.resultingVersion !== attempt.checkVersion + 1 ||
      data.caseVersion < attempt.caseVersion ||
      (attempt.action === "activate_hold" &&
        (data.state !== "safety_hold" ||
          data.caseVersion <= attempt.caseVersion ||
          data.check !== null)) ||
      (attempt.action === "dismiss" &&
        data.state === "private_check" &&
        data.check?.id === attempt.checkId)
    )
      return null;
    return data;
  }

  async function dismissCheck() {
    const attempt = makeAttempt("dismiss");
    if (
      !attempt ||
      stopAttempt.current ||
      firstUnconfirmedStop.current ||
      stopConflictRef.current ||
      revalidatingRef.current ||
      dismissAttempt.current?.checkId === attempt.checkId
    )
      return;
    dismissAttempt.current = attempt;
    const generation = stopGeneration.current;
    setDismissBusy(true);
    setDismissUnknown(null);
    setNotice(null);
    try {
      const result = await boundedSafetyResponse(sendSafetyAction(attempt));
      if (!result || !isCurrentView() || stopGeneration.current !== generation)
        return;
      const confirmed =
        result.response.status === 200
          ? confirmedAction(result.payload, attempt)
          : null;
      if (!confirmed) {
        setDismissUnknown(attempt.checkId);
        return;
      }
      dismissAttempt.current = null;
      queueFocus(confirmed);
      setSafety(confirmed);
      onSafetyChange(confirmed);
      setNotice(
        confirmed.state === "ordinary_flow"
          ? "Private check dismissed. Shared activity is unchanged."
          : "Shared activity is now unavailable.",
      );
    } catch {
      if (isCurrentView() && stopGeneration.current === generation)
        setDismissUnknown(attempt.checkId);
    } finally {
      if (
        isCurrentView() &&
        (!dismissAttempt.current || dismissAttempt.current === attempt)
      )
        setDismissBusy(false);
    }
  }

  async function stopSharedActivity() {
    if (
      stopAttempt.current ||
      stopRetryLimitRef.current ||
      stopConflictRef.current ||
      revalidatingRef.current
    )
      return;
    const attempt = makeAttempt("activate_hold");
    if (!attempt) return;
    if (dismissAttempt.current) {
      setDismissUnknown(dismissAttempt.current.checkId);
    }
    stopAttempt.current = attempt;
    stopGeneration.current += 1;
    setStopBusy(true);
    setStopUnknown(false);
    setNotice(null);
    try {
      const result = await boundedSafetyResponse(sendSafetyAction(attempt));
      if (!result || !isCurrentView()) return;
      const error = result.payload as ErrorPayload | null;
      if (
        result.response.status === 409 &&
        error?.error?.code === "stale_version"
      ) {
        if (firstUnconfirmedStop.current) {
          secondUnconfirmedStop.current = attempt;
          stopRetryLimitRef.current = true;
          setStopRetryLimitReached(true);
        } else {
          firstUnconfirmedStop.current = attempt;
        }
        setStopMayComplete(true);
        stopAttempt.current = null;
        conflictedStop.current = attempt;
        stopConflictRef.current = true;
        setStopConflict(true);
        return;
      }
      const confirmed =
        result.response.status === 200
          ? confirmedAction(result.payload, attempt)
          : null;
      if (!confirmed) {
        if (firstUnconfirmedStop.current)
          secondUnconfirmedStop.current = attempt;
        else firstUnconfirmedStop.current = attempt;
        setStopMayComplete(true);
        setStopUnknown(true);
        return;
      }
      queueFocus(confirmed);
      setSafety(confirmed);
      onSafetyChange(confirmed);
      setNotice("Shared activity is now unavailable.");
    } catch {
      if (isCurrentView()) {
        if (firstUnconfirmedStop.current)
          secondUnconfirmedStop.current = attempt;
        else firstUnconfirmedStop.current = attempt;
        setStopMayComplete(true);
        setStopUnknown(true);
      }
    } finally {
      if (isCurrentView()) setStopBusy(false);
    }
  }

  async function revalidateStop() {
    if (!actorUserId || !stopConflictRef.current || revalidatingRef.current)
      return;
    const conflict = conflictedStop.current;
    if (!conflict) return;
    const minimumCaseVersion = conflict.caseVersion;
    revalidatingRef.current = true;
    setRevalidating(true);
    try {
      const exchange = (async () => {
        const response = await fetch(`/api/cases/${safety.caseId}/safety`, {
          cache: "no-store",
          headers: { "X-Emorapy-Expected-Principal": actorUserId },
        });
        if (observeSessionDenial(response)) return null;
        if (!response.ok) throw new Error("Safety status unavailable.");
        return safetyReadSchema.parse(
          ((await response.json()) as Envelope<unknown>).data,
        );
      })();
      const current = await boundedSafetyResponse(exchange);
      if (!current || !isCurrentView()) return;
      if (
        current.caseId !== conflict.caseId ||
        current.caseVersion < minimumCaseVersion ||
        (current.check?.id === conflict.checkId &&
          current.check.version < conflict.checkVersion)
      )
        throw new Error("Safety status unavailable.");
      queueFocus(current);
      setSafety(current);
      onSafetyChange(current);
      stopConflictRef.current = false;
      conflictedStop.current = null;
      setStopConflict(false);
      setNotice(
        "Safety status checked. Review the available options before deciding again.",
      );
    } catch {
      if (isCurrentView())
        setNotice(
          "The current safety status could not be checked. Try again or reload.",
        );
    } finally {
      revalidatingRef.current = false;
      if (isCurrentView()) setRevalidating(false);
    }
  }

  return (
    <details className={styles.panel}>
      <summary>Private support and shared safety</summary>
      <div className={styles.panelBody}>
        <p>{safety.privacyBoundary}</p>
        {dismissUnknown ? (
          <p role="status">
            Dismissal is unconfirmed and may still complete. You can still
            choose to stop shared activity if that option is available.
          </p>
        ) : null}
        {stopMayComplete ? (
          <p role="status">
            The stop request could not be confirmed. Shared activity may already
            have stopped or may still stop.
          </p>
        ) : null}
        {stopUnknown ? (
          <div role="status">
            <p>
              Reloading does not cancel the request and may lose unsaved
              changes.
            </p>
            <button type="button" onClick={() => window.location.reload()}>
              Reload safety status
            </button>
          </div>
        ) : null}
        {stopConflict ? (
          <div role="status">
            <p>Check the current safety status before deciding again.</p>
            <button
              type="button"
              disabled={revalidating}
              onClick={() => void revalidateStop()}
            >
              {revalidating ? "Checking..." : "Check current safety status"}
            </button>
          </div>
        ) : null}
        {stopMayComplete && !stopConflict && !stopUnknown ? (
          <p role="status">Checking the current status does not cancel it.</p>
        ) : null}
        {stopRetryLimitReached && !stopUnknown ? (
          <div role="status">
            <p>
              Earlier stop requests may still complete. Reload to check before
              requesting another stop. Reloading does not cancel those requests
              and may lose unsaved changes.
            </p>
            <button type="button" onClick={() => window.location.reload()}>
              Reload safety status
            </button>
          </div>
        ) : null}
        {safety.state === "ordinary_flow" ? (
          <>
            {safety.availableActions.includes("open_private_check") ? (
              <>
                <p>
                  Open a private check to review a one-way stop option. Opening
                  or dismissing it does not change the room.
                </p>
                <button
                  type="button"
                  disabled={
                    busy ||
                    stopBusy ||
                    stopUnknown ||
                    stopConflict ||
                    stopRetryLimitReached ||
                    revalidating
                  }
                  onClick={() =>
                    void command(`/api/cases/${safety.caseId}/safety/checks`, {
                      expectedCaseVersion: safety.caseVersion,
                    })
                  }
                >
                  {busy ? "Opening..." : "Open private check"}
                </button>
              </>
            ) : (
              <p
                ref={dismissedStateRef}
                className={styles.focusTarget}
                tabIndex={-1}
              >
                This private check is dismissed. No shared action was taken.
              </p>
            )}
          </>
        ) : null}
        {safety.state === "private_check" && safety.check ? (
          <>
            <div className={styles.limitations}>
              <h3
                ref={decisionHeadingRef}
                className={styles.focusTarget}
                tabIndex={-1}
              >
                Before you decide
              </h3>
              <ul>
                {safety.limitations.map((limitation) => (
                  <li key={limitation}>{limitation}</li>
                ))}
              </ul>
            </div>
            {safety.availableActions.includes("activate_hold") ? (
              <p>
                Activating the hold immediately stops ordinary shared activity
                for both people. Shared activity cannot be resumed afterwards.
              </p>
            ) : (
              <p>
                Shared availability cannot be changed from the current
                relationship state.{" "}
                {stopMayComplete
                  ? "Dismissal is temporarily unavailable while a stop request remains unconfirmed."
                  : "You can still dismiss this check privately."}
              </p>
            )}
            <div className={styles.actions}>
              {safety.availableActions.includes("activate_hold") ? (
                <button
                  type="button"
                  disabled={
                    busy ||
                    stopBusy ||
                    stopUnknown ||
                    stopConflict ||
                    stopRetryLimitReached ||
                    revalidating
                  }
                  onClick={() => void stopSharedActivity()}
                >
                  {stopBusy ? "Saving..." : "Stop shared activity"}
                </button>
              ) : null}
              {safety.availableActions.includes("dismiss") ? (
                <button
                  type="button"
                  disabled={
                    busy ||
                    dismissBusy ||
                    dismissUnknown === safety.check.id ||
                    stopBusy ||
                    stopUnknown ||
                    stopConflict ||
                    stopMayComplete ||
                    revalidating
                  }
                  onClick={() => void dismissCheck()}
                >
                  {dismissBusy ? "Dismissing..." : "Dismiss private check"}
                </button>
              ) : null}
            </div>
          </>
        ) : null}
        {notice ? <p role="status">{notice}</p> : null}
        <p>
          <a
            className={styles.contactLink}
            href="/privacy#support"
            referrerPolicy="no-referrer"
          >
            Contact and privacy information
          </a>
        </p>
      </div>
    </details>
  );
}
