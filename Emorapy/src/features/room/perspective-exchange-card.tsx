"use client";

import { useEffect, useRef, useState } from "react";

import type {
  PerspectiveExchangeEntryReadModel,
  PerspectiveExchangeReadModel,
  PerspectiveExchangeReviewOutcome,
  RoomReadModel,
} from "@/shared/contracts/room";

import styles from "./room.module.css";

type ErrorPayload = Readonly<{
  error?: Readonly<{ code?: string; message?: string }>;
}>;

function isKnownRejection(status: number, code: string | undefined) {
  return (
    (status === 400 && code === "invalid_request") ||
    (status === 403 && code === "forbidden") ||
    (status === 404 && code === "not_found") ||
    (status === 410 && code === "expired") ||
    (status === 413 && code === "request_too_large") ||
    (status === 429 && code === "rate_limited") ||
    (status === 409 &&
      ["stale_version", "invalid_transition", "duplicate_mismatch"].includes(
        code ?? "",
      ))
  );
}

async function awaitExchangeCommand<T>(exchange: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      exchange,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Exchange command timed out.")),
          10_000,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

type Props = Readonly<{
  room: RoomReadModel;
  currentUserId: string;
  loadRoom: () => Promise<RoomReadModel>;
  replaceRoom: (room: RoomReadModel) => boolean;
  getAuthorityToken: () => string | null;
  onAccessDenied: () => void;
  onSessionDenied: () => void;
}>;

function entryLabel(entry: PerspectiveExchangeEntryReadModel) {
  if (entry.entryType === "perspective") return "Perspective";
  if (entry.entryType === "restatement") {
    return entry.supersedesEntryId ? "Corrected restatement" : "Restatement";
  }
  if (entry.entryType === "correction_request") {
    return "Correction requested";
  }
  const labels: Record<
    Exclude<PerspectiveExchangeReviewOutcome, "correction_requested">,
    string
  > = {
    accurate_enough: "Accurate enough",
    disputed: "Dispute preserved",
    unknown: "Unknown preserved",
  };
  return entry.reviewOutcome && entry.reviewOutcome !== "correction_requested"
    ? labels[entry.reviewOutcome]
    : "Review saved";
}

function statusCopy(exchange: PerspectiveExchangeReadModel) {
  switch (exchange.status) {
    case "offered":
      return "Waiting for separate decisions";
    case "active":
      return exchange.currentStepLabel ?? "Exchange active";
    case "declined":
      return "Declined without requiring a reason";
    case "left":
      return "Ended; ordinary chat remains open";
    case "completed":
      return "Complete; no agreement is inferred";
  }
}

export function PerspectiveExchangeCard({
  room,
  currentUserId,
  loadRoom,
  replaceRoom,
  getAuthorityToken,
  onAccessDenied,
  onSessionDenied,
}: Props) {
  const exchange = room.perspectiveExchange;
  const [privateText, setPrivateText] = useState("");
  const [expanded, setExpanded] = useState(
    exchange?.status === "offered" || exchange?.status === "active",
  );
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [readbackUnverified, setReadbackUnverified] = useState(false);
  const unconfirmedRef = useRef(false);
  const commandPhaseRef = useRef<"command" | "readback">("command");
  const pendingRef = useRef(false);
  const mountedRef = useRef(false);
  const mountGenerationRef = useRef(0);
  const loadedDraftIdentity = useRef<string | null>(null);
  const loadedDraftScope = useRef<string | null>(null);
  const draftDirtyRef = useRef(false);
  const draftRevisionRef = useRef(0);
  const loadedExpansionIdentity = useRef<string | null>(null);
  const operationRef = useRef<{
    fingerprint: string;
    key: string;
  } | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    mountGenerationRef.current += 1;
    if (unconfirmedRef.current) {
      setReadbackUnverified(commandPhaseRef.current === "readback");
      setUnconfirmed(true);
    }
    return () => {
      mountedRef.current = false;
      mountGenerationRef.current += 1;
      if (pendingRef.current) unconfirmedRef.current = true;
    };
  }, []);

  useEffect(() => {
    const identity = exchange
      ? `${exchange.id}:${exchange.proposalVersion}:${exchange.currentStep ?? "none"}:${exchange.privateDraft?.version ?? 0}`
      : "none";
    if (loadedDraftIdentity.current === identity) return;
    const scope = exchange
      ? `${exchange.id}:${exchange.currentStep ?? "none"}:${exchange.currentTurnUserId ?? "none"}`
      : "none";
    const preserveLocalText =
      loadedDraftScope.current === scope && draftDirtyRef.current;
    loadedDraftIdentity.current = identity;
    loadedDraftScope.current = scope;
    if (!preserveLocalText) {
      draftDirtyRef.current = false;
      setPrivateText(exchange?.privateDraft?.text ?? "");
    }
  }, [exchange]);

  useEffect(() => {
    if (!exchange) return;
    const identity = `${exchange.id}:${exchange.proposalVersion}:${exchange.status}`;
    if (loadedExpansionIdentity.current === identity) return;
    loadedExpansionIdentity.current = identity;
    setExpanded(exchange.status === "offered" || exchange.status === "active");
  }, [exchange]);

  function idempotencyKey(fingerprint: string) {
    if (operationRef.current?.fingerprint === fingerprint) {
      return operationRef.current.key;
    }
    const operation = {
      fingerprint,
      key: `perspective_exchange_${crypto.randomUUID()}`,
    };
    operationRef.current = operation;
    return operation.key;
  }

  async function runCommand(
    action: string,
    path: string,
    body: object,
    successNotice: string,
  ) {
    if (pendingRef.current || unconfirmedRef.current) return false;
    const token = getAuthorityToken();
    if (!token) return false;
    const generation = mountGenerationRef.current;
    const current = () =>
      mountedRef.current &&
      mountGenerationRef.current === generation &&
      getAuthorityToken() === token;
    const holdUnknown = () => {
      unconfirmedRef.current = true;
      if (mountedRef.current) setUnconfirmed(true);
    };
    const holdReadback = () => {
      commandPhaseRef.current = "readback";
      unconfirmedRef.current = true;
      if (mountedRef.current) {
        setReadbackUnverified(true);
        setUnconfirmed(true);
      }
    };
    const fingerprint = JSON.stringify({ path, body });
    const submittedDraftRevision = draftRevisionRef.current;
    commandPhaseRef.current = "command";
    pendingRef.current = true;
    setBusyAction(action);
    setNotice(null);
    try {
      const key = idempotencyKey(fingerprint);
      const exchangeResponse = (async () => {
        const response = await fetch(path, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": key,
            "X-Emorapy-Expected-Principal": currentUserId,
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
        const lifecyclePayload: ErrorPayload | null =
          response.status === 410 || response.status === 423
            ? ((await response.json().catch(() => ({}))) as ErrorPayload)
            : null;
        const lifecycleCode = lifecyclePayload?.error?.code;
        if (
          (response.status === 410 &&
            (lifecycleCode === "case_closed" ||
              lifecycleCode === "relationship_unlinked")) ||
          (response.status === 423 &&
            (lifecycleCode === "safety_hold" ||
              lifecycleCode === "relationship_paused"))
        ) {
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
        const result: unknown =
          lifecyclePayload ?? (await response.json().catch(() => ({})));
        return { response, result };
      })();
      const received = await awaitExchangeCommand(exchangeResponse);
      if (received === null) return false;
      const { response, result } = received;
      if (!current()) {
        holdUnknown();
        return false;
      }
      if (
        response.status === 408 ||
        response.status === 429 ||
        response.status >= 500 ||
        (response.ok && response.status !== 200)
      ) {
        holdUnknown();
        return false;
      }
      if (!response.ok) {
        const payload = result as ErrorPayload;
        if (!isKnownRejection(response.status, payload.error?.code)) {
          holdUnknown();
          return false;
        }
        if (payload.error?.code === "stale_version") {
          const refreshed = await loadRoom();
          if (!current() || !replaceRoom(refreshed)) return false;
        }
        setNotice(
          payload.error?.code === "stale_version"
            ? "The exchange changed. Current saved state was loaded; review before trying again."
            : (payload.error?.message ?? "The exchange action was not saved."),
        );
        return false;
      }
      if (
        !result ||
        typeof result !== "object" ||
        !("data" in result) ||
        !("receipt" in result)
      ) {
        holdUnknown();
        return false;
      }
      const data = result.data as { id?: unknown } | null;
      const receipt = result.receipt as Record<string, unknown> | null;
      const expectedCommand =
        action === "propose"
          ? "perspective_exchange.propose"
          : action === "accept" || action === "decline"
            ? "perspective_exchange.decide"
            : action === "save-draft"
              ? "perspective_exchange.draft.save"
              : "perspective_exchange.act";
      if (
        !data ||
        typeof data.id !== "string" ||
        !data.id ||
        (exchange && data.id !== exchange.id) ||
        !receipt ||
        receipt.commandType !== expectedCommand ||
        receipt.targetId !== data.id ||
        typeof receipt.operationId !== "string" ||
        !receipt.operationId ||
        typeof receipt.resultingVersion !== "number" ||
        !Number.isSafeInteger(receipt.resultingVersion) ||
        receipt.resultingVersion < 1 ||
        (receipt.idempotencyStatus !== "created" &&
          receipt.idempotencyStatus !== "replayed")
      ) {
        holdUnknown();
        return false;
      }
      commandPhaseRef.current = "readback";
      let refreshed: RoomReadModel;
      try {
        refreshed = await awaitExchangeCommand(loadRoom());
      } catch {
        holdReadback();
        return false;
      }
      const laterDraftEdits =
        action === "save-draft" &&
        draftRevisionRef.current !== submittedDraftRevision;
      if (!current() || !replaceRoom(refreshed)) {
        holdReadback();
        return false;
      }
      if (action === "save-draft" && !laterDraftEdits) {
        draftDirtyRef.current = false;
      }
      operationRef.current = null;
      setNotice(
        laterDraftEdits
          ? "Your earlier private draft was saved. Your newer edits are not saved yet."
          : successNotice,
      );
      return true;
    } catch {
      holdUnknown();
      return false;
    } finally {
      pendingRef.current = false;
      if (mountedRef.current) setBusyAction(null);
    }
  }

  function propose() {
    void runCommand(
      "propose",
      `/api/cases/${room.caseId}/modules/perspective-exchange`,
      { expectedRoomVersion: room.roomVersion },
      "Proposal shared. No acceptance was recorded for either person.",
    );
  }

  function decide(decision: "accept" | "decline") {
    if (!exchange) return;
    void runCommand(
      decision,
      `/api/cases/${room.caseId}/modules/${exchange.id}/decisions`,
      {
        decision,
        expectedProposalVersion: exchange.proposalVersion,
        expectedStateVersion: exchange.stateVersion,
      },
      decision === "accept"
        ? "Your acceptance was saved separately. It does not reveal or create the other person's decision."
        : "The exchange was declined. No reason was requested.",
    );
  }

  function saveDraft() {
    if (!exchange?.currentStep || !privateText.trim()) return;
    void runCommand(
      "save-draft",
      `/api/cases/${room.caseId}/modules/${exchange.id}/draft`,
      {
        step: exchange.currentStep,
        exactText: privateText.trim(),
        expectedDraftVersion: exchange.privateDraft?.version ?? 0,
        expectedProposalVersion: exchange.proposalVersion,
        expectedStateVersion: exchange.stateVersion,
      },
      "Private draft saved. It was not published to the room.",
    );
  }

  function submitText(action: "submit_perspective" | "submit_restatement") {
    if (!exchange || !privateText.trim()) return;
    void runCommand(
      action,
      `/api/cases/${room.caseId}/modules/${exchange.id}/actions`,
      {
        action,
        exactText: privateText.trim(),
        expectedProposalVersion: exchange.proposalVersion,
        expectedStateVersion: exchange.stateVersion,
      },
      action === "submit_perspective"
        ? "Perspective submitted to the shared exchange."
        : "Restatement submitted to the shared exchange.",
    );
  }

  function review(outcome: PerspectiveExchangeReviewOutcome) {
    if (!exchange) return;
    if (outcome === "correction_requested" && !privateText.trim()) return;
    const body = {
      action: "review_restatement" as const,
      outcome,
      expectedProposalVersion: exchange.proposalVersion,
      expectedStateVersion: exchange.stateVersion,
      ...(outcome === "correction_requested"
        ? { correctionText: privateText.trim() }
        : {}),
    };
    const labels: Record<PerspectiveExchangeReviewOutcome, string> = {
      accurate_enough: "Review saved as accurate enough.",
      correction_requested:
        "Correction request submitted. The restatement can now be revised.",
      disputed:
        "The remaining dispute was preserved without forcing agreement.",
      unknown: "The unknown was preserved without forcing certainty.",
    };
    void runCommand(
      `review-${outcome}`,
      `/api/cases/${room.caseId}/modules/${exchange.id}/actions`,
      body,
      labels[outcome],
    );
  }

  function leave() {
    if (!exchange) return;
    void runCommand(
      "leave",
      `/api/cases/${room.caseId}/modules/${exchange.id}/actions`,
      {
        action: "leave",
        expectedProposalVersion: exchange.proposalVersion,
        expectedStateVersion: exchange.stateVersion,
      },
      "You left the exchange without giving a reason. Ordinary chat remains open.",
    );
  }

  if (unconfirmed) {
    return (
      <section
        className={styles.exchangeCard}
        aria-label="Perspective Exchange"
      >
        <p role="status">
          {readbackUnverified
            ? "An exchange response was received, but the current Room could not be verified. Reload this Room to review. Unsaved tool drafts may be lost."
            : "The exchange change may have been saved. Reload this Room to check its current state. The earlier request may still complete after reload. Unsaved tool drafts may be lost."}
        </p>
        <a href={`/rooms/${room.roomId}`}>Reload Room</a>
      </section>
    );
  }

  if (!exchange) {
    return room.availableActions.includes("propose_perspective_exchange") ? (
      <section
        className={`${styles.exchangeCard} ${styles.exchangeInvitation}`}
        aria-labelledby="perspective-exchange-invitation"
      >
        <div className={styles.exchangeMark} aria-hidden="true">
          ↔
        </div>
        <div>
          <p className={styles.exchangeKicker}>Optional shared structure</p>
          <h2 id="perspective-exchange-invitation">
            Try a guided perspective exchange
          </h2>
          <p>
            Propose a turn-by-turn restatement without asking either person to
            agree, apologize, or stop ordinary chat.
          </p>
        </div>
        <button type="button" disabled={busyAction !== null} onClick={propose}>
          {busyAction === "propose" ? "Proposing..." : "Propose exchange"}
        </button>
        {notice ? <p role="status">{notice}</p> : null}
      </section>
    ) : null;
  }

  const isActiveTurn = exchange.currentTurnUserId === currentUserId;
  const canSubmitPerspective =
    exchange.availableActions.includes("submit_perspective");
  const canSubmitRestatement =
    exchange.availableActions.includes("submit_restatement");
  const canReview = exchange.availableActions.includes("review_restatement");
  const isTerminal = ["declined", "left", "completed"].includes(
    exchange.status,
  );

  return (
    <details
      className={styles.exchangeCard}
      data-status={exchange.status}
      open={expanded}
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary className={styles.exchangeSummary}>
        <span className={styles.exchangeMark} aria-hidden="true">
          ↔
        </span>
        <span>
          <span className={styles.exchangeKicker}>Guided exchange</span>
          <strong>Represent before responding</strong>
        </span>
        <span className={styles.exchangeStatus} data-status={exchange.status}>
          {statusCopy(exchange)}
        </span>
      </summary>

      <div className={styles.exchangeBody}>
        <p className={styles.exchangePurpose}>{exchange.rules.purpose}</p>

        <details className={styles.exchangeRules}>
          <summary>Purpose, visibility, and exit rules</summary>
          <ol>
            {exchange.rules.sequence.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <p>{exchange.rules.visibility}</p>
          <p>{exchange.rules.exitBoundary}</p>
          <p>{exchange.rules.effect}</p>
        </details>

        {exchange.entries.length ? (
          <ol
            className={styles.exchangeEntries}
            aria-label="Submitted exchange"
          >
            {exchange.entries.map((entry) => (
              <li
                key={entry.id}
                data-own={entry.authorUserId === currentUserId}
              >
                <div>
                  <strong>{entry.authorDisplayName}</strong>
                  <span>{entryLabel(entry)}</span>
                </div>
                {entry.text ? <p>{entry.text}</p> : null}
                <small>
                  {entry.phase === "first" ? "First role" : "Reversed role"}
                  {entry.supersedesEntryId
                    ? " · Replaces prior restatement"
                    : ""}
                </small>
              </li>
            ))}
          </ol>
        ) : exchange.status === "active" ? (
          <p className={styles.exchangeEmpty}>No shared entry yet.</p>
        ) : null}

        {exchange.status === "offered" ? (
          <section
            className={styles.exchangeConsent}
            aria-label="Your decision"
          >
            {exchange.actorDecision === "accept" ? (
              <p>
                <strong>Your acceptance is saved privately.</strong> The
                exchange starts only if the other person separately accepts this
                exact proposal.
              </p>
            ) : exchange.actorDecision === "decline" ? (
              <p>Your decline is saved. No reason is required.</p>
            ) : (
              <>
                <p>
                  This is a proposal, not acceptance. Your decision is stored
                  separately and remains private while pending.
                </p>
                <div className={styles.exchangeActions}>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => decide("accept")}
                  >
                    {busyAction === "accept" ? "Saving..." : "Accept privately"}
                  </button>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => decide("decline")}
                  >
                    {busyAction === "decline" ? "Declining..." : "Not now"}
                  </button>
                </div>
              </>
            )}
          </section>
        ) : null}

        {exchange.status === "active" ? (
          <section className={styles.exchangeTurn} aria-label="Current turn">
            <div className={styles.exchangeTurnHeader}>
              <div>
                <span>Current turn</span>
                <strong>
                  {isActiveTurn
                    ? "Your private workspace"
                    : `${exchange.currentTurnDisplayName}'s turn`}
                </strong>
              </div>
              <span>{exchange.currentStepLabel}</span>
            </div>

            {isActiveTurn ? (
              <div className={styles.exchangeWorkspace}>
                <label htmlFor={`perspective-draft-${exchange.id}`}>
                  {canReview
                    ? "Private correction note"
                    : canSubmitPerspective
                      ? "Draft your perspective"
                      : "Draft your restatement"}
                </label>
                <textarea
                  id={`perspective-draft-${exchange.id}`}
                  rows={4}
                  maxLength={2_000}
                  value={privateText}
                  readOnly={busyAction !== null && busyAction !== "save-draft"}
                  onChange={(event) => {
                    draftRevisionRef.current += 1;
                    draftDirtyRef.current = true;
                    setPrivateText(event.target.value);
                  }}
                  placeholder={
                    canReview
                      ? "Only shared if you choose Request correction..."
                      : "Private until you explicitly submit..."
                  }
                />
                <p>
                  Saving keeps this text private. Submitting or requesting a
                  correction shares it with both participants. Leading and
                  trailing whitespace is removed when saving or submitting.
                </p>
                {busyAction !== null && busyAction !== "save-draft" ? (
                  <p>The draft is read-only while this action finishes.</p>
                ) : null}
                <div className={styles.exchangeActions}>
                  <button
                    type="button"
                    disabled={!privateText.trim() || busyAction !== null}
                    onClick={saveDraft}
                  >
                    {busyAction === "save-draft"
                      ? "Saving privately..."
                      : "Save private draft"}
                  </button>
                  {canSubmitPerspective ? (
                    <button
                      type="button"
                      disabled={!privateText.trim() || busyAction !== null}
                      onClick={() => submitText("submit_perspective")}
                    >
                      {busyAction === "submit_perspective"
                        ? "Submitting..."
                        : "Submit perspective"}
                    </button>
                  ) : null}
                  {canSubmitRestatement ? (
                    <button
                      type="button"
                      disabled={!privateText.trim() || busyAction !== null}
                      onClick={() => submitText("submit_restatement")}
                    >
                      {busyAction === "submit_restatement"
                        ? "Submitting..."
                        : "Submit restatement"}
                    </button>
                  ) : null}
                </div>
                {canReview ? (
                  <fieldset className={styles.exchangeReview}>
                    <legend>How accurately were you represented?</legend>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => review("accurate_enough")}
                    >
                      Accurate enough
                    </button>
                    <button
                      type="button"
                      disabled={!privateText.trim() || busyAction !== null}
                      onClick={() => review("correction_requested")}
                    >
                      Request correction
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => review("disputed")}
                    >
                      Keep disputed
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => review("unknown")}
                    >
                      Mark unknown
                    </button>
                  </fieldset>
                ) : null}
              </div>
            ) : (
              <p className={styles.exchangeWaiting}>
                You can keep using ordinary chat while the other person takes
                this turn. No private draft or pending decision is shown here.
              </p>
            )}

            <button
              type="button"
              className={styles.exchangeLeave}
              disabled={busyAction !== null}
              onClick={leave}
            >
              {busyAction === "leave" ? "Leaving..." : "Leave exchange"}
            </button>
          </section>
        ) : null}

        {isTerminal &&
        room.availableActions.includes("propose_perspective_exchange") ? (
          <section className={styles.exchangeRestart}>
            <p>
              This exchange is closed. A new proposal starts with fresh,
              separate decisions and does not reuse prior drafts.
            </p>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={propose}
            >
              {busyAction === "propose"
                ? "Proposing..."
                : "Propose a new exchange"}
            </button>
          </section>
        ) : null}

        {notice ? (
          <p className={styles.exchangeNotice} role="status">
            {notice}
          </p>
        ) : null}
      </div>
    </details>
  );
}
