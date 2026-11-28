"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { z } from "zod";

import type {
  SharedMemoryActorReadModel,
  SharedMemoryItemReadModel,
  SharedMemoryPublicProposalReadModel,
  SharedMemoryReadModel,
} from "@/shared/contracts/memory";
import {
  sharedMemoryAuthorities,
  sharedMemoryTargets,
} from "@/shared/contracts/memory";

import styles from "./room.module.css";
import {
  sharedMemoryAcknowledgmentLabel,
  sharedMemoryDecisionLabel,
  sharedMemoryItemStatusLabel,
  sharedMemoryKindLabel,
  sharedMemoryScopeLabel,
} from "./shared-labels";

type ErrorPayload = Readonly<{
  error?: Readonly<{ code?: string; message?: string }>;
}>;

export type SharedMemoryCorrectionDraft = {
  itemId: string | null;
  text: string;
};

class MemoryAccessDenied extends Error {}
class MemoryRateLimited extends Error {}
class MemoryRateLimitExhausted extends Error {}

function monotonicNow() {
  return performance.now();
}

const memoryEffectSchema = z.object({
  audience: z.enum(["case_participants", "relationship_participants"]),
  purpose: z.enum(["repair_conversation", "future_relationship_support"]),
  scope: z.enum(["current_case", "current_relationship"]),
  duration: z.enum(["30_days_or_case_end", "90_days"]),
  expectedEffect: z.string(),
  expiresAt: z.iso.datetime(),
  reviewAt: z.iso.datetime().nullable(),
});
const partnerDecisionReceiptSchema = z
  .object({
    operationId: z.uuid(),
    commandType: z.literal("shared_memory.decide_proposal"),
    targetId: z.string(),
    decisionToken: z.string().regex(/^sm1\.[A-Za-z0-9_-]{43}$/),
    decision: z.string(),
    idempotencyStatus: z.enum(["created", "replayed"]),
    committedAt: z.iso.datetime(),
  })
  .strict();
const memoryPanelEnvelopeSchema = z.object({
  data: z.object({
    shared: z.object({
      caseId: z.string(),
      relationshipId: z.string(),
      boundary: z.string(),
      proposals: z.array(
        z
          .object({
            id: z.string(),
            decisionToken: z
              .string()
              .regex(/^sm1\.[A-Za-z0-9_-]{43}$/)
              .optional(),
            projection: z.literal("own_submitted_correction").optional(),
            status: z.enum([
              "awaiting_partner",
              "active",
              "correction_pending",
            ]),
            decisionExpired: z.boolean(),
            target: z.enum(sharedMemoryTargets),
            sourceUserId: z.string(),
            sourceDisplayName: z.string(),
            exactText: z.string(),
            claimType: z.enum(["source_perspective", "fact", "agreement"]),
            effect: memoryEffectSchema,
            requiredDecision: z.enum([
              "acknowledge_or_dispute",
              "accept_or_decline",
            ]),
            activeItem: z
              .object({ id: z.string(), version: z.number().int().positive() })
              .nullable(),
            availableActions: z.array(
              z.enum([
                "acknowledge",
                "dispute",
                "dispute_and_store",
                "accept",
                "decline",
              ]),
            ),
          })
          .strict()
          .refine(
            (proposal) =>
              proposal.availableActions.length > 0 ===
                Boolean(proposal.decisionToken) &&
              (proposal.projection !== "own_submitted_correction" ||
                (proposal.status === "correction_pending" &&
                  proposal.activeItem !== null &&
                  proposal.availableActions.length === 0)),
          ),
      ),
      items: z.array(
        z.object({
          id: z.string(),
          version: z.number().int().positive(),
          status: z.enum([
            "active",
            "correction_pending",
            "withdrawn",
            "invalidated",
            "expired",
          ]),
          target: z.enum(sharedMemoryTargets),
          authority: z.enum(sharedMemoryAuthorities),
          sourceUserId: z.string(),
          sourceDisplayName: z.string(),
          exactText: z.string(),
          claimType: z.enum(["source_perspective", "fact", "agreement"]),
          effect: memoryEffectSchema,
          acknowledgment: z.enum([
            "pending",
            "acknowledged",
            "disputed",
            "accepted",
          ]),
          availableActions: z.array(z.enum(["correct", "withdraw"])),
          updatedAt: z.iso.datetime(),
        }),
      ),
    }),
  }),
});

function isRoomLifecycleDenial(code: string | undefined) {
  return [
    "case_closed",
    "safety_hold",
    "relationship_paused",
    "relationship_unlinked",
  ].includes(code ?? "");
}

function isKnownCommandRejection(status: number, code: string | undefined) {
  return (
    (status === 400 && code === "invalid_request") ||
    (status === 403 && code === "forbidden") ||
    (status === 404 && code === "not_found") ||
    (status === 409 &&
      ["stale_version", "invalid_transition", "duplicate_mismatch"].includes(
        code ?? "",
      )) ||
    (status === 413 && code === "request_too_large") ||
    (status === 429 && code === "rate_limited")
  );
}

const labels = {
  case_limited_perspective: "Case perspective",
  durable_shared_perspective: "Relationship perspective",
  durable_shared_fact: "Shared fact",
  durable_shared_agreement: "Shared agreement",
  shared_perspective: "Source perspective",
  shared_dispute: "Disputed perspective",
  shared_fact: "Mutually accepted fact",
  shared_agreement: "Current shared commitment",
} as const;

function formatDate(value: string | null) {
  if (!value) return null;
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(new Date(value));
}

function decisionLabel(
  decision: SharedMemoryPublicProposalReadModel["availableActions"][number],
) {
  switch (decision) {
    case "acknowledge":
      return "Acknowledge perspective";
    case "dispute":
      return "Mark as disputed";
    case "dispute_and_store":
      return "Dispute and allow 90-day use";
    case "accept":
      return "Accept exact version";
    case "decline":
      return "Decline future use";
  }
}

export function selectSharedMemoryDisplay(shared: SharedMemoryReadModel) {
  const visibleProposals = shared.proposals.filter(
    (proposal) =>
      !(
        proposal.status === "active" &&
        proposal.decisionExpired &&
        shared.items.some(
          (item) =>
            item.status === "expired" && item.id === proposal.activeItem?.id,
        )
      ),
  );
  const visibleItems = shared.items.filter(
    (item) =>
      !visibleProposals.some(
        (proposal) =>
          proposal.status === "active" && proposal.activeItem?.id === item.id,
      ),
  );
  return { visibleProposals, visibleItems };
}

export function SharedMemoryPanel({
  verificationOnly = false,
  caseId,
  actorUserId,
  initialMemory,
  held,
  heldRef,
  getAuthorityToken,
  readPendingRef,
  commandActiveRef,
  correctionDraft,
  onCorrectionDraftChange,
  onRefreshFailed,
  onExpiryHold,
  onMemorySnapshot,
  onMemoryReadStarted,
  onCommandUnconfirmed,
  onRoomChanged,
  onAccessDenied,
  onSessionDenied,
}: Readonly<{
  verificationOnly?: boolean;
  caseId: string;
  actorUserId: string | null;
  initialMemory: SharedMemoryActorReadModel;
  held: boolean;
  heldRef: RefObject<boolean>;
  getAuthorityToken: () => string | null;
  readPendingRef: RefObject<number>;
  commandActiveRef: RefObject<boolean>;
  correctionDraft: SharedMemoryCorrectionDraft;
  onCorrectionDraftChange: (draft: SharedMemoryCorrectionDraft) => void;
  onRefreshFailed: (reason?: "rate_limited") => void;
  onExpiryHold: () => void;
  onMemorySnapshot: (shared: SharedMemoryReadModel) => boolean;
  onMemoryReadStarted: () => void;
  onCommandUnconfirmed: () => void;
  onRoomChanged: () => Promise<void>;
  onAccessDenied: () => void;
  onSessionDenied: () => void;
}>) {
  const [shared, setShared] = useState(initialMemory.shared);
  const [checkingInitial, setCheckingInitial] = useState(true);
  const [expiryHeld, setExpiryHeld] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const editingItemId = correctionDraft.itemId;
  const correctionText = correctionDraft.text;
  const mountedRef = useRef(true);
  const readGenerationRef = useRef(0);
  const deadlineGenerationRef = useRef(0);
  const deadlineTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deadlineCheckRef = useRef<(() => void) | null>(null);
  const expiryHeldRef = useRef(false);
  const operationRef = useRef<{ fingerprint: string; key: string } | null>(
    null,
  );
  const noticeRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (notice && !held) noticeRef.current?.focus();
  }, [held, notice]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      deadlineGenerationRef.current += 1;
      if (deadlineTimerRef.current !== null)
        clearTimeout(deadlineTimerRef.current);
      deadlineCheckRef.current = null;
    };
  }, []);

  function setCorrectionDraft(itemId: string | null, text: string) {
    if (!stillCurrent()) return;
    onCorrectionDraftChange({ itemId, text });
  }

  function stillCurrent(authority?: string) {
    const current = getAuthorityToken();
    return (
      mountedRef.current &&
      !expiryHeldRef.current &&
      !heldRef.current &&
      current !== null &&
      (authority === undefined || current === authority)
    );
  }

  function readMemoryEnvelope(value: unknown): SharedMemoryReadModel {
    const parsed = memoryPanelEnvelopeSchema.safeParse(value);
    if (
      !parsed.success ||
      parsed.data.data.shared.caseId !== caseId ||
      parsed.data.data.shared.relationshipId !==
        initialMemory.shared.relationshipId ||
      parsed.data.data.shared.proposals.some(
        (proposal) =>
          (proposal.projection === "own_submitted_correction" &&
            proposal.sourceUserId === actorUserId) ||
          (proposal.status === "correction_pending" &&
            proposal.sourceUserId !== actorUserId &&
            proposal.projection !== "own_submitted_correction"),
      )
    ) {
      throw new Error("Shared memory could not refresh.");
    }
    return parsed.data.data.shared;
  }

  function holdExpiredMemory() {
    if (expiryHeldRef.current) return;
    expiryHeldRef.current = true;
    setExpiryHeld(true);
    deadlineGenerationRef.current += 1;
    if (deadlineTimerRef.current !== null)
      clearTimeout(deadlineTimerRef.current);
    deadlineCheckRef.current = null;
    onExpiryHold();
  }

  function acceptTimedMemory(value: unknown, dispatchedAt: number) {
    let shared: SharedMemoryReadModel;
    try {
      shared = readMemoryEnvelope(value);
    } catch {
      holdExpiredMemory();
      return null;
    }
    const metadata = z
      .object({ meta: z.object({ generatedAt: z.iso.datetime() }) })
      .safeParse(value);
    if (!metadata.success) {
      holdExpiredMemory();
      return null;
    }
    const generatedAt = Date.parse(metadata.data.meta.generatedAt);
    const now = monotonicNow();
    if (
      !Number.isFinite(generatedAt) ||
      !Number.isFinite(dispatchedAt) ||
      !Number.isFinite(now) ||
      now < dispatchedAt
    ) {
      holdExpiredMemory();
      return null;
    }
    const deadlines = [
      ...shared.items
        .filter(
          (item) =>
            item.status === "active" || item.status === "correction_pending",
        )
        .map((item) => Date.parse(item.effect.expiresAt)),
      ...shared.proposals
        .filter((proposal) => !proposal.decisionExpired)
        .map((proposal) => Date.parse(proposal.effect.expiresAt)),
    ];
    if (deadlines.some((deadline) => !Number.isFinite(deadline))) {
      holdExpiredMemory();
      return null;
    }
    const remaining = deadlines.length
      ? deadlines.reduce(
          (earliest, value) => Math.min(earliest, value),
          Infinity,
        ) -
        generatedAt -
        (now - dispatchedAt)
      : null;
    if (remaining !== null && (!Number.isFinite(remaining) || remaining <= 0)) {
      holdExpiredMemory();
      return null;
    }
    if (!onMemorySnapshot(shared)) {
      holdExpiredMemory();
      return null;
    }
    const generation = ++deadlineGenerationRef.current;
    if (deadlineTimerRef.current !== null)
      clearTimeout(deadlineTimerRef.current);
    deadlineTimerRef.current = null;
    deadlineCheckRef.current = null;
    if (remaining !== null) {
      const deadline = now + remaining;
      const check = () => {
        if (
          generation !== deadlineGenerationRef.current ||
          !mountedRef.current ||
          expiryHeldRef.current
        )
          return;
        const current = monotonicNow();
        if (!Number.isFinite(current) || current < now || current >= deadline) {
          holdExpiredMemory();
          return;
        }
        if (deadlineTimerRef.current !== null)
          clearTimeout(deadlineTimerRef.current);
        deadlineTimerRef.current = setTimeout(
          check,
          Math.min(deadline - current, 2_147_483_647),
        );
      };
      deadlineCheckRef.current = check;
      deadlineTimerRef.current = setTimeout(
        check,
        Math.min(remaining, 2_147_483_647),
      );
    }
    return shared;
  }

  async function loadMemory() {
    if (!actorUserId) {
      onAccessDenied();
      throw new MemoryAccessDenied();
    }
    onMemoryReadStarted();
    const dispatchedAt = monotonicNow();
    const response = await fetch(`/api/cases/${caseId}/shared-memory`, {
      cache: "no-store",
      headers: { "X-Emorapy-Expected-Principal": actorUserId },
    });
    if (response.status === 401) {
      onSessionDenied();
      throw new MemoryAccessDenied();
    }
    if (response.redirected) {
      onAccessDenied();
      throw new MemoryAccessDenied();
    }
    if (!response.ok) {
      const payload = (await response.json().catch(() => ({}))) as ErrorPayload;
      if (
        response.status === 404 ||
        isRoomLifecycleDenial(payload.error?.code)
      ) {
        onAccessDenied();
        throw new MemoryAccessDenied();
      }
      if (response.status === 429 && payload.error?.code === "rate_limited")
        throw new MemoryRateLimited();
      throw new Error("Shared memory could not refresh.");
    }
    if (response.status !== 200)
      throw new Error("Shared memory could not refresh.");
    return { value: await response.json(), dispatchedAt };
  }

  useEffect(() => {
    let cancelled = false;
    let started = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let cancelRetryWait: (() => void) | null = null;
    const startWhenAuthorized = () => {
      if (cancelled || started || heldRef.current || commandActiveRef.current)
        return;
      const authority = getAuthorityToken();
      if (!authority) return;
      started = true;
      readPendingRef.current += 1;
      const generation = ++readGenerationRef.current;
      const isCurrentRead = () =>
        !cancelled &&
        generation === readGenerationRef.current &&
        !commandActiveRef.current &&
        stillCurrent(authority);
      const waitForRateLimitRetry = () =>
        new Promise<boolean>((resolve) => {
          let settled = false;
          const finish = (retry: boolean) => {
            if (settled) return;
            settled = true;
            if (retryTimer !== null) clearTimeout(retryTimer);
            retryTimer = null;
            cancelRetryWait = null;
            resolve(retry && isCurrentRead());
          };
          cancelRetryWait = () => finish(false);
          retryTimer = setTimeout(() => finish(true), 2_000);
        });
      const loadInitialMemory = async () => {
        try {
          return await loadMemory();
        } catch (error) {
          if (!(error instanceof MemoryRateLimited)) throw error;
          if (!isCurrentRead() || !(await waitForRateLimitRetry())) return null;
          if (!isCurrentRead()) return null;
          try {
            return await loadMemory();
          } catch (retryError) {
            if (retryError instanceof MemoryRateLimited)
              throw new MemoryRateLimitExhausted();
            throw retryError;
          }
        }
      };
      void loadInitialMemory()
        .then((result) => {
          if (result && isCurrentRead()) {
            const { value, dispatchedAt } = result;
            const current = acceptTimedMemory(value, dispatchedAt);
            if (!current) return;
            setShared(current);
            setCheckingInitial(false);
          }
        })
        .catch((error: unknown) => {
          if (!isCurrentRead() || error instanceof MemoryAccessDenied) return;
          onRefreshFailed(
            error instanceof MemoryRateLimitExhausted
              ? "rate_limited"
              : undefined,
          );
        })
        .finally(() => {
          readPendingRef.current -= 1;
        });
    };
    const observer = new MutationObserver(startWhenAuthorized);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-authenticated-page-stale"],
    });
    document.addEventListener("visibilitychange", startWhenAuthorized);
    window.addEventListener("focus", startWhenAuthorized);
    startWhenAuthorized();
    return () => {
      cancelled = true;
      cancelRetryWait?.();
      if (retryTimer !== null) clearTimeout(retryTimer);
      retryTimer = null;
      setCheckingInitial(true);
      observer.disconnect();
      document.removeEventListener("visibilitychange", startWhenAuthorized);
      window.removeEventListener("focus", startWhenAuthorized);
    };
    // A fresh mount, not every human-message version, starts the Memory read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caseId, actorUserId]);

  useEffect(() => {
    const checkDeadline = () => deadlineCheckRef.current?.();
    document.addEventListener("visibilitychange", checkDeadline);
    window.addEventListener("focus", checkDeadline);
    return () => {
      document.removeEventListener("visibilitychange", checkDeadline);
      window.removeEventListener("focus", checkDeadline);
      deadlineGenerationRef.current += 1;
      if (deadlineTimerRef.current !== null)
        clearTimeout(deadlineTimerRef.current);
      deadlineCheckRef.current = null;
    };
  }, [caseId, actorUserId]);

  function operationKey(fingerprint: string) {
    if (operationRef.current?.fingerprint === fingerprint) {
      return operationRef.current.key;
    }
    const operation = {
      fingerprint,
      key: `shared_memory_${crypto.randomUUID()}`,
    };
    operationRef.current = operation;
    return operation.key;
  }

  async function command(
    action: string,
    path: string,
    body: object,
    success: string,
    expectedDecision?: Readonly<{
      proposalId: string;
      decisionToken: string;
      decision: string;
    }>,
  ) {
    const authority = getAuthorityToken();
    if (!authority || !stillCurrent(authority) || commandActiveRef.current)
      return;
    commandActiveRef.current = true;
    readGenerationRef.current += 1;
    const fingerprint = JSON.stringify({ path, body });
    setBusy(action);
    setNotice(null);
    try {
      if (!actorUserId) {
        onAccessDenied();
        throw new Error("The shared-memory change was not confirmed.");
      }
      const response = await fetch(path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": operationKey(fingerprint),
          "X-Emorapy-Expected-Principal": actorUserId,
        },
        body: JSON.stringify(body),
      });
      if (response.status === 401) {
        onSessionDenied();
        return;
      }
      if (response.redirected) {
        onAccessDenied();
        return;
      }
      if (!response.ok) {
        const payload = (await response
          .json()
          .catch(() => ({}))) as ErrorPayload;
        if (isRoomLifecycleDenial(payload.error?.code)) {
          onAccessDenied();
          return;
        }
        if (!stillCurrent(authority)) return;
        if (response.status === 410 && payload.error?.code === "expired") {
          // This exact attempt was rejected; hold stale Memory without marking
          // that confirmed rejection as an unconfirmed in-flight command.
          commandActiveRef.current = false;
          holdExpiredMemory();
          return;
        }
        if (!isKnownCommandRejection(response.status, payload.error?.code)) {
          onCommandUnconfirmed();
          return;
        }
        if (payload.error?.code === "stale_version") {
          try {
            const { value, dispatchedAt } = await loadMemory();
            if (!stillCurrent(authority)) return;
            const current = acceptTimedMemory(value, dispatchedAt);
            if (!current) return;
            setShared(current);
          } catch (error) {
            if (
              stillCurrent(authority) &&
              !(error instanceof MemoryAccessDenied)
            )
              onRefreshFailed();
            return;
          }
        }
        setNotice(
          payload.error?.code === "stale_version"
            ? "This shared-memory state changed. The current version was loaded; review it before trying again."
            : (payload.error?.message ??
                "The shared-memory change was not saved."),
        );
        return;
      }
      if (response.status !== 200) {
        if (stillCurrent(authority)) onCommandUnconfirmed();
        return;
      }
      const payload: unknown = await response.json();
      readMemoryEnvelope(payload);
      if (expectedDecision) {
        const receipt = partnerDecisionReceiptSchema.safeParse(
          (payload as { receipt?: unknown }).receipt,
        );
        if (
          !receipt.success ||
          receipt.data.targetId !== expectedDecision.proposalId ||
          receipt.data.decisionToken !== expectedDecision.decisionToken ||
          receipt.data.decision !== expectedDecision.decision
        ) {
          if (stillCurrent(authority)) onCommandUnconfirmed();
          return;
        }
      }
      if (!stillCurrent(authority)) return;
      operationRef.current = null;
      setCorrectionDraft(null, "");
      setCheckingInitial(true);
      try {
        const { value, dispatchedAt } = await loadMemory();
        if (!stillCurrent(authority)) return;
        const current = acceptTimedMemory(value, dispatchedAt);
        if (!current) return;
        setShared(current);
        setCheckingInitial(false);
        await onRoomChanged();
        if (!stillCurrent(authority)) return;
        setNotice(success);
      } catch (error) {
        if (stillCurrent(authority) && !(error instanceof MemoryAccessDenied))
          onRefreshFailed();
      }
    } catch (error) {
      if (!stillCurrent(authority) || error instanceof MemoryAccessDenied)
        return;
      onCommandUnconfirmed();
    } finally {
      commandActiveRef.current = false;
      if (mountedRef.current) setBusy(null);
    }
  }

  function decide(
    proposal: SharedMemoryPublicProposalReadModel,
    decision: SharedMemoryPublicProposalReadModel["availableActions"][number],
  ) {
    if (!proposal.decisionToken) return;
    void command(
      `proposal-${proposal.id}-${decision}`,
      `/api/cases/${caseId}/shared-memory/proposals/${proposal.id}/decisions`,
      { decisionToken: proposal.decisionToken, decision },
      decision === "decline"
        ? "Future shared use was declined. No new memory item was created."
        : decision === "dispute" || decision === "dispute_and_store"
          ? "The perspective remains explicitly disputed; it did not become a fact."
          : "Your exact decision was recorded and the current shared state was refreshed.",
      {
        proposalId: proposal.id,
        decisionToken: proposal.decisionToken,
        decision,
      },
    );
  }

  function correct(item: SharedMemoryItemReadModel) {
    const exactText = correctionText.trim();
    if (!exactText) return;
    void command(
      `item-${item.id}-correct`,
      `/api/cases/${caseId}/shared-memory/items/${item.id}/corrections`,
      { expectedItemVersion: item.version, exactText },
      "The current item was suspended immediately. The corrected wording needs the target's exact decisions before future use.",
    );
  }

  function withdraw(item: SharedMemoryItemReadModel) {
    void command(
      `item-${item.id}-withdraw`,
      `/api/cases/${caseId}/shared-memory/items/${item.id}/withdraw`,
      { expectedItemVersion: item.version },
      "Future shared use stopped. Prior human exposure and historical receipts are not represented as erased.",
    );
  }

  if (verificationOnly) return null;

  if (held || expiryHeld) {
    return (
      <details
        className={styles.sharedMemoryPanel}
        data-testid="shared-memory-panel"
      >
        <summary>Shared memory unavailable</summary>
        <p>Reload this Room to check the current shared memory.</p>
      </details>
    );
  }

  if (checkingInitial) {
    return (
      <details
        className={styles.sharedMemoryPanel}
        data-testid="shared-memory-panel"
      >
        <summary>Checking shared memory</summary>
      </details>
    );
  }

  const activeCount = shared.items.filter(
    (item) => item.status === "active",
  ).length;
  const { visibleProposals, visibleItems } = selectSharedMemoryDisplay(shared);
  const awaitingCount = visibleProposals.filter(
    (proposal) => !proposal.decisionExpired,
  ).length;
  return (
    <details
      className={styles.sharedMemoryPanel}
      data-testid="shared-memory-panel"
    >
      <summary className={styles.sharedMemorySummary}>
        <span className={styles.memorySeal} aria-hidden="true">
          M
        </span>
        <span>
          <small>Permissioned context</small>
          <strong>Shared memory</strong>
        </span>
        <span className={styles.memoryCount}>
          {awaitingCount > 0
            ? `${awaitingCount} awaiting review`
            : `${activeCount} active`}
        </span>
      </summary>
      <div className={styles.sharedMemoryBody}>
        <p className={styles.sharedMemoryBoundary}>{shared.boundary}</p>

        {visibleProposals.map((proposal) => (
          <article className={styles.memoryProposal} key={proposal.id}>
            <div className={styles.memoryCardMeta}>
              <span>{labels[proposal.target]}</span>
              <span>
                {proposal.projection === "own_submitted_correction"
                  ? proposal.decisionExpired
                    ? "Your submitted correction"
                    : "Your submitted correction · awaiting source review"
                  : proposal.status === "correction_pending"
                    ? proposal.sourceUserId === actorUserId
                      ? "Private correction for your review"
                      : "Your submitted correction"
                    : proposal.sourceDisplayName}
              </span>
              {proposal.decisionExpired ? <span>Expired</span> : null}
            </div>
            <blockquote>{proposal.exactText}</blockquote>
            <p>{proposal.effect.expectedEffect}</p>
            <dl>
              <div>
                <dt>Scope</dt>
                <dd>{sharedMemoryScopeLabel(proposal.effect.scope)}</dd>
              </div>
              <div>
                <dt>Expiry</dt>
                <dd>{formatDate(proposal.effect.expiresAt)}</dd>
              </div>
              <div>
                <dt>Kind</dt>
                <dd>{sharedMemoryKindLabel(proposal.claimType)}</dd>
              </div>
              {proposal.projection !== "own_submitted_correction" ? (
                <div>
                  <dt>Decision</dt>
                  <dd>
                    {sharedMemoryDecisionLabel(proposal.requiredDecision)}
                  </dd>
                </div>
              ) : null}
            </dl>
            {proposal.target === "durable_shared_perspective" ? (
              <p className={styles.memoryConsentNote}>
                Disagreeing with the wording and permitting 90-day storage are
                separate facts. “Dispute and allow” records both; “Decline”
                stores no durable item.
              </p>
            ) : null}
            {proposal.availableActions.length > 0 ? (
              <div className={styles.memoryButtons}>
                {proposal.availableActions.map((decision) => (
                  <button
                    key={decision}
                    type="button"
                    disabled={busy !== null}
                    onClick={() => decide(proposal, decision)}
                  >
                    {busy === `proposal-${proposal.id}-${decision}`
                      ? "Saving decision..."
                      : decisionLabel(decision)}
                  </button>
                ))}
                {proposal.activeItem ? (
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() =>
                      void command(
                        `item-${proposal.activeItem!.id}-withdraw`,
                        `/api/cases/${caseId}/shared-memory/items/${proposal.activeItem!.id}/withdraw`,
                        {
                          expectedItemVersion: proposal.activeItem!.version,
                        },
                        "Future shared use stopped without requiring acknowledgment or dispute.",
                      )
                    }
                  >
                    {busy === `item-${proposal.activeItem.id}-withdraw`
                      ? "Withdrawing..."
                      : "Withdraw future use"}
                  </button>
                ) : null}
              </div>
            ) : (
              <p className={styles.memoryWaiting}>
                {proposal.decisionExpired
                  ? "This proposal has expired. Decisions can no longer be recorded under these terms."
                  : proposal.status === "correction_pending"
                    ? proposal.sourceUserId === actorUserId
                      ? "Review this correction in your private outcome for its original Case before approving its exact wording."
                      : "Your correction is waiting for the source to review it."
                    : "Waiting for the exact decision from the other participant."}
              </p>
            )}
          </article>
        ))}

        {visibleItems.map((item) => (
          <article
            className={styles.memoryItem}
            key={item.id}
            data-status={item.status}
          >
            <div className={styles.memoryCardMeta}>
              <span>{labels[item.authority]}</span>
              <span>{item.sourceDisplayName}</span>
              <span>{sharedMemoryItemStatusLabel(item.status)}</span>
            </div>
            <blockquote>{item.exactText}</blockquote>
            <p>
              {labels[item.target]} ·{" "}
              {sharedMemoryAcknowledgmentLabel(item.acknowledgment)} · expires{" "}
              {formatDate(item.effect.expiresAt)}
            </p>
            {item.effect.reviewAt ? (
              <small>Review point: {formatDate(item.effect.reviewAt)}</small>
            ) : null}
            {item.status === "active" ? (
              <p>{item.effect.expectedEffect}</p>
            ) : null}
            {item.status === "withdrawn" ? (
              <p>
                Future use stopped. Earlier approval cannot restart this shared
                memory.
              </p>
            ) : item.status === "invalidated" ? (
              <p>
                Future use stopped because this shared memory was invalidated.
                Earlier approval cannot restart it.
              </p>
            ) : null}
            {editingItemId === item.id ? (
              <div className={styles.memoryCorrection}>
                <label>
                  Corrected exact wording
                  <textarea
                    rows={3}
                    maxLength={1_500}
                    value={correctionText}
                    onChange={(event) =>
                      setCorrectionDraft(editingItemId, event.target.value)
                    }
                  />
                </label>
                <p>
                  Starting this correction suspends the current item
                  immediately. Rejection will not silently restore it.
                </p>
                <div className={styles.memoryButtons}>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => correct(item)}
                  >
                    {busy === `item-${item.id}-correct`
                      ? "Suspending and saving..."
                      : "Start correction"}
                  </button>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => setCorrectionDraft(null, "")}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : null}
            {item.availableActions.length > 0 && editingItemId !== item.id ? (
              <div className={styles.memoryButtons}>
                {item.availableActions.includes("correct") ? (
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => {
                      setCorrectionDraft(item.id, item.exactText);
                    }}
                  >
                    Propose correction
                  </button>
                ) : null}
                {item.availableActions.includes("withdraw") ? (
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => withdraw(item)}
                  >
                    {busy === `item-${item.id}-withdraw`
                      ? "Withdrawing..."
                      : "Withdraw future use"}
                  </button>
                ) : null}
              </div>
            ) : null}
          </article>
        ))}

        {visibleProposals.length === 0 && visibleItems.length === 0 ? (
          <p className={styles.memoryEmpty}>
            No approved shared wording is available in this case.
          </p>
        ) : null}

        {notice ? (
          <p
            ref={noticeRef}
            className={styles.memoryNotice}
            role="status"
            tabIndex={-1}
          >
            {notice}
          </p>
        ) : null}
      </div>
    </details>
  );
}
