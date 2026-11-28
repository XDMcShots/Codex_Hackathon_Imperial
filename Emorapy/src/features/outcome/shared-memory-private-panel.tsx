"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { z } from "zod";
import { focusAuthenticatedPage } from "@/features/session/focus-authenticated-page";

import type { SharedMemoryTarget } from "@/shared/contracts/memory";

import styles from "./outcome.module.css";
import {
  assertOutcomeAccess,
  isOutcomeAccessInvalidated,
  outcomeRequest,
} from "./outcome-request";
import { useOutcomeRequestScope } from "./outcome-request-scope";
import {
  isSharedMemoryAuthorityUnavailableCode,
  type SharedMemoryPanelState,
} from "./shared-memory-panel-state";

type Envelope<T> = Readonly<{ data: T }>;
type ErrorPayload = Readonly<{
  error?: Readonly<{ code?: string; message?: string }>;
}>;
type EditAttempt = Readonly<{
  actor: string;
  path: string;
  body: string;
  key: string;
  proposalId: string;
  version: number;
  exactText: string;
  sentRevision: number;
}>;
type CreateAttempt = Readonly<{
  actor: string;
  caseId: string;
  path: string;
  body: string;
  key: string;
  sourceId: string;
  sourceVersion: number;
  sourceOutcomeVersion: number;
  exactText: string;
  target: SharedMemoryTarget;
}>;
type DecisionAttempt = Readonly<{
  actor: string;
  action: "approve" | "reject";
  path: string;
  body: string;
  key: string;
  proposalId: string;
  version: number;
  exactText: string;
  target: SharedMemoryTarget;
  success: string;
}>;
const editAckSchema = z.object({
  data: z.object({
    private: z.object({
      caseId: z.uuid(),
      proposal: z.object({
        id: z.uuid(),
        version: z.number().int().positive().safe(),
        exactText: z.string(),
      }),
    }),
    shared: z.object({ caseId: z.uuid() }),
  }),
  receipt: z.object({
    operationId: z.uuid(),
    commandType: z.literal("shared_memory.edit_proposal"),
    targetId: z.uuid(),
    resultingVersion: z.number().int().positive().safe(),
    idempotencyStatus: z.enum(["created", "replayed"]),
    committedAt: z.iso.datetime(),
  }),
});
const decisionAckSchema = editAckSchema.extend({
  data: editAckSchema.shape.data.extend({
    private: editAckSchema.shape.data.shape.private.extend({
      proposal: editAckSchema.shape.data.shape.private.shape.proposal.extend({
        status: z.enum([
          "draft",
          "awaiting_partner",
          "active",
          "rejected",
          "invalidated",
          "correction_pending",
        ]),
        decisionExpired: z.boolean(),
        target: z.enum([
          "case_limited_perspective",
          "durable_shared_perspective",
          "durable_shared_fact",
          "durable_shared_agreement",
        ]),
      }),
    }),
  }),
  receipt: editAckSchema.shape.receipt.extend({
    commandType: z.literal("shared_memory.decide_proposal"),
  }),
});

const createProjectionSchema = z.object({
  private: z.object({
    caseId: z.uuid(),
    privacyBoundary: z.string(),
    availableActions: z.array(z.string()),
    source: z.object({
      privateProposalId: z.uuid(),
      privateProposalVersion: z.number().int().positive().safe(),
      sourceOutcomeVersion: z.number().int().positive().safe(),
      exactText: z.string(),
    }),
    proposal: z.object({
      id: z.uuid(),
      version: z.number().int().positive().safe(),
      status: z.enum([
        "draft",
        "awaiting_partner",
        "active",
        "rejected",
        "invalidated",
        "correction_pending",
      ]),
      decisionExpired: z.boolean(),
      target: z.enum([
        "case_limited_perspective",
        "durable_shared_perspective",
        "durable_shared_fact",
        "durable_shared_agreement",
      ]),
      exactText: z.string(),
      sourceOutcomeVersion: z.number().int().positive().safe(),
      effect: z.object({
        audience: z.string(),
        scope: z.string(),
        duration: z.string(),
        expectedEffect: z.string(),
      }),
    }),
  }),
  shared: z.object({ caseId: z.uuid() }),
});
const createAckSchema = z.object({
  data: z.unknown(),
  receipt: editAckSchema.shape.receipt.extend({
    commandType: z.literal("shared_memory.create_proposal"),
  }),
});

function currentCreateMatches(
  value: unknown,
  attempt: CreateAttempt,
  proposalId: string,
) {
  const parsed = createProjectionSchema.safeParse(value);
  if (!parsed.success) return false;
  const { private: current, shared } = parsed.data;
  return (
    current.caseId === attempt.caseId &&
    shared.caseId === attempt.caseId &&
    current.source.privateProposalId === attempt.sourceId &&
    current.source.privateProposalVersion === attempt.sourceVersion &&
    current.source.sourceOutcomeVersion === attempt.sourceOutcomeVersion &&
    current.source.exactText === attempt.exactText &&
    current.proposal.id === proposalId &&
    current.proposal.version === 1 &&
    current.proposal.status === "draft" &&
    !current.proposal.decisionExpired &&
    current.proposal.target === attempt.target &&
    current.proposal.exactText === attempt.exactText &&
    current.proposal.sourceOutcomeVersion === attempt.sourceOutcomeVersion
  );
}

async function stateFromResponse(
  response: Response,
): Promise<SharedMemoryPanelState> {
  if (response.ok) {
    const result = (await response.json()) as Envelope<
      Extract<SharedMemoryPanelState, { status: "available" }>["memory"]
    >;
    return { status: "available", memory: result.data };
  }
  const payload = (await response.json().catch(() => ({}))) as ErrorPayload;
  return isSharedMemoryAuthorityUnavailableCode(payload.error?.code)
    ? { status: "shared_access_unavailable" }
    : { status: "verification_failed" };
}

function correctionBlockMessage(
  reason: "withdrawn" | "invalidated" | "unavailable",
  draft: boolean,
) {
  const subject = draft ? "This proposal" : "This correction";
  if (reason === "withdrawn")
    return `${subject} cannot restart future use because the shared memory was withdrawn.`;
  if (reason === "invalidated")
    return `${subject} cannot restart future use because the shared memory was invalidated.`;
  return `${subject} cannot restart future use because its current shared memory state could not be verified.`;
}

const targets: readonly Readonly<{
  value: SharedMemoryTarget;
  label: string;
  detail: string;
}>[] = [
  {
    value: "case_limited_perspective",
    label: "This case only",
    detail:
      "Your attributable perspective may support this case for up to 30 days. Your partner may acknowledge or dispute it, but cannot turn it into a fact.",
  },
  {
    value: "durable_shared_perspective",
    label: "Relationship perspective",
    detail:
      "It remains inactive until your partner explicitly acknowledges it or disputes it while allowing the disclosed 90-day storage effect.",
  },
  {
    value: "durable_shared_fact",
    label: "Shared fact",
    detail:
      "It becomes a fact source only if both participants accept this exact version. One-sided acceptance has no future-use effect.",
  },
  {
    value: "durable_shared_agreement",
    label: "Shared agreement",
    detail:
      "It becomes a current commitment only if both participants accept the exact wording. It is never proof that the commitment was kept.",
  },
];

function targetLabel(target: SharedMemoryTarget) {
  return (
    targets.find((candidate) => candidate.value === target)?.label ?? target
  );
}

export function SharedMemoryPrivatePanel({
  actorUserId,
  caseId,
  initialState,
  refreshKey,
  coordination,
}: Readonly<{
  actorUserId: string;
  caseId: string;
  initialState: SharedMemoryPanelState;
  refreshKey: string;
  coordination?: Readonly<{
    held: boolean;
    heldRef: RefObject<boolean>;
    generationRef: RefObject<number>;
    withdrawalHeld?: boolean;
    learningRequestHeld?: boolean;
    learningRequestPending?: boolean;
    learningRequestHeldRef?: RefObject<boolean>;
    learningRequestGenerationRef?: RefObject<number>;
    withdrawalHeldRef?: RefObject<boolean>;
    withdrawalGenerationRef?: RefObject<number>;
    acquire: (action: string) => boolean;
    release: (unresolved: boolean) => void;
  }>;
}>) {
  const capture = useOutcomeRequestScope(actorUserId, caseId);
  const [memoryState, setMemoryState] = useState(initialState);
  const [target, setTarget] = useState<SharedMemoryTarget>(
    "case_limited_perspective",
  );
  const [exactText, setExactText] = useState(
    initialState.status === "available"
      ? (initialState.memory.private.proposal?.exactText ?? "")
      : "",
  );
  const exactTextRef = useRef(exactText);
  function updateExactText(value: string) {
    exactTextRef.current = value;
    setExactText(value);
  }
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [retainedUnsavedText, setRetainedUnsavedText] = useState(false);
  const [proposalReviewRequired, setProposalReviewRequired] = useState(false);
  const [createReviewRequired, setCreateReviewRequired] = useState(false);
  const [createUnknown, setCreateUnknown] = useState(false);
  const [createRetryAvailable, setCreateRetryAvailable] = useState(false);
  const [editUnknown, setEditUnknown] = useState(false);
  const [editRetryAvailable, setEditRetryAvailable] = useState(false);
  const [decisionUnknown, setDecisionUnknown] = useState<
    "approve" | "reject" | null
  >(null);
  const [decisionRetryAvailable, setDecisionRetryAvailable] = useState(false);
  const proposalReviewRequiredRef = useRef(false);
  const createAttemptRef = useRef<CreateAttempt | null>(null);
  const editAttemptRef = useRef<EditAttempt | null>(null);
  const decisionAttemptRef = useRef<DecisionAttempt | null>(null);
  function requireProposalReview() {
    proposalReviewRequiredRef.current = true;
    setProposalReviewRequired(true);
  }
  function requireCreateReview() {
    setCreateReviewRequired(true);
    requireProposalReview();
  }
  const operationRef = useRef<{ fingerprint: string; key: string } | null>(
    null,
  );
  const textDirtyRef = useRef(false);
  const textRevisionRef = useRef(0);
  const commandInFlightRef = useRef(false);
  const memoryGenerationRef = useRef(0);
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const unavailableRef = useRef<HTMLParagraphElement>(null);
  const previousStatusRef = useRef(initialState.status);
  const parentHeldRef = coordination?.heldRef;
  const parentGenerationRef = coordination?.generationRef;
  const parentHeld = coordination?.held;
  const withdrawalHeld = coordination?.withdrawalHeld;
  const mutationHeld = withdrawalHeld || coordination?.learningRequestHeld;
  const learningRequestHeld = coordination?.learningRequestHeld;
  const learningRequestHeldRef = coordination?.learningRequestHeldRef;
  const learningRequestGenerationRef =
    coordination?.learningRequestGenerationRef;
  const withdrawalHeldRef = coordination?.withdrawalHeldRef;
  const withdrawalGenerationRef = coordination?.withdrawalGenerationRef;

  useEffect(() => {
    if (notice) noticeRef.current?.focus();
  }, [notice]);

  useEffect(() => {
    const changed =
      previousStatusRef.current !== memoryState.status &&
      memoryState.status !== "available" &&
      memoryState.status !== "not_loaded";
    previousStatusRef.current = memoryState.status;
    if (changed && unavailableRef.current) {
      return focusAuthenticatedPage(unavailableRef.current);
    }
  }, [memoryState.status]);

  useEffect(() => {
    let cancelled = false;
    let cancelledByParentHold = false;
    const captured = capture();
    const generation = memoryGenerationRef.current;
    const parentGeneration = parentGenerationRef?.current;
    const withdrawalGeneration = withdrawalGenerationRef?.current;
    const learningRequestGeneration = learningRequestGenerationRef?.current;
    const isCurrent = () => captured() && (!cancelled || cancelledByParentHold);
    const dataIsCurrent = () =>
      !cancelled &&
      isCurrent() &&
      !parentHeldRef?.current &&
      !withdrawalHeldRef?.current &&
      !learningRequestHeldRef?.current &&
      parentGeneration === parentGenerationRef?.current &&
      withdrawalGeneration === withdrawalGenerationRef?.current &&
      learningRequestGeneration === learningRequestGenerationRef?.current;
    if (
      parentHeldRef?.current ||
      withdrawalHeldRef?.current ||
      learningRequestHeldRef?.current
    )
      return;
    void outcomeRequest(
      actorUserId,
      `/api/cases/${caseId}/shared-memory`,
      {
        cache: "no-store",
      },
      isCurrent,
    )
      .then(stateFromResponse)
      .then((nextState) => {
        if (
          !dataIsCurrent() ||
          generation !== memoryGenerationRef.current ||
          commandInFlightRef.current
        )
          return;
        assertOutcomeAccess(isCurrent);
        if (
          createAttemptRef.current ||
          editAttemptRef.current ||
          decisionAttemptRef.current
        ) {
          if (nextState.status !== "available") setMemoryState(nextState);
          return;
        }
        if (
          nextState.status === "available" &&
          textDirtyRef.current &&
          (!nextState.memory.private.proposal ||
            !nextState.memory.private.availableActions.includes(
              "edit_proposal",
            ))
        )
          setRetainedUnsavedText(true);
        else if (nextState.status === "available" && !textDirtyRef.current)
          setRetainedUnsavedText(false);
        setMemoryState(nextState);
        if (nextState.status === "available" && !textDirtyRef.current) {
          updateExactText(nextState.memory.private.proposal?.exactText ?? "");
        } else if (nextState.status === "available") {
          textDirtyRef.current =
            exactTextRef.current !==
            (nextState.memory.private.proposal?.exactText ?? "");
        }
      })
      .catch((error: unknown) => {
        if (
          dataIsCurrent() &&
          generation === memoryGenerationRef.current &&
          !commandInFlightRef.current &&
          !isOutcomeAccessInvalidated(error)
        )
          setMemoryState({ status: "verification_failed" });
      });
    return () => {
      // Capture the reason at cleanup: a later hold must not revive an older,
      // already replaced request. This ref intentionally tracks that change.
      cancelledByParentHold =
        (parentGenerationRef !== undefined &&
          // eslint-disable-next-line react-hooks/exhaustive-deps
          parentGeneration !== parentGenerationRef.current) ||
        (withdrawalGenerationRef !== undefined &&
          // eslint-disable-next-line react-hooks/exhaustive-deps
          withdrawalGeneration !== withdrawalGenerationRef.current) ||
        (learningRequestGenerationRef !== undefined &&
          // eslint-disable-next-line react-hooks/exhaustive-deps
          learningRequestGeneration !== learningRequestGenerationRef.current);
      cancelled = true;
    };
  }, [
    actorUserId,
    caseId,
    refreshKey,
    capture,
    parentHeld,
    parentHeldRef,
    parentGenerationRef,
    withdrawalHeld,
    withdrawalHeldRef,
    withdrawalGenerationRef,
    learningRequestHeld,
    learningRequestHeldRef,
    learningRequestGenerationRef,
  ]);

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

  async function refresh(
    isCurrent: () => boolean,
    options?: Readonly<{
      preserveDirtyText?: boolean;
      preserveText?: boolean;
      confirmedEdit?: Readonly<{
        proposalId: string;
        version: number;
        exactText: string;
        sentRevision: number;
      }>;
      confirmedDecision?: Readonly<{
        proposalId: string;
        version: number;
        exactText: string;
        target: SharedMemoryTarget;
        status: "active" | "awaiting_partner" | "rejected";
      }>;
      confirmedCreate?: Readonly<{
        attempt: CreateAttempt;
        proposalId: string;
      }>;
    }>,
  ): Promise<SharedMemoryPanelState["status"] | "conflict" | "newer"> {
    let nextState: SharedMemoryPanelState;
    try {
      const response = await outcomeRequest(
        actorUserId,
        `/api/cases/${caseId}/shared-memory`,
        {
          cache: "no-store",
        },
        isCurrent,
      );
      nextState = await stateFromResponse(response);
      assertOutcomeAccess(isCurrent);
    } catch (error) {
      if (!isCurrent() || isOutcomeAccessInvalidated(error)) throw error;
      nextState = { status: "verification_failed" };
    }
    const confirmation = options?.confirmedEdit;
    const decision = options?.confirmedDecision;
    const create = options?.confirmedCreate;
    if (
      create &&
      nextState.status === "available" &&
      !currentCreateMatches(nextState.memory, create.attempt, create.proposalId)
    ) {
      requireCreateReview();
      return "conflict";
    }
    if (decision && nextState.status === "available") {
      const current = nextState.memory.private.proposal;
      if (
        nextState.memory.private.caseId !== caseId ||
        nextState.memory.shared.caseId !== caseId ||
        !current ||
        current.id !== decision.proposalId ||
        current.version !== decision.version ||
        current.target !== decision.target ||
        current.exactText !== decision.exactText ||
        current.status !== decision.status ||
        current.decisionExpired
      ) {
        requireProposalReview();
        return "conflict";
      }
    }
    if (confirmation && nextState.status === "available") {
      const current = nextState.memory.private.proposal;
      if (
        nextState.memory.private.caseId !== caseId ||
        nextState.memory.shared.caseId !== caseId ||
        !current ||
        current.id !== confirmation.proposalId ||
        !Number.isSafeInteger(current.version) ||
        current.version < confirmation.version ||
        (current.version === confirmation.version &&
          current.exactText !== confirmation.exactText)
      ) {
        setMemoryState({ status: "verification_failed" });
        return "verification_failed";
      }
      if (
        current.version > confirmation.version &&
        textRevisionRef.current !== confirmation.sentRevision
      ) {
        requireProposalReview();
        return "conflict";
      }
      if (current.version > confirmation.version) {
        setMemoryState(nextState);
        textDirtyRef.current = false;
        updateExactText(current.exactText);
        return "newer";
      }
    }
    setMemoryState(nextState);
    if (
      nextState.status === "available" &&
      !options?.preserveText &&
      (!options?.preserveDirtyText || !textDirtyRef.current)
    ) {
      textDirtyRef.current = false;
      updateExactText(nextState.memory.private.proposal?.exactText ?? "");
    } else if (nextState.status === "available") {
      textDirtyRef.current =
        exactTextRef.current !==
        (nextState.memory.private.proposal?.exactText ?? "");
    }
    return nextState.status;
  }

  async function command(
    action: string,
    path: string,
    body: object,
    success: string,
    retry = false,
  ) {
    if (coordination && !coordination.acquire(action)) return;
    try {
      await runCommand(action, path, body, success, retry);
    } finally {
      coordination?.release(
        Boolean(
          createAttemptRef.current ||
          editAttemptRef.current ||
          decisionAttemptRef.current ||
          proposalReviewRequiredRef.current,
        ),
      );
    }
  }

  async function runCommand(
    action: string,
    path: string,
    body: object,
    success: string,
    retry = false,
  ) {
    if (
      commandInFlightRef.current ||
      proposalReviewRequiredRef.current ||
      (createAttemptRef.current && !(action === "create" && retry)) ||
      (editAttemptRef.current && !(action === "edit" && retry)) ||
      (decisionAttemptRef.current &&
        !(retry && action === decisionAttemptRef.current.action)) ||
      ((action === "approve" || action === "reject") && textDirtyRef.current)
    )
      return;
    const isCurrent = capture();
    if (!isCurrent()) return;
    const proposal =
      memoryState.status === "available"
        ? memoryState.memory.private.proposal
        : null;
    const fingerprint = JSON.stringify({ path, body });
    if (action === "create" && !retry && memoryState.status === "available") {
      const source = memoryState.memory.private.source;
      if (!source) return;
      createAttemptRef.current = Object.freeze({
        actor: actorUserId,
        caseId,
        path,
        body: JSON.stringify(body),
        key: operationKey(fingerprint),
        sourceId: source.privateProposalId,
        sourceVersion: source.privateProposalVersion,
        sourceOutcomeVersion: source.sourceOutcomeVersion,
        exactText: source.exactText,
        target: (body as { target: SharedMemoryTarget }).target,
      });
    }
    if (action === "edit" && !retry && proposal) {
      editAttemptRef.current = Object.freeze({
        actor: actorUserId,
        path,
        body: JSON.stringify(body),
        key: operationKey(fingerprint),
        proposalId: proposal.id,
        version: proposal.version + 1,
        exactText: (body as { exactText: string }).exactText,
        sentRevision: textRevisionRef.current,
      });
    }
    if ((action === "approve" || action === "reject") && !retry && proposal) {
      decisionAttemptRef.current = Object.freeze({
        actor: actorUserId,
        action,
        path,
        body: JSON.stringify(body),
        key: operationKey(fingerprint),
        proposalId: proposal.id,
        version: proposal.version,
        exactText: proposal.exactText,
        target: proposal.target,
        success,
      });
    }
    const create = action === "create" ? createAttemptRef.current : null;
    const edit = action === "edit" ? editAttemptRef.current : null;
    const decision =
      action === "approve" || action === "reject"
        ? decisionAttemptRef.current
        : null;
    if (
      retry &&
      (create
        ? !createUnknown || !createRetryAvailable
        : edit
          ? !editUnknown || !editRetryAvailable
          : !decisionUnknown || !decisionRetryAvailable)
    )
      return;
    if (create && (create.actor !== actorUserId || create.caseId !== caseId))
      return;
    if (action === "create" && !create) return;
    if (edit && edit.actor !== actorUserId) return;
    if (decision && decision.actor !== actorUserId) return;
    if (action === "edit" && !edit) return;
    if ((action === "approve" || action === "reject") && !decision) return;
    commandInFlightRef.current = true;
    memoryGenerationRef.current += 1;
    const sentRevision = edit?.sentRevision ?? textRevisionRef.current;
    setBusy(action);
    setNotice(null);
    let mayRetry = true;
    try {
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const exchange = (async () => {
        const response = await outcomeRequest(
          create?.actor ?? edit?.actor ?? decision?.actor ?? actorUserId,
          create?.path ?? edit?.path ?? decision?.path ?? path,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Idempotency-Key":
                create?.key ??
                edit?.key ??
                decision?.key ??
                operationKey(fingerprint),
            },
            body:
              create?.body ??
              edit?.body ??
              decision?.body ??
              JSON.stringify(body),
            ...(create || edit || decision
              ? { signal: controller.signal }
              : {}),
          },
          isCurrent,
        );
        const payload: unknown = await response.json().catch(() => null);
        assertOutcomeAccess(isCurrent);
        return { response, payload };
      })();
      let result: Awaited<typeof exchange>;
      try {
        result =
          create || edit || decision
            ? await Promise.race([
                exchange,
                new Promise<never>((_, reject) => {
                  timer = setTimeout(() => {
                    controller.abort();
                    reject(
                      new Error("Private wording response deadline exceeded."),
                    );
                  }, 10_000);
                }),
              ])
            : await exchange;
      } finally {
        clearTimeout(timer);
      }
      const { response, payload } = result;
      if (
        (create || edit || decision) &&
        response.ok &&
        response.status !== 200
      )
        throw new Error(
          "The change could not be confirmed. Your private wording remains on this device.",
        );
      if (!response.ok) {
        const error = payload as ErrorPayload | null;
        if (isSharedMemoryAuthorityUnavailableCode(error?.error?.code)) {
          setMemoryState({ status: "shared_access_unavailable" });
        }
        if (error?.error?.code === "stale_version") {
          if (!retry && !decision && !create) {
            requireProposalReview();
            return;
          }
        }
        if (create || edit || decision) {
          mayRetry =
            response.status >= 500 ||
            response.status === 408 ||
            response.status === 429;
          throw new Error("Unconfirmed private wording change.");
        }
        throw new Error(
          error?.error?.message ?? "The shared-memory change was not saved.",
        );
      }
      const saved = payload as Envelope<
        Extract<SharedMemoryPanelState, { status: "available" }>["memory"]
      >;
      assertOutcomeAccess(isCurrent);
      let confirmedCreate:
        { attempt: CreateAttempt; proposalId: string } | undefined;
      if (create) {
        const parsed = createAckSchema.safeParse(saved);
        if (!parsed.success || parsed.data.receipt.resultingVersion !== 1)
          throw new Error("Unconfirmed private draft request.");
        const proposalId = parsed.data.receipt.targetId;
        createAttemptRef.current = null;
        setCreateUnknown(false);
        setCreateRetryAvailable(false);
        if (!currentCreateMatches(parsed.data.data, create, proposalId)) {
          requireCreateReview();
          return;
        }
        confirmedCreate = { attempt: create, proposalId };
      }
      if (edit) {
        const parsed = editAckSchema.safeParse(saved);
        if (
          !parsed.success ||
          parsed.data.data.private.caseId !== caseId ||
          parsed.data.data.shared.caseId !== caseId ||
          parsed.data.data.private.proposal.id !== edit.proposalId ||
          parsed.data.receipt.targetId !== edit.proposalId ||
          parsed.data.receipt.resultingVersion !== edit.version ||
          parsed.data.data.private.proposal.version < edit.version ||
          (parsed.data.data.private.proposal.version === edit.version &&
            parsed.data.data.private.proposal.exactText !== edit.exactText)
        )
          throw new Error(
            "The change could not be confirmed. Your private wording remains on this device.",
          );
        editAttemptRef.current = null;
        setEditUnknown(false);
        setEditRetryAvailable(false);
        if (
          parsed.data.data.private.proposal.version > edit.version &&
          textRevisionRef.current !== sentRevision
        ) {
          requireProposalReview();
          return;
        }
      }
      let confirmedDecision:
        | {
            proposalId: string;
            version: number;
            exactText: string;
            target: SharedMemoryTarget;
            status: "active" | "awaiting_partner" | "rejected";
          }
        | undefined;
      if (decision) {
        const parsed = decisionAckSchema.safeParse(saved);
        if (
          !parsed.success ||
          parsed.data.data.private.caseId !== caseId ||
          parsed.data.data.shared.caseId !== caseId ||
          parsed.data.data.private.proposal.id !== decision.proposalId ||
          parsed.data.receipt.targetId !== decision.proposalId ||
          parsed.data.receipt.resultingVersion !== decision.version ||
          parsed.data.data.private.proposal.version < decision.version ||
          (parsed.data.data.private.proposal.version === decision.version &&
            (parsed.data.data.private.proposal.exactText !==
              decision.exactText ||
              parsed.data.data.private.proposal.target !== decision.target))
        )
          throw new Error("Unconfirmed private decision.");
        decisionAttemptRef.current = null;
        setDecisionUnknown(null);
        setDecisionRetryAvailable(false);
        const current = parsed.data.data.private.proposal;
        const status =
          decision.action === "reject"
            ? "rejected"
            : decision.target === "case_limited_perspective"
              ? "active"
              : "awaiting_partner";
        if (
          current.version !== decision.version ||
          current.exactText !== decision.exactText ||
          current.target !== decision.target ||
          current.status !== status ||
          current.decisionExpired
        ) {
          requireProposalReview();
          return;
        }
        confirmedDecision = {
          proposalId: decision.proposalId,
          version: decision.version,
          exactText: decision.exactText,
          target: decision.target,
          status,
        };
      }
      operationRef.current = null;
      const laterWording =
        action === "edit" && textRevisionRef.current !== sentRevision;
      textDirtyRef.current = laterWording;
      if (!laterWording) setRetainedUnsavedText(false);
      setMemoryState({ status: "available", memory: saved.data });
      if (!laterWording)
        updateExactText(saved.data.private.proposal?.exactText ?? "");
      const refreshStatus = await refresh(isCurrent, {
        preserveDirtyText: true,
        preserveText: laterWording,
        ...(edit ? { confirmedEdit: { ...edit, sentRevision } } : {}),
        ...(confirmedDecision ? { confirmedDecision } : {}),
        ...(confirmedCreate ? { confirmedCreate } : {}),
      });
      if (!isCurrent()) return;
      if (refreshStatus === "conflict") return;
      if (refreshStatus === "newer") {
        setNotice(
          "A newer private proposal version was saved. Review the current wording before deciding.",
        );
      } else if (refreshStatus === "available") {
        setNotice(
          action === "edit" &&
            textRevisionRef.current !== sentRevision &&
            textDirtyRef.current
            ? "Earlier private wording was saved. Your later changes are not saved."
            : success,
        );
      } else {
        setNotice(
          `${success} Current shared-memory access could not be verified, so no shared snapshot remains visible.`,
        );
      }
    } catch (error) {
      if (!isCurrent() || isOutcomeAccessInvalidated(error)) return;
      if (create && createAttemptRef.current) {
        setCreateUnknown(true);
        setCreateRetryAvailable(mayRetry);
        return;
      }
      if (edit) {
        setEditUnknown(true);
        setEditRetryAvailable(mayRetry);
        return;
      }
      if (decision) {
        setDecisionUnknown(decision.action);
        setDecisionRetryAvailable(mayRetry);
        return;
      }
      if (error instanceof TypeError) {
        setMemoryState({ status: "verification_failed" });
      }
      setNotice(
        error instanceof Error && error.message !== "Failed to fetch"
          ? error.message
          : "The change was not confirmed. Your private wording remains on this device.",
      );
    } finally {
      commandInFlightRef.current = false;
      if (isCurrent()) setBusy(null);
    }
  }

  if (memoryState.status === "not_loaded") {
    return (
      <section
        className={styles.sharedMemoryPrivate}
        aria-labelledby="shared-memory-private-title"
      >
        <div className={styles.sectionHeading}>
          <span>Shared memory review</span>
          <h2 id="shared-memory-private-title">
            Checking current shared-memory access.
          </h2>
        </div>
        <p className={styles.memoryState} role="status">
          Your private outcome remains available while this separate shared
          boundary is checked.
        </p>
      </section>
    );
  }

  if (memoryState.status !== "available") {
    const authorityUnavailable =
      memoryState.status === "shared_access_unavailable";
    return (
      <section
        className={styles.sharedMemoryPrivate}
        aria-labelledby="shared-memory-private-title"
      >
        <div className={styles.sectionHeading}>
          <span>Shared memory review</span>
          <h2 id="shared-memory-private-title">
            Shared memory is unavailable.
          </h2>
        </div>
        <p
          ref={unavailableRef}
          className={styles.memoryState}
          role="status"
          tabIndex={-1}
        >
          {authorityUnavailable
            ? "This case does not currently permit shared-memory review. Your private outcome and private memory remain available here. No shared wording is displayed or changed."
            : "Current shared-memory access could not be verified. Your private outcome and private memory remain available; reload before reviewing shared-memory state."}
        </p>
        {createUnknown || busy === "create" ? (
          <p role="status">
            A previous private draft request may still be processing. Reloading
            loses its retry and may lose unsaved changes.
          </p>
        ) : null}
      </section>
    );
  }

  const privateState = memoryState.memory.private;
  const proposal = privateState.proposal;
  const unsavedWording = Boolean(proposal && exactText !== proposal.exactText);
  const editableProposal =
    proposal &&
    ["draft", "correction_pending"].includes(proposal.status) &&
    privateState.availableActions.includes("edit_proposal");

  return (
    <section
      className={styles.sharedMemoryPrivate}
      aria-labelledby="shared-memory-private-title"
    >
      <div className={styles.sectionHeading}>
        <span>Shared memory review</span>
        <h2 id="shared-memory-private-title">
          Sharing requires a new exact decision.
        </h2>
        <p>{privateState.privacyBoundary}</p>
      </div>
      {coordination?.learningRequestHeld ? (
        <p className={styles.notice} role="status">
          {coordination.learningRequestPending
            ? "Shared memory changes are on hold while the private learning request is pending. You can reject a shared proposal after it finishes or times out."
            : "Shared memory changes are on hold while the private learning request is being reviewed. You can still reject a shared proposal."}
        </p>
      ) : null}
      {retainedUnsavedText && !editableProposal ? (
        <label>
          <span>Unsaved shared wording</span>
          <textarea
            rows={4}
            maxLength={1_500}
            value={exactText}
            onChange={(event) => {
              textRevisionRef.current += 1;
              textDirtyRef.current = true;
              updateExactText(event.target.value);
            }}
          />
          <small>
            This wording is not saved or shared. Copy it before reloading; it
            cannot be submitted from this state.
          </small>
        </label>
      ) : null}
      {proposalReviewRequired ? (
        <div className={styles.notice}>
          <p role="status">
            {createReviewRequired
              ? "The current private proposal could not be verified. Reload to review it; unsaved changes may be lost."
              : "The private proposal changed. Your visible wording may not be saved. Copy it before reloading to review the current version."}
          </p>
          <a href={`/cases/${caseId}/outcome`}>Reload private follow-up</a>
        </div>
      ) : null}
      {createUnknown ? (
        <div className={styles.notice}>
          <p role="status">
            Your private draft request could not be confirmed.
          </p>
          <p>
            Retrying may create this private draft for the first time. Creating
            a draft does not share it with your partner. Reloading loses this
            retry and may lose other unsaved changes.
          </p>
          {createRetryAvailable ? (
            <button
              type="button"
              disabled={busy !== null || proposalReviewRequired || mutationHeld}
              onClick={() => {
                const attempt = createAttemptRef.current;
                if (!attempt) return;
                void command(
                  "create",
                  attempt.path,
                  {},
                  "A private shared-memory draft was created. Your partner still cannot see it.",
                  true,
                );
              }}
            >
              Retry same draft request
            </button>
          ) : null}
          <a href={`/cases/${caseId}/outcome`}>Reload private follow-up</a>
        </div>
      ) : null}
      {editUnknown ? (
        <div className={styles.notice}>
          <p role="status">
            The private wording change could not be confirmed. It may have been
            saved or may still be processing.
          </p>
          <p>
            Retrying may save the earlier wording for the first time if the
            first request did not reach the server. Your later wording is not
            included. Reloading loses this retry and may lose unsaved wording.
          </p>
          {editRetryAvailable ? (
            <button
              type="button"
              disabled={busy !== null || proposalReviewRequired || mutationHeld}
              onClick={() => {
                const attempt = editAttemptRef.current;
                if (!attempt) return;
                void command(
                  "edit",
                  attempt.path,
                  {},
                  "The exact wording was saved as a new private, unapproved version.",
                  true,
                );
              }}
            >
              Retry same wording request
            </button>
          ) : null}
          <a href={`/cases/${caseId}/outcome`}>Reload private follow-up</a>
        </div>
      ) : null}
      {decisionUnknown ? (
        <div className={styles.notice}>
          <p role="status">Your decision could not be confirmed</p>
          <p>
            {decisionUnknown === "approve"
              ? "The earlier request may already have approved and shared this wording."
              : "The earlier request may already have rejected this proposal."}
          </p>
          <p>
            {decisionUnknown === "approve"
              ? "Retrying may approve and share this exact wording for the first time if the earlier request did not reach the server."
              : "Retrying may reject this proposal for the first time if the earlier request did not reach the server."}{" "}
            Reloading loses this retry and may lose unsaved edits.
          </p>
          {decisionRetryAvailable ? (
            <button
              type="button"
              disabled={
                busy !== null ||
                proposalReviewRequired ||
                coordination?.learningRequestPending ||
                (mutationHeld && decisionUnknown !== "reject")
              }
              onClick={() => {
                const attempt = decisionAttemptRef.current;
                if (!attempt) return;
                void command(
                  attempt.action,
                  attempt.path,
                  {},
                  attempt.success,
                  true,
                );
              }}
            >
              Retry same decision
            </button>
          ) : null}
          <a href={`/cases/${caseId}/outcome`}>Reload private follow-up</a>
        </div>
      ) : null}

      {!privateState.source ? (
        <p className={styles.memoryState}>
          No current owner-selected learning note is eligible. Nothing can be
          proposed or shown to your partner.
        </p>
      ) : null}

      {privateState.availableActions.includes("create_proposal") &&
      privateState.source ? (
        <div className={styles.sharedTargetChooser}>
          <fieldset
            disabled={busy !== null || proposalReviewRequired || createUnknown}
          >
            <legend>Choose one future-use target</legend>
            {targets.map((candidate) => (
              <label
                key={candidate.value}
                data-selected={target === candidate.value || undefined}
              >
                <input
                  type="radio"
                  name="shared-memory-target"
                  value={candidate.value}
                  checked={target === candidate.value}
                  onChange={() => setTarget(candidate.value)}
                />
                <span>
                  <strong>{candidate.label}</strong>
                  <small>{candidate.detail}</small>
                </span>
              </label>
            ))}
          </fieldset>
          <button
            className={styles.primaryButton}
            type="button"
            disabled={
              busy !== null ||
              proposalReviewRequired ||
              mutationHeld ||
              createUnknown ||
              editUnknown ||
              !!decisionUnknown
            }
            onClick={() =>
              void command(
                "create",
                `/api/cases/${caseId}/shared-memory`,
                {
                  expectedPrivateProposalVersion:
                    privateState.source!.privateProposalVersion,
                  target,
                },
                "A private shared-memory draft was created. Your partner still cannot see it.",
              )
            }
          >
            {busy === "create"
              ? "Creating private draft..."
              : "Review exact shared effect"}
          </button>
        </div>
      ) : null}

      {proposal && ["draft", "correction_pending"].includes(proposal.status) ? (
        <div className={styles.proposalReview}>
          <div className={styles.memoryMeta}>
            <span>{targetLabel(proposal.target)}</span>
            <span>Proposal v{proposal.version}</span>
            <span>{proposal.effect.duration.replaceAll("_", " ")}</span>
          </div>
          <label>
            <span>Exact wording under private review</span>
            <textarea
              rows={4}
              maxLength={1_500}
              disabled={
                !privateState.availableActions.includes("edit_proposal")
              }
              readOnly={
                busy === "approve" || busy === "reject" || !!decisionUnknown
              }
              value={exactText}
              onChange={(event) => {
                textRevisionRef.current += 1;
                textDirtyRef.current =
                  event.target.value !== proposal.exactText;
                if (!textDirtyRef.current) setRetainedUnsavedText(false);
                updateExactText(event.target.value);
              }}
            />
          </label>
          {busy === "approve" || busy === "reject" || decisionUnknown ? (
            <p>The wording is read-only while your decision is recorded.</p>
          ) : null}
          {unsavedWording ? (
            <div>
              <p>
                Save or restore the saved wording before approving or rejecting.
              </p>
              <button
                type="button"
                disabled={
                  busy !== null ||
                  proposalReviewRequired ||
                  editUnknown ||
                  !!decisionUnknown
                }
                onClick={() => {
                  textRevisionRef.current += 1;
                  textDirtyRef.current = false;
                  setRetainedUnsavedText(false);
                  updateExactText(proposal.exactText);
                }}
              >
                Restore saved wording
              </button>
            </div>
          ) : null}
          <p>{proposal.effect.expectedEffect}</p>
          {proposal.correctionBlock ? (
            <div role="status">
              <p>
                {correctionBlockMessage(
                  proposal.correctionBlock,
                  proposal.status === "draft",
                )}
              </p>
              <p>Saving private wording does not restore future use.</p>
            </div>
          ) : null}
          {proposal.decisionExpired ? (
            <p>
              This proposal has expired. Editing its wording does not extend its
              expiry, and decisions can no longer be recorded under these terms.
            </p>
          ) : null}
          <p>
            Audience: {proposal.effect.audience.replaceAll("_", " ")}. Scope:{" "}
            {proposal.effect.scope.replaceAll("_", " ")}. Approval shares only
            this wording and effect, never your raw outcome or private memory.
          </p>
          <div className={styles.memoryActions}>
            {privateState.availableActions.includes("edit_proposal") ? (
              <button
                className={styles.secondaryButton}
                type="button"
                disabled={
                  busy !== null ||
                  proposalReviewRequired ||
                  mutationHeld ||
                  editUnknown ||
                  !!decisionUnknown ||
                  exactText.trim().length === 0
                }
                onClick={() =>
                  void command(
                    "edit",
                    `/api/cases/${caseId}/shared-memory/proposals/${proposal.id}/edits`,
                    {
                      expectedProposalVersion: proposal.version,
                      exactText: exactText.trim(),
                    },
                    "The exact wording was saved as a new private, unapproved version.",
                  )
                }
              >
                {busy === "edit" ? "Saving..." : "Save shared wording"}
              </button>
            ) : null}
            {privateState.availableActions.includes("reject_proposal") ? (
              <button
                className={styles.secondaryButton}
                type="button"
                disabled={
                  busy !== null ||
                  proposalReviewRequired ||
                  coordination?.learningRequestPending ||
                  editUnknown ||
                  !!decisionUnknown ||
                  unsavedWording
                }
                onClick={() =>
                  void command(
                    "reject",
                    `/api/cases/${caseId}/shared-memory/proposals/${proposal.id}/decisions`,
                    {
                      expectedProposalVersion: proposal.version,
                      decision: "source_reject",
                    },
                    proposal.status === "correction_pending"
                      ? "The correction was rejected. This decision does not restore the previous shared item."
                      : "The proposal was rejected. It has no shared or future-use effect.",
                  )
                }
              >
                {busy === "reject" ? "Rejecting..." : "Reject"}
              </button>
            ) : null}
            {!proposal.correctionBlock &&
            privateState.availableActions.includes("approve_proposal") ? (
              <button
                className={styles.primaryButton}
                type="button"
                disabled={
                  busy !== null ||
                  proposalReviewRequired ||
                  mutationHeld ||
                  editUnknown ||
                  !!decisionUnknown ||
                  unsavedWording
                }
                onClick={() =>
                  void command(
                    "approve",
                    `/api/cases/${caseId}/shared-memory/proposals/${proposal.id}/decisions`,
                    {
                      expectedProposalVersion: proposal.version,
                      decision: "source_approve",
                    },
                    proposal.target === "case_limited_perspective"
                      ? "This exact perspective is now active only in this case."
                      : "This exact proposal is now visible for your partner's explicit decision; it is not active yet.",
                  )
                }
              >
                {busy === "approve"
                  ? "Approving exact version..."
                  : "Approve exact shared effect"}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {proposal &&
      ["awaiting_partner", "active", "rejected", "invalidated"].includes(
        proposal.status,
      ) ? (
        <p className={styles.memoryState}>
          Current proposal status:{" "}
          <strong>
            {proposal.correctionBlock
              ? "unavailable"
              : proposal.status.replaceAll("_", " ")}
          </strong>
          .{" "}
          {proposal.correctionBlock
            ? correctionBlockMessage(
                proposal.correctionBlock,
                proposal.status === "draft",
              )
            : proposal.status === "awaiting_partner"
              ? proposal.decisionExpired
                ? "This proposal has expired; decisions can no longer be recorded under these terms."
                : "No durable item exists unless your partner makes the displayed explicit decision."
              : proposal.status === "active"
                ? proposal.decisionExpired
                  ? "This proposal's term has expired; see Shared Memory for the current item status."
                  : "The Room shows only what both of you can see."
                : "This proposal does not authorize shared memory."}
        </p>
      ) : null}

      {notice ? (
        <p
          ref={noticeRef}
          className={styles.notice}
          role="status"
          tabIndex={-1}
        >
          {notice}
        </p>
      ) : null}
    </section>
  );
}
