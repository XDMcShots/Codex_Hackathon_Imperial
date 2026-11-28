"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";

import type {
  DirectMentionRequestStatus,
  RoomAiRequestStatusReadModel,
  RoomReadModel,
} from "@/shared/contracts/room";

export type SharedBackgroundRequest = Readonly<{
  messageId: string;
  messageVersion: number;
}>;

export type SharedBackgroundRequestStatusEntry = Readonly<{
  messageVersion: number;
  scopeGeneration: string;
  status: Extract<
    DirectMentionRequestStatus,
    "withheld" | "delivery_unknown" | "published" | "unavailable"
  >;
}>;

export type SharedBackgroundRequestStatusOverlay = ReadonlyMap<
  string,
  SharedBackgroundRequestStatusEntry
>;

const statusValues = [
  "pending",
  "withheld",
  "delivery_unknown",
  "published",
  "unavailable",
] as const;

const statusResponseSchema = z
  .object({
    data: z
      .object({
        roomId: z.uuid(),
        caseId: z.uuid(),
        roomVersion: z.number().int().positive(),
        statuses: z.array(
          z
            .object({
              messageId: z.uuid(),
              messageVersion: z.number().int().positive(),
              status: z.enum(statusValues),
            })
            .strict(),
        ),
      })
      .strict(),
    meta: z
      .object({
        schemaVersion: z.literal("v1"),
        generatedAt: z.iso.datetime(),
      })
      .strict(),
  })
  .strict();

const terminalStatuses = new Set<DirectMentionRequestStatus>([
  "withheld",
  "delivery_unknown",
  "published",
  "unavailable",
]);

function normalizedMessageId(messageId: string) {
  return messageId.toLowerCase();
}

export function isTerminalSharedRequestStatus(
  status: DirectMentionRequestStatus | undefined,
): status is Extract<
  DirectMentionRequestStatus,
  "withheld" | "delivery_unknown" | "published" | "unavailable"
> {
  return status !== undefined && terminalStatuses.has(status);
}

export function selectPendingSharedBackgroundRequests(
  messages: RoomReadModel["messages"],
  overlay: SharedBackgroundRequestStatusOverlay,
  scopeGeneration: string,
): readonly SharedBackgroundRequest[] {
  return messages.flatMap((message) => {
    if (
      message.authorType !== "human" ||
      message.facilitatorRequestHandledInBackground !== true ||
      message.facilitatorRequestKind !== "direct_conversation" ||
      message.facilitatorRequestStatus !== "pending"
    ) {
      return [];
    }
    if (!Number.isInteger(message.version) || message.version <= 0) return [];

    const currentOverlay = overlay.get(normalizedMessageId(message.id));
    if (
      currentOverlay !== undefined &&
      currentOverlay.messageVersion === message.version &&
      currentOverlay.scopeGeneration === scopeGeneration &&
      isTerminalSharedRequestStatus(currentOverlay.status)
    ) {
      return [];
    }
    return [
      {
        messageId: normalizedMessageId(message.id),
        messageVersion: message.version,
      },
    ];
  });
}

export function nextSharedBackgroundRequestBatch<T>(
  items: readonly T[],
  offset: number,
  limit = 50,
): Readonly<{ items: readonly T[]; nextOffset: number }> {
  if (items.length === 0 || limit < 1) return { items: [], nextOffset: 0 };
  const start =
    ((Math.trunc(offset) % items.length) + items.length) % items.length;
  const count = Math.min(50, Math.trunc(limit), items.length - start);
  return {
    items: items.slice(start, start + count),
    nextOffset: start + count === items.length ? 0 : start + count,
  };
}

export function parseSharedBackgroundRequestStatusResponse(
  value: unknown,
): RoomAiRequestStatusReadModel | null {
  const parsed = statusResponseSchema.safeParse(value);
  if (!parsed.success) return null;
  return parsed.data.data;
}

export type SharedBackgroundStatusAssessment =
  | Readonly<{
      kind: "apply";
      statuses: RoomAiRequestStatusReadModel["statuses"];
    }>
  | Readonly<{
      kind: "reconcile";
      reason: "newer_room" | "missing_message" | "message_version";
    }>
  | Readonly<{ kind: "stale" | "invalid" }>;

export function assessSharedBackgroundRequestStatuses(
  input: Readonly<{
    response: RoomAiRequestStatusReadModel;
    roomId: string;
    caseId: string;
    currentRoomVersion: number;
    scopeGenerationAtRequest: string;
    currentScopeGeneration: string;
    requested: readonly SharedBackgroundRequest[];
    messages: RoomReadModel["messages"];
  }>,
): SharedBackgroundStatusAssessment {
  if (input.scopeGenerationAtRequest !== input.currentScopeGeneration) {
    return { kind: "stale" };
  }

  const { response } = input;
  if (
    normalizedMessageId(response.roomId) !==
      normalizedMessageId(input.roomId) ||
    normalizedMessageId(response.caseId) !== normalizedMessageId(input.caseId)
  ) {
    return { kind: "invalid" };
  }

  if (response.roomVersion < input.currentRoomVersion) {
    return { kind: "stale" };
  }
  if (response.roomVersion > input.currentRoomVersion) {
    return { kind: "reconcile", reason: "newer_room" };
  }

  const requestedById = new Map(
    input.requested.map((request) => [
      normalizedMessageId(request.messageId),
      request,
    ]),
  );
  const responseById = new Map(
    response.statuses.map((status) => [
      normalizedMessageId(status.messageId),
      status,
    ]),
  );
  if (
    requestedById.size !== input.requested.length ||
    responseById.size !== response.statuses.length ||
    [...responseById.keys()].some((messageId) => !requestedById.has(messageId))
  ) {
    return { kind: "invalid" };
  }
  if (
    [...requestedById.keys()].some((messageId) => !responseById.has(messageId))
  ) {
    return { kind: "reconcile", reason: "missing_message" };
  }

  for (const [messageId, request] of requestedById) {
    const status = responseById.get(messageId);
    const currentMessage = input.messages.find(
      (message) => normalizedMessageId(message.id) === messageId,
    );
    if (
      !currentMessage ||
      currentMessage.authorType !== "human" ||
      currentMessage.facilitatorRequestHandledInBackground !== true ||
      currentMessage.facilitatorRequestKind !== "direct_conversation"
    ) {
      return { kind: "reconcile", reason: "missing_message" };
    }
    if (
      currentMessage.version !== request.messageVersion ||
      status?.messageVersion !== request.messageVersion
    ) {
      return { kind: "reconcile", reason: "message_version" };
    }
  }

  return { kind: "apply", statuses: response.statuses };
}

export function effectiveSharedBackgroundRequestStatus(
  message: Extract<RoomReadModel["messages"][number], { authorType: "human" }>,
  overlay: SharedBackgroundRequestStatusOverlay,
  scopeGeneration: string,
): DirectMentionRequestStatus | undefined {
  const snapshotStatus = message.facilitatorRequestStatus;
  if (isTerminalSharedRequestStatus(snapshotStatus)) return snapshotStatus;

  const overlayEntry = overlay.get(normalizedMessageId(message.id));
  if (
    overlayEntry !== undefined &&
    overlayEntry.messageVersion === message.version &&
    overlayEntry.scopeGeneration === scopeGeneration
  ) {
    return overlayEntry.status;
  }
  return snapshotStatus;
}

export function mergeSharedBackgroundRequestStatuses(
  input: Readonly<{
    current: SharedBackgroundRequestStatusOverlay;
    messages: RoomReadModel["messages"];
    statuses: RoomAiRequestStatusReadModel["statuses"];
    scopeGeneration: string;
  }>,
): SharedBackgroundRequestStatusOverlay {
  const next = new Map(
    [...input.current].filter(
      ([, entry]) => entry.scopeGeneration === input.scopeGeneration,
    ),
  );
  let changed = next.size !== input.current.size;

  for (const status of input.statuses) {
    const messageId = normalizedMessageId(status.messageId);
    const message = input.messages.find(
      (candidate) => normalizedMessageId(candidate.id) === messageId,
    );
    if (
      !message ||
      message.authorType !== "human" ||
      message.version !== status.messageVersion ||
      message.facilitatorRequestHandledInBackground !== true ||
      message.facilitatorRequestKind !== "direct_conversation" ||
      message.facilitatorRequestStatus !== "pending" ||
      !isTerminalSharedRequestStatus(status.status)
    ) {
      continue;
    }

    const currentEntry = next.get(messageId);
    if (
      currentEntry?.messageVersion === status.messageVersion &&
      currentEntry.scopeGeneration === input.scopeGeneration &&
      currentEntry.status === status.status
    ) {
      continue;
    }
    next.set(messageId, {
      messageVersion: status.messageVersion,
      scopeGeneration: input.scopeGeneration,
      status: status.status,
    });
    changed = true;
  }

  return changed ? next : input.current;
}

type SharedBackgroundStatusInput = Readonly<{
  room: RoomReadModel;
  getCurrentRoomSnapshot: () => RoomReadModel;
  actorUserId: string | null;
  scopeGeneration: string;
  getCurrentScopeGeneration: () => string | null;
  enabled: boolean;
  onUnauthorized: (status: number, code?: string) => void;
  onReconcile: () => void;
}>;

function responseErrorCode(value: unknown): string | undefined {
  if (!value || typeof value !== "object" || !("error" in value)) {
    return undefined;
  }
  const error = value.error;
  return error &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string"
    ? error.code
    : undefined;
}

export function useSharedBackgroundRequestStatus(
  input: SharedBackgroundStatusInput,
) {
  const [overlay, setOverlay] = useState<SharedBackgroundRequestStatusOverlay>(
    () => new Map(),
  );
  const latestInputRef = useRef(input);
  const latestOverlayRef = useRef(overlay);
  useLayoutEffect(() => {
    latestInputRef.current = input;
    latestOverlayRef.current = overlay;
  }, [input, overlay]);
  const activeRequestRef = useRef<Readonly<{
    controller: AbortController;
    scopeGeneration: string;
  }> | null>(null);
  const pollRef = useRef<(() => void) | null>(null);
  const rerunAfterRequestRef = useRef(false);
  const batchOffsetRef = useRef(0);
  const batchScopeRef = useRef(input.scopeGeneration);
  const reconciliationSignalsRef = useRef(new Set<string>());

  const currentPending = selectPendingSharedBackgroundRequests(
    input.room.messages,
    overlay,
    input.scopeGeneration,
  );
  const hasPending = currentPending.length > 0;

  useEffect(() => {
    if (!input.enabled || input.actorUserId === null || !hasPending) return;
    if (batchScopeRef.current !== input.scopeGeneration) {
      batchScopeRef.current = input.scopeGeneration;
      batchOffsetRef.current = 0;
      reconciliationSignalsRef.current.clear();
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const effectScopeGeneration = input.scopeGeneration;

    const canPoll = (current: SharedBackgroundStatusInput) => {
      return (
        !cancelled &&
        current.enabled &&
        current.actorUserId !== null &&
        current.getCurrentScopeGeneration() === current.scopeGeneration &&
        document.visibilityState === "visible" &&
        navigator.onLine &&
        !document.documentElement.hasAttribute(
          "data-authenticated-page-stale",
        ) &&
        !document.documentElement.hasAttribute(
          "data-authenticated-principal-invalid",
        )
      );
    };

    const canUseResult = (
      current: SharedBackgroundStatusInput,
      controller: AbortController,
      roomId: string,
      caseId: string,
      scopeGeneration: string,
    ) => {
      const currentRoom = current.getCurrentRoomSnapshot();
      return (
        !controller.signal.aborted &&
        canPoll(current) &&
        currentRoom.roomId === roomId &&
        currentRoom.caseId === caseId &&
        current.scopeGeneration === scopeGeneration &&
        current.getCurrentScopeGeneration() === scopeGeneration
      );
    };

    const schedule = (delayMs: number) => {
      if (cancelled || timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        pollRef.current?.();
      }, delayMs);
    };

    const poll = async () => {
      if (!canPoll(latestInputRef.current)) return;
      if (activeRequestRef.current) {
        rerunAfterRequestRef.current = true;
        return;
      }

      const requestedInput = latestInputRef.current;
      const requestedRoom = requestedInput.getCurrentRoomSnapshot();
      const pending = selectPendingSharedBackgroundRequests(
        requestedRoom.messages,
        latestOverlayRef.current,
        requestedInput.scopeGeneration,
      );
      if (pending.length === 0) return;

      const batch = nextSharedBackgroundRequestBatch(
        pending,
        batchOffsetRef.current,
        50,
      );
      batchOffsetRef.current = batch.nextOffset;
      const controller = new AbortController();
      activeRequestRef.current = {
        controller,
        scopeGeneration: requestedInput.scopeGeneration,
      };
      const scopeGenerationAtRequest = requestedInput.scopeGeneration;
      const requestRoomId = requestedRoom.roomId;
      const requestCaseId = requestedRoom.caseId;
      const params = new URLSearchParams();
      for (const request of batch.items) {
        params.append("messageId", request.messageId);
      }

      try {
        const response = await fetch(
          `/api/rooms/${requestRoomId}/messages/ai-request-status?${params.toString()}`,
          {
            cache: "no-store",
            headers: {
              "X-Emorapy-Expected-Principal": requestedInput.actorUserId!,
            },
            signal: controller.signal,
          },
        );
        if (
          !canUseResult(
            latestInputRef.current,
            controller,
            requestRoomId,
            requestCaseId,
            scopeGenerationAtRequest,
          )
        ) {
          return;
        }

        if (response.redirected) {
          latestInputRef.current.onUnauthorized(
            response.status,
            "principal_changed",
          );
          return;
        }

        if (!response.ok) {
          const payload: unknown = await response.json().catch(() => null);
          const currentInput = latestInputRef.current;
          if (
            !canUseResult(
              currentInput,
              controller,
              requestRoomId,
              requestCaseId,
              scopeGenerationAtRequest,
            )
          ) {
            return;
          }
          const code = responseErrorCode(payload);
          if (
            [401, 403, 404, 410, 423].includes(response.status) ||
            [
              "case_closed",
              "safety_hold",
              "relationship_paused",
              "relationship_unlinked",
              "principal_changed",
            ].includes(code ?? "")
          ) {
            currentInput.onUnauthorized(response.status, code);
          }
          return;
        }

        const responseValue: unknown = await response.json().catch(() => null);
        const currentInput = latestInputRef.current;
        const currentRoom = currentInput.getCurrentRoomSnapshot();
        if (
          !canUseResult(
            currentInput,
            controller,
            requestRoomId,
            requestCaseId,
            scopeGenerationAtRequest,
          )
        ) {
          return;
        }
        const parsed =
          parseSharedBackgroundRequestStatusResponse(responseValue);
        if (!parsed) return;

        const assessment = assessSharedBackgroundRequestStatuses({
          response: parsed,
          roomId: requestRoomId,
          caseId: requestCaseId,
          currentRoomVersion: currentRoom.roomVersion,
          scopeGenerationAtRequest,
          currentScopeGeneration: currentInput.scopeGeneration,
          requested: batch.items,
          messages: currentRoom.messages,
        });
        if (assessment.kind === "reconcile") {
          const signalKey = [
            scopeGenerationAtRequest,
            currentRoom.roomVersion,
            batch.items.map((request) => request.messageId).join(","),
            assessment.reason,
          ].join("|");
          if (!reconciliationSignalsRef.current.has(signalKey)) {
            reconciliationSignalsRef.current.add(signalKey);
            currentInput.onReconcile();
          }
          return;
        }
        if (assessment.kind !== "apply") return;

        setOverlay((current) =>
          mergeSharedBackgroundRequestStatuses({
            current,
            messages: currentRoom.messages,
            statuses: assessment.statuses,
            scopeGeneration: scopeGenerationAtRequest,
          }),
        );
      } catch {
        // A cancelled or unavailable narrow read never changes the Room snapshot.
      } finally {
        if (activeRequestRef.current?.controller === controller) {
          activeRequestRef.current = null;
        }
        const rerun = rerunAfterRequestRef.current;
        rerunAfterRequestRef.current = false;
        if (rerun) {
          window.setTimeout(() => pollRef.current?.(), 0);
        } else if (
          !cancelled &&
          canPoll(latestInputRef.current) &&
          selectPendingSharedBackgroundRequests(
            latestInputRef.current.getCurrentRoomSnapshot().messages,
            latestOverlayRef.current,
            latestInputRef.current.scopeGeneration,
          ).length > 0
        ) {
          schedule(2_000);
        }
      }
    };

    const currentPoll = () => void poll();
    pollRef.current = currentPoll;
    const pollImmediately = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (canPoll(latestInputRef.current)) pollRef.current?.();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") pollImmediately();
      else activeRequestRef.current?.controller.abort();
    };
    const onOnline = () => pollImmediately();
    const onOffline = () => activeRequestRef.current?.controller.abort();
    const authObserver = new MutationObserver(() => {
      if (
        !document.documentElement.hasAttribute(
          "data-authenticated-page-stale",
        ) &&
        !document.documentElement.hasAttribute(
          "data-authenticated-principal-invalid",
        )
      ) {
        pollImmediately();
      } else {
        activeRequestRef.current?.controller.abort();
      }
    });
    authObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: [
        "data-authenticated-page-stale",
        "data-authenticated-principal-invalid",
      ],
    });
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    pollImmediately();

    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
      authObserver.disconnect();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      if (activeRequestRef.current?.scopeGeneration === effectScopeGeneration) {
        activeRequestRef.current.controller.abort();
      }
      if (pollRef.current === currentPoll) pollRef.current = null;
    };
  }, [
    input.actorUserId,
    input.enabled,
    input.room.caseId,
    input.room.roomId,
    input.scopeGeneration,
    hasPending,
  ]);

  return {
    overlay,
    statusFor: (
      message: Extract<
        RoomReadModel["messages"][number],
        { authorType: "human" }
      >,
    ) =>
      effectiveSharedBackgroundRequestStatus(
        message,
        overlay,
        input.scopeGeneration,
      ),
  };
}
