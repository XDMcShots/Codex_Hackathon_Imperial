"use client";

import { useRef, useState, type MutableRefObject } from "react";

import type { CapsuleClaimType } from "@/shared/contracts/context-capsule";
import type { RoomReadModel } from "@/shared/contracts/room";

export type SharedSourceCommandBoundary = Readonly<{
  claimId: string;
  sourceVersion: number;
  sourceCapsuleVersion: number;
}>;

type SharedSourceChange =
  | Readonly<{
      action: "correct";
      exactText: string;
      claimType: CapsuleClaimType;
    }>
  | Readonly<{ action: "withdraw" }>;

type ConfirmedSourceChange = Readonly<{
  operationId: string;
  roomVersion: number;
  action: "corrected" | "withdrawn";
}>;

type SourceAttempt = Readonly<{
  actorId: string;
  caseId: string;
  roomId: string;
  source: SharedSourceCommandBoundary;
  body: SharedSourceChange &
    Readonly<{
      expectedClaimVersion: number;
      expectedSourceCapsuleVersion: number;
      expectedRoomVersion: number;
    }>;
  key: string;
  accessGeneration: number;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

function isIsoTimestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value;
}

function isLifecycleDenial(code: string | undefined) {
  return [
    "case_closed",
    "relationship_unlinked",
    "safety_hold",
    "relationship_paused",
  ].includes(code ?? "");
}

function readConfirmedSourceChange(
  payload: unknown,
  source: SharedSourceCommandBoundary,
  change: SharedSourceChange,
  expectedRoomVersion: number,
  query = false,
): ConfirmedSourceChange | null {
  if (!isRecord(payload) || !isRecord(payload.data)) {
    return null;
  }
  const envelope = payload.data;
  if (query && envelope.state !== "matched") return null;
  const data = query ? envelope.change : envelope;
  const receipt = query ? envelope.receipt : payload.receipt;
  if (!isRecord(data) || !isRecord(receipt)) return null;
  const expectedAction =
    change.action === "correct" ? "corrected" : "withdrawn";
  const expectedCapsuleVersion =
    source.sourceCapsuleVersion + (change.action === "correct" ? 1 : 0);
  if (
    !isUuid(data.operationId) ||
    data.action !== expectedAction ||
    data.claimId !== source.claimId ||
    !isPositiveInteger(data.claimVersion) ||
    data.claimVersion !== source.sourceVersion + 1 ||
    !isPositiveInteger(data.sourceCapsuleVersion) ||
    data.sourceCapsuleVersion !== expectedCapsuleVersion ||
    !isPositiveInteger(data.roomVersion) ||
    data.roomVersion !== expectedRoomVersion + 1 ||
    typeof data.invalidatedFrame !== "boolean" ||
    typeof data.invalidatedInterventionCount !== "number" ||
    !Number.isSafeInteger(data.invalidatedInterventionCount) ||
    data.invalidatedInterventionCount < 0 ||
    !isIsoTimestamp(data.changedAt) ||
    receipt.commandType !== "shared_source.change" ||
    receipt.operationId !== data.operationId ||
    receipt.targetId !== source.claimId ||
    receipt.resultingVersion !== data.claimVersion ||
    (!query &&
      receipt.idempotencyStatus !== "created" &&
      receipt.idempotencyStatus !== "replayed") ||
    receipt.committedAt !== data.changedAt
  ) {
    return null;
  }
  return {
    operationId: data.operationId,
    roomVersion: data.roomVersion,
    action: expectedAction,
  };
}

function isKnownNoCommit(status: number, code: string | undefined) {
  return (
    (status === 400 && code === "invalid_request") ||
    (status === 413 && code === "request_too_large") ||
    (status === 429 && code === "rate_limited") ||
    (status === 409 &&
      (code === "stale_version" ||
        code === "invalid_transition" ||
        code === "consent_required" ||
        code === "charter_required"))
  );
}

export function useSharedSourceChange(
  options: Readonly<{
    caseId: string;
    actorUserId: string | null;
    roomRef: MutableRefObject<RoomReadModel>;
    getAccessGeneration: () => number | null;
    isAccessCurrent: (generation: number) => boolean;
    isSourceUnconfirmed: () => boolean;
    beginSourceChange: () => boolean;
    confirmSourceChange: (change: ConfirmedSourceChange) => void;
    rejectSourceChange: (knownNoCommit: boolean, accessDenied: boolean) => void;
    onSessionDenied: () => void;
    reconcileSource: () => Promise<boolean>;
  }>,
) {
  const [busyClaimId, setBusyClaimId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [unconfirmedAction, setUnconfirmedAction] = useState<
    SharedSourceChange["action"] | null
  >(null);
  const [checking, setChecking] = useState(false);
  const [retryAvailable, setRetryAvailable] = useState(false);
  const inFlightRef = useRef(false);
  const checkingRef = useRef(false);
  const operationRef = useRef<SourceAttempt | null>(null);

  function isCurrentUnconfirmed(operation: SourceAttempt) {
    const room = options.roomRef.current;
    return (
      operationRef.current === operation &&
      options.isAccessCurrent(operation.accessGeneration) &&
      options.isSourceUnconfirmed() &&
      room.roomId === operation.roomId &&
      room.caseId === operation.caseId &&
      room.participants.find((participant) => participant.isCurrentUser)?.id ===
        operation.actorId
    );
  }

  async function changeSource(
    source: SharedSourceCommandBoundary,
    change: SharedSourceChange,
  ) {
    if (
      inFlightRef.current ||
      checkingRef.current ||
      options.isSourceUnconfirmed()
    )
      return;
    const current = options.roomRef.current;
    const currentFrameSource = current.sharedFrame?.sources.find(
      (candidate) =>
        candidate.claimId === source.claimId &&
        candidate.sourceVersion === source.sourceVersion &&
        candidate.sourceCapsuleVersion === source.sourceCapsuleVersion,
    );
    const actor = current.participants.find(
      (participant) => participant.isCurrentUser,
    );
    const accessGeneration = options.getAccessGeneration();
    if (
      !actor ||
      actor.id !== options.actorUserId ||
      accessGeneration === null
    ) {
      options.rejectSourceChange(false, true);
      return;
    }
    const latestCorrectedSource =
      current.latestSourceChange?.action === "corrected" &&
      current.latestSourceChange.sourceUserId === actor?.id &&
      current.latestSourceChange.claimId === source.claimId &&
      current.latestSourceChange.claimVersion === source.sourceVersion &&
      current.latestSourceChange.sourceCapsuleVersion ===
        source.sourceCapsuleVersion;
    if (!currentFrameSource && !latestCorrectedSource) {
      setNotice(
        "The shared source changed. Current room state was preserved; review it before trying again.",
      );
      return;
    }

    const body = {
      ...change,
      expectedClaimVersion: source.sourceVersion,
      expectedSourceCapsuleVersion: source.sourceCapsuleVersion,
      expectedRoomVersion: current.roomVersion,
    };
    const operation: SourceAttempt = {
      key: `shared_source_${crypto.randomUUID()}`,
      actorId: actor.id,
      caseId: options.caseId,
      roomId: current.roomId,
      source,
      body,
      accessGeneration,
    };
    inFlightRef.current = true;
    setBusyClaimId(source.claimId);
    setNotice(null);
    let commandConfirmed = false;
    let rejectionRecorded = false;
    let commandStarted = false;
    try {
      if (!options.beginSourceChange()) {
        setNotice(
          "Check the current Room state before changing another source.",
        );
        return;
      }
      operationRef.current = operation;
      commandStarted = true;
      const response = await fetch(
        `/api/cases/${options.caseId}/shared-claims/${source.claimId}/corrections`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": operation.key,
            "X-Emorapy-Expected-Principal": operation.actorId,
          },
          body: JSON.stringify(body),
        },
      );
      if (response.status === 401) {
        options.onSessionDenied();
        return;
      }
      if (!options.isAccessCurrent(operation.accessGeneration)) return;
      if (response.redirected) {
        options.rejectSourceChange(false, true);
        rejectionRecorded = true;
        setNotice(
          "The source change could not be confirmed. Check the current Room state before trying again.",
        );
        return;
      }
      if (!response.ok) {
        const accessDenied = [403, 404].includes(response.status);
        if (accessDenied) {
          options.rejectSourceChange(false, true);
          rejectionRecorded = true;
          setNotice(
            "The source change could not be confirmed. Check the current Room state before trying again.",
          );
          return;
        }
        const payload: unknown = await response.json().catch(() => null);
        if (!options.isAccessCurrent(operation.accessGeneration)) return;
        const error =
          isRecord(payload) && isRecord(payload.error) ? payload.error : null;
        const errorCode =
          typeof error?.code === "string" ? error.code : undefined;
        if (isLifecycleDenial(errorCode)) {
          options.rejectSourceChange(false, true);
          rejectionRecorded = true;
          return;
        }
        const knownNoCommit = isKnownNoCommit(response.status, errorCode);
        options.rejectSourceChange(knownNoCommit, false);
        rejectionRecorded = true;
        if (knownNoCommit) {
          operationRef.current = null;
          await options.reconcileSource();
        } else {
          setUnconfirmedAction(operation.body.action);
          setRetryAvailable(false);
        }
        setNotice(
          knownNoCommit
            ? typeof error?.message === "string"
              ? error.message
              : "The source change was not saved."
            : "The source change could not be confirmed. Check the current Room state before trying again.",
        );
        return;
      }
      const payload: unknown = await response.json().catch(() => null);
      if (!options.isAccessCurrent(operation.accessGeneration)) return;
      const confirmed =
        response.status === 200
          ? readConfirmedSourceChange(
              payload,
              source,
              change,
              current.roomVersion,
            )
          : null;
      if (!confirmed) {
        options.rejectSourceChange(false, false);
        rejectionRecorded = true;
        setUnconfirmedAction(operation.body.action);
        setRetryAvailable(false);
        setNotice(
          "The source change could not be confirmed. Check the current Room state before trying again.",
        );
        return;
      }
      commandConfirmed = true;
      options.confirmSourceChange(confirmed);
      operationRef.current = null;
      setUnconfirmedAction(null);
      setRetryAvailable(false);
      setNotice(
        confirmed.action === "corrected"
          ? "Correction saved. Refresh messages to load the current room state."
          : "Future use withdrawn. Refresh messages to load the current room state.",
      );
      if (
        (await options.reconcileSource()) &&
        options.isAccessCurrent(operation.accessGeneration)
      ) {
        setNotice(
          confirmed.action === "corrected"
            ? "Correction saved. Dependent AI output was removed before any replacement."
            : "Future use withdrawn. Dependent AI output was removed; prior human exposure cannot be reversed.",
        );
      }
    } catch {
      if (
        commandStarted &&
        options.isAccessCurrent(operation.accessGeneration) &&
        !commandConfirmed &&
        !rejectionRecorded
      ) {
        options.rejectSourceChange(false, false);
        setUnconfirmedAction(operation.body.action);
        setRetryAvailable(false);
        setNotice(
          "The source change could not be confirmed. Check the current Room state before trying again.",
        );
      }
    } finally {
      inFlightRef.current = false;
      setBusyClaimId(null);
    }
  }

  async function settleConfirmed(
    operation: SourceAttempt,
    confirmed: ConfirmedSourceChange,
  ) {
    if (!isCurrentUnconfirmed(operation)) return;
    options.confirmSourceChange(confirmed);
    operationRef.current = null;
    setUnconfirmedAction(null);
    setRetryAvailable(false);
    setNotice(
      confirmed.action === "corrected"
        ? "Correction saved. Refresh messages to load the current room state."
        : "Future use withdrawn. Refresh messages to load the current room state.",
    );
    if (
      (await options.reconcileSource()) &&
      options.isAccessCurrent(operation.accessGeneration)
    ) {
      setNotice(
        confirmed.action === "corrected"
          ? "Correction saved. Dependent AI output was removed before any replacement."
          : "Future use withdrawn. Dependent AI output was removed; prior human exposure cannot be reversed.",
      );
    }
  }

  async function checkSourceChange() {
    const operation = operationRef.current;
    if (
      !operation ||
      checkingRef.current ||
      inFlightRef.current ||
      !isCurrentUnconfirmed(operation)
    )
      return;
    checkingRef.current = true;
    setChecking(true);
    setRetryAvailable(false);
    try {
      const response = await fetch(
        `/api/cases/${operation.caseId}/shared-claims/${operation.source.claimId}/corrections/receipt-query`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": operation.key,
            "X-Emorapy-Expected-Principal": operation.actorId,
          },
          body: JSON.stringify(operation.body),
          cache: "no-store",
        },
      );
      if (response.status === 401) {
        options.onSessionDenied();
        return;
      }
      if (!isCurrentUnconfirmed(operation)) return;
      if (response.redirected || [403, 404].includes(response.status)) {
        options.rejectSourceChange(false, true);
        return;
      }
      const payload: unknown = await response.json().catch(() => null);
      if (!isCurrentUnconfirmed(operation)) return;
      if (!response.ok) {
        const error =
          isRecord(payload) && isRecord(payload.error) ? payload.error : null;
        if (
          isLifecycleDenial(
            typeof error?.code === "string" ? error.code : undefined,
          )
        ) {
          options.rejectSourceChange(false, true);
          return;
        }
        throw new Error("unconfirmed");
      }
      if (response.status !== 200) throw new Error("unconfirmed");
      if (
        !isRecord(payload) ||
        !isRecord(payload.meta) ||
        payload.meta.schemaVersion !== "v1" ||
        !isIsoTimestamp(payload.meta.generatedAt) ||
        !isRecord(payload.data)
      )
        throw new Error("unconfirmed");
      if (payload.data.state === "not_observed") {
        if (Object.keys(payload.data).length !== 1)
          throw new Error("unconfirmed");
        setRetryAvailable(true);
        setNotice(
          "The source change is still unconfirmed. It has not been observed yet.",
        );
        return;
      }
      const confirmed = readConfirmedSourceChange(
        payload,
        operation.source,
        operation.body,
        operation.body.expectedRoomVersion,
        true,
      );
      if (!confirmed) throw new Error("unconfirmed");
      await settleConfirmed(operation, confirmed);
    } catch {
      if (isCurrentUnconfirmed(operation)) {
        setNotice(
          "The source change could not be confirmed. Check its status again.",
        );
      }
    } finally {
      checkingRef.current = false;
      setChecking(false);
    }
  }

  async function retrySourceChange() {
    const operation = operationRef.current;
    if (
      !operation ||
      !retryAvailable ||
      checkingRef.current ||
      inFlightRef.current ||
      !isCurrentUnconfirmed(operation)
    )
      return;
    inFlightRef.current = true;
    setBusyClaimId(operation.source.claimId);
    setRetryAvailable(false);
    try {
      const response = await fetch(
        `/api/cases/${operation.caseId}/shared-claims/${operation.source.claimId}/corrections`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": operation.key,
            "X-Emorapy-Expected-Principal": operation.actorId,
          },
          body: JSON.stringify(operation.body),
        },
      );
      if (response.status === 401) {
        options.onSessionDenied();
        return;
      }
      if (!isCurrentUnconfirmed(operation)) return;
      if (response.redirected || [403, 404].includes(response.status)) {
        options.rejectSourceChange(false, true);
        return;
      }
      const payload: unknown = await response.json().catch(() => null);
      if (!isCurrentUnconfirmed(operation)) return;
      if (!response.ok) {
        const error =
          isRecord(payload) && isRecord(payload.error) ? payload.error : null;
        if (
          isLifecycleDenial(
            typeof error?.code === "string" ? error.code : undefined,
          )
        ) {
          options.rejectSourceChange(false, true);
          return;
        }
        throw new Error("unconfirmed");
      }
      const confirmed =
        response.status === 200
          ? readConfirmedSourceChange(
              payload,
              operation.source,
              operation.body,
              operation.body.expectedRoomVersion,
            )
          : null;
      if (!confirmed) throw new Error("unconfirmed");
      await settleConfirmed(operation, confirmed);
    } catch {
      if (isCurrentUnconfirmed(operation)) {
        setNotice(
          "The source change could not be confirmed. Check its status again.",
        );
      }
    } finally {
      inFlightRef.current = false;
      setBusyClaimId(null);
    }
  }

  return {
    busyClaimId,
    changeSource,
    notice,
    unconfirmed: unconfirmedAction !== null,
    unconfirmedAction,
    checking,
    retryAvailable,
    checkSourceChange,
    retrySourceChange,
  } as const;
}
