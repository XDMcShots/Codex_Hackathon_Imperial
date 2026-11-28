"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { RelationshipLifecycleReadModel } from "@/shared/contracts/relationship";

import styles from "./relationship.module.css";

type Envelope<T> = Readonly<{ data: T }>;
type ErrorEnvelope = Readonly<{
  error?: Readonly<{ code?: string; message?: string }>;
}>;

type Props = Readonly<{
  initialLifecycle: RelationshipLifecycleReadModel;
  actorUserId: string | null;
  compact?: boolean;
  refreshOnMount?: boolean;
  onLifecycleChange?: (lifecycle: RelationshipLifecycleReadModel) => void;
  onUnlinkConfirmed?: (lifecycle: RelationshipLifecycleReadModel) => void;
  onSessionDenied?: () => void;
}>;

function actionKey() {
  return `relationship_lifecycle_${crypto.randomUUID()}`;
}

function defaultResumeExpiry() {
  return new Date(Date.now() + 6 * 24 * 60 * 60 * 1_000).toISOString();
}

export function RelationshipLifecyclePanel({
  initialLifecycle,
  actorUserId,
  compact = false,
  refreshOnMount = false,
  onLifecycleChange,
  onUnlinkConfirmed,
  onSessionDenied,
}: Props) {
  const [lifecycle, setLifecycle] = useState(initialLifecycle);
  const [busy, setBusy] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [initialPollPending, setInitialPollPending] = useState(true);
  const checkingAuthority =
    refreshing || (refreshOnMount && initialPollPending);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmUnlink, setConfirmUnlink] = useState(false);
  const operationKeys = useRef(new Map<string, string>());
  const mountedRef = useRef(true);
  const readGenerationRef = useRef(0);
  const acceptedGenerationRef = useRef(0);
  const lifecycleFingerprintRef = useRef(JSON.stringify(initialLifecycle));
  const onLifecycleChangeRef = useRef(onLifecycleChange);
  const unlinkTriggerRef = useRef<HTMLButtonElement>(null);
  const confirmUnlinkRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    onLifecycleChangeRef.current = onLifecycleChange;
  }, [onLifecycleChange]);

  useEffect(() => {
    if (confirmUnlink) confirmUnlinkRef.current?.focus();
  }, [confirmUnlink]);

  const replaceLifecycle = useCallback(
    (next: RelationshipLifecycleReadModel) => {
      const fingerprint = JSON.stringify(next);
      if (lifecycleFingerprintRef.current === fingerprint) return;
      lifecycleFingerprintRef.current = fingerprint;
      setLifecycle(next);
      onLifecycleChangeRef.current?.(next);
    },
    [],
  );

  const refreshLifecycle = useCallback(async () => {
    if (!actorUserId) {
      onSessionDenied?.();
      return;
    }
    const readGeneration = ++readGenerationRef.current;
    setRefreshing(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/relationships/${initialLifecycle.id}/lifecycle`,
        {
          cache: "no-store",
          headers: { "X-Emorapy-Expected-Principal": actorUserId },
        },
      );
      if (response.status === 401 && onSessionDenied) {
        onSessionDenied();
        return;
      }
      if (!response.ok) {
        const payload = (await response
          .json()
          .catch(() => ({}))) as ErrorEnvelope;
        throw new Error(
          payload.error?.message ?? "Status could not be refreshed.",
        );
      }
      const result =
        (await response.json()) as Envelope<RelationshipLifecycleReadModel>;
      if (
        mountedRef.current &&
        readGeneration > acceptedGenerationRef.current
      ) {
        acceptedGenerationRef.current = readGeneration;
        replaceLifecycle(result.data);
      }
    } catch (refreshError) {
      if (
        mountedRef.current &&
        readGeneration > acceptedGenerationRef.current
      ) {
        setError(
          refreshError instanceof Error &&
            refreshError.message !== "Failed to fetch"
            ? refreshError.message
            : "Status could not be refreshed.",
        );
      }
    } finally {
      if (mountedRef.current) setRefreshing(false);
    }
  }, [actorUserId, initialLifecycle.id, onSessionDenied, replaceLifecycle]);

  useEffect(() => {
    if (!refreshOnMount) return;
    if (!actorUserId) {
      onSessionDenied?.();
      return;
    }
    const expectedPrincipal = actorUserId;
    let cancelled = false;
    let nextCheck: number | null = null;
    async function checkAuthority() {
      const readGeneration = ++readGenerationRef.current;
      try {
        const response = await fetch(
          `/api/relationships/${initialLifecycle.id}/lifecycle`,
          {
            cache: "no-store",
            headers: { "X-Emorapy-Expected-Principal": expectedPrincipal },
          },
        );
        if (response.status === 401 && onSessionDenied) {
          onSessionDenied();
          return;
        }
        if (cancelled) return;
        if (!response.ok) {
          nextCheck = window.setTimeout(() => void checkAuthority(), 1_000);
          return;
        }
        const result =
          (await response.json()) as Envelope<RelationshipLifecycleReadModel>;
        if (cancelled) return;
        const currentRead = readGeneration > acceptedGenerationRef.current;
        if (currentRead) {
          acceptedGenerationRef.current = readGeneration;
          replaceLifecycle(result.data);
        }
        if (!currentRead || result.data.status !== "unlinked") {
          nextCheck = window.setTimeout(() => void checkAuthority(), 1_000);
        }
      } catch {
        if (!cancelled) {
          nextCheck = window.setTimeout(() => void checkAuthority(), 1_000);
        }
      } finally {
        if (!cancelled) setInitialPollPending(false);
      }
    }
    void checkAuthority();
    return () => {
      cancelled = true;
      if (nextCheck !== null) window.clearTimeout(nextCheck);
    };
  }, [
    actorUserId,
    initialLifecycle.id,
    onSessionDenied,
    refreshOnMount,
    replaceLifecycle,
  ]);

  async function runCommand(
    action: string,
    path: string,
    body: Readonly<Record<string, unknown>>,
    successMessage: string,
  ) {
    if (!actorUserId) {
      onSessionDenied?.();
      return;
    }
    acceptedGenerationRef.current = ++readGenerationRef.current;
    setRefreshing(false);
    setBusy(action);
    setNotice(null);
    setError(null);
    const fingerprint = JSON.stringify({ path, body });
    const idempotencyKey =
      operationKeys.current.get(fingerprint) ?? actionKey();
    operationKeys.current.set(fingerprint, idempotencyKey);
    try {
      const response = await fetch(path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
          "X-Emorapy-Expected-Principal": actorUserId,
        },
        body: JSON.stringify(body),
      });
      if (response.status === 401 && onSessionDenied) {
        onSessionDenied();
        return;
      }
      if (!response.ok) {
        const payload = (await response
          .json()
          .catch(() => ({}))) as ErrorEnvelope;
        throw new Error(
          payload.error?.message ?? "The lifecycle action was not saved.",
        );
      }
      const result =
        (await response.json()) as Envelope<RelationshipLifecycleReadModel>;
      operationKeys.current.delete(fingerprint);
      if (!mountedRef.current) {
        // The Room can recheck access and close this panel before its own
        // unlink acknowledgement arrives.
        if (
          action === "unlink" &&
          response.status === 200 &&
          !response.redirected &&
          result.data.id === lifecycle.id &&
          result.data.status === "unlinked" &&
          result.data.version > lifecycle.version
        ) {
          onUnlinkConfirmed?.(result.data);
        }
        return;
      }
      acceptedGenerationRef.current = ++readGenerationRef.current;
      setConfirmUnlink(false);
      replaceLifecycle(result.data);
      setNotice(successMessage);
    } catch (commandError) {
      if (mountedRef.current) {
        setError(
          commandError instanceof Error &&
            commandError.message !== "Failed to fetch"
            ? commandError.message
            : "The connection was interrupted. Retry the same action.",
        );
      }
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  }

  const proposal = lifecycle.resumeProposal;
  const statusLabel =
    lifecycle.status === "linked"
      ? "Linked"
      : lifecycle.status === "paused"
        ? "Shared activity paused"
        : "Link ended";
  const statusCopy =
    lifecycle.status === "linked"
      ? "Shared activity is available. Either person can pause it immediately."
      : lifecycle.status === "paused"
        ? "Shared activity is paused. It resumes only when you both accept this proposal."
        : "This link has ended. A future connection must use a new relationship.";

  return (
    <details
      className={`${styles.lifecyclePanel} ${compact ? styles.lifecycleCompact : ""}`}
    >
      <summary>
        <span>
          <small>Connection</small>
          <strong>{statusLabel}</strong>
        </span>
      </summary>
      <div className={styles.lifecycleBody}>
        {checkingAuthority ? <p role="status">Refreshing status…</p> : null}
        <p>{statusCopy}</p>
        <dl className={styles.lifecycleFacts}>
          <div>
            <dt>Other participant</dt>
            <dd>{lifecycle.otherParticipant.displayName}</dd>
          </div>
        </dl>

        {!checkingAuthority && proposal ? (
          <section className={styles.resumeProposal}>
            <p className={styles.versionLabel}>
              Proposal to resume shared activity
            </p>
            <p>{proposal.effectCopy}</p>
            <p>
              {proposal.acceptanceCount} of 2 accepted · expires{" "}
              {new Date(proposal.expiresAt).toLocaleDateString("en-GB")}
            </p>
            <div className={styles.lifecycleActions}>
              {lifecycle.availableActions.includes("accept_resume") ? (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() =>
                    void runCommand(
                      "accept_resume",
                      `/api/relationships/${lifecycle.id}/resume-proposals/${proposal.id}/decisions`,
                      {
                        proposalVersion: proposal.version,
                        expectedRelationshipVersion: lifecycle.version,
                        decision: "accept",
                      },
                      "Your acceptance is recorded.",
                    )
                  }
                >
                  {busy === "accept_resume" ? "Accepting…" : "Accept"}
                </button>
              ) : null}
              {lifecycle.availableActions.includes("decline_resume") ? (
                <button
                  type="button"
                  className={styles.quietLifecycleButton}
                  disabled={busy !== null}
                  onClick={() =>
                    void runCommand(
                      "decline_resume",
                      `/api/relationships/${lifecycle.id}/resume-proposals/${proposal.id}/decisions`,
                      {
                        proposalVersion: proposal.version,
                        expectedRelationshipVersion: lifecycle.version,
                        decision: "decline",
                      },
                      "The resume proposal was declined without sharing a reason.",
                    )
                  }
                >
                  Decline
                </button>
              ) : null}
              {lifecycle.availableActions.includes("withdraw_resume") ? (
                <button
                  type="button"
                  className={styles.quietLifecycleButton}
                  disabled={busy !== null}
                  onClick={() =>
                    void runCommand(
                      "withdraw_resume",
                      `/api/relationships/${lifecycle.id}/resume-proposals/${proposal.id}/withdraw`,
                      {
                        proposalVersion: proposal.version,
                        expectedRelationshipVersion: lifecycle.version,
                      },
                      "The resume proposal was withdrawn.",
                    )
                  }
                >
                  Withdraw proposal
                </button>
              ) : null}
            </div>
          </section>
        ) : null}

        {!checkingAuthority ? (
          <div className={styles.lifecycleActions}>
            <button
              type="button"
              className={styles.quietLifecycleButton}
              disabled={busy !== null}
              onClick={() => void refreshLifecycle()}
            >
              Refresh status
            </button>
            {lifecycle.availableActions.includes("pause") ? (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() =>
                  void runCommand(
                    "pause",
                    `/api/relationships/${lifecycle.id}/pause`,
                    { expectedVersion: lifecycle.version },
                    "Shared activity is paused. Existing private work is unchanged.",
                  )
                }
              >
                {busy === "pause" ? "Pausing…" : "Pause shared activity"}
              </button>
            ) : null}
            {lifecycle.availableActions.includes("create_resume_proposal") ? (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() =>
                  void runCommand(
                    "create_resume_proposal",
                    `/api/relationships/${lifecycle.id}/resume-proposals`,
                    {
                      expectedRelationshipVersion: lifecycle.version,
                      expiresAt: defaultResumeExpiry(),
                    },
                    "Resume proposal created. Nothing resumes until both people accept it.",
                  )
                }
              >
                {busy === "create_resume_proposal"
                  ? "Creating…"
                  : "Propose resuming"}
              </button>
            ) : null}
            {lifecycle.availableActions.includes("unlink") && !confirmUnlink ? (
              <button
                ref={unlinkTriggerRef}
                type="button"
                className={styles.dangerLifecycleButton}
                disabled={busy !== null}
                onClick={() => setConfirmUnlink(true)}
              >
                End relationship link
              </button>
            ) : null}
          </div>
        ) : null}

        {!checkingAuthority && confirmUnlink ? (
          <section className={styles.unlinkConfirmation} role="alert">
            <strong>This cannot be resumed.</strong>
            <p>
              Both membership access records end, pending delivery is
              suppressed, and a future connection starts with a new
              relationship.
            </p>
            <div className={styles.lifecycleActions}>
              <button
                ref={confirmUnlinkRef}
                type="button"
                className={styles.dangerLifecycleButton}
                disabled={busy !== null}
                onClick={() =>
                  void runCommand(
                    "unlink",
                    `/api/relationships/${lifecycle.id}/unlink`,
                    { expectedVersion: lifecycle.version },
                    "The relationship link has ended.",
                  )
                }
              >
                {busy === "unlink" ? "Ending…" : "Confirm end link"}
              </button>
              <button
                type="button"
                className={styles.quietLifecycleButton}
                disabled={busy !== null}
                onClick={() => {
                  setConfirmUnlink(false);
                  window.requestAnimationFrame(() =>
                    unlinkTriggerRef.current?.focus(),
                  );
                }}
              >
                Keep relationship
              </button>
            </div>
          </section>
        ) : null}

        <div className={styles.feedback} aria-live="polite">
          {notice ? <p className={styles.notice}>{notice}</p> : null}
          {error ? <p className={styles.error}>{error}</p> : null}
        </div>
      </div>
    </details>
  );
}
