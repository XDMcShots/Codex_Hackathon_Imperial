"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";

import type { RoomReadModel } from "@/shared/contracts/room";

import styles from "./room.module.css";

type ErrorPayload = Readonly<{
  error?: Readonly<{ code?: string; message?: string; retryable?: boolean }>;
}>;
type Props = Readonly<{
  room: RoomReadModel;
  currentUserId: string;
  loadRoom: () => Promise<RoomReadModel>;
  replaceRoom: (room: RoomReadModel) => boolean;
  getAuthorityToken: () => string | null;
  onAccessDenied: () => void;
  onSessionDenied: () => void;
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

function isLifecycleDenial(status: number, code: string | undefined) {
  return (
    (status === 410 &&
      (code === "case_closed" || code === "relationship_unlinked")) ||
    (status === 423 &&
      (code === "safety_hold" || code === "relationship_paused"))
  );
}

async function awaitAgreementExchange<T>(exchange: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      exchange,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Agreement request timed out.")),
          10_000,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

const blankProposal = {
  exactText: "",
  purpose: "",
  responsibilityKind: "both" as "both" | "participant",
  responsibleUserId: "",
  responsibilities: "",
  expectedAction: "",
  trigger: "",
  exceptions: "",
  fallback: "",
  reviewCondition: "",
};

function resolutionLabel(kind: "skipped" | "revision_requested" | "rejected") {
  if (kind === "skipped") return "Skipped for now";
  if (kind === "revision_requested") return "Revision requested";
  return "Not jointly accepted";
}

export function AgreementCard(props: Props) {
  const actor = props.room.participants.find(
    (participant) => participant.isCurrentUser,
  )?.id;
  return (
    <AgreementCardContent
      key={`${props.room.caseId}:${actor ?? "unknown"}`}
      {...props}
    />
  );
}

function AgreementCardContent({
  room,
  currentUserId,
  loadRoom,
  replaceRoom,
  getAuthorityToken,
  onAccessDenied,
  onSessionDenied,
}: Props) {
  const agreement = room.agreement;
  const pending = agreement?.pending ?? null;
  const active = agreement?.active ?? null;
  const unresolved = agreement?.latestUnresolved ?? null;
  const displayedVersion = `${pending?.version ?? "none"}:${active?.version ?? "none"}`;
  const [expansion, setExpansion] = useState({
    version: displayedVersion,
    open: Boolean(pending || active || unresolved),
  });
  // New public versions remain visible without remounting private local state.
  const expanded =
    expansion.version === displayedVersion
      ? expansion.open
      : Boolean(pending || active || unresolved);
  function setExpanded(open: boolean) {
    setExpansion({ version: displayedVersion, open });
  }
  const [writing, setWriting] = useState(false);
  const [proposal, setProposal] = useState(blankProposal);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [slowAction, setSlowAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [staleReadHeld, setStaleReadHeld] = useState(false);
  const unconfirmedRef = useRef(false);
  const staleReadHeldRef = useRef(false);
  const pendingRef = useRef(false);
  const mountGeneration = useRef(0);
  const proposalRevision = useRef(0);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    mountGeneration.current += 1;
    if (unconfirmedRef.current) setUnconfirmed(true);
    return () => {
      mounted.current = false;
      mountGeneration.current += 1;
      if (pendingRef.current) unconfirmedRef.current = true;
    };
  }, []);
  const generation = useRef<{
    intent: string;
    key: string;
    saved: boolean;
  } | null>(null);
  const [usedGenerationIntent, setUsedGenerationIntent] = useState<
    string | null
  >(null);
  const generationIntent = JSON.stringify({
    caseId: room.caseId,
    actor: room.participants.find((participant) => participant.isCurrentUser)
      ?.id,
    roomVersion: room.roomVersion,
    charterVersion: room.charter.version,
    frameId: room.sharedFrame?.id,
    frameVersion: room.sharedFrame?.version,
    latestAgreementVersion: agreement?.latestVersion ?? 0,
    pendingVersion: pending?.version ?? null,
    activeVersion: active?.version ?? null,
  });
  const operationRef = useRef<{ fingerprint: string; key: string } | null>(
    null,
  );

  function idempotencyKey(fingerprint: string) {
    if (operationRef.current?.fingerprint === fingerprint) {
      return operationRef.current.key;
    }
    const operation = {
      fingerprint,
      key: `agreement_${crypto.randomUUID()}`,
    };
    operationRef.current = operation;
    return operation.key;
  }

  async function runCommand(
    action: string,
    path: string,
    body: object,
    successNotice: string,
    expectedReceiptVersion?: number,
  ) {
    if (
      pendingRef.current ||
      unconfirmedRef.current ||
      staleReadHeldRef.current
    )
      return false;
    const token = getAuthorityToken();
    if (!token) return false;
    const generationAtStart = mountGeneration.current;
    const current = () =>
      mounted.current &&
      mountGeneration.current === generationAtStart &&
      getAuthorityToken() === token;
    const holdUnknown = () => {
      unconfirmedRef.current = true;
      if (mounted.current) setUnconfirmed(true);
    };
    const fingerprint = JSON.stringify({ path, body });
    pendingRef.current = true;
    setBusyAction(action);
    setNotice(null);
    try {
      const key = idempotencyKey(fingerprint);
      const exchange = (async () => {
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
        if (response.status === 408 || response.status === 429)
          return { response, result: null };
        if (!response.ok) {
          const payload = (await response
            .json()
            .catch(() => ({}))) as ErrorPayload;
          if (isLifecycleDenial(response.status, payload.error?.code)) {
            onAccessDenied();
            return null;
          }
          return { response, result: payload as unknown };
        }
        return {
          response,
          result:
            response.status === 200
              ? ((await response.json()) as unknown)
              : null,
        };
      })();
      const received = await awaitAgreementExchange(exchange);
      if (received === null) return false;
      const { response, result } = received;
      if (response.status === 408 || response.status === 429) {
        holdUnknown();
        return false;
      }
      if (!response.ok) {
        const payload = result as ErrorPayload;
        if (
          !current() ||
          !isKnownRejection(response.status, payload.error?.code)
        ) {
          holdUnknown();
          return false;
        }
        if (payload.error?.code === "stale_version") {
          try {
            const refreshed = await awaitAgreementExchange(loadRoom());
            if (!current() || !replaceRoom(refreshed)) throw new Error();
          } catch {
            staleReadHeldRef.current = true;
            if (mounted.current) setStaleReadHeld(true);
            return false;
          }
        }
        operationRef.current = null;
        setNotice(
          payload.error?.code === "stale_version"
            ? "The agreement state changed. Current saved state was loaded; review before trying again."
            : (payload.error?.message ?? "The agreement action was not saved."),
        );
        return false;
      }
      if (!current() || response.status !== 200) {
        holdUnknown();
        return false;
      }
      if (
        !current() ||
        !result ||
        typeof result !== "object" ||
        !("data" in result) ||
        !("receipt" in result)
      ) {
        holdUnknown();
        return false;
      }
      const data = result.data as {
        id?: unknown;
        latestUnresolved?: { id?: unknown } | null;
      } | null;
      const receipt = result.receipt as Record<string, unknown> | null;
      const expectedCommand =
        action === "publish"
          ? "agreement.propose"
          : action === "skip"
            ? "agreement.skip"
            : action === "retire"
              ? "agreement.retire"
              : "agreement.decide";
      if (
        !data ||
        typeof data !== "object" ||
        !receipt ||
        typeof receipt !== "object" ||
        receipt.commandType !== expectedCommand ||
        typeof receipt.targetId !== "string" ||
        !receipt.targetId ||
        (action === "skip"
          ? receipt.targetId !== (data.id ?? data.latestUnresolved?.id)
          : receipt.targetId !== data.id) ||
        typeof receipt.operationId !== "string" ||
        !receipt.operationId ||
        typeof receipt.resultingVersion !== "number" ||
        !Number.isSafeInteger(receipt.resultingVersion) ||
        receipt.resultingVersion < 1 ||
        (expectedReceiptVersion !== undefined &&
          receipt.resultingVersion !== expectedReceiptVersion) ||
        (receipt.idempotencyStatus !== "created" &&
          receipt.idempotencyStatus !== "replayed")
      ) {
        holdUnknown();
        return false;
      }
      const refreshed = await loadRoom();
      if (!current() || !replaceRoom(refreshed)) {
        holdUnknown();
        return false;
      }
      setExpanded(true);
      operationRef.current = null;
      setNotice(successNotice);
      return true;
    } catch {
      holdUnknown();
      return false;
    } finally {
      pendingRef.current = false;
      if (mounted.current) setBusyAction(null);
    }
  }

  function agreementBoundary() {
    return {
      expectedRoomVersion: room.roomVersion,
      expectedLatestAgreementVersion: agreement?.latestVersion ?? 0,
      expectedPendingAgreementVersion: pending?.version ?? null,
      expectedActiveAgreementVersion: active?.version ?? null,
    };
  }

  async function refreshAgreement() {
    if (pendingRef.current || unconfirmedRef.current) return;
    const token = getAuthorityToken();
    if (!token) return;
    const generationAtStart = mountGeneration.current;
    const current = () =>
      mounted.current &&
      mountGeneration.current === generationAtStart &&
      getAuthorityToken() === token;
    pendingRef.current = true;
    setBusyAction("refresh");
    try {
      const refreshed = await loadRoom();
      if (!current() || !replaceRoom(refreshed)) throw new Error();
      setNotice(
        "Current saved agreement state loaded. No AI generation was requested.",
      );
    } catch {
      if (!current()) {
        unconfirmedRef.current = true;
        if (mounted.current) setUnconfirmed(true);
      } else {
        setNotice(
          "Saved state could not be loaded. No AI generation was requested. Your local text is unchanged.",
        );
      }
    } finally {
      pendingRef.current = false;
      if (mounted.current) setBusyAction(null);
    }
  }

  async function generateDraft() {
    if (
      !room.sharedFrame ||
      busyAction !== null ||
      !room.participants.some((participant) => participant.isCurrentUser) ||
      room.aiOperations.agreementDraft?.state !== "available" ||
      room.aiOperations.agreementDraft.recoveryDisposition !== "none" ||
      !room.availableActions.includes("generate_agreement_draft") ||
      generation.current?.intent === generationIntent ||
      pendingRef.current ||
      unconfirmedRef.current
    )
      return;
    const token = getAuthorityToken();
    if (!token) return;
    const generationAtStart = mountGeneration.current;
    const current = () =>
      mounted.current &&
      mountGeneration.current === generationAtStart &&
      getAuthorityToken() === token;
    const holdUnknown = () => {
      unconfirmedRef.current = true;
      if (mounted.current) setUnconfirmed(true);
    };
    const operation = {
      intent: generationIntent,
      key: `agreement_${crypto.randomUUID()}`,
      saved: false,
    };
    generation.current = operation;
    pendingRef.current = true;
    setUsedGenerationIntent(generationIntent);
    setBusyAction("generate");
    setNotice(null);
    const slowTimer = window.setTimeout(() => {
      if (current()) setSlowAction("generate");
    }, 10_000);
    try {
      const response = await fetch(
        `/api/cases/${room.caseId}/agreements/drafts`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": operation.key,
            "X-Emorapy-Expected-Principal": currentUserId,
          },
          body: JSON.stringify({
            ...agreementBoundary(),
            expectedCharterVersion: room.charter.version,
          }),
        },
      );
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
        if (isLifecycleDenial(response.status, payload.error?.code)) {
          onAccessDenied();
          return;
        }
        if (!current()) {
          holdUnknown();
          return;
        }
        setNotice(
          isKnownRejection(response.status, payload.error?.code)
            ? "AI drafting did not complete. Check saved state, write an exact proposal, or continue chatting."
            : "The draft request was not confirmed. Check saved state before continuing. Ordinary chat and your local text are unchanged.",
        );
        return;
      }
      if (!current() || response.status !== 200) {
        holdUnknown();
        return;
      }
      const payload = (await response.json()) as {
        receipt?: {
          commandType?: string;
          operationId?: string;
          idempotencyStatus?: string;
        };
      } | null;
      if (
        !current() ||
        payload?.receipt?.commandType !== "agreement.generate_draft" ||
        typeof payload.receipt.operationId !== "string" ||
        !["created", "replayed"].includes(
          payload.receipt.idempotencyStatus ?? "",
        )
      )
        throw new Error("Unconfirmed draft receipt");
      operation.saved = true;
      const refreshed = await loadRoom();
      if (!current()) {
        holdUnknown();
        return;
      }
      if (!replaceRoom(refreshed)) throw new Error("Stale draft readback");
      setExpanded(true);
      setNotice(
        "Emorapy added one optional draft. It is not accepted or active.",
      );
    } catch {
      if (!current()) {
        holdUnknown();
        return;
      }
      setNotice(
        operation.saved
          ? "The draft was saved, but current state could not be loaded. Check saved state; do not generate again."
          : "The draft request was not confirmed. Check saved state before continuing. Ordinary chat and your local text are unchanged.",
      );
    } finally {
      window.clearTimeout(slowTimer);
      pendingRef.current = false;
      if (mounted.current) {
        setSlowAction(null);
        setBusyAction(null);
      }
    }
  }

  async function publishProposal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !room.sharedFrame ||
      !room.availableActions.includes("propose_agreement")
    )
      return;
    const submittedRevision = proposalRevision.current;
    const succeeded = await runCommand(
      "publish",
      `/api/cases/${room.caseId}/agreements`,
      {
        ...agreementBoundary(),
        exactText: proposal.exactText.trim(),
        purpose: proposal.purpose.trim(),
        responsibilityKind: proposal.responsibilityKind,
        responsibleUserId:
          proposal.responsibilityKind === "participant"
            ? proposal.responsibleUserId
            : null,
        responsibilities: [proposal.responsibilities.trim()],
        expectedAction: proposal.expectedAction.trim(),
        trigger: proposal.trigger.trim(),
        exceptions: proposal.exceptions.trim()
          ? [proposal.exceptions.trim()]
          : [],
        fallback: proposal.fallback.trim(),
        reviewCondition: proposal.reviewCondition.trim(),
        unresolvedItems: [],
        sourceFrameId: room.sharedFrame.id,
        sourceFrameVersion: room.sharedFrame.version,
        sourceManifestHash: room.sharedFrame.manifestHash,
        aiRunId: null,
      },
      "Exact proposal shared. No acceptance was recorded for either person.",
    );
    if (succeeded) {
      if (proposalRevision.current === submittedRevision) {
        setWriting(false);
        setProposal(blankProposal);
      } else {
        setNotice(
          "Your earlier proposal was shared. Your newer edits are not saved yet.",
        );
      }
    }
  }

  function decide(decision: "accept" | "request_revision" | "reject") {
    if (!agreement?.id || !pending) return;
    const copy = {
      accept:
        "Your acceptance was saved separately. It does not reveal or create the other person's decision.",
      request_revision:
        "Revision was requested. The shared record names no person or reason.",
      reject:
        "The proposal was not jointly accepted. The shared record names no person or reason.",
    } as const;
    void runCommand(
      decision,
      `/api/cases/${room.caseId}/agreements/${agreement.id}/versions/${pending.version}/decisions`,
      {
        decision,
        expectedRoomVersion: room.roomVersion,
        expectedAgreementVersion: pending.version,
      },
      copy[decision],
      pending.version,
    );
  }

  function skip() {
    if (!room.sharedFrame) return;
    void runCommand(
      "skip",
      `/api/cases/${room.caseId}/agreements/actions`,
      {
        action: "skip",
        expectedRoomVersion: room.roomVersion,
        expectedLatestAgreementVersion: agreement?.latestVersion ?? 0,
        sourceFrameId: room.sharedFrame.id,
        sourceFrameVersion: room.sharedFrame.version,
        sourceManifestHash: room.sharedFrame.manifestHash,
      },
      "Skipped for now. No reason was requested or shared.",
    );
  }

  function retire() {
    if (!agreement?.id || !active) return;
    void runCommand(
      "retire",
      `/api/cases/${room.caseId}/agreements/${agreement.id}/actions`,
      {
        action: "retire",
        expectedRoomVersion: room.roomVersion,
        expectedAgreementVersion: active.version,
      },
      "The active agreement was retired. No reason was requested.",
    );
  }

  if (unconfirmed) {
    return (
      <section className={styles.agreementCard} aria-label="Agreement">
        <p role="status">
          The agreement state could not be confirmed. A change may have been
          saved. Reload this Room to check it; the earlier request may still
          complete after reload. Unsaved tool drafts may be lost.
        </p>
        <a href={`/rooms/${room.roomId}`}>Reload Room</a>
      </section>
    );
  }

  if (staleReadHeld) {
    return (
      <section className={styles.agreementCard} aria-label="Agreement">
        <p role="status">
          The agreement action was not saved because the Room or agreement
          changed. Current agreement state could not be verified. Reload this
          Room to review it; unsaved tool drafts may be lost.
        </p>
        <a href={`/rooms/${room.roomId}`}>Reload Room</a>
      </section>
    );
  }

  const canStart = room.availableActions.includes("propose_agreement");
  if (!agreement && !canStart) return null;

  return (
    <details
      className={styles.agreementCard}
      open={expanded}
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary className={styles.agreementSummary}>
        <span className={styles.agreementSeal} aria-hidden="true">
          §
        </span>
        <span>
          <span className={styles.agreementKicker}>Working accord</span>
          <strong>
            {pending
              ? `Proposal · version ${pending.version}`
              : active
                ? `Active · version ${active.version}`
                : "Make expectations explicit"}
          </strong>
        </span>
        <span className={styles.agreementStatus}>
          {pending
            ? "Awaiting separate decisions"
            : active
              ? "Exact version jointly active"
              : unresolved
                ? resolutionLabel(unresolved.resolutionKind)
                : "Optional"}
        </span>
      </summary>

      <div className={styles.agreementBody}>
        <p className={styles.agreementBoundary}>
          One exact version at a time. A proposal has no effect until both
          people separately accept it; ordinary chat always remains available.
        </p>

        {active ? (
          <section
            className={styles.activeAgreement}
            aria-label="Active agreement"
          >
            <div>
              <span>Active v{active.version}</span>
              <strong>{active.exactText}</strong>
            </div>
            <dl>
              <div>
                <dt>Trigger</dt>
                <dd>{active.trigger}</dd>
              </div>
              <div>
                <dt>Action</dt>
                <dd>{active.expectedAction}</dd>
              </div>
              <div>
                <dt>Fallback</dt>
                <dd>{active.fallback}</dd>
              </div>
              <div>
                <dt>Review</dt>
                <dd>{active.reviewCondition}</dd>
              </div>
            </dl>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={retire}
            >
              {busyAction === "retire"
                ? "Retiring..."
                : "Retire active version"}
            </button>
          </section>
        ) : null}

        {pending ? (
          <section
            className={styles.pendingAgreement}
            aria-label="Pending agreement proposal"
          >
            <div className={styles.proposalOrigin}>
              <span>
                {pending.authorKind === "ai_draft"
                  ? "Emorapy draft"
                  : (pending.proposerDisplayName ?? "Participant proposal")}
              </span>
              <span>Based on the current shared summary</span>
            </div>
            <h2>{pending.exactText}</h2>
            <p>{pending.purpose}</p>
            <dl>
              <div>
                <dt>Responsibility</dt>
                <dd>{pending.responsibility.details.join(" ")}</dd>
              </div>
              <div>
                <dt>Trigger</dt>
                <dd>{pending.trigger}</dd>
              </div>
              <div>
                <dt>Expected action</dt>
                <dd>{pending.expectedAction}</dd>
              </div>
              <div>
                <dt>Exception</dt>
                <dd>{pending.exceptions.join(" ") || "None named."}</dd>
              </div>
              <div>
                <dt>Fallback</dt>
                <dd>{pending.fallback}</dd>
              </div>
              <div>
                <dt>Review condition</dt>
                <dd>{pending.reviewCondition}</dd>
              </div>
            </dl>
            {pending.unresolvedItems.length ? (
              <div className={styles.agreementOpenItems}>
                <strong>Still unresolved</strong>
                <ul>
                  {pending.unresolvedItems.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            <section
              className={styles.agreementDecision}
              aria-label="Your private decision"
            >
              {pending.actorDecision === "accept" ? (
                <>
                  <p>
                    <strong>Your acceptance is saved privately.</strong> It
                    becomes active only if the other person accepts this exact
                    version.
                  </p>
                  <div>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => decide("request_revision")}
                    >
                      Change to revision request
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => decide("reject")}
                    >
                      Change to do not accept
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p>
                    Your decision is stored separately. The pending room state
                    does not reveal another person&apos;s choice or timing.
                  </p>
                  <div>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => decide("accept")}
                    >
                      Accept exact v{pending.version}
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => decide("request_revision")}
                    >
                      Request revision
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => decide("reject")}
                    >
                      Do not accept
                    </button>
                  </div>
                </>
              )}
            </section>
          </section>
        ) : null}

        {!pending && unresolved ? (
          <aside className={styles.agreementUnresolved}>
            <span>{resolutionLabel(unresolved.resolutionKind)}</span>
            <p>{unresolved.issueText}</p>
            <small>
              This neutral room record does not identify a decision-maker,
              timing, or reason.
            </small>
          </aside>
        ) : null}

        {canStart ? (
          <section
            className={styles.agreementStart}
            aria-label="Start an agreement proposal"
          >
            <div>
              <strong>
                {active ? "Propose a replacement" : "Create a proposal"}
              </strong>
              <p>
                Draft from the current shared summary, or write the exact terms
                yourselves. Neither route records acceptance.
              </p>
            </div>
            <div className={styles.agreementStartActions}>
              {room.availableActions.includes("generate_agreement_draft") &&
              room.aiOperations.agreementDraft?.state === "available" &&
              room.aiOperations.agreementDraft.recoveryDisposition ===
                "none" ? (
                <button
                  type="button"
                  disabled={
                    busyAction !== null ||
                    usedGenerationIntent === generationIntent
                  }
                  onClick={generateDraft}
                >
                  {busyAction === "generate"
                    ? slowAction === "generate"
                      ? "Still drafting..."
                      : "Drafting..."
                    : "Draft with Emorapy"}
                </button>
              ) : null}
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => setWriting((value) => !value)}
              >
                {writing ? "Close exact-term editor" : "Write exact proposal"}
              </button>
              {room.availableActions.includes("skip_agreement") ? (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={skip}
                >
                  {busyAction === "skip" ? "Skipping..." : "Skip for now"}
                </button>
              ) : null}
            </div>
          </section>
        ) : null}

        {writing && room.sharedFrame ? (
          <form
            className={styles.agreementForm}
            onSubmit={(event) => void publishProposal(event)}
            onChangeCapture={() => {
              proposalRevision.current += 1;
            }}
          >
            <label>
              Exact agreement wording
              <textarea
                required
                maxLength={1500}
                rows={3}
                value={proposal.exactText}
                onChange={(event) =>
                  setProposal({ ...proposal, exactText: event.target.value })
                }
              />
            </label>
            <label>
              Purpose
              <input
                required
                maxLength={500}
                value={proposal.purpose}
                onChange={(event) =>
                  setProposal({ ...proposal, purpose: event.target.value })
                }
              />
            </label>
            <div className={styles.agreementFormGrid}>
              <label>
                Responsibility
                <select
                  value={proposal.responsibilityKind}
                  onChange={(event) =>
                    setProposal({
                      ...proposal,
                      responsibilityKind: event.target.value as
                        "both" | "participant",
                      responsibleUserId: "",
                    })
                  }
                >
                  <option value="both">Both people</option>
                  <option value="participant">One named person</option>
                </select>
              </label>
              {proposal.responsibilityKind === "participant" ? (
                <label>
                  Responsible person
                  <select
                    required
                    value={proposal.responsibleUserId}
                    onChange={(event) =>
                      setProposal({
                        ...proposal,
                        responsibleUserId: event.target.value,
                      })
                    }
                  >
                    <option value="">Choose a participant</option>
                    {room.participants.map((participant) => (
                      <option key={participant.id} value={participant.id}>
                        {participant.displayName}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              <label>
                Responsibility detail
                <input
                  required
                  maxLength={500}
                  value={proposal.responsibilities}
                  onChange={(event) =>
                    setProposal({
                      ...proposal,
                      responsibilities: event.target.value,
                    })
                  }
                />
              </label>
              <label>
                Trigger
                <input
                  required
                  maxLength={500}
                  value={proposal.trigger}
                  onChange={(event) =>
                    setProposal({ ...proposal, trigger: event.target.value })
                  }
                />
              </label>
              <label>
                Expected action
                <input
                  required
                  maxLength={500}
                  value={proposal.expectedAction}
                  onChange={(event) =>
                    setProposal({
                      ...proposal,
                      expectedAction: event.target.value,
                    })
                  }
                />
              </label>
              <label>
                Exception (optional)
                <input
                  maxLength={500}
                  value={proposal.exceptions}
                  onChange={(event) =>
                    setProposal({ ...proposal, exceptions: event.target.value })
                  }
                />
              </label>
              <label>
                Fallback
                <input
                  required
                  maxLength={500}
                  value={proposal.fallback}
                  onChange={(event) =>
                    setProposal({ ...proposal, fallback: event.target.value })
                  }
                />
              </label>
              <label>
                Review condition
                <input
                  required
                  maxLength={500}
                  value={proposal.reviewCondition}
                  onChange={(event) =>
                    setProposal({
                      ...proposal,
                      reviewCondition: event.target.value,
                    })
                  }
                />
              </label>
            </div>
            <p>
              Publishing creates a versioned proposal only. It does not accept,
              activate, or retire any version.
            </p>
            <button type="submit" disabled={busyAction !== null || !canStart}>
              {busyAction === "publish"
                ? "Publishing..."
                : "Publish exact proposal"}
            </button>
          </form>
        ) : null}

        {usedGenerationIntent !== null ||
        room.aiOperations.agreementDraft?.state === "pending" ||
        room.aiOperations.agreementDraft?.state === "withheld" ||
        room.aiOperations.agreementDraft?.state === "saved" ? (
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void refreshAgreement()}
          >
            {busyAction === "refresh"
              ? "Checking saved agreement..."
              : "Check saved agreement"}
          </button>
        ) : null}
        {canStart && room.aiOperations.agreementDraft?.state !== "available" ? (
          <p>
            AI drafting is not available for the current state. You can write an
            exact proposal or continue chatting.
          </p>
        ) : null}
        {notice ? (
          <p className={styles.agreementNotice} role="status">
            {notice}
          </p>
        ) : null}
      </div>
    </details>
  );
}
