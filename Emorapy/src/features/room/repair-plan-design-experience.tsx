"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import type { RoomParticipantReadModel } from "@/shared/contracts/room";
import {
  repairPlanFitAccessValues,
  repairPlanFitIntensityValues,
  repairPlanFitNoveltyValues,
  repairPlanFitParticipationValues,
  repairPlanFitPurchaseValues,
  repairPlanFitPublicEffectNoticeVersion,
  repairPlanFitTimeValues,
  type RepairPlanSessionFit,
} from "@/shared/contracts/repair-plan-contextual-selection";
import type {
  RepairPlanDesignReadModel,
  RepairPlanDesignSessionReadModel,
} from "@/shared/contracts/repair-plan-design";

import styles from "./repair-plan.module.css";

type Envelope<T> = Readonly<{ data: T }>;
type ErrorPayload = Readonly<{
  error?: Readonly<{ code?: string }>;
}>;
type Participant = Pick<
  RoomParticipantReadModel,
  "id" | "displayName" | "isCurrentUser"
>;
type Presentation = "support" | "standalone";
type CommandMethod = "POST" | "PUT";
type RequestAuthority = () => boolean;
type CapturedAuthority = RequestAuthority & { sameBoundary: () => boolean };

class DesignRequestDiscarded extends Error {}
class DesignResponseDenied extends DesignRequestDiscarded {}
const unconfirmedPlanningState =
  "The latest planning state could not be confirmed. Check the current state before trying again.";
type FitForm = RepairPlanSessionFit;
type DraftRoleForm = Readonly<{
  participantUserId: string;
  action: string;
}>;
type DraftForm = Readonly<{
  selectedCandidateId: string;
  objective: string;
  actionSequence: readonly string[];
  voluntaryRoles: readonly DraftRoleForm[];
  timeBand: string;
  locationMode: string;
  stopCondition: string;
  fallback: string;
  reviewCondition: string;
  evidenceLimitation: string;
}>;

const defaultFit: FitForm = {
  time: "thirty_minutes",
  purchase: "no_purchase",
  participation: "shared_activity",
  intensity: "light",
  access: "either",
  novelty: "no_preference",
};

const fitFieldDefinitions = [
  {
    key: "time",
    label: "Time available",
    options: repairPlanFitTimeValues,
  },
  {
    key: "purchase",
    label: "Purchase boundary",
    options: repairPlanFitPurchaseValues,
  },
  {
    key: "participation",
    label: "Participation shape",
    options: repairPlanFitParticipationValues,
  },
  {
    key: "intensity",
    label: "Emotional intensity",
    options: repairPlanFitIntensityValues,
  },
  {
    key: "access",
    label: "Access",
    options: repairPlanFitAccessValues,
  },
  {
    key: "novelty",
    label: "Novelty",
    options: repairPlanFitNoveltyValues,
  },
] as const;

const optionLabels: Record<string, string> = {
  ten_minutes: "About ten minutes",
  thirty_minutes: "About thirty minutes",
  more_than_thirty_minutes: "More than thirty minutes",
  unknown: "I am not sure yet",
  no_purchase: "No purchase",
  purchase_optional: "A purchase is okay if optional",
  conversation: "Conversation",
  shared_activity: "Shared activity",
  either: "Either is okay",
  light: "Light",
  moderate: "Moderate",
  home: "At home",
  local: "Somewhere local",
  remote_async: "Remote or asynchronous",
  familiar: "Something familiar",
  small_new_idea: "A small new idea",
  no_preference: "No preference",
};

const sessionStateLabels: Record<
  RepairPlanDesignSessionReadModel["state"],
  string
> = {
  repair_fit_open: "Private fit step",
  ballot_open: "Choose privately",
  overlap_resolved: "Shared option found",
  refinement_requested: "Alternative set available",
  draft_open: "Draft the plan",
  awaiting_bilateral_confirmation: "Confirm the exact draft",
  activated: "Plan active",
  continued_without_plan: "Continued without a plan",
  expired: "Session expired",
  invalidated: "Session refreshed",
};

const historyStateLabels: Record<
  NonNullable<RepairPlanDesignReadModel["history"]>[number]["state"],
  string
> = {
  activated: "Plan activated",
  continued_without_plan: "Continued without a plan",
  expired: "Session expired",
  invalidated: "Session invalidated and replaced",
};

function formatOptionLabel(value: string) {
  return optionLabels[value] ?? value.replaceAll("_", " ");
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeZone: "UTC",
  }).format(new Date(value));
}

function safeErrorMessage(code: string | undefined) {
  switch (code) {
    case "stale_version":
      return "This shared planning state changed. The current permitted state was reloaded; review it before trying again.";
    case "expired":
      return "This planning session has expired. Ordinary conversation remains available.";
    case "forbidden":
      return "This action is not available under the current Room setting. Ordinary conversation remains available.";
    case "invalid_transition":
      return "That action is not available in the current planning step.";
    default:
      return "The planning action was not confirmed. Ordinary conversation remains available.";
  }
}

function candidateFor(
  session: RepairPlanDesignSessionReadModel,
  candidateId: string | undefined,
) {
  return session.candidates.find((candidate) => candidate.id === candidateId);
}

function createDraftForm(
  session: RepairPlanDesignSessionReadModel,
  participants: readonly Participant[],
): DraftForm {
  const overlapIds =
    session.resolution?.kind === "overlap"
      ? session.resolution.candidateIds
      : [];
  const fallbackCandidate = session.draft
    ? candidateFor(session, session.draft.selectedCandidateId)
    : (session.candidates.find((candidate) =>
        overlapIds.includes(candidate.id),
      ) ?? session.candidates[0]);
  const saved = session.draft;
  const actionSequence = saved?.actionSequence.length
    ? [...saved.actionSequence]
    : [
        ...(fallbackCandidate?.preparation ?? []),
        fallbackCandidate
          ? `Try “${fallbackCandidate.title}” together.`
          : "Choose one small next step together.",
      ].slice(0, 8);
  const roles =
    saved?.voluntaryRoles.length === 2
      ? saved.voluntaryRoles.map((role) => ({ ...role }))
      : participants.slice(0, 2).map((participant) => ({
          participantUserId: participant.id,
          action: "Choose a manageable part, with no obligation to continue.",
        }));

  return {
    selectedCandidateId:
      saved?.selectedCandidateId ?? fallbackCandidate?.id ?? "",
    objective:
      saved?.objective ??
      (fallbackCandidate
        ? `Try “${fallbackCandidate.title}” as one small next step.`
        : "Try one small next step together."),
    actionSequence,
    voluntaryRoles: roles,
    timeBand: saved?.timeBand ?? fallbackCandidate?.duration ?? "",
    locationMode: saved?.locationMode ?? fallbackCandidate?.locationMode ?? "",
    stopCondition:
      saved?.stopCondition ??
      fallbackCandidate?.cancellationRule ??
      "Either person can pause or stop without giving a reason.",
    fallback:
      saved?.fallback ??
      "Continue the ordinary Room conversation without treating this as a failure.",
    reviewCondition:
      saved?.reviewCondition ??
      "Afterward, both people can decide whether to continue, change, or stop.",
    evidenceLimitation:
      saved?.evidenceLimitation ??
      fallbackCandidate?.evidenceLimitation ??
      "This plan is a bounded experiment, not proof that the relationship is repaired.",
  };
}

function isDraftState(state: RepairPlanDesignSessionReadModel["state"]) {
  return state === "draft_open" || state === "awaiting_bilateral_confirmation";
}

export function RepairPlanDesignExperience({
  caseId,
  actorUserId,
  participants,
  roomHref,
  initialDesign,
  presentation = "standalone",
  refreshKey,
  onDesignChange,
  onAccessDenied,
  onSessionDenied,
  captureRequestAuthority,
}: Readonly<{
  caseId: string;
  actorUserId: string | null;
  participants: readonly Participant[];
  roomHref: string;
  initialDesign: RepairPlanDesignReadModel;
  presentation?: Presentation;
  refreshKey?: number;
  onDesignChange?: (design: RepairPlanDesignReadModel) => void;
  onAccessDenied: () => void;
  onSessionDenied?: () => void;
  captureRequestAuthority?: () => RequestAuthority | null;
}>) {
  const [design, setDesign] = useState(initialDesign);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [recoveryRequired, setRecoveryRequired] = useState(false);
  const [uncertainOutcome, setUncertainOutcome] = useState<
    "pending" | "settled" | "unknown" | null
  >(null);
  const recoveryRequiredRef = useRef(false);
  const uncertainOutcomeRef = useRef<"pending" | "settled" | "unknown" | null>(
    null,
  );
  const pendingCommandRef = useRef<CapturedAuthority | null>(null);
  const commandErrorPending = useRef(false);
  const [fitState, setFitState] = useState<{
    key: string;
    value: FitForm;
  }>({ key: "none", value: defaultFit });
  const [ballotState, setBallotState] = useState<{
    key: string;
    value: Readonly<{
      preferredCandidateId: string;
      openToCandidateId: string | null;
    }>;
  }>({
    key: "none",
    value: { preferredCandidateId: "", openToCandidateId: null },
  });
  const [draftState, setDraftState] = useState<{
    key: string;
    value: DraftForm | null;
  }>({ key: "none", value: null });
  const operationRef = useRef<{ fingerprint: string; key: string } | null>(
    null,
  );
  const refreshKeyRef = useRef(refreshKey);
  const requestRefreshRef = useRef<(() => void) | null>(null);
  const componentGenerationRef = useRef(0);
  const componentActiveRef = useRef(true);
  const hiddenGenerationRef = useRef(0);
  const acceptedCommandGenerationRef = useRef(0);
  const acceptedReadGenerationRef = useRef(0);
  const pageAuthorityGenerationRef = useRef(0);
  const pageInvalidatedRef = useRef(false);
  const pageObserverRef = useRef<MutationObserver | null>(null);
  const onAccessDeniedRef = useRef(onAccessDenied);
  const onSessionDeniedRef = useRef(onSessionDenied);
  const onDesignChangeRef = useRef(onDesignChange);
  const captureRequestAuthorityRef = useRef(captureRequestAuthority);
  useLayoutEffect(() => {
    onAccessDeniedRef.current = onAccessDenied;
    onSessionDeniedRef.current = onSessionDenied;
    onDesignChangeRef.current = onDesignChange;
    captureRequestAuthorityRef.current = captureRequestAuthority;
  }, [
    onAccessDenied,
    onSessionDenied,
    onDesignChange,
    captureRequestAuthority,
  ]);
  const headingId = useId();
  const fitId = useId();
  const participantKey = participants
    .map((participant) => participant.id)
    .join(",");
  const session = design.currentSession ?? null;
  const sessionId = session?.id ?? null;
  const sessionExpiresAt = session?.expiresAt ?? null;
  const sessionFocusKey = session ? `${session.id}:${session.state}` : "none";
  const stageHeadingRef = useRef<HTMLHeadingElement>(null);
  const previousSessionFocusKeyRef = useRef<string | null>(null);

  const markUncertainOutcome = useCallback(
    (mode: "pending" | "settled" | "unknown") => {
      if (uncertainOutcomeRef.current === null)
        acceptedCommandGenerationRef.current += 1;
      uncertainOutcomeRef.current = mode;
      recoveryRequiredRef.current = true;
      setUncertainOutcome(mode);
      setRecoveryRequired(true);
    },
    [],
  );

  const recordPageMutations = useCallback(
    (records: MutationRecord[]) => {
      pageAuthorityGenerationRef.current += records.length;
      if (
        records.some(
          (record) =>
            record.attributeName === "data-authenticated-principal-invalid",
        )
      )
        pageInvalidatedRef.current = true;
      if (
        records.some(
          (record) => record.attributeName === "data-authenticated-page-stale",
        ) &&
        pendingCommandRef.current?.sameBoundary()
      ) {
        markUncertainOutcome("pending");
      }
    },
    [markUncertainOutcome],
  );

  const flushPageMutations = useCallback(() => {
    const records = pageObserverRef.current?.takeRecords() ?? [];
    if (records.length) recordPageMutations(records);
  }, [recordPageMutations]);

  useEffect(() => {
    componentActiveRef.current = true;
    const recordHidden = () => {
      if (document.visibilityState !== "visible") {
        hiddenGenerationRef.current += 1;
        if (pendingCommandRef.current?.sameBoundary())
          markUncertainOutcome("pending");
      }
    };
    document.addEventListener("visibilitychange", recordHidden);
    const observer = new MutationObserver(recordPageMutations);
    pageObserverRef.current = observer;
    observer.observe(document.documentElement, {
      attributes: true,
      attributeOldValue: true,
      attributeFilter: [
        "data-authenticated-principal-invalid",
        "data-authenticated-page-stale",
      ],
    });
    return () => {
      document.removeEventListener("visibilitychange", recordHidden);
      observer.disconnect();
      pageObserverRef.current = null;
      componentActiveRef.current = false;
      componentGenerationRef.current += 1;
    };
  }, [markUncertainOutcome, recordPageMutations]);
  const fitSyncKey = session
    ? `${session.id}:${session.actorFit?.version ?? 0}:${session.actorFit?.disposition ?? "none"}`
    : "none";
  const ballotSyncKey = session
    ? `${session.id}:${session.candidateSetVersion ?? "none"}:${session.actorBallot?.version ?? 0}`
    : "none";
  const draftSyncKey = session
    ? `${session.id}:${session.candidateSetVersion ?? "none"}:${session.draft?.version ?? 0}:${participantKey}`
    : "none";
  const fitForm =
    fitState.key === fitSyncKey
      ? fitState.value
      : (session?.actorFit?.fit ?? defaultFit);
  const ballotForm =
    ballotState.key === ballotSyncKey
      ? ballotState.value
      : {
          preferredCandidateId:
            session?.actorBallot?.preferredCandidateId ?? "",
          openToCandidateId: session?.actorBallot?.openToCandidateId ?? null,
        };
  const preferredCandidateId = ballotForm.preferredCandidateId;
  const openToCandidateId = ballotForm.openToCandidateId;
  const draftForm =
    draftState.key === draftSyncKey
      ? draftState.value
      : session &&
          (session.state === "overlap_resolved" || isDraftState(session.state))
        ? createDraftForm(session, participants)
        : null;

  useEffect(() => {
    const previousFocusKey = previousSessionFocusKeyRef.current;
    previousSessionFocusKeyRef.current = sessionFocusKey;
    if (previousFocusKey === null || previousFocusKey === sessionFocusKey) {
      return;
    }
    window.requestAnimationFrame(() => stageHeadingRef.current?.focus());
  }, [sessionFocusKey]);

  const captureAuthority = useCallback(() => {
    if (!componentActiveRef.current) throw new DesignRequestDiscarded();
    if (!actorUserId) {
      onAccessDeniedRef.current();
      throw new DesignRequestDiscarded();
    }
    const parentCapture = captureRequestAuthorityRef.current;
    const parentAuthority = parentCapture?.();
    if (parentCapture && !parentAuthority) throw new DesignRequestDiscarded();
    flushPageMutations();
    const generation = componentGenerationRef.current;
    const hiddenGeneration = hiddenGenerationRef.current;
    const pageGeneration = pageAuthorityGenerationRef.current;
    const sameComponentAndParent = () => {
      flushPageMutations();
      return (
        componentActiveRef.current &&
        componentGenerationRef.current === generation &&
        !pageInvalidatedRef.current &&
        !document.documentElement.hasAttribute(
          "data-authenticated-principal-invalid",
        ) &&
        (parentAuthority?.() ?? true)
      );
    };
    return Object.assign(
      () => {
        flushPageMutations();
        return (
          sameComponentAndParent() &&
          document.visibilityState === "visible" &&
          hiddenGenerationRef.current === hiddenGeneration &&
          pageAuthorityGenerationRef.current === pageGeneration &&
          !document.documentElement.hasAttribute(
            "data-authenticated-page-stale",
          )
        );
      },
      {
        sameBoundary: sameComponentAndParent,
      },
    );
  }, [actorUserId, flushPageMutations]);

  const fetchDesign = useCallback(
    async (explicitCheck = false) => {
      if (recoveryRequiredRef.current && !explicitCheck)
        throw new DesignRequestDiscarded();
      if (
        uncertainOutcomeRef.current !== null &&
        !(
          explicitCheck &&
          uncertainOutcomeRef.current === "settled" &&
          !pendingCommandRef.current
        )
      )
        throw new DesignRequestDiscarded();
      const authority = captureAuthority();
      const commandGeneration = acceptedCommandGenerationRef.current;
      const isCurrent = () =>
        authority() &&
        acceptedCommandGenerationRef.current === commandGeneration;
      if (!isCurrent()) throw new DesignRequestDiscarded();
      const response = await fetch(`/api/cases/${caseId}/repair-plan-design`, {
        cache: "no-store",
        headers: { "X-Emorapy-Expected-Principal": actorUserId! },
      });
      if (response.status === 401) {
        if (presentation === "support" || componentActiveRef.current)
          (onSessionDeniedRef.current ?? onAccessDeniedRef.current)();
        throw new DesignResponseDenied();
      }
      if (response.redirected) {
        if (presentation === "support" || componentActiveRef.current)
          onAccessDeniedRef.current();
        throw new DesignResponseDenied();
      }
      if (!isCurrent()) {
        if (!response.ok) throw new DesignResponseDenied();
        throw new DesignRequestDiscarded();
      }
      const payload = (await response
        .json()
        .catch(() => ({}))) as Envelope<RepairPlanDesignReadModel> &
        ErrorPayload;
      if (!isCurrent()) {
        if (!response.ok) throw new DesignResponseDenied();
        throw new DesignRequestDiscarded();
      }
      if (!response.ok || !payload.data) {
        throw new Error(safeErrorMessage(payload.error?.code));
      }
      return { design: payload.data, isCurrent };
    },
    [actorUserId, captureAuthority, caseId, presentation],
  );

  const applyDesign = useCallback((nextDesign: RepairPlanDesignReadModel) => {
    setDesign(nextDesign);
    onDesignChangeRef.current?.(nextDesign);
  }, []);

  const applyRead = useCallback(
    (nextDesign: RepairPlanDesignReadModel) => {
      acceptedReadGenerationRef.current += 1;
      uncertainOutcomeRef.current = null;
      setUncertainOutcome(null);
      recoveryRequiredRef.current = false;
      setRecoveryRequired(false);
      applyDesign(nextDesign);
    },
    [applyDesign],
  );

  const refreshDesign = useCallback(
    async (explicitCheck = false) => {
      const result = await fetchDesign(explicitCheck);
      if (!result.isCurrent()) throw new DesignRequestDiscarded();
      applyRead(result.design);
      if (!commandErrorPending.current) setError(null);
      return result.design;
    },
    [applyRead, fetchDesign],
  );

  useEffect(() => {
    let cancelled = false;
    let refreshInFlight = false;
    let refreshRequested = false;
    let expiryTimer: number | null = null;
    let cancelGuardWait: (() => void) | null = null;

    function waitForGuard(
      boundary: CapturedAuthority,
      allowSupersession: boolean,
    ): Promise<boolean> {
      return new Promise((resolve) => {
        const root = document.documentElement;
        let finished = false;
        let observer: MutationObserver | null = null;
        const finish = (ready: boolean) => {
          if (finished) return;
          finished = true;
          observer?.disconnect();
          document.removeEventListener("visibilitychange", onVisibilityChange);
          cancelGuardWait = null;
          resolve(ready);
        };
        const onVisibilityChange = () => {
          if (document.visibilityState !== "visible") finish(false);
        };
        const check = (records: MutationRecord[] = []) => {
          const staleChanges = records.filter(
            (record) =>
              record.attributeName === "data-authenticated-page-stale",
          );
          const anotherGuard = staleChanges.some((_record, index) => {
            const next = staleChanges[index + 1];
            const nextValue = next
              ? next.oldValue
              : root.getAttribute("data-authenticated-page-stale");
            return nextValue !== null;
          });
          if (
            cancelled ||
            document.visibilityState !== "visible" ||
            !boundary.sameBoundary() ||
            root.hasAttribute("data-authenticated-principal-invalid") ||
            records.some(
              (record) =>
                record.attributeName === "data-authenticated-principal-invalid",
            ) ||
            (!allowSupersession && anotherGuard)
          ) {
            finish(false);
          } else if (!root.hasAttribute("data-authenticated-page-stale")) {
            finish(true);
          }
        };
        observer = new MutationObserver(check);
        observer.observe(root, {
          attributes: true,
          attributeOldValue: true,
          attributeFilter: [
            "data-authenticated-principal-invalid",
            "data-authenticated-page-stale",
          ],
        });
        cancelGuardWait = () => finish(false);
        document.addEventListener("visibilitychange", onVisibilityChange);
        check();
      });
    }

    async function refreshWhenActive(
      allowGuardSupersession = false,
    ): Promise<RepairPlanDesignReadModel | null> {
      if (cancelled || document.visibilityState !== "visible") {
        return null;
      }
      if (refreshInFlight) {
        refreshRequested = true;
        return null;
      }
      refreshInFlight = true;
      let boundary: CapturedAuthority | null = null;
      try {
        boundary = captureAuthority();
        // The page freshness guard runs in the same foreground event. Wait
        // until all synchronous event handlers have marked their boundary.
        await Promise.resolve();
        if (
          !boundary.sameBoundary() ||
          !(await waitForGuard(boundary, allowGuardSupersession))
        )
          return null;
        if (
          cancelled ||
          document.visibilityState !== "visible" ||
          !boundary.sameBoundary()
        )
          return null;
        // All events observed before dispatch are covered by this read.
        refreshRequested = false;
        const result = await fetchDesign();
        if (!cancelled && result.isCurrent()) {
          applyRead(result.design);
          if (!commandErrorPending.current) setError(null);
          return result.design;
        }
      } catch (refreshError: unknown) {
        if (refreshError instanceof DesignResponseDenied)
          refreshRequested = false;
        if (!cancelled && !(refreshError instanceof DesignRequestDiscarded)) {
          refreshRequested = false;
          setError(
            refreshError instanceof Error
              ? refreshError.message
              : safeErrorMessage(undefined),
          );
        }
      } finally {
        refreshInFlight = false;
        if (
          refreshRequested &&
          !cancelled &&
          document.visibilityState === "visible" &&
          boundary?.sameBoundary()
        ) {
          refreshRequested = false;
          void refreshWhenActive();
        }
      }
      return null;
    }

    const sessionExpiryTimestamp = sessionExpiresAt
      ? Date.parse(sessionExpiresAt)
      : NaN;

    const scheduleExpiryRefresh = (delay: number) => {
      expiryTimer = window.setTimeout(
        () => {
          void refreshAtExpiry();
        },
        Math.max(0, delay),
      );
    };

    const refreshAtExpiry = async () => {
      if (cancelled) return;
      if (refreshInFlight) {
        scheduleExpiryRefresh(250);
        return;
      }
      const nextDesign = await refreshWhenActive(true);
      if (cancelled) return;
      const nextSession = nextDesign?.currentSession;
      const nextSessionExpiresAt = nextSession
        ? Date.parse(nextSession.expiresAt)
        : NaN;
      if (
        nextSession?.id === sessionId &&
        Number.isFinite(nextSessionExpiresAt) &&
        nextSessionExpiresAt > Date.now()
      ) {
        scheduleExpiryRefresh(
          Math.min(1_000, Math.max(250, nextSessionExpiresAt - Date.now())),
        );
      }
    };

    if (sessionId && Number.isFinite(sessionExpiryTimestamp)) {
      scheduleExpiryRefresh(sessionExpiryTimestamp - Date.now());
    }

    const handleFocus = () => void refreshWhenActive();
    const handlePopState = () => void refreshWhenActive();
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void refreshWhenActive();
      } else {
        refreshRequested = false;
      }
    };

    requestRefreshRef.current = () => void refreshWhenActive();
    window.addEventListener("focus", handleFocus);
    window.addEventListener("popstate", handlePopState);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      cancelled = true;
      requestRefreshRef.current = null;
      cancelGuardWait?.();
      if (expiryTimer !== null) window.clearTimeout(expiryTimer);
      window.removeEventListener("focus", handleFocus);
      window.removeEventListener("popstate", handlePopState);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [applyRead, captureAuthority, fetchDesign, sessionExpiresAt, sessionId]);

  useEffect(() => {
    if (refreshKey === undefined) return;
    if (refreshKeyRef.current === refreshKey) return;
    refreshKeyRef.current = refreshKey;
    requestRefreshRef.current?.();
  }, [refreshKey]);

  function idempotencyKey(path: string, body: object) {
    const fingerprint = JSON.stringify({ path, body });
    if (operationRef.current?.fingerprint === fingerprint) {
      return operationRef.current.key;
    }
    const operation = {
      fingerprint,
      key: `repair_plan_design_${crypto.randomUUID()}`,
    };
    operationRef.current = operation;
    return operation.key;
  }

  async function execute(
    action: string,
    method: CommandMethod,
    path: string,
    body: object,
    successMessage: string,
  ) {
    if (recoveryRequiredRef.current || pendingCommandRef.current) return;
    let isCurrent: CapturedAuthority;
    try {
      isCurrent = captureAuthority();
      if (!isCurrent()) return;
    } catch (error) {
      if (error instanceof DesignRequestDiscarded) return;
      throw error;
    }
    commandErrorPending.current = false;
    pendingCommandRef.current = isCurrent;
    const acceptedReadsAtDispatch = acceptedReadGenerationRef.current;
    setBusyAction(action);
    setNotice(null);
    setError(null);
    try {
      let response: Response;
      try {
        response = await fetch(path, {
          method,
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": idempotencyKey(path, body),
            "X-Emorapy-Expected-Principal": actorUserId!,
          },
          body: JSON.stringify(body),
        });
      } catch {
        if (isCurrent.sameBoundary()) markUncertainOutcome("unknown");
        return;
      }
      if (response.status === 401) {
        if (presentation === "support" || componentActiveRef.current)
          (onSessionDeniedRef.current ?? onAccessDeniedRef.current)();
        return;
      }
      if (response.redirected) {
        if (presentation === "support" || componentActiveRef.current)
          onAccessDeniedRef.current();
        return;
      }
      if (!isCurrent()) {
        if (isCurrent.sameBoundary())
          markUncertainOutcome(response.status === 200 ? "settled" : "unknown");
        return;
      }
      if ((response.ok && response.status !== 200) || response.status >= 500) {
        markUncertainOutcome("unknown");
        return;
      }
      const payload = (await response
        .json()
        .catch(() => ({}))) as Envelope<RepairPlanDesignReadModel> &
        ErrorPayload;
      if (!isCurrent()) {
        if (isCurrent.sameBoundary())
          markUncertainOutcome(response.status === 200 ? "settled" : "unknown");
        return;
      }
      if (response.status === 200 && !payload.data) {
        markUncertainOutcome("settled");
        return;
      }
      if (!response.ok || !payload.data) {
        if (["stale_version", "expired"].includes(payload.error?.code ?? "")) {
          await refreshDesign();
          if (!isCurrent()) return;
        }
        throw new Error(safeErrorMessage(payload.error?.code));
      }
      // The command HTTP phase is complete; any following readback has its
      // own recovery lock and must not be treated as an in-flight command.
      pendingCommandRef.current = null;
      operationRef.current = null;
      acceptedCommandGenerationRef.current += 1;
      if (acceptedReadGenerationRef.current === acceptedReadsAtDispatch) {
        applyDesign(payload.data);
        setNotice(successMessage);
      } else {
        recoveryRequiredRef.current = true;
        setRecoveryRequired(true);
        try {
          const result = await fetchDesign(true);
          if (!result.isCurrent()) throw new DesignRequestDiscarded();
          applyRead(result.design);
          setError(null);
        } catch {
          if (isCurrent() && recoveryRequiredRef.current) {
            setError(unconfirmedPlanningState);
          }
        }
      }
    } catch (commandError: unknown) {
      if (commandError instanceof DesignRequestDiscarded || !isCurrent())
        return;
      commandErrorPending.current = true;
      setError(
        commandError instanceof Error
          ? commandError.message
          : safeErrorMessage(undefined),
      );
    } finally {
      pendingCommandRef.current = null;
      setBusyAction(null);
    }
  }

  async function checkCurrentPlanningState() {
    if (
      pendingCommandRef.current ||
      uncertainOutcomeRef.current === "unknown" ||
      uncertainOutcomeRef.current === "pending"
    )
      return;
    setBusyAction("check-current");
    try {
      await refreshDesign(true);
    } catch (checkError: unknown) {
      if (!(checkError instanceof DesignRequestDiscarded)) {
        setError(unconfirmedPlanningState);
      }
    } finally {
      setBusyAction(null);
    }
  }

  function startDesign() {
    if (!design?.startContext) return;
    void execute(
      "start",
      "POST",
      `/api/cases/${caseId}/repair-plan-design-sessions`,
      design.startContext,
      "The shared planning session is open. Your private step is ready.",
    );
  }

  function saveFit(disposition: "use_fit" | "use_general_set") {
    if (!session) return;
    void execute(
      "fit",
      "PUT",
      `/api/cases/${caseId}/repair-plan-design-sessions/${session.id}/fit`,
      {
        expectedSessionVersion: session.version,
        expectedFitVersion: session.actorFit?.version ?? 0,
        action: "set",
        expectedPublicEffectNoticeVersion:
          repairPlanFitPublicEffectNoticeVersion,
        fitDisposition:
          disposition === "use_fit"
            ? { disposition, fit: fitForm }
            : { disposition, fit: null },
      },
      "Your private planning preference was saved. No partner choice, timing, or reason is shown.",
    );
  }

  function withdrawFit() {
    if (!session?.actorFit) return;
    void execute(
      "withdraw-fit",
      "PUT",
      `/api/cases/${caseId}/repair-plan-design-sessions/${session.id}/fit`,
      {
        expectedSessionVersion: session.version,
        expectedFitVersion: session.actorFit.version,
        action: "withdraw",
      },
      "Your private fit was withdrawn. The shared Room remains available.",
    );
  }

  function finalizeCandidates() {
    if (!session) return;
    const alternative = session.state === "refinement_requested";
    void execute(
      alternative ? "finalize-alternative" : "finalize-candidates",
      "POST",
      `/api/cases/${caseId}/repair-plan-design-sessions/${session.id}/candidate-sets`,
      {
        expectedSessionVersion: session.version,
        expectedCandidateSetVersion: alternative
          ? session.candidateSetVersion
          : null,
      },
      alternative
        ? "One bounded alternative set is ready for private choice."
        : "The same reviewed options are now available for private choice.",
    );
  }

  function submitBallot() {
    if (!session || !session.candidateSetVersion || !preferredCandidateId) {
      return;
    }
    void execute(
      "ballot",
      "PUT",
      `/api/cases/${caseId}/repair-plan-design-sessions/${session.id}/ballot`,
      {
        expectedSessionVersion: session.version,
        expectedCandidateSetVersion: session.candidateSetVersion,
        expectedBallotVersion: session.actorBallot?.version ?? 0,
        preferredCandidateId,
        openToCandidateId,
      },
      "Your private ballot was saved. Only a common choice can become visible.",
    );
  }

  function requestRefinement() {
    if (!session || !session.candidateSetVersion) return;
    void execute(
      "refinement",
      "POST",
      `/api/cases/${caseId}/repair-plan-design-sessions/${session.id}/refinement`,
      {
        expectedSessionVersion: session.version,
        expectedCandidateSetVersion: session.candidateSetVersion,
        expectedRefinementVersion: session.actorRefinement?.version ?? 0,
      },
      "Your request for a bounded alternative was saved privately.",
    );
  }

  function proposeDraft() {
    if (
      !session ||
      !draftForm ||
      !session.candidateSetVersion ||
      draftForm.voluntaryRoles.length !== 2 ||
      draftForm.actionSequence.length < 1
    ) {
      return;
    }
    void execute(
      session.draft ? "revise-draft" : "propose-draft",
      "POST",
      `/api/cases/${caseId}/repair-plan-design-sessions/${session.id}/drafts`,
      {
        expectedSessionVersion: session.version,
        expectedCandidateSetVersion: session.candidateSetVersion,
        expectedDraftVersion: session.draft?.version ?? 0,
        ...draftForm,
      },
      session.draft
        ? "The draft was revised. Any earlier confirmation must be reviewed again."
        : "The shared draft is ready for both people to review privately.",
    );
  }

  function confirmDraft() {
    if (!session?.draft) return;
    void execute(
      "confirm-draft",
      "PUT",
      `/api/cases/${caseId}/repair-plan-design-sessions/${session.id}/confirmation`,
      {
        expectedSessionVersion: session.version,
        expectedDraftVersion: session.draft.version,
      },
      "Your confirmation was saved privately. The Plan becomes active only after both people confirm this exact draft.",
    );
  }

  function continueWithoutPlan() {
    if (!session) return;
    void execute(
      "continue-without-plan",
      "POST",
      `/api/cases/${caseId}/repair-plan-design-sessions/${session.id}/continue-without-plan`,
      { expectedSessionVersion: session.version },
      "The planning session ended without a Plan. Ordinary conversation remains available.",
    );
  }

  function updateDraftField(
    field: Exclude<keyof DraftForm, "actionSequence" | "voluntaryRoles">,
    value: string,
  ) {
    if (!draftForm) return;
    setDraftState({
      key: draftSyncKey,
      value: { ...draftForm, [field]: value },
    });
  }

  function updateDraftStep(index: number, value: string) {
    if (!draftForm) return;
    const actionSequence = [...draftForm.actionSequence];
    actionSequence[index] = value;
    setDraftState({
      key: draftSyncKey,
      value: { ...draftForm, actionSequence },
    });
  }

  function updateDraftRole(index: number, value: string) {
    if (!draftForm) return;
    const voluntaryRoles = draftForm.voluntaryRoles.map((role, roleIndex) =>
      roleIndex === index ? { ...role, action: value } : role,
    );
    setDraftState({
      key: draftSyncKey,
      value: { ...draftForm, voluntaryRoles },
    });
  }

  function addDraftStep() {
    if (!draftForm || draftForm.actionSequence.length >= 8) return;
    setDraftState({
      key: draftSyncKey,
      value: {
        ...draftForm,
        actionSequence: [...draftForm.actionSequence, ""],
      },
    });
  }

  function removeDraftStep(index: number) {
    if (!draftForm || draftForm.actionSequence.length <= 1) return;
    setDraftState({
      key: draftSyncKey,
      value: {
        ...draftForm,
        actionSequence: draftForm.actionSequence.filter(
          (_, stepIndex) => stepIndex !== index,
        ),
      },
    });
  }

  if (design.readiness === "temporarily_unavailable" && !recoveryRequired) {
    return (
      <section
        className={styles.designSurface}
        data-presentation={presentation}
      >
        <p className={styles.designStatus} role="status">
          Planning support is temporarily unavailable. The permitted Room
          conversation remains available.
        </p>
      </section>
    );
  }

  const currentDesign = design;
  const canContinue = Boolean(
    session?.availableActions.includes("continue_without_repair_plan"),
  );
  const overlapCandidates =
    session?.resolution?.candidateIds
      .map((candidateId) =>
        session ? candidateFor(session, candidateId) : undefined,
      )
      .filter((candidate): candidate is NonNullable<typeof candidate> =>
        Boolean(candidate),
      ) ?? [];
  const isBusy = busyAction !== null || recoveryRequired;
  const hasTwoParticipants = participants.length >= 2;

  function renderFitStage() {
    if (!session || session.state !== "repair_fit_open") return null;
    const canSaveFit = session.availableActions.some((action) =>
      ["set_repair_plan_fit", "replace_repair_plan_fit"].includes(action),
    );
    const canWithdraw = session.availableActions.includes(
      "withdraw_repair_plan_fit",
    );
    const canFinalize = session.availableActions.includes(
      "finalize_repair_plan_candidates",
    );
    return (
      <section
        className={styles.designStage}
        aria-labelledby={`${fitId}-title`}
      >
        <div className={styles.designStageHeading}>
          <span className={styles.designStep} aria-current="step">
            01
          </span>
          <div>
            <h3 ref={stageHeadingRef} id={`${fitId}-title`} tabIndex={-1}>
              Choose your private fit
            </h3>
            <p>
              These answers stay in your private lane. They are used only for
              this planning session and are not shown to the other person.
            </p>
          </div>
        </div>

        <div className={styles.designPrivacyNote} role="note">
          <strong>What the Room can show</strong>
          <span>
            Only the same safe public options can later be shown to both people.
            No fit value, reason, edit, or waiting detail is disclosed.
          </span>
        </div>

        <form
          className={styles.fitForm}
          onSubmit={(event) => {
            event.preventDefault();
            if (canSaveFit) saveFit("use_fit");
          }}
        >
          <fieldset disabled={isBusy || !canSaveFit}>
            <legend>Optional boundaries for this one session</legend>
            <div className={styles.fitGrid}>
              {fitFieldDefinitions.map((field) => (
                <label htmlFor={`${fitId}-${field.key}`} key={field.key}>
                  <span>{field.label}</span>
                  <select
                    id={`${fitId}-${field.key}`}
                    value={fitForm[field.key]}
                    onChange={(event) =>
                      setFitState({
                        key: fitSyncKey,
                        value: {
                          ...fitForm,
                          [field.key]: event.target.value,
                        } as FitForm,
                      })
                    }
                  >
                    {field.options.map((option) => (
                      <option key={option} value={option}>
                        {formatOptionLabel(option)}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </fieldset>
          <div className={styles.designActions}>
            <button
              className={styles.primaryButton}
              type="submit"
              disabled={isBusy || !canSaveFit}
            >
              {busyAction === "fit" ? "Saving…" : "Use my private fit"}
            </button>
            <button
              className={styles.secondaryButton}
              type="button"
              disabled={isBusy || !canSaveFit}
              onClick={() => saveFit("use_general_set")}
            >
              Use the reviewed general options
            </button>
            {canWithdraw ? (
              <button
                className={styles.quietButton}
                type="button"
                disabled={isBusy}
                onClick={withdrawFit}
              >
                Withdraw my fit
              </button>
            ) : null}
          </div>
        </form>

        {session.actorFit ? (
          <p className={styles.designSaved} role="status">
            Your current choice is saved privately as “
            {session.actorFit.disposition === "use_fit"
              ? "private fit"
              : "reviewed general options"}
            ”. You can replace it before the shared options are prepared.
          </p>
        ) : null}

        {canFinalize ? (
          <div className={styles.designNextAction}>
            <p>
              When you are ready, ask the service to prepare the same reviewed
              public options for both people.
            </p>
            <button
              className={styles.primaryButton}
              type="button"
              disabled={isBusy}
              onClick={finalizeCandidates}
            >
              {busyAction === "finalize-candidates"
                ? "Preparing…"
                : "Prepare shared options"}
            </button>
          </div>
        ) : null}
      </section>
    );
  }

  function renderBallotStage() {
    if (!session || session.state !== "ballot_open") return null;
    const canSubmit = session.availableActions.some((action) =>
      ["submit_repair_plan_ballot", "replace_repair_plan_ballot"].includes(
        action,
      ),
    );
    return (
      <section
        className={styles.designStage}
        aria-labelledby={`${fitId}-ballot`}
      >
        <div className={styles.designStageHeading}>
          <span className={styles.designStep} aria-current="step">
            02
          </span>
          <div>
            <h3 ref={stageHeadingRef} id={`${fitId}-ballot`} tabIndex={-1}>
              Choose privately from the shared options
            </h3>
            <p>
              Mark one preferred option and, if useful, one option you are open
              to. Your ballot stays private until a common option can be shown.
            </p>
          </div>
        </div>

        <div className={styles.candidateGrid}>
          {session.candidates.map((candidate, index) => {
            const preferred = preferredCandidateId === candidate.id;
            const openTo = openToCandidateId === candidate.id;
            return (
              <article
                className={styles.candidateCard}
                data-selected={preferred || openTo || undefined}
                data-testid="repair-plan-candidate"
                key={candidate.id}
              >
                <span className={styles.candidateNumber}>0{index + 1}</span>
                <h4>{candidate.title}</h4>
                <p>{candidate.description}</p>
                <dl className={styles.candidateFacts}>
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
                <div className={styles.voteActions}>
                  <button
                    type="button"
                    aria-label={
                      preferred
                        ? `Preferred ✓ — ${candidate.title}`
                        : `Mark preferred — ${candidate.title}`
                    }
                    aria-pressed={preferred}
                    disabled={isBusy || !canSubmit}
                    onClick={() => {
                      setBallotState({
                        key: ballotSyncKey,
                        value: {
                          preferredCandidateId: candidate.id,
                          openToCandidateId: openTo ? null : openToCandidateId,
                        },
                      });
                    }}
                  >
                    {preferred ? "Preferred ✓" : "Mark preferred"}
                  </button>
                  <button
                    type="button"
                    aria-label={
                      openTo
                        ? `Open to ✓ — ${candidate.title}`
                        : `Mark open to — ${candidate.title}`
                    }
                    aria-pressed={openTo}
                    disabled={isBusy || !canSubmit}
                    onClick={() => {
                      setBallotState({
                        key: ballotSyncKey,
                        value: {
                          preferredCandidateId: preferred
                            ? ""
                            : preferredCandidateId,
                          openToCandidateId: openTo ? null : candidate.id,
                        },
                      });
                    }}
                  >
                    {openTo ? "Open to ✓" : "Mark open to"}
                  </button>
                </div>
              </article>
            );
          })}
        </div>

        <div className={styles.designActions}>
          <button
            className={styles.primaryButton}
            type="button"
            disabled={isBusy || !canSubmit || !preferredCandidateId}
            onClick={submitBallot}
          >
            {busyAction === "ballot"
              ? "Saving…"
              : session.actorBallot
                ? "Replace my private choice"
                : "Save my private choice"}
          </button>
          {openToCandidateId ? (
            <button
              className={styles.quietButton}
              type="button"
              disabled={isBusy || !canSubmit}
              onClick={() =>
                setBallotState({
                  key: ballotSyncKey,
                  value: { preferredCandidateId, openToCandidateId: null },
                })
              }
            >
              Remove open-to option
            </button>
          ) : null}
        </div>
        {session.actorBallot ? (
          <p className={styles.designSaved} role="status">
            Your latest ballot is saved privately. A common option is the only
            ballot result that can become visible.
          </p>
        ) : null}
      </section>
    );
  }

  function renderDraftEditor() {
    if (!session || !draftForm || !hasTwoParticipants) {
      return (
        <p className={styles.designStatus} role="status">
          The shared draft editor is waiting for the two current Room
          participants to be available.
        </p>
      );
    }
    const canSaveDraft = session.availableActions.some((action) =>
      ["propose_repair_plan_draft", "revise_repair_plan_draft"].includes(
        action,
      ),
    );
    const candidateChoices =
      session.resolution?.kind === "overlap"
        ? session.resolution.candidateIds
            .map((candidateId) => candidateFor(session, candidateId))
            .filter((candidate): candidate is NonNullable<typeof candidate> =>
              Boolean(candidate),
            )
        : session.candidates;
    return (
      <form
        className={styles.draftForm}
        onSubmit={(event) => {
          event.preventDefault();
          if (canSaveDraft) proposeDraft();
        }}
      >
        <fieldset disabled={isBusy || !canSaveDraft}>
          <legend>One exact shared draft</legend>
          <label>
            <span>Shared option</span>
            <select
              value={draftForm.selectedCandidateId}
              onChange={(event) =>
                updateDraftField("selectedCandidateId", event.target.value)
              }
            >
              {candidateChoices.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.title}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Objective</span>
            <textarea
              value={draftForm.objective}
              onChange={(event) =>
                updateDraftField("objective", event.target.value)
              }
              rows={3}
            />
          </label>
          <fieldset className={styles.nestedFieldset}>
            <legend>Action sequence</legend>
            {draftForm.actionSequence.map((step, index) => (
              <div className={styles.sequenceRow} key={`${index}-${step}`}>
                <label>
                  <span>Step {index + 1}</span>
                  <input
                    value={step}
                    onChange={(event) =>
                      updateDraftStep(index, event.target.value)
                    }
                  />
                </label>
                <button
                  className={styles.quietButton}
                  type="button"
                  aria-label={`Remove step ${index + 1}`}
                  disabled={
                    isBusy ||
                    !canSaveDraft ||
                    draftForm.actionSequence.length <= 1
                  }
                  onClick={() => removeDraftStep(index)}
                >
                  Remove
                </button>
              </div>
            ))}
            <button
              className={styles.quietButton}
              type="button"
              disabled={
                isBusy || !canSaveDraft || draftForm.actionSequence.length >= 8
              }
              onClick={addDraftStep}
            >
              Add a step
            </button>
          </fieldset>
          <fieldset className={styles.nestedFieldset}>
            <legend>Voluntary roles</legend>
            {draftForm.voluntaryRoles.map((role, index) => {
              const participant = participants.find(
                (candidate) => candidate.id === role.participantUserId,
              );
              return (
                <label key={role.participantUserId}>
                  <span>{participant?.displayName ?? "Participant"}</span>
                  <input
                    value={role.action}
                    onChange={(event) =>
                      updateDraftRole(index, event.target.value)
                    }
                  />
                </label>
              );
            })}
          </fieldset>
          <div className={styles.draftGrid}>
            {(
              [
                ["timeBand", "Time band"],
                ["locationMode", "Location or mode"],
                ["stopCondition", "Stop condition"],
                ["fallback", "Fallback"],
                ["reviewCondition", "Review condition"],
                ["evidenceLimitation", "Evidence limitation"],
              ] as const
            ).map(([field, label]) => (
              <label key={field}>
                <span>{label}</span>
                <textarea
                  value={draftForm[field]}
                  onChange={(event) =>
                    updateDraftField(field, event.target.value)
                  }
                  rows={field === "evidenceLimitation" ? 3 : 2}
                />
              </label>
            ))}
          </div>
        </fieldset>
        <div className={styles.designActions}>
          <button
            className={styles.primaryButton}
            type="submit"
            disabled={isBusy || !canSaveDraft}
          >
            {busyAction === "propose-draft" || busyAction === "revise-draft"
              ? "Saving…"
              : session.draft
                ? "Revise shared draft"
                : "Propose shared draft"}
          </button>
          {session.draft?.actorConfirmed ? (
            <p className={styles.designSaved} role="status">
              Your confirmation is saved privately. A revision will require you
              to review the exact draft again.
            </p>
          ) : null}
          {session.draft &&
          session.availableActions.includes("confirm_repair_plan_draft") ? (
            <button
              className={styles.secondaryButton}
              type="button"
              disabled={isBusy}
              onClick={confirmDraft}
            >
              {busyAction === "confirm-draft"
                ? "Saving…"
                : "Confirm this exact draft privately"}
            </button>
          ) : null}
        </div>
      </form>
    );
  }

  function renderSession() {
    if (!session) return null;
    const sourceLabel =
      session.sourceBasis.kind === "active_agreement"
        ? `active Agreement v${session.sourceBasis.activeAgreementVersion}`
        : session.sourceBasis.latestAgreementVersion === 0
          ? "explicit unresolved Agreement stage"
          : `unresolved Agreement stage after v${session.sourceBasis.latestAgreementVersion}`;
    return (
      <section
        className={styles.designSession}
        aria-labelledby={`${fitId}-session-title`}
      >
        <div className={styles.designSessionHeader}>
          <div>
            <p className={styles.designEyebrow}>Current shared session</p>
            <h3 id={`${fitId}-session-title`}>
              {sessionStateLabels[session.state]}
            </h3>
          </div>
          <span className={styles.designSessionVersion}>
            Session v{session.version}
          </span>
        </div>
        <p className={styles.designSourceBasis}>
          Shared authority: {sourceLabel}. This names the shared source only; it
          does not expose either person&apos;s private decision.
        </p>
        <p className={styles.designExpiry}>
          This session is available until {formatDate(session.expiresAt)}. You
          can leave it without giving a reason.
        </p>

        {renderFitStage()}
        {renderBallotStage()}

        {session.state === "overlap_resolved" && session.resolution ? (
          <section
            className={styles.designStage}
            aria-labelledby={`${fitId}-resolution`}
          >
            <div className={styles.designStageHeading}>
              <span className={styles.designStep} aria-current="step">
                03
              </span>
              <div>
                <h3
                  ref={stageHeadingRef}
                  id={`${fitId}-resolution`}
                  tabIndex={-1}
                >
                  {session.resolution.kind === "overlap"
                    ? "A common option can be seen"
                    : "No common option was found"}
                </h3>
                <p>
                  {session.resolution.kind === "overlap"
                    ? "Only the option or options selected positively by both people are shown. A common choice is interest, not proof that a Plan will work."
                    : "No option was selected positively by both people in this set. Nothing is treated as a failure, and ordinary conversation remains available."}
                </p>
              </div>
            </div>
            {session.resolution.kind === "overlap" ? (
              <div className={styles.overlapList}>
                {overlapCandidates.map((candidate) => (
                  <article className={styles.overlapCard} key={candidate.id}>
                    <h4>{candidate.title}</h4>
                    <p>{candidate.description}</p>
                  </article>
                ))}
              </div>
            ) : (
              <div className={styles.designNextAction}>
                <p>
                  One bounded alternative set can be considered only if both
                  people request it privately. No request count or partner
                  status is shown.
                </p>
                {session.actorRefinement ? (
                  <p className={styles.designSaved} role="status">
                    Your request is saved privately for this candidate set.
                  </p>
                ) : null}
                {session.availableActions.includes(
                  "request_repair_plan_refinement",
                ) ? (
                  <button
                    className={styles.secondaryButton}
                    type="button"
                    disabled={isBusy}
                    onClick={requestRefinement}
                  >
                    {busyAction === "refinement"
                      ? "Saving…"
                      : "Request one bounded alternative"}
                  </button>
                ) : null}
              </div>
            )}
            {session.resolution.kind === "overlap" ? renderDraftEditor() : null}
          </section>
        ) : null}

        {session.state === "refinement_requested" ? (
          <section
            className={styles.designStage}
            aria-labelledby={`${fitId}-alternative`}
          >
            <div className={styles.designStageHeading}>
              <span className={styles.designStep} aria-current="step">
                03
              </span>
              <div>
                <h3
                  ref={stageHeadingRef}
                  id={`${fitId}-alternative`}
                  tabIndex={-1}
                >
                  Prepare one bounded alternative
                </h3>
                <p>
                  The alternative uses the same reviewed rules and remains
                  limited to one additional public option set.
                </p>
              </div>
            </div>
            <button
              className={styles.primaryButton}
              type="button"
              disabled={
                isBusy ||
                !session.availableActions.includes(
                  "finalize_repair_plan_alternative",
                )
              }
              onClick={finalizeCandidates}
            >
              {busyAction === "finalize-alternative"
                ? "Preparing…"
                : "Prepare the bounded alternative"}
            </button>
          </section>
        ) : null}

        {isDraftState(session.state) ? (
          <section
            className={styles.designStage}
            aria-labelledby={`${fitId}-draft`}
          >
            <div className={styles.designStageHeading}>
              <span className={styles.designStep} aria-current="step">
                04
              </span>
              <div>
                <h3 ref={stageHeadingRef} id={`${fitId}-draft`} tabIndex={-1}>
                  {session.state === "draft_open"
                    ? "Draft one small shared experiment"
                    : "Review and confirm the exact draft"}
                </h3>
                <p>
                  The draft is a proposal, not a winner or a promise. Both
                  people can revise, confirm, or leave it.
                </p>
              </div>
            </div>
            {renderDraftEditor()}
          </section>
        ) : null}

        {canContinue ? (
          <div className={styles.designExit}>
            <button
              className={styles.quietButton}
              type="button"
              disabled={isBusy}
              onClick={continueWithoutPlan}
            >
              {busyAction === "continue-without-plan"
                ? "Leaving…"
                : "Continue without a Plan"}
            </button>
            <a href={roomHref}>Return to ordinary conversation</a>
          </div>
        ) : null}
      </section>
    );
  }

  function renderActivePlan() {
    if (!currentDesign.activePlan) return null;
    const plan = currentDesign.activePlan;
    return (
      <section
        className={styles.activePlan}
        aria-labelledby={`${fitId}-active`}
      >
        <p className={styles.designEyebrow}>Current canonical Plan</p>
        <h3 ref={stageHeadingRef} id={`${fitId}-active`} tabIndex={-1}>
          {plan.candidate.title}
        </h3>
        <p>{plan.candidate.description}</p>
        <dl className={styles.candidateFacts}>
          <div>
            <dt>Purpose</dt>
            <dd>{plan.candidate.repairPurpose}</dd>
          </div>
          <div>
            <dt>Shape</dt>
            <dd>
              {plan.candidate.duration} · {plan.candidate.locationMode}
            </dd>
          </div>
        </dl>
        <p className={styles.designLimitation}>
          This is the exact shared Plan record. It is not evidence that the
          relationship is repaired.
        </p>
        <a className={styles.secondaryButton} href={roomHref}>
          Return to conversation
        </a>
      </section>
    );
  }

  function renderHistory() {
    if (currentDesign.history.length === 0) return null;
    return (
      <details className={styles.designHistory}>
        <summary>Earlier planning sessions</summary>
        <ul>
          {currentDesign.history.map((item) => (
            <li key={item.id}>
              <strong>{historyStateLabels[item.state]}</strong>
              <span>
                {formatDate(item.createdAt)} · resolved{" "}
                {formatDate(item.resolvedAt)}
              </span>
            </li>
          ))}
        </ul>
      </details>
    );
  }

  return (
    <section
      className={styles.designSurface}
      data-presentation={presentation}
      data-testid="repair-plan-design"
      aria-labelledby={headingId}
    >
      <header className={styles.designHero}>
        <p className={styles.designEyebrow}>Shared Repair Plan co-design</p>
        <h2 id={headingId}>Choose a next step together</h2>
        <p>
          The Room uses the same reviewed options for both people. Your private
          choices stay private; only a common public effect can be revealed.
        </p>
      </header>

      {notice ? (
        <p className={styles.designNotice} role="status" aria-live="polite">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p className={styles.designError} role="alert">
          {error}
        </p>
      ) : null}
      {recoveryRequired ? (
        <div className={styles.designActions}>
          {uncertainOutcome === "unknown" ? (
            <p className={styles.designStatus} role="status">
              The result is unconfirmed. Keep this page open and do not repeat
              the change.
            </p>
          ) : error !== unconfirmedPlanningState ? (
            <p className={styles.designStatus} role="status">
              {unconfirmedPlanningState}
            </p>
          ) : null}
          {uncertainOutcome !== "unknown" ? (
            <button
              className={styles.secondaryButton}
              type="button"
              disabled={busyAction !== null}
              onClick={() => void checkCurrentPlanningState()}
            >
              {busyAction === "check-current"
                ? "Checking…"
                : "Check current planning state"}
            </button>
          ) : null}
        </div>
      ) : null}

      {!session && design.startContext ? (
        <section
          className={styles.designStage}
          aria-labelledby={`${fitId}-start`}
        >
          <div className={styles.designStageHeading}>
            <span className={styles.designStep} aria-current="step">
              01
            </span>
            <div>
              <h3 ref={stageHeadingRef} id={`${fitId}-start`} tabIndex={-1}>
                Open a private planning step
              </h3>
              <p>
                This is optional. Opening it does not send a message, reveal a
                private answer, or create a Plan.
              </p>
            </div>
          </div>
          <div className={styles.designActions}>
            <button
              className={styles.primaryButton}
              type="button"
              disabled={isBusy}
              onClick={startDesign}
            >
              {busyAction === "start"
                ? "Opening…"
                : "Review the shared options privately"}
            </button>
            <a className={styles.quietLink} href={roomHref}>
              Continue ordinary conversation
            </a>
          </div>
        </section>
      ) : null}

      {!session &&
      !design.startContext &&
      design.readiness === "shared_source_not_ready" ? (
        <section
          className={styles.designStage}
          aria-labelledby={`${fitId}-not-ready`}
        >
          <h3 id={`${fitId}-not-ready`}>The shared source is not ready yet</h3>
          <p>
            The optional planning step can open after the current shared
            Agreement stage is ready. No hidden private answer is blocking this
            Room.
          </p>
          <a className={styles.quietLink} href={roomHref}>
            Continue ordinary conversation
          </a>
        </section>
      ) : null}

      {session ? renderSession() : null}
      {renderActivePlan()}
      {renderHistory()}

      {!session &&
      !currentDesign.activePlan &&
      currentDesign.history.length === 0 &&
      !currentDesign.startContext &&
      currentDesign.readiness === "co_design_available" ? (
        <p className={styles.designStatus} role="status">
          No planning session is currently open. Ordinary conversation remains
          available.
        </p>
      ) : null}
    </section>
  );
}
