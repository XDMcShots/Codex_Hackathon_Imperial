"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";

import type { SharedLongHistoryCharterReadModel } from "@/shared/contracts/shared-long-history";

import styles from "./room.module.css";
import { formatSharedLongHistoryAuthorityDate } from "./shared-long-history-date";

const historyViewSchema = z.object({
  caseId: z.string(),
  roomId: z.string(),
  sourceBoundary: z.object({
    included: z.literal("human_room_messages"),
    privateSourcesIncluded: z.literal(false),
    historicalFacilitatorMessagesIncluded: z.literal(false),
    opaqueContinuityIncluded: z.literal(false),
  }),
  currentCharter: z
    .object({
      id: z.string(),
      version: z.number().int().positive(),
      status: z.enum([
        "pending",
        "effective",
        "rejected",
        "expired",
        "withdrawn",
      ]),
      authorityState: z.enum([
        "current",
        "stale_participant_set",
        "stale_retrospective_grant",
      ]),
      proposalHash: z.string(),
      prospectiveStartSequence: z.number().nullable(),
      retrospectiveRange: z
        .object({
          fromSequence: z.number(),
          throughSequence: z.number(),
          sourceCount: z.number(),
        })
        .nullable(),
      capabilityRevision: z.number(),
      expiresAt: z.iso.datetime(),
      reviewAt: z.iso.datetime().nullable(),
      reviewDue: z.boolean(),
      createdAt: z.iso.datetime(),
      effectiveAt: z.iso.datetime().nullable(),
      endedAt: z.iso.datetime().nullable(),
      participants: z.array(
        z.object({
          userId: z.string(),
          displayName: z.string(),
          isCurrentUser: z.boolean(),
          participantSlot: z.enum(["participant_slot_1", "participant_slot_2"]),
          decision: z.enum(["approve", "reject"]).nullable(),
          decidedAt: z.iso.datetime().nullable(),
        }),
      ),
    })
    .nullable(),
  availableActions: z.array(
    z.enum(["propose", "approve", "reject", "withdraw"]),
  ),
});
const receiptSchema = z.object({
  operationId: z.string().uuid(),
  commandType: z.string(),
  targetId: z.string().uuid(),
  resultingVersion: z.number().int().positive(),
  idempotencyStatus: z.enum(["created", "replayed"]),
  committedAt: z.iso.datetime(),
});

function presentationPending() {
  return (
    document.documentElement.hasAttribute("data-authenticated-page-stale") ||
    document.querySelector('[data-authenticated-page-freshness="pending"]') !==
      null
  );
}

async function readLifecycleFailure(response: Response) {
  if (response.status !== 410 && response.status !== 423) return null;
  const body: unknown = await response.json().catch(() => ({}));
  const parsed = z
    .object({ error: z.object({ code: z.string() }) })
    .safeParse(body);
  return {
    body,
    denied:
      parsed.success &&
      ((response.status === 410 &&
        ["case_closed", "relationship_unlinked"].includes(
          parsed.data.error.code,
        )) ||
        (response.status === 423 &&
          ["safety_hold", "relationship_paused"].includes(
            parsed.data.error.code,
          ))),
  };
}

async function awaitHistoryResponse<T>(exchange: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      exchange,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("History request timed out.")),
          10_000,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function SharedLongHistoryPanel({
  roomId,
  caseId,
  actorUserId,
  continuousRoomHistory,
  getAuthorityToken,
  onAccessDenied,
  onSessionDenied,
}: Readonly<{
  roomId: string;
  caseId: string;
  actorUserId: string | null;
  continuousRoomHistory?: true;
  getAuthorityToken: () => string | null;
  onAccessDenied: () => void;
  onSessionDenied: () => void;
}>) {
  const [view, setView] = useState<SharedLongHistoryCharterReadModel | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [readHeld, setReadHeld] = useState(false);
  const unconfirmedRef = useRef(false);
  const readHeldRef = useRef(false);
  const mountedRef = useRef(false);
  const mountGenerationRef = useRef(0);
  const commandPendingRef = useRef(false);
  const readPendingRef = useRef(false);
  const hasReadRef = useRef(false);
  const waitingForGateRef = useRef(false);
  const operation = useRef<{ fingerprint: string; key: string } | null>(null);
  const proposalDraft = useRef<{
    retrospectiveGrant: null;
    expiresAt: string;
    reviewAt: string;
  } | null>(null);

  const readView = useCallback(
    (value: unknown) => {
      const parsed = historyViewSchema.safeParse(value);
      if (
        !parsed.success ||
        parsed.data.caseId !== caseId ||
        parsed.data.roomId !== roomId ||
        (parsed.data.currentCharter &&
          (parsed.data.currentCharter.participants.filter(
            (participant) => participant.isCurrentUser,
          ).length !== 1 ||
            parsed.data.currentCharter.participants.find(
              (participant) => participant.isCurrentUser,
            )?.userId !== actorUserId))
      ) {
        throw new Error("Long-history controls are temporarily unavailable.");
      }
      return parsed.data satisfies SharedLongHistoryCharterReadModel;
    },
    [actorUserId, caseId, roomId],
  );

  const load = useCallback(
    async (explicit = false) => {
      if (!actorUserId) {
        onAccessDenied();
        return;
      }
      const token = getAuthorityToken();
      const generation = mountGenerationRef.current;
      if (
        unconfirmedRef.current ||
        readHeldRef.current ||
        readPendingRef.current ||
        commandPendingRef.current ||
        (!explicit && hasReadRef.current)
      )
        return;
      if (explicit) {
        setView(null);
        setNotice(null);
      }
      if (presentationPending()) {
        if (explicit) {
          readHeldRef.current = true;
          setReadHeld(true);
        } else {
          waitingForGateRef.current = true;
        }
        return;
      }
      if (!token) {
        readHeldRef.current = true;
        setReadHeld(true);
        return;
      }
      waitingForGateRef.current = false;
      const current = () =>
        mountedRef.current &&
        generation === mountGenerationRef.current &&
        !readHeldRef.current &&
        getAuthorityToken() === token;
      readPendingRef.current = true;
      if (explicit) setRefreshing(true);
      try {
        const exchange = (async () => {
          const response = await fetch(
            `/api/rooms/${roomId}/long-history-charters`,
            {
              cache: "no-store",
              headers: { "X-Emorapy-Expected-Principal": actorUserId },
            },
          );
          if (response.status === 401) {
            onSessionDenied();
            return null;
          }
          if (response.redirected) {
            onAccessDenied();
            return null;
          }
          const lifecycleFailure = await readLifecycleFailure(response);
          if (lifecycleFailure?.denied) {
            onAccessDenied();
            return null;
          }
          if (!response.ok)
            throw new Error(
              "Long-history controls are temporarily unavailable.",
            );
          return { payload: (await response.json()) as unknown };
        })();
        const result = await awaitHistoryResponse(exchange);
        if (result === null) return;
        if (!current()) {
          if (mountedRef.current && generation === mountGenerationRef.current) {
            readHeldRef.current = true;
            setReadHeld(true);
          }
          return;
        }
        const data = z
          .object({ data: historyViewSchema })
          .parse(result.payload).data;
        setView(readView(data));
        hasReadRef.current = true;
      } finally {
        readPendingRef.current = false;
        if (
          explicit &&
          mountedRef.current &&
          generation === mountGenerationRef.current
        ) {
          setRefreshing(false);
        }
      }
    },
    [
      actorUserId,
      getAuthorityToken,
      onAccessDenied,
      onSessionDenied,
      readView,
      roomId,
    ],
  );

  useEffect(() => {
    mountedRef.current = true;
    const generation = ++mountGenerationRef.current;
    if (unconfirmedRef.current) setUnconfirmed(true);
    if (readHeldRef.current) setReadHeld(true);
    const holdRead = () => {
      readHeldRef.current = true;
      setReadHeld(true);
      if (commandPendingRef.current) {
        unconfirmedRef.current = true;
        setUnconfirmed(true);
      }
    };
    const onVisibility = () => {
      if (document.hidden) holdRead();
    };
    const runLoad = () => {
      void load().catch(() => {
        if (mountedRef.current && mountGenerationRef.current === generation) {
          readHeldRef.current = true;
          setReadHeld(true);
        }
      });
    };
    const observer = new MutationObserver((records) => {
      const invalidationObserved = records.some(
        (record) =>
          record.type === "attributes" &&
          record.oldValue === null &&
          (record.attributeName === "data-authenticated-page-stale" ||
            record.attributeName === "data-authenticated-principal-invalid"),
      );
      if (
        invalidationObserved &&
        (hasReadRef.current ||
          readPendingRef.current ||
          commandPendingRef.current)
      )
        holdRead();
      if (waitingForGateRef.current && !presentationPending()) {
        waitingForGateRef.current = false;
        runLoad();
      }
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeOldValue: true,
      attributeFilter: [
        "data-authenticated-page-stale",
        "data-authenticated-principal-invalid",
      ],
      childList: true,
      subtree: true,
    });
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", holdRead);
    const timeout = window.setTimeout(runLoad, 0);
    return () => {
      mountedRef.current = false;
      mountGenerationRef.current += 1;
      waitingForGateRef.current = false;
      if (commandPendingRef.current) unconfirmedRef.current = true;
      if (
        hasReadRef.current ||
        readPendingRef.current ||
        commandPendingRef.current
      )
        readHeldRef.current = true;
      observer.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", holdRead);
      window.clearTimeout(timeout);
    };
  }, [load]);

  async function command(
    path: string,
    body: object,
    action: "propose" | "decide" | "withdraw",
  ) {
    if (
      commandPendingRef.current ||
      readPendingRef.current ||
      unconfirmedRef.current ||
      readHeldRef.current
    )
      return;
    if (!actorUserId) {
      onAccessDenied();
      return;
    }
    const token = getAuthorityToken();
    const generation = mountGenerationRef.current;
    if (!token) return;
    const current = () =>
      mountedRef.current &&
      generation === mountGenerationRef.current &&
      !readHeldRef.current &&
      getAuthorityToken() === token;
    const holdUnknown = () => {
      unconfirmedRef.current = true;
      if (mountedRef.current) setUnconfirmed(true);
    };
    const fingerprint = JSON.stringify({ path, body });
    if (operation.current?.fingerprint !== fingerprint) {
      operation.current = {
        fingerprint,
        key: `long_history_${crypto.randomUUID()}`,
      };
    }
    commandPendingRef.current = true;
    setBusy(true);
    setNotice(null);
    const commandKey = operation.current.key;
    try {
      const exchange = (async () => {
        const response = await fetch(path, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": commandKey,
            "X-Emorapy-Expected-Principal": actorUserId,
          },
          body: JSON.stringify(body),
        });
        if (response.status === 401) {
          onSessionDenied();
          return null;
        }
        if (response.redirected) {
          onAccessDenied();
          return null;
        }
        const lifecycleFailure = await readLifecycleFailure(response);
        if (lifecycleFailure?.denied) {
          onAccessDenied();
          return null;
        }
        if (
          response.status === 408 ||
          response.status === 429 ||
          response.status >= 500 ||
          (response.ok && response.status !== 200)
        )
          return { response, result: null };
        const result: unknown = lifecycleFailure
          ? lifecycleFailure.body
          : await response.json();
        return { response, result };
      })();
      const received = await awaitHistoryResponse(exchange);
      if (received === null) return;
      const { response, result } = received;
      if (!current()) {
        holdUnknown();
        return;
      }
      if (
        response.status === 408 ||
        response.status === 429 ||
        response.status >= 500 ||
        (response.ok && response.status !== 200)
      ) {
        holdUnknown();
        return;
      }
      if (!response.ok) {
        const error = z
          .object({
            error: z.object({
              code: z.string(),
              message: z.string().optional(),
            }),
          })
          .safeParse(result);
        if (!error.success) {
          holdUnknown();
          return;
        }
        if (["stale_version", "expired"].includes(error.data.error.code)) {
          readHeldRef.current = true;
          setReadHeld(true);
          return;
        }
        if (
          ![
            "invalid_request",
            "request_too_large",
            "invalid_transition",
            "stale_version",
            "expired",
            "duplicate_mismatch",
            "rate_limited",
          ].includes(error.data.error.code)
        ) {
          holdUnknown();
          return;
        }
        setNotice(
          error.data.error.message ?? "The long-history change was not saved.",
        );
        return;
      }
      const envelope = z
        .object({ data: historyViewSchema, receipt: receiptSchema })
        .safeParse(result);
      if (
        !envelope.success ||
        envelope.data.receipt.commandType !==
          `room.shared_long_history_charter.${action}` ||
        !envelope.data.data.currentCharter ||
        envelope.data.receipt.targetId !==
          envelope.data.data.currentCharter.id ||
        envelope.data.receipt.resultingVersion !==
          envelope.data.data.currentCharter.version
      ) {
        holdUnknown();
        return;
      }
      setView(readView(envelope.data.data));
      hasReadRef.current = true;
      operation.current = null;
      proposalDraft.current = null;
      setNotice("Long-history authority updated.");
    } catch {
      holdUnknown();
    } finally {
      commandPendingRef.current = false;
      setBusy(false);
    }
  }

  const charter = view?.currentCharter ?? null;

  function proposeProspectiveHistory() {
    if (!proposalDraft.current) {
      const createdAt = Date.now();
      proposalDraft.current = {
        retrospectiveGrant: null,
        expiresAt: new Date(
          createdAt + 30 * 24 * 60 * 60 * 1_000,
        ).toISOString(),
        reviewAt: new Date(createdAt + 14 * 24 * 60 * 60 * 1_000).toISOString(),
      };
    }
    void command(
      `/api/rooms/${roomId}/long-history-charters`,
      proposalDraft.current,
      "propose",
    );
  }

  return (
    <section
      className={styles.longHistoryPanel}
      aria-label="Shared long-history authority"
    >
      {continuousRoomHistory ? null : (
        <p className={styles.eyebrow}>Shared long history</p>
      )}
      <h2>
        {continuousRoomHistory
          ? "Specific message permissions"
          : "Exact, bilateral conversation history"}
      </h2>
      <p>
        {continuousRoomHistory
          ? "Review or change permissions for specific messages in this Room."
          : "Only Human messages in this Room can become eligible. Private sources, earlier facilitator messages, and opaque continuity stay excluded."}
      </p>
      {unconfirmed ? (
        <div role="status">
          <p>
            The long-history change may have been saved. Reload this Room to
            check its current state. The earlier request may still complete
            after you reload. Unsaved tool drafts may be lost.
          </p>
          <a href={`/rooms/${roomId}`}>Reload Room</a>
        </div>
      ) : readHeld ? (
        <div role="status">
          <p>
            Reload this Room to check the current long-history authority.
            Unsaved tool drafts may be lost.
          </p>
          <a href={`/rooms/${roomId}`}>Reload Room</a>
        </div>
      ) : (
        <>
          {view ? (
            <button
              type="button"
              disabled={busy || refreshing}
              onClick={() => {
                const generation = mountGenerationRef.current;
                void load(true).catch(() => {
                  if (
                    mountedRef.current &&
                    mountGenerationRef.current === generation
                  ) {
                    readHeldRef.current = true;
                    setReadHeld(true);
                  }
                });
              }}
            >
              Refresh long-history authority
            </button>
          ) : null}
          {!view ? (
            <p role="status">{notice ?? "Loading authority..."}</p>
          ) : null}
          {charter ? (
            <div className={styles.longHistoryFacts}>
              <p>
                <strong>Status:</strong> {charter.status}
              </p>
              <p>
                <strong>Scope starts:</strong>{" "}
                {charter.retrospectiveRange
                  ? `${charter.retrospectiveRange.sourceCount} specifically granted earlier messages, then future messages`
                  : charter.prospectiveStartSequence
                    ? `message sequence ${charter.prospectiveStartSequence}`
                    : "after both participants approve"}
              </p>
              <p>
                <strong>Expires:</strong>{" "}
                <time dateTime={charter.expiresAt}>
                  {formatSharedLongHistoryAuthorityDate(charter.expiresAt)}
                </time>
              </p>
              {charter.reviewAt ? (
                <p>
                  <strong>Review:</strong>{" "}
                  <time dateTime={charter.reviewAt}>
                    {formatSharedLongHistoryAuthorityDate(charter.reviewAt)}
                  </time>
                  {charter.reviewDue ? " (due)" : ""}
                </p>
              ) : null}
              <p title={charter.proposalHash}>
                <strong>Proposal:</strong> {charter.proposalHash.slice(0, 12)}…
              </p>
              <ul>
                {charter.participants.map((participant) => (
                  <li key={participant.userId}>
                    {participant.displayName}:{" "}
                    {participant.decision ?? "awaiting decision"}
                  </li>
                ))}
              </ul>
            </div>
          ) : view ? (
            <p>
              {continuousRoomHistory
                ? "No specific message permissions have been set."
                : "No long-history authority exists. A proposal applies prospectively only."}
            </p>
          ) : null}
          {!continuousRoomHistory &&
          view?.availableActions.includes("propose") ? (
            <button
              type="button"
              disabled={busy}
              onClick={proposeProspectiveHistory}
            >
              Propose future shared history
            </button>
          ) : null}
          {charter &&
          (view?.availableActions.includes("approve") ||
            view?.availableActions.includes("reject")) ? (
            <div className={styles.longHistoryActions}>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void command(
                    `/api/rooms/${roomId}/long-history-charters/${charter.version}/decisions`,
                    { proposalHash: charter.proposalHash, decision: "approve" },
                    "decide",
                  )
                }
              >
                Approve exact proposal
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void command(
                    `/api/rooms/${roomId}/long-history-charters/${charter.version}/decisions`,
                    { proposalHash: charter.proposalHash, decision: "reject" },
                    "decide",
                  )
                }
              >
                Reject
              </button>
            </div>
          ) : null}
          {charter && view?.availableActions.includes("withdraw") ? (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void command(
                  `/api/rooms/${roomId}/long-history-charters/${charter.version}/withdrawals`,
                  {
                    proposalHash: charter.proposalHash,
                    expectedCapabilityRevision: charter.capabilityRevision,
                  },
                  "withdraw",
                )
              }
            >
              {continuousRoomHistory
                ? "Withdraw this permission"
                : "Withdraw shared long history"}
            </button>
          ) : null}
          {notice && view ? <p role="status">{notice}</p> : null}
        </>
      )}
    </section>
  );
}
