"use client";

import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { useConversationSessionDenial } from "@/features/chats/conversation-workspace";

import type {
  RelationshipCandidate,
  RelationshipLifecycleReadModel,
  RelationshipProposalReadModel,
} from "@/shared/contracts/relationship";

import { relationshipProposalHeading } from "./relationship-copy";
import styles from "./relationship.module.css";
import { RelationshipLifecyclePanel } from "./relationship-lifecycle-panel";

const requestCreatedNotice = "Request created. You both need to confirm it.";

type ApiError = Readonly<{
  error?: Readonly<{ message?: string }>;
}>;

const participantSchema = z.object({
  id: z.uuid(),
  displayName: z.string(),
  avatarKey: z.string(),
});
const proposalCommandSchema = z.object({
  data: z.object({
    id: z.uuid(),
    version: z.number().int().positive(),
    status: z.enum([
      "proposed",
      "accepted_by_one",
      "confirmed",
      "rejected",
      "expired",
      "superseded",
    ]),
    neutralLabel: z.string(),
    expiresAt: z.iso.datetime(),
    initiator: participantSchema,
    invitee: participantSchema,
    currentActorDecision: z.enum(["accept", "decline"]).nullable(),
    acceptanceCount: z.number().int().min(0).max(2),
    relationshipId: z.uuid().nullable(),
    availableActions: z.array(
      z.enum(["accept", "decline", "edit", "open_relationship"]),
    ),
  }),
  receipt: z.object({
    operationId: z.uuid(),
    commandType: z.string(),
    targetId: z.uuid(),
    resultingVersion: z.number().int().positive(),
    idempotencyStatus: z.enum(["created", "replayed", "not_applicable"]),
    committedAt: z.iso.datetime(),
  }),
});

const lifecycleSchema = z.object({
  id: z.uuid(),
  version: z.number().int().positive(),
  status: z.enum(["linked", "paused", "unlinked"]),
  otherParticipant: participantSchema,
  pausedAt: z.string().nullable(),
  unlinkedAt: z.string().nullable(),
  resumeProposal: z
    .object({
      id: z.uuid(),
      version: z.number().int().positive(),
      relationshipVersion: z.number().int().positive(),
      status: z.enum([
        "proposed",
        "accepted_by_one",
        "confirmed",
        "rejected",
        "expired",
        "withdrawn",
        "superseded",
      ]),
      effectCopy: z.string(),
      expiresAt: z.iso.datetime(),
      currentActorDecision: z.enum(["accept", "decline"]).nullable(),
      acceptanceCount: z.number().int().min(0).max(2),
    })
    .nullable(),
  availableActions: z.array(
    z.enum([
      "pause",
      "create_resume_proposal",
      "accept_resume",
      "decline_resume",
      "withdraw_resume",
      "unlink",
    ]),
  ),
});
const overviewSchema = z.object({
  data: z.object({
    proposal: proposalCommandSchema.shape.data.nullable(),
    lifecycle: lifecycleSchema.nullable(),
  }),
});

type CandidateResult = Readonly<{ data: RelationshipCandidate }>;

type Props = Readonly<{
  currentUserId: string;
  initialProposal: RelationshipProposalReadModel | null;
  initialLifecycle: RelationshipLifecycleReadModel | null;
  candidate: RelationshipCandidate | null;
  connectionCode: string | null;
  minimumExpiresOn: string;
  defaultExpiresOn: string;
}>;

function newIdempotencyKey() {
  return `relationship_${crypto.randomUUID()}`;
}

function otherParticipant(
  proposal: RelationshipProposalReadModel,
  currentUserId: string,
) {
  return proposal.initiator.id === currentUserId
    ? proposal.invitee
    : proposal.initiator;
}

async function responseMessage(response: Response) {
  const payload = (await response.json().catch(() => ({}))) as ApiError;
  return payload.error?.message ?? "The action could not be completed.";
}

async function awaitRelationshipResponse<T>(exchange: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      exchange,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Relationship response deadline exceeded.")),
          10_000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function RelationshipPanel({
  currentUserId,
  initialProposal,
  initialLifecycle,
  candidate: initialCandidate,
  connectionCode,
  minimumExpiresOn,
  defaultExpiresOn,
}: Props) {
  const denySession = useConversationSessionDenial();
  const [proposal, setProposal] = useState(initialProposal);
  const [lifecycle, setLifecycle] = useState(initialLifecycle);
  const [candidate, setCandidate] = useState(initialCandidate);
  const [connectionCodeInput, setConnectionCodeInput] = useState("");
  const connectionCodeRef = useRef("");
  const [neutralLabel, setNeutralLabel] = useState(
    initialProposal?.neutralLabel ?? "Working through things together",
  );
  const [expiresOn, setExpiresOn] = useState(
    initialProposal?.expiresAt.slice(0, 10) ?? defaultExpiresOn,
  );
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [overviewUnverified, setOverviewUnverified] = useState(false);
  const [proposalHold, setProposalHold] = useState<
    "save_unknown" | "decision_unknown" | "stale" | null
  >(null);
  const createKey = useRef(newIdempotencyKey());
  const editKey = useRef(newIdempotencyKey());
  const mountedRef = useRef(true);
  const deniedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  function observeSessionDenial(response: Response) {
    if (response.status !== 401 || !denySession || !mountedRef.current)
      return false;
    deniedRef.current = true;
    denySession();
    return true;
  }

  function isCurrentView() {
    return mountedRef.current && !deniedRef.current;
  }

  const other =
    lifecycle?.otherParticipant ??
    (proposal ? otherParticipant(proposal, currentUserId) : candidate);
  const canEditProposal =
    !proposal || proposal.availableActions.includes("edit");
  const hasUnsavedChanges = Boolean(
    proposal &&
    (neutralLabel !== proposal.neutralLabel ||
      expiresOn !== proposal.expiresAt.slice(0, 10)),
  );

  function expiryTimestamp() {
    if (proposal && expiresOn === proposal.expiresAt.slice(0, 10)) {
      return proposal.expiresAt;
    }
    return `${expiresOn}T23:59:59.000Z`;
  }

  async function submitProposal(mode: "create" | "edit") {
    if (!other) {
      return;
    }

    setPendingAction(mode);
    setError(null);
    setNotice(null);

    const isEdit = mode === "edit" && proposal;

    try {
      const saveExchange = (async () => {
        const response = await fetch(
          isEdit ? `/api/relationships/${proposal.id}` : "/api/relationships",
          {
            method: isEdit ? "PATCH" : "POST",
            headers: {
              "Content-Type": "application/json",
              "Idempotency-Key": isEdit ? editKey.current : createKey.current,
              "X-Emorapy-Expected-Principal": currentUserId,
            },
            body: JSON.stringify(
              isEdit
                ? {
                    expectedVersion: proposal.version,
                    neutralLabel,
                    expiresAt: expiryTimestamp(),
                  }
                : {
                    inviteeUserId: other.id,
                    neutralLabel,
                    expiresAt: expiryTimestamp(),
                  },
            ),
          },
        );
        if (observeSessionDenial(response)) return null;
        const payload: unknown =
          response.status === 200
            ? await response.json()
            : response.ok ||
                response.status >= 500 ||
                response.status === 408 ||
                response.status === 429 ||
                response.status === 409
              ? null
              : await responseMessage(response);
        return { response, payload };
      })();
      const exchange = await awaitRelationshipResponse(saveExchange);
      if (!isCurrentView() || !exchange) return;
      const { response, payload } = exchange;

      if (response.ok && response.status !== 200) {
        setProposalHold("save_unknown");
        return;
      }
      if (!response.ok) {
        if (
          response.status >= 500 ||
          response.status === 408 ||
          response.status === 429
        ) {
          if (isCurrentView()) setProposalHold("save_unknown");
          return;
        }
        if (response.status === 409) {
          if (isCurrentView()) setProposalHold("stale");
          return;
        }
        if (isCurrentView())
          setError(
            typeof payload === "string"
              ? payload
              : "The action could not be completed.",
          );
        return;
      }

      const parsed = proposalCommandSchema.safeParse(payload);
      if (!isCurrentView()) return;
      if (
        !parsed.success ||
        parsed.data.receipt.commandType !==
          (isEdit
            ? "relationship.proposal.edit"
            : "relationship.proposal.create") ||
        !["created", "replayed"].includes(
          parsed.data.receipt.idempotencyStatus,
        ) ||
        parsed.data.receipt.targetId !== parsed.data.data.id ||
        parsed.data.receipt.resultingVersion !==
          (isEdit ? proposal.version + 1 : 1) ||
        parsed.data.data.version !== parsed.data.receipt.resultingVersion ||
        (isEdit && parsed.data.data.id !== proposal.id) ||
        parsed.data.data.initiator.id !== currentUserId ||
        parsed.data.data.invitee.id !== other.id ||
        !["proposed", "accepted_by_one"].includes(parsed.data.data.status) ||
        parsed.data.data.neutralLabel !== neutralLabel.trim() ||
        parsed.data.data.expiresAt !== expiryTimestamp()
      ) {
        setProposalHold("save_unknown");
        return;
      }
      const result = parsed.data;
      setProposal(result.data);
      setNeutralLabel(result.data.neutralLabel);
      setExpiresOn(result.data.expiresAt.slice(0, 10));
      setNotice(
        isEdit
          ? "Your changes are saved. Earlier confirmations no longer count, so you both confirm again."
          : requestCreatedNotice,
      );
      if (isEdit) {
        editKey.current = newIdempotencyKey();
      } else {
        createKey.current = newIdempotencyKey();
      }
    } catch {
      if (isCurrentView()) setProposalHold("save_unknown");
    } finally {
      if (isCurrentView()) setPendingAction(null);
    }
  }

  async function decide(decision: "accept" | "decline") {
    if (!proposal) {
      return;
    }

    setPendingAction(decision);
    setError(null);
    setNotice(null);
    let decisionConfirmed = false;
    try {
      const decisionExchange = (async () => {
        const response = await fetch(
          `/api/relationships/${proposal.id}/decisions`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Emorapy-Expected-Principal": currentUserId,
            },
            body: JSON.stringify({
              proposalVersion: proposal.version,
              expectedVersion: proposal.version,
              decision,
            }),
          },
        );
        if (observeSessionDenial(response)) return null;
        const payload: unknown =
          response.status === 200
            ? await response.json()
            : response.ok ||
                response.status >= 500 ||
                response.status === 408 ||
                response.status === 429 ||
                response.status === 409
              ? null
              : await responseMessage(response);
        return { response, payload };
      })();
      const exchange = await awaitRelationshipResponse(decisionExchange);
      if (!isCurrentView() || !exchange) return;
      const { response, payload } = exchange;

      if (response.ok && response.status !== 200) {
        setProposalHold("decision_unknown");
        return;
      }
      if (!response.ok) {
        if (
          response.status >= 500 ||
          response.status === 408 ||
          response.status === 429
        ) {
          if (isCurrentView()) setProposalHold("decision_unknown");
          return;
        }
        if (response.status === 409) {
          if (isCurrentView()) setProposalHold("stale");
          return;
        }
        if (isCurrentView())
          setError(
            typeof payload === "string"
              ? payload
              : "The action could not be completed.",
          );
        return;
      }

      const parsed = proposalCommandSchema.safeParse(payload);
      if (!isCurrentView()) return;
      if (
        !parsed.success ||
        parsed.data.receipt.commandType !== "relationship.proposal.decide" ||
        !["not_applicable", "replayed"].includes(
          parsed.data.receipt.idempotencyStatus,
        ) ||
        parsed.data.receipt.targetId !== proposal.id ||
        parsed.data.receipt.resultingVersion !== proposal.version ||
        parsed.data.data.id !== proposal.id ||
        parsed.data.data.version !== proposal.version ||
        parsed.data.data.neutralLabel !== proposal.neutralLabel ||
        parsed.data.data.expiresAt !== proposal.expiresAt ||
        parsed.data.data.initiator.id !== proposal.initiator.id ||
        parsed.data.data.invitee.id !== proposal.invitee.id ||
        ![proposal.initiator.id, proposal.invitee.id].includes(currentUserId) ||
        parsed.data.data.currentActorDecision !== decision ||
        (decision === "accept" &&
          !["accepted_by_one", "confirmed"].includes(
            parsed.data.data.status,
          )) ||
        (decision === "accept" &&
          parsed.data.data.status === "accepted_by_one" &&
          (parsed.data.data.acceptanceCount !== 1 ||
            parsed.data.data.relationshipId !== null)) ||
        (decision === "accept" &&
          parsed.data.data.status === "confirmed" &&
          (parsed.data.data.acceptanceCount !== 2 ||
            parsed.data.data.relationshipId === null)) ||
        (decision === "decline" && parsed.data.data.status !== "rejected")
      ) {
        setProposalHold("decision_unknown");
        return;
      }
      const result = parsed.data;
      decisionConfirmed = true;
      setProposal(result.data);
      if (result.data.status === "confirmed") {
        const overviewExchange = (async () => {
          const response = await fetch("/api/relationships", {
            cache: "no-store",
            headers: { "X-Emorapy-Expected-Principal": currentUserId },
          });
          if (observeSessionDenial(response)) return null;
          if (!response.ok) throw new Error("Overview unavailable.");
          return overviewSchema.safeParse(await response.json());
        })();
        let timer: ReturnType<typeof setTimeout> | undefined;
        let overview: Awaited<typeof overviewExchange>;
        try {
          overview = await Promise.race([
            overviewExchange,
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () => reject(new Error("Overview deadline exceeded.")),
                10_000,
              );
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
        if (!isCurrentView() || !overview) return;
        if (
          !overview.success ||
          overview.data.data.proposal?.id !== result.data.id ||
          overview.data.data.proposal.version !== result.data.version ||
          overview.data.data.proposal.status !== "confirmed" ||
          overview.data.data.proposal.neutralLabel !==
            result.data.neutralLabel ||
          overview.data.data.proposal.expiresAt !== result.data.expiresAt ||
          overview.data.data.proposal.initiator.id !==
            result.data.initiator.id ||
          overview.data.data.proposal.invitee.id !== result.data.invitee.id ||
          overview.data.data.proposal.currentActorDecision !== decision ||
          overview.data.data.proposal.acceptanceCount !== 2 ||
          overview.data.data.proposal.relationshipId !==
            result.data.relationshipId ||
          overview.data.data.lifecycle?.id !== result.data.relationshipId ||
          overview.data.data.lifecycle.status === "unlinked" ||
          overview.data.data.lifecycle.otherParticipant.id !==
            otherParticipant(proposal, currentUserId).id
        ) {
          throw new Error(
            "The current connection status could not be verified.",
          );
        }
        setProposal(overview.data.data.proposal);
        setLifecycle(overview.data.data.lifecycle);
      }
      setNotice(
        result.data.status === "confirmed"
          ? "You are now linked. You both confirmed the same request."
          : decision === "accept"
            ? "Your confirmation is recorded. Nothing is shared until the other person confirms."
            : "The proposal was declined. No reason was shared.",
      );
    } catch {
      if (isCurrentView()) {
        if (decisionConfirmed) {
          setOverviewUnverified(true);
          setError(
            "Your confirmation was recorded. The current connection status could not be verified; reload this page to continue.",
          );
        } else {
          setProposalHold("decision_unknown");
        }
      }
    } finally {
      if (isCurrentView()) setPendingAction(null);
    }
  }

  async function findCandidate() {
    const submittedCode = connectionCodeInput.trim().toUpperCase();
    function sourceChanged() {
      if (!isCurrentView()) return true;
      if (connectionCodeRef.current.trim().toUpperCase() === submittedCode)
        return false;
      setError(
        "The connection code changed while it was being checked. Check the current code again.",
      );
      return true;
    }
    setPendingAction("find_candidate");
    setError(null);
    setNotice(null);

    try {
      const candidateExchange = (async () => {
        const response = await fetch(
          `/api/relationships/candidate?connectionCode=${encodeURIComponent(submittedCode)}`,
          {
            cache: "no-store",
            headers: { "X-Emorapy-Expected-Principal": currentUserId },
          },
        );
        if (observeSessionDenial(response)) return null;
        const payload: unknown = response.ok
          ? await response.json()
          : response.status === 404
            ? null
            : await responseMessage(response);
        return { response, payload };
      })();
      const exchange = await awaitRelationshipResponse(candidateExchange);
      if (!exchange || sourceChanged()) return;
      const { response, payload } = exchange;
      if (!response.ok) {
        const message =
          response.status === 404
            ? "No available participant matched that connection code."
            : typeof payload === "string"
              ? payload
              : "The action could not be completed.";
        setError(message);
        return;
      }

      const result = payload as CandidateResult;
      setCandidate(result.data);
      setNotice(
        `Found ${result.data.displayName}. You both still need to confirm a request.`,
      );
    } catch {
      if (!sourceChanged())
        setError("The participant could not be checked. Try the code again.");
    } finally {
      if (isCurrentView()) setPendingAction(null);
    }
  }

  if (!other) {
    if (connectionCode) {
      return (
        <section
          className={styles.relationshipCard}
          aria-labelledby="relationship-title"
        >
          <p className={styles.eyebrow}>Connect with your partner</p>
          <h1 id="relationship-title">Connect using a code.</h1>
          <p className={styles.lede}>
            Share your code with your partner privately, or enter theirs. A
            match shows only their name and shares nothing.
          </p>
          <dl className={styles.proposalFacts}>
            <div>
              <dt>Your connection code</dt>
              <dd>{connectionCode}</dd>
            </div>
          </dl>
          <form
            className={styles.proposalForm}
            onSubmit={(event) => {
              event.preventDefault();
              void findCandidate();
            }}
          >
            <label>
              Other participant&apos;s connection code
              <input
                autoComplete="off"
                inputMode="text"
                maxLength={12}
                minLength={12}
                onChange={(event) => {
                  const code = event.target.value.toUpperCase();
                  connectionCodeRef.current = code;
                  setConnectionCodeInput(code);
                }}
                pattern="[A-HJ-NP-Z2-9]{12}"
                required
                value={connectionCodeInput}
              />
            </label>
            <button
              className={styles.secondaryButton}
              disabled={pendingAction !== null}
              type="submit"
            >
              {pendingAction === "find_candidate"
                ? "Checking…"
                : "Find participant"}
            </button>
          </form>
          {notice ? <p className={styles.notice}>{notice}</p> : null}
          {error ? (
            <p className={styles.error} role="alert">
              {error}
            </p>
          ) : null}
        </section>
      );
    }

    return (
      <section className={styles.emptyCard}>
        <p className={styles.eyebrow}>Relationship</p>
        <h1>No connection is available.</h1>
        <p>You can continue your private reflection without a connection.</p>
      </section>
    );
  }

  if (lifecycle && lifecycle.status !== "unlinked") {
    return (
      <section
        className={styles.linkedCard}
        aria-labelledby="relationship-title"
      >
        <span className={styles.avatar} aria-hidden="true">
          {other.displayName.slice(0, 1)}
        </span>
        <p className={styles.eyebrow}>
          {lifecycle.status === "paused"
            ? "Shared activity paused"
            : "Linked relationship"}
        </p>
        <h1 id="relationship-title">
          {lifecycle.status === "paused"
            ? `Shared activity with ${other.displayName} is paused.`
            : `You and ${other.displayName} are linked.`}
        </h1>
        <p className={styles.lede}>
          {lifecycle.status === "paused"
            ? "Your private conversations are unaffected. Shared activity resumes only when both of you accept."
            : "Your private conversations stay private. Either of you can pause shared activity at any time."}
        </p>
        <RelationshipLifecyclePanel
          initialLifecycle={lifecycle}
          actorUserId={currentUserId}
          {...(denySession ? { onSessionDenied: denySession } : {})}
          onLifecycleChange={setLifecycle}
        />
        {notice ? <p className={styles.notice}>{notice}</p> : null}
      </section>
    );
  }

  return (
    <section
      className={styles.relationshipCard}
      aria-labelledby="relationship-title"
    >
      <div className={styles.personLine}>
        <span className={styles.avatar} aria-hidden="true">
          {other.displayName.slice(0, 1)}
        </span>
        <div>
          <p className={styles.eyebrow}>
            {proposal ? "Pending proposal" : "Relationship"}
          </p>
          <h1 id="relationship-title">
            {relationshipProposalHeading(proposal, currentUserId, other)}
          </h1>
        </div>
      </div>

      <p className={styles.lede}>
        Nothing is shared until you both confirm the same request. If the
        initiator changes the label or expiry, you both confirm again.
      </p>

      {lifecycle?.status === "unlinked" ? (
        <RelationshipLifecyclePanel
          initialLifecycle={lifecycle}
          actorUserId={currentUserId}
          {...(denySession ? { onSessionDenied: denySession } : {})}
          compact
          onLifecycleChange={setLifecycle}
        />
      ) : null}

      {proposal ? (
        <section aria-label="Saved proposal">
          <h2>Saved proposal</h2>
          <p>
            {proposalHold
              ? "These are the last known saved terms."
              : "Confirmation applies to these saved terms."}
          </p>
          <dl>
            <div>
              <dt>Relationship label</dt>
              <dd>{proposal.neutralLabel}</dd>
            </div>
            <div>
              <dt>Expires at (UTC)</dt>
              <dd>
                <time dateTime={proposal.expiresAt}>{proposal.expiresAt}</time>
              </dd>
            </div>
          </dl>
        </section>
      ) : null}

      {canEditProposal ? (
        <form
          className={styles.proposalForm}
          onSubmit={(event) => {
            event.preventDefault();
            void submitProposal(proposal ? "edit" : "create");
          }}
        >
          <label>
            Neutral relationship label
            <input
              value={neutralLabel}
              maxLength={80}
              disabled={pendingAction !== null || proposalHold !== null}
              onChange={(event) => setNeutralLabel(event.target.value)}
              required
            />
          </label>
          <label>
            Proposal expires on
            <input
              type="date"
              value={expiresOn}
              min={minimumExpiresOn}
              disabled={pendingAction !== null || proposalHold !== null}
              onChange={(event) => setExpiresOn(event.target.value)}
              required
            />
          </label>
          <p>Changing the date sets expiry to 23:59:59 UTC on that day.</p>
          {hasUnsavedChanges ? (
            <p>Unsaved changes. Save or discard them before deciding.</p>
          ) : null}
          <button
            className={styles.secondaryButton}
            disabled={pendingAction !== null || proposalHold !== null}
          >
            {pendingAction === "create" || pendingAction === "edit"
              ? "Saving…"
              : proposal
                ? "Save changes"
                : "Create proposal"}
          </button>
          {proposal && hasUnsavedChanges ? (
            <button
              type="button"
              className={styles.textButton}
              disabled={pendingAction !== null || proposalHold !== null}
              onClick={() => {
                setNeutralLabel(proposal.neutralLabel);
                setExpiresOn(proposal.expiresAt.slice(0, 10));
              }}
            >
              Discard changes
            </button>
          ) : null}
        </form>
      ) : null}

      {proposal ? (
        <div className={styles.decisionPanel}>
          <div>
            <p className={styles.decisionStatus}>
              {proposal.status === "confirmed"
                ? "You both confirmed this proposal."
                : proposal.status === "rejected"
                  ? "This proposal was declined."
                  : proposal.acceptanceCount === 0
                    ? "No confirmations yet."
                    : "One of you has confirmed. You are not linked yet."}
            </p>
          </div>
          {proposal.availableActions.includes("accept") ? (
            <div className={styles.decisionActions}>
              <button
                className={styles.primaryButton}
                type="button"
                disabled={
                  pendingAction !== null ||
                  hasUnsavedChanges ||
                  proposalHold !== null
                }
                onClick={() => void decide("accept")}
              >
                {pendingAction === "accept" ? "Confirming…" : "Confirm request"}
              </button>
              <button
                className={styles.textButton}
                type="button"
                disabled={
                  pendingAction !== null ||
                  hasUnsavedChanges ||
                  proposalHold !== null
                }
                onClick={() => void decide("decline")}
              >
                Decline without a reason
              </button>
            </div>
          ) : (
            <p className={styles.ownDecision}>Your decision is recorded.</p>
          )}
        </div>
      ) : null}

      <div className={styles.feedback} aria-live="polite">
        {proposalHold ? (
          <div role="alert">
            <p>
              {proposalHold === "save_unknown"
                ? "Your changes may already have been saved. The save is unconfirmed."
                : proposalHold === "decision_unknown"
                  ? "Your decision may already have been recorded. Its result is unconfirmed."
                  : "This proposal may have changed. Reload to check its current terms."}{" "}
              Unsaved changes may be lost when you reload.
            </p>
            {proposalHold !== "stale" ? (
              <p>The earlier request may still complete after you reload.</p>
            ) : null}
            <a href="/relationship">Reload relationship</a>
          </div>
        ) : null}
        {notice ? (
          <p
            className={
              // The request card already says this; it is announced only.
              notice === requestCreatedNotice
                ? styles.visuallyHidden
                : styles.notice
            }
          >
            {notice}
          </p>
        ) : null}
        {error ? <p className={styles.error}>{error}</p> : null}
        {overviewUnverified ? (
          <a href="/relationship">Reload relationship</a>
        ) : null}
      </div>
    </section>
  );
}
