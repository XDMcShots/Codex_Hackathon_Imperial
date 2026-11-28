"use client";

import { useRef, useState } from "react";
import { z } from "zod";

import type {
  ActivityRoundReadModel,
  ActivitySourceBasisReadModel,
  ActivityStartCommandContext,
  RepairPlanSurfaceReadModel,
} from "@/shared/contracts/room";

import styles from "./room.module.css";

type ErrorPayload = Readonly<{
  error?: Readonly<{ code?: string; message?: string }>;
}>;
const preferenceReceiptSchema = z.object({
  receipt: z.object({
    operationId: z.uuid(),
    commandType: z.literal("activity.preference"),
    targetId: z.uuid(),
    resultingVersion: z.number().int().positive(),
    idempotencyStatus: z.enum(["created", "replayed"]),
    committedAt: z.iso.datetime(),
  }),
});
export type ActivityAuthority = (() => boolean) & {
  sameBoundary: () => boolean;
};
type ActivityExperienceProps = Readonly<{
  caseId: string;
  activity: ActivityRoundReadModel | null;
  sourceBasis: ActivitySourceBasisReadModel | null;
  startContext: ActivityStartCommandContext | null;
  roomHref: string;
  refresh: (
    authority: ActivityAuthority,
  ) => Promise<RepairPlanSurfaceReadModel | null>;
  actorUserId: string;
  captureAuthority: () => ActivityAuthority | null;
  onAccessDenied: () => void;
  presentation?: "card" | "standalone";
}>;

function formatPlanDate(value: string) {
  return new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeZone: "UTC",
  }).format(new Date(value));
}

export function ActivityExperience({
  caseId,
  activity,
  sourceBasis,
  startContext,
  roomHref,
  refresh,
  actorUserId,
  captureAuthority,
  onAccessDenied,
  presentation = "card",
}: ActivityExperienceProps) {
  const canStart = startContext !== null;
  const [expanded, setExpanded] = useState(Boolean(activity));
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [recovery, setRecovery] = useState<"settled" | "unknown" | null>(null);
  const pendingRef = useRef(false);
  const recoveryRef = useRef<"settled" | "unknown" | null>(null);
  const operationRef = useRef<{ fingerprint: string; key: string } | null>(
    null,
  );

  if (!activity && !canStart) return null;

  function idempotencyKey(fingerprint: string) {
    if (operationRef.current?.fingerprint === fingerprint) {
      return operationRef.current.key;
    }
    const operation = {
      fingerprint,
      key: `activity_${crypto.randomUUID()}`,
    };
    operationRef.current = operation;
    return operation.key;
  }

  async function runCommand(
    action: string,
    path: string,
    body: object,
    successNotice: string,
    preferenceExpectation?: Readonly<{
      roundId: string;
      preference: "select" | "decline";
      candidateId: string | null;
    }>,
  ) {
    if (pendingRef.current || recoveryRef.current) return;
    const authority = captureAuthority();
    if (!authority) return;
    const fingerprint = JSON.stringify({ path, body });
    pendingRef.current = true;
    setBusyAction(action);
    setNotice(null);
    try {
      let response: Response;
      try {
        response = await fetch(path, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": idempotencyKey(fingerprint),
            "X-Emorapy-Expected-Principal": actorUserId,
          },
          body: JSON.stringify(body),
        });
      } catch {
        if (authority.sameBoundary()) markRecovery("unknown");
        return;
      }
      if (response.redirected || response.status === 401) {
        onAccessDenied();
        return;
      }
      if (response.status === 200 && preferenceExpectation) {
        const payload: unknown = await response.json().catch(() => null);
        const parsed = preferenceReceiptSchema.safeParse(payload);
        if (
          !parsed.success ||
          parsed.data.receipt.targetId !== preferenceExpectation.roundId
        ) {
          if (authority.sameBoundary()) markRecovery("unknown");
          return;
        }
      }
      if (!authority()) {
        if (authority.sameBoundary())
          markRecovery(response.status === 200 ? "settled" : "unknown");
        return;
      }
      if ((response.ok && response.status !== 200) || response.status >= 500) {
        markRecovery("unknown");
        return;
      }
      if (!response.ok) {
        const payload = (await response
          .json()
          .catch(() => ({}))) as ErrorPayload;
        if (payload.error?.code === "stale_version") {
          await refresh(authority);
        }
        if (!authority()) return;
        throw new Error(
          payload.error?.code === "stale_version"
            ? "The activity state changed. Current saved state was loaded; review before trying again."
            : (payload.error?.message ?? "The activity action was not saved."),
        );
      }
      try {
        const refreshed = await refresh(authority);
        if (!refreshed) {
          if (authority.sameBoundary()) markRecovery("settled");
          return;
        }
        if (
          preferenceExpectation &&
          (refreshed.activity?.id !== preferenceExpectation.roundId ||
            refreshed.activity.actorPreference?.preference !==
              preferenceExpectation.preference ||
            refreshed.activity.actorPreference.candidateId !==
              preferenceExpectation.candidateId)
        ) {
          if (authority.sameBoundary()) markRecovery("unknown");
          return;
        }
      } catch {
        if (authority.sameBoundary()) markRecovery("settled");
        return;
      }
      if (!authority()) {
        if (authority.sameBoundary()) markRecovery("settled");
        return;
      }
      operationRef.current = null;
      setExpanded(true);
      setNotice(successNotice);
    } catch (error) {
      if (!authority.sameBoundary()) return;
      if (!authority()) return;
      setNotice(
        error instanceof Error && error.message !== "Failed to fetch"
          ? error.message
          : "The activity action was not confirmed. Ordinary chat is unchanged.",
      );
    } finally {
      pendingRef.current = false;
      setBusyAction(null);
    }
  }

  function markRecovery(mode: "settled" | "unknown") {
    recoveryRef.current = mode;
    setRecovery(mode);
    setNotice(
      mode === "unknown"
        ? "The result is unconfirmed. Keep this page open and do not repeat the action."
        : "The current activity state could not be confirmed. Check it before trying another action.",
    );
  }

  async function checkCurrent() {
    if (pendingRef.current || recoveryRef.current !== "settled") return;
    const authority = captureAuthority();
    if (!authority) return;
    pendingRef.current = true;
    setBusyAction("check");
    try {
      if (await refresh(authority)) {
        recoveryRef.current = null;
        setRecovery(null);
        operationRef.current = null;
        setNotice(null);
      }
    } catch {
      if (authority())
        setNotice(
          "The current activity state could not be confirmed. Check it before trying another action.",
        );
    } finally {
      pendingRef.current = false;
      setBusyAction(null);
    }
  }

  function start() {
    if (!startContext) return;
    void runCommand(
      "start",
      `/api/cases/${caseId}/activity-candidates`,
      startContext,
      "The same optional catalog is now available privately to both people.",
    );
  }

  function prefer(
    preference: "select" | "decline",
    candidateId: string | null,
  ) {
    if (!activity) return;
    void runCommand(
      `${preference}:${candidateId ?? "none"}`,
      `/api/cases/${caseId}/activity-preferences`,
      {
        expectedRoundVersion: activity.version,
        expectedCatalogVersion: activity.catalogVersion,
        preference,
        candidateId,
      },
      "Your response was saved privately. No partner choice, timing, or reason is shown.",
      { roundId: activity.id, preference, candidateId },
    );
  }

  function confirm() {
    if (!activity?.matchedCandidate) return;
    void runCommand(
      "confirm",
      `/api/cases/${caseId}/activity-confirmations`,
      {
        expectedRoundVersion: activity.version,
        expectedCatalogVersion: activity.catalogVersion,
        candidateId: activity.matchedCandidate.id,
      },
      "Your confirmation was saved privately. A plan exists only after both confirm this exact option.",
    );
  }

  function cancel() {
    if (!activity?.plan) return;
    void runCommand(
      "cancel",
      `/api/cases/${caseId}/repair-plans/${activity.plan.id}/cancel`,
      {
        expectedRoundVersion: activity.version,
        expectedPlanVersion: activity.plan.version,
      },
      "The plan was cancelled without asking for or sharing a reason.",
    );
  }

  const summary = activity
    ? activity.status === "open"
      ? "Private selection open"
      : activity.status === "awaiting_confirmation"
        ? "One exact option matched"
        : activity.status === "plan_active"
          ? "Shared plan active"
          : activity.status === "cancelled"
            ? "Plan cancelled"
            : "No joint option selected"
    : "Choose a small next step";

  return (
    <details
      className={styles.activityCard}
      data-presentation={presentation}
      open={presentation === "standalone" || expanded}
      onToggle={(event) => {
        if (presentation === "card") setExpanded(event.currentTarget.open);
      }}
    >
      <summary className={styles.activitySummary}>
        <span className={styles.activitySeal} aria-hidden="true">
          ◌
        </span>
        <span>
          <span className={styles.activityKicker}>Optional fieldwork</span>
          <strong>{summary}</strong>
        </span>
        <span className={styles.activityStatus}>
          {activity
            ? `Catalog ${activity.catalogVersion.slice(-2)}`
            : "Not started"}
        </span>
      </summary>

      <div className={styles.activityBody}>
        <p className={styles.activityBoundary}>
          Preferences stay private. Only one exact common selection can be
          revealed; even then, both people must separately confirm before a plan
          exists.
        </p>

        {sourceBasis ? (
          <p className={styles.activitySourceBasis}>
            Source basis:{" "}
            {sourceBasis.kind === "active_agreement"
              ? `active Agreement v${sourceBasis.activeAgreementVersion}`
              : sourceBasis.latestAgreementVersion === 0
                ? "explicit unresolved Agreement stage"
                : `unresolved Agreement stage after v${sourceBasis.latestAgreementVersion}`}
            . This identifies shared authority only; it does not expose either
            person&apos;s private decision.
          </p>
        ) : null}

        {!activity && canStart ? (
          <section className={styles.activityStart}>
            <div>
              <strong>Open the shared catalog</strong>
              <p>
                Both people receive the same three options. No private answer
                personalizes another person&apos;s list.
              </p>
            </div>
            <button
              type="button"
              disabled={busyAction !== null || recovery !== null}
              onClick={start}
            >
              {busyAction === "start"
                ? "Opening..."
                : "Review options privately"}
            </button>
          </section>
        ) : null}

        {activity?.status === "open" ? (
          <>
            <div className={styles.activityPrivacyNote} role="note">
              <strong>Your private lane</strong>
              <span>
                {activity.actorPreference
                  ? activity.actorPreference.preference === "select" ||
                    activity.actorPreference.preference === "decline"
                    ? "Your current response is saved privately. You may change it until this round resolves."
                    : "A response from the earlier activity format is still private. Choose one current response to replace it before this round resolves."
                  : "No preference saved yet. The room exposes no response count or waiting timer."}
              </span>
            </div>
            <div className={styles.activityGrid}>
              {activity.candidates.map((candidate, index) => {
                const selected =
                  activity.actorPreference?.preference === "select" &&
                  activity.actorPreference.candidateId === candidate.id;
                return (
                  <article
                    className={styles.activityOption}
                    data-selected={selected || undefined}
                    key={candidate.id}
                  >
                    <span className={styles.activityNumber}>0{index + 1}</span>
                    <h2>{candidate.title}</h2>
                    <p>{candidate.description}</p>
                    <dl>
                      <div>
                        <dt>Purpose</dt>
                        <dd>{candidate.repairPurpose}</dd>
                      </div>
                      <div>
                        <dt>Shape</dt>
                        <dd>
                          {candidate.duration} · {candidate.locationMode}
                        </dd>
                      </div>
                    </dl>
                    <small>{candidate.evidenceLimitation}</small>
                    <div className={styles.activityOptionActions}>
                      <button
                        type="button"
                        disabled={busyAction !== null || recovery !== null}
                        onClick={() => prefer("select", candidate.id)}
                      >
                        {selected ? "Selected privately" : "Select privately"}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
            <div className={styles.activityExitActions}>
              <button
                type="button"
                disabled={busyAction !== null || recovery !== null}
                onClick={() => prefer("decline", null)}
              >
                {activity.actorPreference?.preference === "decline"
                  ? "No option saved privately"
                  : "No option for me — keep chatting"}
              </button>
            </div>
          </>
        ) : null}

        {activity?.status === "awaiting_confirmation" &&
        activity.matchedCandidate ? (
          <section className={styles.activityMatch}>
            <span>Exact mutual selection</span>
            <h2>{activity.matchedCandidate.title}</h2>
            <p>{activity.matchedCandidate.description}</p>
            <dl>
              <div>
                <dt>Conversation boundary</dt>
                <dd>{activity.matchedCandidate.conversationStructure}</dd>
              </div>
              <div>
                <dt>Accessible route</dt>
                <dd>{activity.matchedCandidate.accessibility}</dd>
              </div>
              <div>
                <dt>Exit</dt>
                <dd>{activity.matchedCandidate.cancellationRule}</dd>
              </div>
            </dl>
            {activity.actorConfirmed ? (
              <p className={styles.activityPrivateReceipt}>
                Your exact confirmation is saved privately. No confirmation
                count or partner timing is shown.
              </p>
            ) : (
              <button
                type="button"
                disabled={busyAction !== null || recovery !== null}
                onClick={confirm}
              >
                {busyAction === "confirm"
                  ? "Confirming..."
                  : "Confirm this exact option"}
              </button>
            )}
          </section>
        ) : null}

        {activity?.plan ? (
          <section className={styles.repairPlan}>
            <div>
              <span>
                {activity.plan.status === "active"
                  ? `Shared plan · v${activity.plan.version} · candidate v${activity.plan.candidate.version}`
                  : `Cancelled record · v${activity.plan.version} · candidate v${activity.plan.candidate.version}`}
              </span>
              <h2>{activity.plan.candidate.title}</h2>
            </div>
            <dl>
              <div>
                <dt>Timing</dt>
                <dd>
                  {activity.plan.sharedTiming ?? "Not separately specified"}
                </dd>
              </div>
              <div>
                <dt>Location mode</dt>
                <dd>
                  {activity.plan.sharedLocationMode ??
                    "Not separately specified"}
                </dd>
              </div>
              <div>
                <dt>Preparation</dt>
                <dd>{activity.plan.candidate.preparation.join(" · ")}</dd>
              </div>
              <div>
                <dt>Purpose</dt>
                <dd>{activity.plan.candidate.repairPurpose}</dd>
              </div>
              <div>
                <dt>Conversation structure</dt>
                <dd>{activity.plan.candidate.conversationStructure}</dd>
              </div>
              <div>
                <dt>Participation boundary</dt>
                <dd>{activity.plan.candidate.accessibility}</dd>
              </div>
              <div>
                <dt>Cancellation</dt>
                <dd>{activity.plan.candidate.cancellationRule}</dd>
              </div>
              <div>
                <dt>Created</dt>
                <dd>{formatPlanDate(activity.plan.createdAt)}</dd>
              </div>
              {activity.plan.cancelledAt ? (
                <div>
                  <dt>Cancelled</dt>
                  <dd>{formatPlanDate(activity.plan.cancelledAt)}</dd>
                </div>
              ) : null}
            </dl>
            <p>{activity.plan.candidate.evidenceLimitation}</p>
            {activity.plan.status === "active" ? (
              <button
                type="button"
                disabled={busyAction !== null || recovery !== null}
                onClick={cancel}
              >
                {busyAction === "cancel"
                  ? "Cancelling..."
                  : "Cancel without a reason"}
              </button>
            ) : (
              <small>
                The cancellation preserves the exact plan history and does not
                identify a person or reason.
              </small>
            )}
          </section>
        ) : null}

        {activity?.neutralResult ? (
          <aside className={styles.activityNeutralResult}>
            <span>No-plan continuation</span>
            <p>{activity.neutralResult}</p>
            <small>
              This result exposes no private response, actor, response count,
              timing, or reason.
            </small>
          </aside>
        ) : null}

        {activity?.availableActions.includes("open_private_follow_up") ? (
          <aside className={styles.activityFollowUp}>
            <div>
              <span>Private follow-up</span>
              <strong>Take your own account out of the shared room.</strong>
              <p>
                Your completion report, answers, timing, and support choice are
                visible only to you. Opening this does not signal progress to
                your partner.
              </p>
            </div>
            <a href={`/cases/${caseId}/outcome`}>Open privately</a>
          </aside>
        ) : null}

        {notice ? (
          <p className={styles.activityNotice} role="status">
            {notice}
          </p>
        ) : null}
        {recovery === "settled" ? (
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void checkCurrent()}
          >
            {busyAction === "check"
              ? "Checking..."
              : "Check current activity state"}
          </button>
        ) : null}
        {presentation === "standalone" ? (
          <a className={styles.activityReturnLink} href={roomHref}>
            Return to the Room conversation
          </a>
        ) : null}
      </div>
    </details>
  );
}
