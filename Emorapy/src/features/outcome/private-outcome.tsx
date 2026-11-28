"use client";

import { useId, useRef, useState, useSyncExternalStore } from "react";
import { z } from "zod";

import { AiProcessingNotice } from "@/features/ai-processing/ai-processing-notice";
import type {
  PrivateOutcomeAnswer,
  PrivateOutcomeAnswers,
  PrivateOutcomeEffect,
  PrivateOutcomeReadModel,
  RepairPlanCompletionValue,
} from "@/shared/contracts/outcome";
import {
  privateOutcomeAnswers,
  privateOutcomeEffects,
  privateOutcomePromptSchemaVersion,
  repairPlanCompletionValues,
} from "@/shared/contracts/outcome";
import type { PrivateLearningReadModel } from "@/shared/contracts/memory";
import {
  privateLearningEffect,
  privateMemoryClaimTypes,
} from "@/shared/contracts/memory";
import type { ModelProcessingProvider } from "@/shared/contracts/model-processing";

import styles from "./outcome.module.css";
import {
  assertOutcomeAccess,
  isOutcomeAccessInvalidated,
  outcomeRequest,
} from "./outcome-request";
import { SharedMemoryPrivatePanel } from "./shared-memory-private-panel";
import type { SharedMemoryPanelState } from "./shared-memory-panel-state";
import { useOutcomeRequestScope } from "./outcome-request-scope";

type Envelope<T> = Readonly<{ data: T }>;
type ErrorPayload = Readonly<{
  error?: Readonly<{ code?: string; message?: string }>;
}>;
type Notice = Readonly<{ kind: "error" | "warning" | "success"; text: string }>;
type OptionalAnswer = PrivateOutcomeAnswer | "";
type OptionalEffect = PrivateOutcomeEffect | "";
type OutcomeAttempt = Readonly<{
  actor: string;
  caseId: string;
  outcomeId: string;
  expectedVersion: number;
  action: "save" | "submit";
  path: string;
  body: string;
  key: string;
  answers: PrivateOutcomeAnswers;
  revision: number;
  successText: string;
  hadSubmittedOutcome: boolean;
}>;
type SkipAttempt = Readonly<{
  actor: string;
  caseId: string;
  outcomeId: string;
  expectedVersion: number;
  path: string;
  body: string;
  key: string;
}>;

function sameOutcomeAnswers(
  left: PrivateOutcomeAnswers | null,
  right: PrivateOutcomeAnswers | null,
) {
  if (!left || !right) return left === right;
  return (
    left.feltHeard === right.feltHeard &&
    left.accurateRepresentation === right.accurateRepresentation &&
    left.agreementRealistic === right.agreementRealistic &&
    left.activityEffect === right.activityEffect &&
    left.communicationBehavior === right.communicationBehavior &&
    left.privateReflection === right.privateReflection &&
    left.shareableInsightDraft === right.shareableInsightDraft &&
    left.privateSupportRequested === right.privateSupportRequested
  );
}

const outcomeProjectionSchema = z.object({
  caseId: z.uuid(),
  outcomeId: z.uuid().nullable(),
  version: z.number().int().nonnegative().safe(),
  neutralTopic: z.string(),
  promptSchemaVersion: z.literal(privateOutcomePromptSchemaVersion),
  status: z.enum([
    "unavailable",
    "awaiting_completion_report",
    "available",
    "draft",
    "submitted",
    "skipped",
  ]),
  source: z
    .object({
      roundId: z.string().nullable(),
      roundVersion: z.number().nullable(),
      planId: z.string().nullable(),
      planVersion: z.number().nullable(),
      activityTitle: z.string().nullable(),
    })
    .nullable(),
  completionReport: z
    .object({
      version: z.number(),
      value: z.enum(repairPlanCompletionValues),
      updatedAt: z.string(),
    })
    .nullable(),
  answers: z
    .object({
      feltHeard: z.enum(privateOutcomeAnswers),
      accurateRepresentation: z.enum(privateOutcomeAnswers),
      agreementRealistic: z.enum(privateOutcomeAnswers),
      activityEffect: z.enum(privateOutcomeEffects),
      communicationBehavior: z.enum(privateOutcomeAnswers),
      privateReflection: z.string().nullable(),
      shareableInsightDraft: z.string().nullable(),
      privateSupportRequested: z.boolean(),
    })
    .nullable(),
  submittedAt: z.string().nullable(),
  skippedAt: z.string().nullable(),
  privacyBoundary: z.string(),
  availableActions: z.array(
    z.enum([
      "submit_completion_report",
      "save_outcome",
      "submit_outcome",
      "skip_outcome",
      "request_private_support",
    ]),
  ),
});

const outcomeAckSchema = z.object({
  data: outcomeProjectionSchema,
  receipt: z.object({
    operationId: z.uuid(),
    commandType: z.string(),
    targetId: z.uuid(),
    resultingVersion: z.number().int().positive().safe(),
    idempotencyStatus: z.enum(["created", "replayed"]),
    committedAt: z.iso.datetime(),
  }),
});

const privateLearningEffectSchema = z.object({
  proposedTarget: z.literal(privateLearningEffect.proposedTarget),
  audience: z.literal(privateLearningEffect.audience),
  purpose: z.literal(privateLearningEffect.purpose),
  scope: z.literal(privateLearningEffect.scope),
  duration: z.literal(privateLearningEffect.duration),
  expectedEffect: z.literal(privateLearningEffect.expectedEffect),
});
const privateLearningProjectionSchema = z.object({
  caseId: z.uuid(),
  sourceOutcomeId: z.uuid().nullable(),
  sourceOutcomeVersion: z.number().int().nonnegative().safe(),
  eligibility: z.enum([
    "unavailable",
    "eligible",
    "learning_route_unavailable",
  ]),
  proposal: z
    .object({
      id: z.uuid(),
      version: z.number().int().positive().safe(),
      status: z.enum(["draft", "approved", "rejected", "invalidated"]),
      exactText: z.string(),
      claimType: z.enum(privateMemoryClaimTypes),
      sourceOutcomeVersion: z.number().int().positive().safe(),
      effect: privateLearningEffectSchema,
      authorType: z.enum(["private_ai", "owner"]),
      createdAt: z.string(),
    })
    .nullable(),
  memory: z
    .object({
      id: z.uuid(),
      version: z.number().int().positive().safe(),
      status: z.enum(["active", "withdrawn", "invalidated"]),
      exactText: z.string(),
      claimType: z.enum(privateMemoryClaimTypes),
      sourceOutcomeVersion: z.number().int().positive().safe(),
      effect: privateLearningEffectSchema,
      updatedAt: z.string(),
    })
    .nullable(),
  latestRun: z
    .object({
      id: z.uuid(),
      status: z.enum(["validated", "withheld"]),
      failureKind: z.string().nullable(),
      retryable: z.boolean(),
    })
    .nullable(),
  privacyBoundary: z.string(),
  availableActions: z.array(
    z.enum([
      "generate_proposal",
      "edit_proposal",
      "approve_proposal",
      "reject_proposal",
      "withdraw_memory",
    ]),
  ),
});
const privateLearningEditAckSchema = z.object({
  data: privateLearningProjectionSchema,
  receipt: z.object({
    operationId: z.uuid(),
    commandType: z.literal("private_learning.edit"),
    targetId: z.uuid(),
    resultingVersion: z.number().int().positive().safe(),
    idempotencyStatus: z.enum(["created", "replayed"]),
    committedAt: z.iso.datetime(),
  }),
});
const privateLearningDecisionAckSchema = z.object({
  data: privateLearningProjectionSchema,
  receipt: z.object({
    operationId: z.uuid(),
    commandType: z.literal("private_learning.decide"),
    targetId: z.uuid(),
    resultingVersion: z.number().int().positive().safe(),
    idempotencyStatus: z.enum(["created", "replayed"]),
    committedAt: z.iso.datetime(),
  }),
});
const privateLearningGenerationAckSchema = z.object({
  data: privateLearningProjectionSchema,
  receipt: z.object({
    operationId: z.uuid(),
    commandType: z.enum([
      "private_learning.generate",
      "private_learning.edit",
      "private_learning.decide",
    ]),
    targetId: z.uuid(),
    resultingVersion: z.number().int().positive().safe(),
    idempotencyStatus: z.enum(["created", "replayed", "not_applicable"]),
    committedAt: z.iso.datetime(),
  }),
});
const privateMemoryWithdrawalReceiptSchema = z.object({
  receipt: z.object({
    operationId: z.uuid(),
    commandType: z.literal("private_memory.withdraw"),
    targetId: z.uuid(),
    resultingVersion: z.number().int().positive().safe(),
    idempotencyStatus: z.enum(["created", "replayed"]),
    committedAt: z.iso.datetime(),
  }),
});

const answerOptions: readonly Readonly<{
  value: PrivateOutcomeAnswer;
  label: string;
}>[] = [
  { value: "yes", label: "Yes" },
  { value: "partly", label: "Partly" },
  { value: "no", label: "No" },
  { value: "not_applicable", label: "Not applicable" },
  { value: "prefer_not_to_answer", label: "Prefer not to answer" },
];
const effectOptions: readonly Readonly<{
  value: PrivateOutcomeEffect;
  label: string;
}>[] = [
  { value: "helped", label: "It helped" },
  { value: "no_effect", label: "It had no effect" },
  { value: "added_stress", label: "It added stress" },
  { value: "mixed", label: "The effect was mixed" },
  { value: "not_applicable", label: "Not applicable" },
  { value: "prefer_not_to_answer", label: "Prefer not to answer" },
];
const completionOptions: readonly Readonly<{
  value: RepairPlanCompletionValue;
  label: string;
  detail: string;
}>[] = [
  {
    value: "completed",
    label: "Completed",
    detail: "This records your report only. It is not a shared verdict.",
  },
  {
    value: "not_completed",
    label: "Not completed",
    detail: "An unfinished plan is valid follow-up information.",
  },
  {
    value: "uncertain",
    label: "Uncertain",
    detail: "Use this when the boundary is not clear to you.",
  },
  {
    value: "prefer_not_to_answer",
    label: "Prefer not to answer",
    detail: "You can still continue privately without a completion claim.",
  },
];

// Server-rendered controls wait until their React handlers can retain input.
const subscribeToHydration = () => () => {};

function nullableText(value: string) {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

type PrivateOutcomeProps = Readonly<{
  actorUserId: string;
  initialOutcome: PrivateOutcomeReadModel;
  initialLearning: PrivateLearningReadModel;
  initialSharedMemoryState: SharedMemoryPanelState;
  modelProvider: ModelProcessingProvider;
}>;

export function PrivateOutcome(props: PrivateOutcomeProps) {
  return (
    <PrivateOutcomeContent
      key={`${props.actorUserId}:${props.initialOutcome.caseId}`}
      {...props}
    />
  );
}

function PrivateOutcomeContent({
  actorUserId,
  initialOutcome,
  initialLearning,
  initialSharedMemoryState,
  modelProvider,
}: PrivateOutcomeProps) {
  const dependentDraftWarningId = useId();
  const interactive = useSyncExternalStore(
    subscribeToHydration,
    () => true,
    () => false,
  );
  const [outcome, setOutcome] = useState(initialOutcome);
  const captureRequestScope = useOutcomeRequestScope(
    actorUserId,
    initialOutcome.caseId,
  );
  const [learning, setLearning] = useState(initialLearning);
  const [proposalText, setProposalText] = useState(
    initialLearning.proposal?.exactText ?? "",
  );
  const proposalTextRef = useRef(initialLearning.proposal?.exactText ?? "");
  function updateProposalText(value: string) {
    proposalTextRef.current = value;
    setProposalText(value);
  }
  const [feltHeard, setFeltHeard] = useState<OptionalAnswer>(
    initialOutcome.answers?.feltHeard ?? "",
  );
  const [accurateRepresentation, setAccurateRepresentation] =
    useState<OptionalAnswer>(
      initialOutcome.answers?.accurateRepresentation ?? "",
    );
  const [agreementRealistic, setAgreementRealistic] = useState<OptionalAnswer>(
    initialOutcome.answers?.agreementRealistic ?? "",
  );
  const [activityEffect, setActivityEffect] = useState<OptionalEffect>(
    initialOutcome.answers?.activityEffect ?? "",
  );
  const [communicationBehavior, setCommunicationBehavior] =
    useState<OptionalAnswer>(
      initialOutcome.answers?.communicationBehavior ?? "",
    );
  const [privateReflection, setPrivateReflection] = useState(
    initialOutcome.answers?.privateReflection ?? "",
  );
  const [shareableInsightDraft, setShareableInsightDraft] = useState(
    initialOutcome.answers?.shareableInsightDraft ?? "",
  );
  const [privateSupportRequested, setPrivateSupportRequested] = useState(
    initialOutcome.answers?.privateSupportRequested ?? false,
  );
  const [completion, setCompletion] = useState<RepairPlanCompletionValue | "">(
    initialOutcome.completionReport?.value ?? "",
  );
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [outcomeReviewRequired, setOutcomeReviewRequired] = useState(false);
  const [outcomeUnknown, setOutcomeUnknown] = useState<
    "save" | "submit" | null
  >(null);
  const [outcomeRetryAvailable, setOutcomeRetryAvailable] = useState(false);
  const outcomeAttemptRef = useRef<OutcomeAttempt | null>(null);
  const skipAttemptRef = useRef<SkipAttempt | null>(null);
  const [skipRecovery, setSkipRecovery] = useState<
    "unknown" | "recorded_unverified" | null
  >(null);
  const [skipDraftRetained, setSkipDraftRetained] = useState(false);
  const operationRef = useRef<{ fingerprint: string; key: string } | null>(
    null,
  );
  const commandInFlight = useRef(false);
  const dependentHoldRef = useRef(false);
  const dependentGenerationRef = useRef(0);
  const dependentStickyRef = useRef(false);
  const childCommandActiveRef = useRef(false);
  const childCommandUnresolvedRef = useRef(false);
  const learningEditUnknownRef = useRef(false);
  const learningEditReviewRef = useRef(false);
  const learningRequestReadHeldRef = useRef(false);
  const learningRequestGenerationRef = useRef(0);
  const learningGenerationAttemptRef = useRef<{
    actorId: string;
    caseId: string;
    sourceOutcomeId: string;
    sourceOutcomeVersion: number;
    body: string;
    key: string;
    initialWording: string;
  } | null>(null);
  const learningDecisionAttemptRef = useRef<{
    actorId: string;
    caseId: string;
    sourceOutcomeId: string;
    sourceOutcomeVersion: number;
    proposalId: string;
    proposalVersion: number;
    decision: "approve" | "reject";
    wording: string;
    claimType: NonNullable<PrivateLearningReadModel["proposal"]>["claimType"];
    body: string;
    key: string;
  } | null>(null);
  const memoryWithdrawalAttemptRef = useRef<{
    actorId: string;
    caseId: string;
    itemId: string;
    version: number;
    sourceOutcomeId: string | null;
    sourceOutcomeVersion: number;
    key: string;
  } | null>(null);
  const memoryWithdrawalReadHeldRef = useRef(false);
  const memoryWithdrawalGenerationRef = useRef(0);
  const [dependentHeld, setDependentHeld] = useState(false);
  const [dependentSticky, setDependentSticky] = useState(false);
  const [childCommandBlocked, setChildCommandBlocked] = useState(false);
  const [learningEditUnknown, setLearningEditUnknown] = useState(false);
  const [learningEditReview, setLearningEditReview] = useState<
    "stale" | "readback" | null
  >(null);
  const [learningDecisionHold, setLearningDecisionHold] = useState<
    "unknown" | "recorded_unverified" | null
  >(null);
  const [learningDecisionKind, setLearningDecisionKind] = useState<
    "approve" | "reject"
  >("approve");
  const [learningDecisionLaterDraft, setLearningDecisionLaterDraft] =
    useState(false);
  const [learningGenerationHold, setLearningGenerationHold] = useState<
    "unknown" | "recorded_unverified" | "review" | null
  >(null);
  const [
    learningGenerationSafetyAvailable,
    setLearningGenerationSafetyAvailable,
  ] = useState(false);
  const [memoryWithdrawalRecovery, setMemoryWithdrawalRecovery] = useState<
    "unknown" | "recorded_unverified" | null
  >(null);
  const learningTextRevision = useRef(0);
  const outcomeEditRevision = useRef(0);

  function noteOutcomeEdit() {
    outcomeEditRevision.current += 1;
  }

  function idempotencyKey(fingerprint: string) {
    if (operationRef.current?.fingerprint === fingerprint) {
      return operationRef.current.key;
    }
    const operation = {
      fingerprint,
      key: `outcome_${crypto.randomUUID()}`,
    };
    operationRef.current = operation;
    return operation.key;
  }

  function applyCurrent(
    current: PrivateOutcomeReadModel,
    preserveAnswers = false,
  ) {
    setOutcome(current);
    if (current.answers && !preserveAnswers) {
      setFeltHeard(current.answers.feltHeard);
      setAccurateRepresentation(current.answers.accurateRepresentation);
      setAgreementRealistic(current.answers.agreementRealistic);
      setActivityEffect(current.answers.activityEffect);
      setCommunicationBehavior(current.answers.communicationBehavior);
      setPrivateReflection(current.answers.privateReflection ?? "");
      setShareableInsightDraft(current.answers.shareableInsightDraft ?? "");
      setPrivateSupportRequested(current.answers.privateSupportRequested);
    }
    setCompletion(current.completionReport?.value ?? "");
  }

  function applyLearning(current: PrivateLearningReadModel) {
    setLearning(current);
    if (
      !learningEditUnknownRef.current &&
      !learningEditReviewRef.current &&
      !learningDecisionAttemptRef.current &&
      !learningGenerationAttemptRef.current &&
      !learningDecisionLaterDraft
    )
      updateProposalText(current.proposal?.exactText ?? "");
  }

  async function refreshLearning(isCurrent: () => boolean) {
    const response = await outcomeRequest(
      actorUserId,
      `/api/cases/${outcome.caseId}/learning`,
      {
        cache: "no-store",
      },
      isCurrent,
    );
    if (!response.ok) throw new Error("learning_readback_failed");
    const current =
      (await response.json()) as Envelope<PrivateLearningReadModel>;
    assertOutcomeAccess(isCurrent);
    applyLearning(current.data);
  }

  async function readback(
    saved: PrivateOutcomeReadModel,
    sentRevision: number | null,
    action: string,
    confirmedVersion: number | null,
    isCurrent: () => boolean,
  ) {
    const hasLaterEdits = () =>
      sentRevision !== null && outcomeEditRevision.current !== sentRevision;
    try {
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const exchange = (async () => {
        const response = await outcomeRequest(
          actorUserId,
          `/api/cases/${outcome.caseId}/outcome`,
          {
            cache: "no-store",
            ...(confirmedVersion !== null ? { signal: controller.signal } : {}),
          },
          isCurrent,
        );
        if (!response.ok) throw new Error("readback_failed");
        const result = z
          .object({ data: outcomeProjectionSchema })
          .parse(await response.json());
        assertOutcomeAccess(isCurrent);
        return result;
      })();
      let current: Awaited<typeof exchange>;
      try {
        current =
          confirmedVersion !== null
            ? await Promise.race([
                exchange,
                new Promise<never>((_, reject) => {
                  timer = setTimeout(() => {
                    controller.abort();
                    reject(
                      new Error(
                        "Private follow-up readback deadline exceeded.",
                      ),
                    );
                  }, 10_000);
                }),
              ])
            : await exchange;
      } finally {
        clearTimeout(timer);
      }
      assertOutcomeAccess(isCurrent);
      if (
        confirmedVersion !== null &&
        (current.data.caseId !== outcome.caseId ||
          current.data.outcomeId !== outcome.outcomeId ||
          !Number.isSafeInteger(current.data.version) ||
          current.data.version < confirmedVersion ||
          current.data.version < saved.version ||
          (current.data.version === saved.version &&
            (current.data.status !== saved.status ||
              !sameOutcomeAnswers(current.data.answers, saved.answers))))
      )
        throw new Error("readback_failed");
      if (
        confirmedVersion !== null &&
        current.data.version > confirmedVersion &&
        hasLaterEdits()
      ) {
        setOutcomeReviewRequired(true);
        return false;
      }
      if (
        confirmedVersion !== null &&
        current.data.version > confirmedVersion
      ) {
        applyCurrent(current.data);
        setNotice({
          kind: "warning",
          text: "A newer private version was saved elsewhere. Review the current version before making changes.",
        });
        return false;
      }
      applyCurrent(current.data, hasLaterEdits());
      return true;
    } catch (error) {
      if (!isCurrent() || isOutcomeAccessInvalidated(error)) throw error;
      if (
        confirmedVersion !== null &&
        saved.version > confirmedVersion &&
        hasLaterEdits()
      ) {
        setOutcomeReviewRequired(true);
        return false;
      }
      applyCurrent(saved, hasLaterEdits());
      setNotice({
        kind: "warning",
        text:
          confirmedVersion !== null && saved.version > confirmedVersion
            ? "A newer private version was returned, but the current view could not refresh. Review it before making changes."
            : hasLaterEdits()
              ? `Earlier private changes were ${action === "submit" ? "submitted" : "saved"}, but the current view could not refresh. Your later changes are not ${action === "submit" ? "submitted" : "saved"}.`
              : "Saved privately, but this view couldn't refresh. Your saved answers are shown.",
      });
      return false;
    }
  }

  async function command(
    action: string,
    path: string,
    body: object,
    successText: string,
    retry = false,
  ) {
    if (
      commandInFlight.current ||
      skipAttemptRef.current ||
      childCommandActiveRef.current ||
      childCommandUnresolvedRef.current ||
      memoryWithdrawalAttemptRef.current ||
      (learningGenerationAttemptRef.current &&
        (action === "save" || action === "submit" || action === "skip")) ||
      (learningDecisionAttemptRef.current &&
        (action === "save" || action === "submit" || action === "skip")) ||
      ((learningEditUnknownRef.current || learningEditReviewRef.current) &&
        (action === "save" || action === "submit" || action === "skip")) ||
      (outcomeAttemptRef.current && !retry)
    )
      return;
    const isCurrent = captureRequestScope();
    if (!isCurrent()) return;
    if (retry && (!outcomeUnknown || !outcomeRetryAvailable)) return;
    const fingerprint = JSON.stringify({ path, body });
    if (!retry && (action === "save" || action === "submit")) {
      if (!outcome.outcomeId) return;
      outcomeAttemptRef.current = {
        actor: actorUserId,
        caseId: outcome.caseId,
        outcomeId: outcome.outcomeId,
        expectedVersion: outcome.version,
        action,
        path,
        body: JSON.stringify(body),
        key: idempotencyKey(fingerprint),
        answers: (body as { answers: PrivateOutcomeAnswers }).answers,
        revision: outcomeEditRevision.current,
        successText,
        hadSubmittedOutcome: outcome.status === "submitted",
      };
    }
    const attempt = outcomeAttemptRef.current;
    if (
      retry &&
      (!attempt ||
        attempt.actor !== actorUserId ||
        attempt.caseId !== outcome.caseId)
    )
      return;
    if (retry && attempt) {
      action = attempt.action;
      path = attempt.path;
      successText = attempt.successText;
    }
    commandInFlight.current = true;
    if (!retry && attempt?.hadSubmittedOutcome) {
      dependentHoldRef.current = true;
      dependentGenerationRef.current += 1;
      setDependentHeld(true);
    }
    const sentRevision = attempt?.revision ?? null;
    setBusyAction(action);
    setNotice(null);
    let mayRetry = true;
    let confirmed = false;
    let reviewRequired = false;
    try {
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const exchange = (async () => {
        const response = await outcomeRequest(
          attempt?.actor ?? actorUserId,
          path,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Idempotency-Key": attempt?.key ?? idempotencyKey(fingerprint),
            },
            body: attempt?.body ?? JSON.stringify(body),
            ...(attempt ? { signal: controller.signal } : {}),
          },
          isCurrent,
        );
        const payload: unknown = await response.json().catch(() => null);
        assertOutcomeAccess(isCurrent);
        return { response, payload };
      })();
      let result: Awaited<typeof exchange>;
      try {
        result = attempt
          ? await Promise.race([
              exchange,
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => {
                  controller.abort();
                  reject(
                    new Error("Private follow-up response deadline exceeded."),
                  );
                }, 10_000);
              }),
            ])
          : await exchange;
      } finally {
        clearTimeout(timer);
      }
      const { response, payload } = result;
      if (sentRevision !== null && response.ok && response.status !== 200)
        throw new Error("The private follow-up could not be confirmed.");
      if (!response.ok) {
        const errorPayload = payload as ErrorPayload | null;
        if (
          response.status === 409 &&
          errorPayload?.error?.code === "stale_version" &&
          !retry
        ) {
          outcomeAttemptRef.current = null;
          reviewRequired = true;
          setOutcomeReviewRequired(true);
          return;
        }
        if (attempt) {
          mayRetry =
            response.status >= 500 ||
            response.status === 408 ||
            response.status === 429;
          throw new Error("The private follow-up could not be confirmed.");
        }
        throw new Error(
          errorPayload?.error?.message ??
            "The private follow-up was not saved.",
        );
      }
      const saved = z.object({ data: outcomeProjectionSchema }).parse(payload);
      assertOutcomeAccess(isCurrent);
      let confirmedVersion: number | null = null;
      if (attempt) {
        const parsed = outcomeAckSchema.safeParse(payload);
        if (
          !parsed.success ||
          parsed.data.data.caseId !== attempt.caseId ||
          parsed.data.data.outcomeId !== attempt.outcomeId ||
          parsed.data.receipt.targetId !== attempt.outcomeId ||
          parsed.data.receipt.commandType !== `outcome.${action}` ||
          parsed.data.receipt.resultingVersion !==
            attempt.expectedVersion + 1 ||
          parsed.data.data.version < parsed.data.receipt.resultingVersion ||
          (parsed.data.data.version === parsed.data.receipt.resultingVersion &&
            (parsed.data.data.status !==
              (action === "save" ? "draft" : "submitted") ||
              !sameOutcomeAnswers(parsed.data.data.answers, attempt.answers)))
        )
          throw new Error("The private follow-up could not be confirmed.");
        confirmedVersion = parsed.data.receipt.resultingVersion;
        confirmed = true;
        if (attempt.hadSubmittedOutcome) {
          dependentStickyRef.current = true;
          setDependentSticky(true);
        }
        outcomeAttemptRef.current = null;
        setOutcomeUnknown(null);
        setOutcomeRetryAvailable(false);
      }
      operationRef.current = null;
      if (
        await readback(
          saved.data,
          sentRevision,
          action,
          confirmedVersion,
          isCurrent,
        )
      ) {
        if (action === "submit" && !dependentStickyRef.current) {
          await refreshLearning(isCurrent).catch((error: unknown) => {
            if (!isCurrent() || isOutcomeAccessInvalidated(error)) throw error;
          });
        }
        const laterEdits =
          sentRevision !== null && outcomeEditRevision.current !== sentRevision;
        setNotice({
          kind: laterEdits ? "warning" : "success",
          text: laterEdits
            ? action === "submit"
              ? "Earlier private outcome was submitted. Your later changes are not submitted."
              : "Earlier private draft was saved. Your later changes are not saved."
            : successText,
        });
      }
    } catch (error) {
      if (!isCurrent() || isOutcomeAccessInvalidated(error)) return;
      if (attempt && !confirmed) {
        if (attempt.hadSubmittedOutcome) {
          dependentStickyRef.current = true;
          setDependentSticky(true);
        }
        setOutcomeUnknown(attempt.action);
        setOutcomeRetryAvailable(mayRetry);
        return;
      }
      setNotice({
        kind: "error",
        text:
          error instanceof Error &&
          !(error instanceof z.ZodError) &&
          error.message !== "Failed to fetch"
            ? error.message
            : "The private follow-up was not confirmed. Your visible answers remain on this device.",
      });
    } finally {
      commandInFlight.current = false;
      if (isCurrent() && !dependentStickyRef.current && !reviewRequired) {
        dependentHoldRef.current = false;
        setDependentHeld(false);
      }
      if (isCurrent()) setBusyAction(null);
    }
  }

  async function learningCommand(
    action: string,
    path: string,
    body: object,
    successText: string,
  ) {
    if (
      commandInFlight.current ||
      skipAttemptRef.current ||
      outcomeAttemptRef.current ||
      dependentHoldRef.current ||
      childCommandActiveRef.current ||
      childCommandUnresolvedRef.current ||
      memoryWithdrawalAttemptRef.current ||
      learningGenerationAttemptRef.current ||
      learningDecisionAttemptRef.current
    )
      return;
    if (
      (learningEditUnknownRef.current || learningEditReviewRef.current) &&
      action === "learning-edit"
    )
      return;
    const isCurrent = captureRequestScope();
    if (!isCurrent()) return;
    const editAttempt =
      action === "learning-edit" && learning.proposal
        ? {
            proposalId: learning.proposal.id,
            expectedVersion: learning.proposal.version,
            sourceOutcomeId: learning.sourceOutcomeId,
            sourceOutcomeVersion: learning.sourceOutcomeVersion,
            text: (body as { exactText: string }).exactText,
            revision: learningTextRevision.current,
          }
        : null;
    if (action === "learning-edit" && !editAttempt) return;
    commandInFlight.current = true;
    const fingerprint = JSON.stringify({ path, body });
    setBusyAction(action);
    setNotice(null);
    const deadlineError = new Error(
      "Private wording response deadline exceeded.",
    );
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    const deadline =
      action === "learning-edit"
        ? new Promise<never>((_, reject) => {
            deadlineTimer = setTimeout(() => reject(deadlineError), 10_000);
          })
        : null;
    const withinDeadline = <T,>(promise: Promise<T>) =>
      deadline ? Promise.race([promise, deadline]) : promise;
    try {
      let response: Response;
      try {
        response = await withinDeadline(
          outcomeRequest(
            actorUserId,
            path,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "Idempotency-Key": idempotencyKey(fingerprint),
              },
              body: JSON.stringify(body),
            },
            isCurrent,
          ),
        );
      } catch (error) {
        if (
          action === "learning-edit" &&
          isCurrent() &&
          !isOutcomeAccessInvalidated(error)
        ) {
          learningEditUnknownRef.current = true;
          setLearningEditUnknown(true);
        }
        throw error;
      }
      if (
        action === "learning-edit" &&
        (response.status >= 500 ||
          response.status === 408 ||
          response.status === 429)
      ) {
        learningEditUnknownRef.current = true;
        setLearningEditUnknown(true);
      }
      if (
        action === "learning-edit" &&
        response.ok &&
        response.status !== 200
      ) {
        learningEditUnknownRef.current = true;
        setLearningEditUnknown(true);
        throw new Error("The private wording change could not be confirmed.");
      }
      if (!response.ok) {
        const payload = (await withinDeadline(
          response.json().catch(() => ({})),
        )) as ErrorPayload;
        assertOutcomeAccess(isCurrent);
        if (
          action === "learning-edit" &&
          response.status === 409 &&
          payload.error?.code === "stale_version"
        ) {
          learningEditReviewRef.current = true;
          setLearningEditReview("stale");
          return;
        }
        const staleVersion =
          payload.error?.code === "stale_version" &&
          (action !== "learning-edit" || response.status === 409);
        if (staleVersion) {
          await refreshLearning(isCurrent).catch((error: unknown) => {
            if (!isCurrent() || isOutcomeAccessInvalidated(error)) throw error;
          });
        }
        throw new Error(
          staleVersion
            ? "This private memory state changed. The current version was loaded; review it before trying again."
            : (payload.error?.message ??
                "The private memory change was not saved."),
        );
      }
      let saved: Envelope<PrivateLearningReadModel>;
      try {
        saved = (await withinDeadline(
          response.json(),
        )) as Envelope<PrivateLearningReadModel>;
      } catch (error) {
        if (
          action === "learning-edit" &&
          isCurrent() &&
          !isOutcomeAccessInvalidated(error)
        ) {
          learningEditUnknownRef.current = true;
          setLearningEditUnknown(true);
        }
        throw error;
      }
      assertOutcomeAccess(isCurrent);
      if (editAttempt) {
        const acknowledged = privateLearningEditAckSchema.safeParse(saved);
        const receipt = acknowledged.success ? acknowledged.data.receipt : null;
        const projection = acknowledged.success ? acknowledged.data.data : null;
        const proposal = projection?.proposal;
        if (
          !receipt ||
          !projection ||
          receipt.targetId !== editAttempt.proposalId ||
          receipt.resultingVersion !== editAttempt.expectedVersion + 1 ||
          projection.caseId !== outcome.caseId ||
          (proposal?.id === editAttempt.proposalId &&
            proposal.version === receipt.resultingVersion &&
            proposal.exactText !== editAttempt.text)
        ) {
          learningEditUnknownRef.current = true;
          setLearningEditUnknown(true);
          throw new Error("The private wording change could not be confirmed.");
        }
        const matchesAuthority = (current: PrivateLearningReadModel) =>
          current.caseId === outcome.caseId &&
          current.sourceOutcomeId === editAttempt.sourceOutcomeId &&
          current.sourceOutcomeVersion === editAttempt.sourceOutcomeVersion &&
          current.proposal?.id === editAttempt.proposalId &&
          current.proposal.version === receipt.resultingVersion &&
          current.proposal.sourceOutcomeVersion ===
            editAttempt.sourceOutcomeVersion &&
          current.proposal.status === "draft" &&
          current.proposal.exactText === editAttempt.text;
        if (!matchesAuthority(projection)) {
          learningEditReviewRef.current = true;
          setLearningEditReview("readback");
          return;
        }
        let readTimer: ReturnType<typeof setTimeout> | undefined;
        try {
          const current = await Promise.race([
            (async () => {
              const response = await outcomeRequest(
                actorUserId,
                `/api/cases/${outcome.caseId}/learning`,
                { cache: "no-store" },
                isCurrent,
              );
              if (response.status !== 200)
                throw new Error("learning_readback_failed");
              const parsed = z
                .object({ data: privateLearningProjectionSchema })
                .parse(await response.json());
              assertOutcomeAccess(isCurrent);
              return parsed.data;
            })(),
            new Promise<never>((_, reject) => {
              readTimer = setTimeout(
                () =>
                  reject(
                    new Error("Private memory readback deadline exceeded."),
                  ),
                10_000,
              );
            }),
          ]);
          assertOutcomeAccess(isCurrent);
          if (!matchesAuthority(current))
            throw new Error("learning_readback_changed");
          setLearning(current);
          const laterEdits =
            learningTextRevision.current !== editAttempt.revision;
          if (!laterEdits)
            updateProposalText(current.proposal?.exactText ?? "");
          setNotice({
            kind: laterEdits ? "warning" : "success",
            text: laterEdits
              ? "Your later private wording changes were not included in the earlier save."
              : successText,
          });
          operationRef.current = null;
          return;
        } catch (error) {
          if (!isCurrent() || isOutcomeAccessInvalidated(error)) throw error;
          learningEditReviewRef.current = true;
          setLearningEditReview("readback");
          return;
        } finally {
          clearTimeout(readTimer);
        }
      }
      operationRef.current = null;
      try {
        await refreshLearning(isCurrent);
        setNotice({ kind: "success", text: successText });
      } catch (error) {
        if (!isCurrent() || isOutcomeAccessInvalidated(error)) throw error;
        applyLearning(saved.data);
        setNotice({
          kind: "warning",
          text: `${successText} The latest private memory view could not refresh, so the committed snapshot remains visible.`,
        });
      }
    } catch (error) {
      if (!isCurrent() || isOutcomeAccessInvalidated(error)) return;
      if (action === "learning-edit" && error === deadlineError) {
        learningEditUnknownRef.current = true;
        setLearningEditUnknown(true);
      }
      if (action === "learning-edit" && learningEditUnknownRef.current) {
        setNotice({
          kind: "warning",
          text: "The private wording change could not be confirmed.",
        });
        return;
      }
      setNotice({
        kind: "error",
        text:
          error instanceof Error && error.message !== "Failed to fetch"
            ? error.message
            : "The private memory change was not confirmed. Your visible wording remains on this device.",
      });
    } finally {
      clearTimeout(deadlineTimer);
      commandInFlight.current = false;
      if (isCurrent()) setBusyAction(null);
    }
  }

  const learningSourceMatchesOutcome =
    outcome.outcomeId !== null &&
    learning.sourceOutcomeId === outcome.outcomeId &&
    learning.sourceOutcomeVersion === outcome.version;

  async function generateLearningProposal() {
    if (
      commandInFlight.current ||
      skipAttemptRef.current ||
      outcomeAttemptRef.current ||
      dependentHoldRef.current ||
      childCommandActiveRef.current ||
      childCommandUnresolvedRef.current ||
      memoryWithdrawalAttemptRef.current ||
      learningDecisionAttemptRef.current ||
      learningGenerationAttemptRef.current ||
      learningEditUnknownRef.current ||
      learningEditReviewRef.current ||
      !learningSourceMatchesOutcome ||
      !learning.sourceOutcomeId
    )
      return;
    const isCurrent = captureRequestScope();
    if (!isCurrent()) return;
    const attempt = {
      actorId: actorUserId,
      caseId: outcome.caseId,
      sourceOutcomeId: learning.sourceOutcomeId,
      sourceOutcomeVersion: learning.sourceOutcomeVersion,
      body: JSON.stringify({
        expectedOutcomeId: learning.sourceOutcomeId,
        expectedOutcomeVersion: learning.sourceOutcomeVersion,
      }),
      key: `outcome_${crypto.randomUUID()}`,
      initialWording: proposalTextRef.current,
    };
    learningGenerationAttemptRef.current = attempt;
    learningRequestReadHeldRef.current = true;
    learningRequestGenerationRef.current += 1;
    commandInFlight.current = true;
    setBusyAction("learning-generate");
    setNotice(null);
    const bounded = async <T,>(work: Promise<T>) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          work,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("deadline")), 10_000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    };
    try {
      let saved: z.infer<typeof privateLearningGenerationAckSchema>;
      try {
        saved = await bounded(
          (async () => {
            const response = await outcomeRequest(
              attempt.actorId,
              `/api/cases/${attempt.caseId}/learning/runs`,
              {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  "Idempotency-Key": attempt.key,
                },
                body: attempt.body,
              },
              isCurrent,
            );
            if (response.status !== 200) throw new Error("unconfirmed");
            return privateLearningGenerationAckSchema.parse(
              await response.json(),
            );
          })(),
        );
        assertOutcomeAccess(isCurrent);
      } catch (error) {
        if (!isCurrent() || isOutcomeAccessInvalidated(error)) return;
        setLearningGenerationHold("unknown");
        return;
      }

      const receipt = saved.receipt;
      const matchesSource = (current: PrivateLearningReadModel) =>
        current.caseId === attempt.caseId &&
        current.sourceOutcomeId === attempt.sourceOutcomeId &&
        current.sourceOutcomeVersion === attempt.sourceOutcomeVersion;
      const createdResponse =
        receipt.idempotencyStatus === "created" &&
        receipt.commandType === "private_learning.generate" &&
        matchesSource(saved.data) &&
        saved.data.proposal?.id === receipt.targetId &&
        saved.data.proposal.version === receipt.resultingVersion &&
        saved.data.proposal.status === "draft" &&
        saved.data.proposal.authorType === "private_ai" &&
        saved.data.proposal.sourceOutcomeVersion ===
          attempt.sourceOutcomeVersion;
      if (receipt.idempotencyStatus === "created" && !createdResponse) {
        setLearningGenerationHold("unknown");
        return;
      }
      const withheldResponse =
        receipt.commandType === "private_learning.generate" &&
        receipt.targetId === attempt.caseId &&
        receipt.resultingVersion === attempt.sourceOutcomeVersion &&
        (receipt.idempotencyStatus === "not_applicable" ||
          receipt.idempotencyStatus === "replayed");
      if (withheldResponse) {
        setLearningGenerationSafetyAvailable(true);
      }
      try {
        const current = await bounded(
          (async () => {
            const response = await outcomeRequest(
              attempt.actorId,
              `/api/cases/${attempt.caseId}/learning`,
              { cache: "no-store" },
              isCurrent,
            );
            if (response.status !== 200) throw new Error("readback_failed");
            return z
              .object({ data: privateLearningProjectionSchema })
              .parse(await response.json()).data;
          })(),
        );
        assertOutcomeAccess(isCurrent);
        if (withheldResponse) {
          setLearningGenerationHold("review");
          return;
        }
        const proposal = current.proposal;
        const validCreated =
          createdResponse &&
          proposal?.status === "draft" &&
          proposal.authorType === "private_ai";
        const validExisting =
          receipt.idempotencyStatus === "replayed" &&
          proposal !== null &&
          proposal.status !== "invalidated" &&
          (proposal.status === "approved"
            ? current.memory?.status === "active" &&
              current.memory.sourceOutcomeVersion ===
                attempt.sourceOutcomeVersion &&
              current.memory.exactText === proposal.exactText &&
              current.memory.claimType === proposal.claimType
            : current.memory?.status !== "active");
        if (
          !matchesSource(saved.data) ||
          !matchesSource(current) ||
          !proposal ||
          saved.data.proposal?.id !== receipt.targetId ||
          saved.data.proposal.version !== receipt.resultingVersion ||
          saved.data.proposal.status !== proposal.status ||
          saved.data.proposal.sourceOutcomeVersion !==
            attempt.sourceOutcomeVersion ||
          saved.data.proposal.exactText !== proposal.exactText ||
          saved.data.proposal.claimType !== proposal.claimType ||
          proposal.id !== receipt.targetId ||
          proposal.version !== receipt.resultingVersion ||
          proposal.sourceOutcomeVersion !== attempt.sourceOutcomeVersion ||
          (!validCreated && !validExisting)
        ) {
          setLearningGenerationHold(
            receipt.idempotencyStatus === "created"
              ? "recorded_unverified"
              : "review",
          );
          return;
        }
        setLearning(current);
        const preserveWording =
          proposalTextRef.current !== proposal.exactText &&
          (proposalTextRef.current !== attempt.initialWording ||
            attempt.initialWording.length > 0 ||
            learningDecisionLaterDraft);
        if (!preserveWording) updateProposalText(proposal.exactText);
        else if (proposalTextRef.current !== proposal.exactText)
          setLearningDecisionLaterDraft(true);
        learningGenerationAttemptRef.current = null;
        learningRequestReadHeldRef.current = false;
        setNotice({
          kind: preserveWording ? "warning" : "success",
          text: preserveWording
            ? "Your earlier wording remains unsaved and was not included in this request."
            : validCreated
              ? "A private proposal was drafted for your review. It has no future effect yet."
              : proposal.status === "draft"
                ? "An existing private proposal is available for review."
                : proposal.status === "approved"
                  ? "An existing approved private memory is shown below."
                  : "An earlier private proposal was rejected.",
        });
      } catch (error) {
        if (!isCurrent() || isOutcomeAccessInvalidated(error)) return;
        setLearningGenerationHold(
          receipt.idempotencyStatus === "created"
            ? "recorded_unverified"
            : "review",
        );
      }
    } finally {
      commandInFlight.current = false;
      if (isCurrent()) setBusyAction(null);
    }
  }

  function editLearningProposal() {
    if (!learning.proposal || !proposalText.trim()) return;
    void learningCommand(
      "learning-edit",
      `/api/cases/${outcome.caseId}/learning/proposals/${learning.proposal.id}/edits`,
      {
        expectedProposalVersion: learning.proposal.version,
        exactText: proposalText.trim(),
      },
      "Your private proposal wording was saved as a new unapproved version.",
    );
  }

  async function decidePrivateLearning(decision: "approve" | "reject") {
    const proposal = learning.proposal;
    if (
      commandInFlight.current ||
      (skipAttemptRef.current && decision === "approve") ||
      outcomeAttemptRef.current ||
      dependentHoldRef.current ||
      childCommandActiveRef.current ||
      childCommandUnresolvedRef.current ||
      memoryWithdrawalAttemptRef.current ||
      learningGenerationAttemptRef.current ||
      learningDecisionAttemptRef.current ||
      learningEditUnknownRef.current ||
      learningEditReviewRef.current ||
      !proposal ||
      proposal.status !== "draft" ||
      (decision === "approve" && proposalText !== proposal.exactText) ||
      !learning.sourceOutcomeId ||
      (decision === "approve" && !learningSourceMatchesOutcome)
    )
      return;
    const isCurrent = captureRequestScope();
    if (!isCurrent()) return;
    const attempt = {
      actorId: actorUserId,
      caseId: outcome.caseId,
      sourceOutcomeId: learning.sourceOutcomeId,
      sourceOutcomeVersion: learning.sourceOutcomeVersion,
      proposalId: proposal.id,
      proposalVersion: proposal.version,
      decision,
      wording: proposal.exactText,
      claimType: proposal.claimType,
      body: JSON.stringify({
        expectedProposalVersion: proposal.version,
        decision,
      }),
      key: `outcome_${crypto.randomUUID()}`,
    };
    learningDecisionAttemptRef.current = attempt;
    learningRequestReadHeldRef.current = true;
    learningRequestGenerationRef.current += 1;
    commandInFlight.current = true;
    setLearningDecisionKind(decision);
    setBusyAction(`learning-${decision}`);
    setNotice(null);
    const bounded = async <T,>(work: Promise<T>) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          work,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("deadline")), 10_000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    };
    try {
      let receipt: z.infer<typeof privateLearningDecisionAckSchema>["receipt"];
      try {
        const result = await bounded(
          (async () => {
            const response = await outcomeRequest(
              attempt.actorId,
              `/api/cases/${attempt.caseId}/learning/proposals/${attempt.proposalId}/decisions`,
              {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  "Idempotency-Key": attempt.key,
                },
                body: attempt.body,
              },
              isCurrent,
            );
            if (response.status !== 200) throw new Error("unconfirmed");
            const parsed = privateLearningDecisionAckSchema.safeParse(
              await response.json(),
            );
            if (
              !parsed.success ||
              parsed.data.receipt.targetId !== attempt.proposalId ||
              parsed.data.receipt.resultingVersion !==
                attempt.proposalVersion + 1
            )
              throw new Error("unconfirmed");
            return parsed.data.receipt;
          })(),
        );
        assertOutcomeAccess(isCurrent);
        receipt = result;
      } catch (error) {
        if (!isCurrent() || isOutcomeAccessInvalidated(error)) return;
        setLearningDecisionHold("unknown");
        return;
      }

      try {
        const current = await bounded(
          (async () => {
            const response = await outcomeRequest(
              attempt.actorId,
              `/api/cases/${attempt.caseId}/learning`,
              { cache: "no-store" },
              isCurrent,
            );
            if (response.status !== 200) throw new Error("readback_failed");
            return z
              .object({ data: privateLearningProjectionSchema })
              .parse(await response.json()).data;
          })(),
        );
        assertOutcomeAccess(isCurrent);
        if (
          current.caseId !== attempt.caseId ||
          current.sourceOutcomeId !== attempt.sourceOutcomeId ||
          current.sourceOutcomeVersion !== attempt.sourceOutcomeVersion ||
          current.proposal?.id !== attempt.proposalId ||
          current.proposal.version !== receipt.resultingVersion ||
          current.proposal.status !==
            (attempt.decision === "approve" ? "approved" : "rejected") ||
          current.proposal.sourceOutcomeVersion !==
            attempt.sourceOutcomeVersion ||
          current.proposal.exactText !== attempt.wording ||
          current.proposal.claimType !== attempt.claimType ||
          (attempt.decision === "approve"
            ? current.memory?.status !== "active" ||
              current.memory.sourceOutcomeVersion !==
                attempt.sourceOutcomeVersion ||
              current.memory.exactText !== attempt.wording ||
              current.memory.claimType !== attempt.claimType
            : current.memory?.status === "active")
        )
          throw new Error("readback_changed");
        const laterEdits = proposalTextRef.current !== attempt.wording;
        setLearning(current);
        if (!laterEdits) updateProposalText(current.proposal.exactText);
        setLearningDecisionLaterDraft(laterEdits);
        learningDecisionAttemptRef.current = null;
        learningRequestReadHeldRef.current = false;
        setNotice({
          kind: laterEdits ? "warning" : "success",
          text: laterEdits
            ? attempt.decision === "approve"
              ? "The earlier wording was approved. Your later wording is unsaved and was not approved."
              : "The earlier proposal was rejected. Your later wording is unsaved and was not approved."
            : attempt.decision === "approve"
              ? "This wording can now inform only your companion's future private replies."
              : "The proposal was rejected privately and has no future effect.",
        });
      } catch (error) {
        if (!isCurrent() || isOutcomeAccessInvalidated(error)) return;
        setLearningDecisionHold("recorded_unverified");
      }
    } finally {
      commandInFlight.current = false;
      if (isCurrent()) setBusyAction(null);
    }
  }

  function decideLearningProposal(decision: "approve" | "reject") {
    if (!learning.proposal) return;
    void decidePrivateLearning(decision);
  }

  async function withdrawPrivateMemory(retry = false) {
    if (
      commandInFlight.current ||
      outcomeAttemptRef.current ||
      dependentHoldRef.current ||
      childCommandActiveRef.current ||
      childCommandUnresolvedRef.current
    )
      return;
    const isCurrent = captureRequestScope();
    if (!isCurrent()) return;
    let attempt = memoryWithdrawalAttemptRef.current;
    if (retry) {
      if (
        memoryWithdrawalRecovery !== "unknown" ||
        !attempt ||
        attempt.actorId !== actorUserId ||
        attempt.caseId !== outcome.caseId
      )
        return;
    } else {
      if (attempt || !learning.memory || learning.memory.status !== "active")
        return;
      attempt = {
        actorId: actorUserId,
        caseId: outcome.caseId,
        itemId: learning.memory.id,
        version: learning.memory.version,
        sourceOutcomeId: learning.sourceOutcomeId,
        sourceOutcomeVersion: learning.sourceOutcomeVersion,
        key: `outcome_${crypto.randomUUID()}`,
      };
      memoryWithdrawalAttemptRef.current = attempt;
      memoryWithdrawalReadHeldRef.current = true;
      memoryWithdrawalGenerationRef.current += 1;
    }
    const frozenAttempt = attempt;
    commandInFlight.current = true;
    setBusyAction("memory-withdraw");
    setNotice(null);
    const bounded = async <T,>(work: Promise<T>) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          work,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("deadline")), 10_000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    };
    try {
      const receipt = await bounded(
        (async () => {
          const response = await outcomeRequest(
            frozenAttempt.actorId,
            `/api/cases/${frozenAttempt.caseId}/learning/memories/${frozenAttempt.itemId}/withdraw`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "Idempotency-Key": frozenAttempt.key,
              },
              body: JSON.stringify({
                expectedMemoryVersion: frozenAttempt.version,
              }),
            },
            isCurrent,
          );
          if (response.status !== 200) throw new Error("unconfirmed");
          const parsed = privateMemoryWithdrawalReceiptSchema.parse(
            await response.json(),
          );
          assertOutcomeAccess(isCurrent);
          if (
            parsed.receipt.targetId !== frozenAttempt.itemId ||
            parsed.receipt.resultingVersion !== frozenAttempt.version + 1
          )
            throw new Error("unconfirmed");
          return parsed.receipt;
        })(),
      );
      assertOutcomeAccess(isCurrent);
      setMemoryWithdrawalRecovery("recorded_unverified");
      try {
        const current = await bounded(
          (async () => {
            const response = await outcomeRequest(
              frozenAttempt.actorId,
              `/api/cases/${frozenAttempt.caseId}/learning`,
              { cache: "no-store" },
              isCurrent,
            );
            if (response.status !== 200) throw new Error("readback_failed");
            const result = z
              .object({ data: privateLearningProjectionSchema })
              .parse(await response.json());
            assertOutcomeAccess(isCurrent);
            return result.data;
          })(),
        );
        assertOutcomeAccess(isCurrent);
        if (
          current.caseId !== frozenAttempt.caseId ||
          !frozenAttempt.sourceOutcomeId ||
          current.sourceOutcomeId !== frozenAttempt.sourceOutcomeId ||
          current.sourceOutcomeVersion !== frozenAttempt.sourceOutcomeVersion ||
          current.memory?.id !== frozenAttempt.itemId ||
          current.memory.version !== receipt.resultingVersion ||
          current.memory.status !== "withdrawn"
        )
          return;
        setLearning(current);
        memoryWithdrawalAttemptRef.current = null;
        memoryWithdrawalReadHeldRef.current = false;
        setMemoryWithdrawalRecovery(null);
        setNotice({
          kind: "success",
          text: learningDecisionAttemptRef.current
            ? learningDecisionHold === "recorded_unverified"
              ? `Future use stopped for this memory. The earlier ${learningDecisionAttemptRef.current.decision === "approve" ? "approval" : "rejection"} was recorded, but its current status remains unverified.`
              : `Future use stopped for this memory. The earlier ${learningDecisionAttemptRef.current.decision === "approve" ? "approval" : "rejection"} remains unconfirmed.`
            : "Future use stopped.",
        });
      } catch (error) {
        if (!isCurrent() || isOutcomeAccessInvalidated(error)) return;
      }
    } catch (error) {
      if (!isCurrent() || isOutcomeAccessInvalidated(error)) return;
      setMemoryWithdrawalRecovery("unknown");
    } finally {
      commandInFlight.current = false;
      if (isCurrent()) setBusyAction(null);
    }
  }

  function reportCompletion() {
    if (outcomeReviewRequired) return;
    if (!completion || !outcome.source?.planId || !outcome.source.planVersion) {
      setNotice({
        kind: "error",
        text: "Choose the private completion report that is accurate for you.",
      });
      return;
    }
    void command(
      "completion",
      `/api/cases/${outcome.caseId}/repair-plans/${outcome.source.planId}/completion-reports`,
      {
        expectedOutcomeVersion: outcome.version,
        expectedPlanVersion: outcome.source.planVersion,
        expectedReportVersion: outcome.completionReport?.version ?? 0,
        completion,
      },
      "Your completion report was saved privately. It did not update the shared plan or reveal partner progress.",
    );
  }

  function currentAnswers(): PrivateOutcomeAnswers | null {
    if (
      !feltHeard ||
      !accurateRepresentation ||
      !agreementRealistic ||
      !activityEffect ||
      !communicationBehavior
    ) {
      return null;
    }
    return {
      feltHeard,
      accurateRepresentation,
      agreementRealistic,
      activityEffect,
      communicationBehavior,
      privateReflection: nullableText(privateReflection),
      shareableInsightDraft: nullableText(shareableInsightDraft),
      privateSupportRequested,
    };
  }

  function write(action: "save" | "submit") {
    if (outcomeReviewRequired || skipAttemptRef.current || skipDraftRetained)
      return;
    const answers = currentAnswers();
    if (!answers) {
      setNotice({
        kind: "error",
        text: "Choose one response for each of the five private prompts. Every prompt includes a prefer-not-to-answer path.",
      });
      return;
    }
    void command(
      action,
      `/api/cases/${outcome.caseId}/outcomes`,
      {
        action,
        expectedOutcomeVersion: outcome.version,
        expectedPromptSchemaVersion: outcome.promptSchemaVersion,
        answers,
      },
      action === "save"
        ? "Your private draft was saved. Nothing was added to the shared room."
        : "Your private outcome was submitted. It remains separate from your partner's account.",
    );
  }

  async function skip(retry = false) {
    if (
      commandInFlight.current ||
      childCommandActiveRef.current ||
      childCommandUnresolvedRef.current ||
      memoryWithdrawalAttemptRef.current ||
      learningGenerationAttemptRef.current ||
      learningDecisionAttemptRef.current ||
      learningEditUnknownRef.current ||
      learningEditReviewRef.current ||
      outcomeAttemptRef.current ||
      outcomeReviewRequired
    )
      return;
    const isCurrent = captureRequestScope();
    if (!isCurrent()) return;
    let attempt = skipAttemptRef.current;
    if (retry) {
      if (
        skipRecovery !== "unknown" ||
        !attempt ||
        attempt.actor !== actorUserId ||
        attempt.caseId !== outcome.caseId
      )
        return;
    } else {
      if (
        attempt ||
        !outcome.outcomeId ||
        !outcome.availableActions.includes("skip_outcome")
      )
        return;
      try {
        attempt = {
          actor: actorUserId,
          caseId: outcome.caseId,
          outcomeId: outcome.outcomeId,
          expectedVersion: outcome.version,
          path: `/api/cases/${outcome.caseId}/outcomes/${outcome.outcomeId}/skip`,
          body: JSON.stringify({ expectedOutcomeVersion: outcome.version }),
          key: `outcome_${crypto.randomUUID()}`,
        };
      } catch {
        setNotice({
          kind: "error",
          text: "The skip could not start. Your answers remain on this page.",
        });
        return;
      }
      skipAttemptRef.current = attempt;
    }
    const frozen = attempt;
    commandInFlight.current = true;
    setBusyAction("skip");
    setNotice(null);
    let recorded = false;
    async function bounded<T>(exchange: Promise<T>): Promise<T> {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          exchange,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("deadline")), 10_000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    }
    try {
      const { response, payload } = await bounded(
        (async () => {
          const response = await outcomeRequest(
            frozen.actor,
            frozen.path,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "Idempotency-Key": frozen.key,
              },
              body: frozen.body,
            },
            isCurrent,
          );
          const payload: unknown = await response.json().catch(() => null);
          assertOutcomeAccess(isCurrent);
          return { response, payload };
        })(),
      );
      const ack = outcomeAckSchema.safeParse(payload);
      if (
        response.status !== 200 ||
        !ack.success ||
        ack.data.data.caseId !== frozen.caseId ||
        ack.data.receipt.commandType !== "outcome.skip" ||
        ack.data.receipt.targetId !== frozen.outcomeId ||
        ack.data.receipt.resultingVersion !== frozen.expectedVersion + 1
      )
        throw new Error("unconfirmed");
      recorded = true;
      const current = await bounded(
        (async () => {
          const response = await outcomeRequest(
            frozen.actor,
            `/api/cases/${frozen.caseId}/outcome`,
            { cache: "no-store" },
            isCurrent,
          );
          const payload: unknown = await response.json().catch(() => null);
          assertOutcomeAccess(isCurrent);
          if (response.status !== 200) throw new Error("unverified");
          return z.object({ data: outcomeProjectionSchema }).parse(payload)
            .data;
        })(),
      );
      if (
        current.caseId !== frozen.caseId ||
        current.outcomeId !== frozen.outcomeId ||
        current.version !== frozen.expectedVersion + 1 ||
        current.status !== "skipped"
      )
        throw new Error("unverified");
      assertOutcomeAccess(isCurrent);
      setOutcome(current);
      setSkipDraftRetained(
        outcome.status === "available" || outcome.status === "draft",
      );
      skipAttemptRef.current = null;
      setSkipRecovery(null);
    } catch (error) {
      if (!isCurrent() || isOutcomeAccessInvalidated(error)) return;
      setSkipRecovery(recorded ? "recorded_unverified" : "unknown");
    } finally {
      commandInFlight.current = false;
      if (isCurrent()) setBusyAction(null);
    }
  }

  const canWrite =
    outcome.status === "available" ||
    outcome.status === "draft" ||
    outcome.status === "submitted";
  const canSkip = outcome.availableActions.includes("skip_outcome");
  const showCompletion =
    Boolean(outcome.source?.planId) &&
    outcome.status !== "submitted" &&
    outcome.status !== "skipped";
  const outcomeReviewNotice = outcomeReviewRequired ? (
    <div className={styles.notice} data-kind="warning">
      <p role="status">
        The private follow-up changed. Your visible edits may not be saved. Copy
        them before reloading to review the current version.
      </p>
      <a href={`/cases/${outcome.caseId}/outcome`}>Reload private follow-up</a>
    </div>
  ) : null;
  const outcomeUnknownNotice = outcomeUnknown ? (
    <div className={styles.notice} data-kind="warning">
      <p role="status">
        The private follow-up could not be confirmed. It may already have been
        saved or may still be processing.
      </p>
      <p>
        {`Retrying may ${outcomeUnknown} the earlier answers for the first time. Your later changes are not included.`}
      </p>
      <p>
        Reloading loses this retry and may lose unsaved edits
        {dependentSticky ? ", including tool drafts" : ""}. It does not cancel
        the earlier request.
      </p>
      {outcomeRetryAvailable ? (
        <button
          type="button"
          disabled={!interactive || busyAction !== null}
          onClick={() => void command(outcomeUnknown, "", {}, "", true)}
        >
          Retry same private request
        </button>
      ) : null}
      <a href={`/cases/${outcome.caseId}/outcome`}>Reload private follow-up</a>
    </div>
  ) : null;
  const skipRecoveryNotice = skipRecovery ? (
    <div className={styles.notice} data-kind="warning">
      <p role="status">
        {skipRecovery === "unknown"
          ? "The skip could not be confirmed. It may already have happened or may still finish."
          : "The skip was recorded, but the current follow-up could not be verified."}
      </p>
      {skipRecovery === "unknown" ? (
        <>
          <p>
            Retrying may skip this follow-up for the first time. Your answers
            will not be submitted.
          </p>
          <button
            type="button"
            disabled={
              !interactive || busyAction !== null || childCommandBlocked
            }
            onClick={() => void skip(true)}
          >
            Retry same skip
          </button>
        </>
      ) : null}
      <p>
        Reloading may lose unsaved edits and this retry. It does not cancel the
        earlier request.
      </p>
      <a href={`/cases/${outcome.caseId}/outcome`}>Reload private follow-up</a>
    </div>
  ) : null;

  return (
    <article className={styles.outcomeShell}>
      <header className={styles.hero}>
        <div>
          <p className={styles.eyebrow}>Private follow-up</p>
          <h1>Your experience does not have to match theirs.</h1>
        </div>
        <p className={styles.heroNote}>
          This is not a score, a reconciliation claim, or a shared progress
          report. It is one account, owned by you.
        </p>
      </header>

      <section className={styles.privacyBand} aria-label="Privacy boundary">
        <span>Only you</span>
        <p>{outcome.privacyBoundary}</p>
      </section>

      <div className={styles.caseLine}>
        <div>
          <span>Case</span>
          <strong>{outcome.neutralTopic}</strong>
        </div>
        <div>
          <span>Source</span>
          <strong>{outcome.source?.activityTitle ?? "No shared plan"}</strong>
        </div>
      </div>

      {outcome.status === "unavailable" ? (
        <section className={styles.gateCard}>
          <span>Follow-up not open</span>
          <h2>This follow-up isn&apos;t open yet.</h2>
          <p>
            It opens after you and your partner try a shared next step. Return
            to the Room. No outcome record, response timer, or partner progress
            is shown here.
          </p>
        </section>
      ) : null}

      {showCompletion ? (
        <section className={styles.completionCard}>
          <div className={styles.sectionHeading}>
            <span>Your check-in</span>
            <h2>What is accurate about the plan for you?</h2>
            <p>
              This opens your follow-up only. It never marks the shared plan as
              completed and never waits for the other person.
            </p>
          </div>
          <fieldset
            disabled={
              !interactive ||
              busyAction !== null ||
              childCommandBlocked ||
              memoryWithdrawalRecovery !== null ||
              outcomeReviewRequired ||
              !!outcomeUnknown ||
              !!skipRecovery
            }
          >
            <legend>Choose one private completion report</legend>
            <div className={styles.completionGrid}>
              {completionOptions.map((option) => (
                <label
                  key={option.value}
                  data-selected={completion === option.value || undefined}
                >
                  <input
                    type="radio"
                    name="completion"
                    value={option.value}
                    checked={completion === option.value}
                    onChange={() => setCompletion(option.value)}
                  />
                  <strong>{option.label}</strong>
                  <span>{option.detail}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <button
            className={styles.primaryButton}
            type="button"
            disabled={
              !interactive ||
              busyAction !== null ||
              childCommandBlocked ||
              memoryWithdrawalRecovery !== null ||
              outcomeReviewRequired ||
              !!outcomeUnknown ||
              !!skipRecovery
            }
            onClick={reportCompletion}
          >
            {busyAction === "completion"
              ? "Saving privately..."
              : outcome.completionReport
                ? "Update my private report"
                : "Save my private report"}
          </button>
        </section>
      ) : null}

      {canWrite || skipDraftRetained ? (
        <form
          className={styles.outcomeForm}
          onSubmit={(event) => {
            event.preventDefault();
            write("submit");
          }}
        >
          <div className={styles.sectionHeading}>
            <span>Five questions</span>
            <h2>Keep the parts separate.</h2>
            <p>
              Completion, feeling heard, feasibility, effect, and behavior can
              all differ. No positive answer is required.
            </p>
          </div>

          <PromptSelect
            disabled={!interactive || skipDraftRetained}
            label="Did you feel heard?"
            value={feltHeard}
            onChange={(value) => {
              noteOutcomeEdit();
              setFeltHeard(value);
            }}
          />
          <PromptSelect
            disabled={!interactive || skipDraftRetained}
            label="Was your experience represented accurately enough?"
            value={accurateRepresentation}
            onChange={(value) => {
              noteOutcomeEdit();
              setAccurateRepresentation(value);
            }}
          />
          <PromptSelect
            disabled={!interactive || skipDraftRetained}
            label="Did the agreement feel realistic?"
            value={agreementRealistic}
            onChange={(value) => {
              noteOutcomeEdit();
              setAgreementRealistic(value);
            }}
          />
          <label className={styles.promptRow}>
            <strong>What effect did the activity or no-plan path have?</strong>
            <select
              disabled={!interactive || skipDraftRetained}
              required
              value={activityEffect}
              onChange={(event) => {
                noteOutcomeEdit();
                setActivityEffect(event.target.value as OptionalEffect);
              }}
            >
              <option value="">Choose a private response</option>
              {effectOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <PromptSelect
            disabled={!interactive || skipDraftRetained}
            label="Did the agreed communication behavior occur?"
            value={communicationBehavior}
            onChange={(value) => {
              noteOutcomeEdit();
              setCommunicationBehavior(value);
            }}
          />

          <div className={styles.writingGrid}>
            <label>
              <span>Private reflection · optional</span>
              <textarea
                disabled={!interactive}
                readOnly={skipDraftRetained}
                rows={5}
                maxLength={2_000}
                value={privateReflection}
                onChange={(event) => {
                  noteOutcomeEdit();
                  setPrivateReflection(event.target.value);
                }}
                placeholder="What remains true for you?"
              />
              <small>Only you see this.</small>
            </label>
            <label>
              <span>Possible insight · still private</span>
              <textarea
                disabled={!interactive}
                readOnly={skipDraftRetained}
                rows={5}
                maxLength={1_000}
                value={shareableInsightDraft}
                onChange={(event) => {
                  noteOutcomeEdit();
                  setShareableInsightDraft(event.target.value);
                }}
                placeholder="A sentence you may review later"
              />
              <small>Writing this does not propose or share anything.</small>
            </label>
          </div>

          <label className={styles.supportChoice}>
            <input
              disabled={!interactive || skipDraftRetained}
              type="checkbox"
              checked={privateSupportRequested}
              onChange={(event) => {
                noteOutcomeEdit();
                setPrivateSupportRequested(event.target.checked);
              }}
            />
            <span>
              <strong>I want to continue with my companion.</strong>
              This records only your private preference; it makes no shared or
              safety finding.
            </span>
          </label>

          {outcomeReviewNotice}
          {outcomeUnknownNotice}
          {skipRecoveryNotice}
          {skipDraftRetained ? (
            <p>
              Your visible private answers remain on this page for you to copy.
              They were not submitted by this skip.
            </p>
          ) : null}
          {outcome.status === "submitted" ? (
            <p id={dependentDraftWarningId} className={styles.notice}>
              Copy any unsaved tool wording before continuing. Updating this
              follow-up may invalidate Learning and Shared Memory, and their
              unsaved wording may be lost.
            </p>
          ) : null}
          <div className={styles.formActions}>
            <button
              className={styles.secondaryButton}
              type="button"
              aria-describedby={
                outcome.status === "submitted"
                  ? dependentDraftWarningId
                  : undefined
              }
              disabled={
                !interactive ||
                !canWrite ||
                !!skipRecovery ||
                busyAction !== null ||
                childCommandBlocked ||
                memoryWithdrawalRecovery !== null ||
                learningGenerationHold !== null ||
                learningDecisionHold !== null ||
                learningEditUnknown ||
                !!learningEditReview ||
                outcomeReviewRequired ||
                !!outcomeUnknown
              }
              onClick={() => write("save")}
            >
              {busyAction === "save" ? "Saving..." : "Save private draft"}
            </button>
            <button
              className={styles.primaryButton}
              type="submit"
              aria-describedby={
                outcome.status === "submitted"
                  ? dependentDraftWarningId
                  : undefined
              }
              disabled={
                !interactive ||
                !canWrite ||
                !!skipRecovery ||
                busyAction !== null ||
                childCommandBlocked ||
                memoryWithdrawalRecovery !== null ||
                learningGenerationHold !== null ||
                learningDecisionHold !== null ||
                learningEditUnknown ||
                !!learningEditReview ||
                outcomeReviewRequired ||
                !!outcomeUnknown
              }
            >
              {busyAction === "submit"
                ? "Submitting privately..."
                : outcome.status === "submitted"
                  ? "Submit corrected private version"
                  : "Submit privately"}
            </button>
          </div>
        </form>
      ) : null}

      {outcome.status === "submitted" ? (
        <p className={styles.terminalNote}>
          Submitted privately. You can still submit a corrected version. This
          has no effect on the shared Room or its closure, and your companion
          uses nothing from it unless you review and approve a learning note.
        </p>
      ) : null}
      {outcome.status === "skipped" ? (
        <p className={styles.terminalNote}>
          Skipped privately. No reason, timing, or partner progress was shared.
        </p>
      ) : null}

      {canSkip ? (
        <section className={styles.skipBand}>
          <div>
            <strong>No report is required.</strong>
            <p>
              Skipping records no reason and does not block private support.
            </p>
          </div>
          <button
            type="button"
            disabled={
              !interactive ||
              busyAction !== null ||
              childCommandBlocked ||
              memoryWithdrawalRecovery !== null ||
              learningGenerationHold !== null ||
              learningDecisionHold !== null ||
              learningEditUnknown ||
              !!learningEditReview ||
              outcomeReviewRequired ||
              !!outcomeUnknown ||
              !!skipRecovery
            }
            onClick={() => void skip()}
          >
            {busyAction === "skip" ? "Skipping..." : "Skip this follow-up"}
          </button>
        </section>
      ) : null}

      {dependentSticky && !outcomeUnknown && !outcomeReviewRequired ? (
        <div className={styles.notice} data-kind="warning">
          <p role="status">
            Private memory and shared-memory tools remain on hold. Reloading may
            lose unsaved tool drafts and does not cancel earlier requests.
          </p>
          <a href={`/cases/${outcome.caseId}/outcome`}>
            Reload private follow-up
          </a>
        </div>
      ) : null}

      {childCommandBlocked ? (
        <p className={styles.notice} role="status">
          Finish or review the shared-memory request before changing this
          private follow-up.
        </p>
      ) : null}

      {memoryWithdrawalRecovery ? (
        <div className={styles.notice} data-kind="warning">
          {memoryWithdrawalRecovery === "unknown" ? (
            <>
              <p role="status">
                The withdrawal could not be confirmed. The earlier request may
                still finish, or may not have been saved.
              </p>
              <p>Retrying may be the first effective withdrawal.</p>
              <button
                type="button"
                disabled={
                  !interactive || busyAction !== null || childCommandBlocked
                }
                onClick={() => void withdrawPrivateMemory(true)}
              >
                Retry withdrawal
              </button>
            </>
          ) : (
            <>
              <p role="status">The withdrawal was recorded.</p>
              <p>The current memory status could not be verified.</p>
            </>
          )}
          <p>
            Reloading may lose unsaved tool drafts and does not cancel an
            earlier request.
          </p>
          <a href={`/cases/${outcome.caseId}/outcome`}>
            Reload private follow-up
          </a>
        </div>
      ) : null}

      {learningEditUnknown ? (
        <div className={styles.notice} data-kind="warning">
          <p role="status">
            The earlier private wording change may already have been saved or
            may still be processing.
          </p>
          <p>
            Reloading may lose unsaved tool drafts and does not cancel the
            earlier request.
          </p>
          <a href={`/cases/${outcome.caseId}/outcome`}>
            Reload private follow-up
          </a>
        </div>
      ) : null}

      {learningDecisionHold ? (
        <div className={styles.notice} data-kind="warning">
          <p role="status">
            {learningDecisionHold === "unknown"
              ? `The ${learningDecisionKind === "reject" ? "rejection" : "approval"} could not be confirmed. It may already have been recorded or may still finish.`
              : `The ${learningDecisionKind === "reject" ? "rejection" : "approval"} was recorded, but the current private memory status could not be verified.`}
          </p>
          <p>
            Reloading may lose unsaved tool drafts and does not cancel an
            earlier request.
          </p>
          <a href={`/cases/${outcome.caseId}/outcome`}>
            Reload private follow-up
          </a>
        </div>
      ) : null}

      {learningGenerationHold ? (
        <div className={styles.notice} data-kind="warning">
          <p role="status">
            {learningGenerationHold === "unknown"
              ? "The private drafting request could not be confirmed. It may already have run or may still finish."
              : learningGenerationHold === "recorded_unverified"
                ? "The earlier request was recorded, but its current result could not be verified."
                : "The private drafting result needs review before another request."}
          </p>
          <p>
            Reloading may lose unsaved tool drafts and does not cancel an
            earlier request.
          </p>
          {learningGenerationSafetyAvailable ? (
            <a href={`/cases/${outcome.caseId}/safety`}>
              Review private safety
            </a>
          ) : null}
          <a href={`/cases/${outcome.caseId}/outcome`}>
            Reload private follow-up
          </a>
        </div>
      ) : null}

      {learningEditReview ? (
        <div className={styles.notice} data-kind="warning">
          <p role="status">
            {learningEditReview === "readback"
              ? "The earlier private wording was saved, but the current memory could not be verified. Copy unsaved wording before reloading."
              : "Your private wording may not be saved. Copy it before reloading to review the current version."}
          </p>
          <a href={`/cases/${outcome.caseId}/outcome`}>
            Reload private follow-up
          </a>
        </div>
      ) : null}

      <div hidden={dependentHeld} inert={dependentHeld}>
        {outcome.status === "submitted" || dependentHeld ? (
          <section
            className={styles.learningCard}
            aria-labelledby="learning-title"
          >
            <div className={styles.sectionHeading}>
              <span>Private memory review</span>
              <h2 id="learning-title">Nothing is remembered by default.</h2>
              <p>{learning.privacyBoundary}</p>
            </div>

            <AiProcessingNotice
              activation="explicit_action"
              provider={modelProvider}
              surface="Private Learning"
            />

            {learning.eligibility === "learning_route_unavailable" ? (
              <p className={styles.memoryState}>
                A learning note is not available from this outcome. Your outcome
                remains saved privately, and no reason or classification is
                shared.
              </p>
            ) : null}

            {learning.eligibility === "unavailable" ? (
              <p className={styles.memoryState}>
                No owner-selected insight is available for a memory proposal.
                Nothing was inferred or promoted.
              </p>
            ) : null}

            {learning.availableActions.includes("generate_proposal") ? (
              <>
                {!learningSourceMatchesOutcome ? (
                  <p className={styles.memoryState}>
                    The outcome and private learning view no longer match.
                    Reload to review the current outcome before drafting a note.
                    Unsaved tool drafts may be lost.
                  </p>
                ) : null}
                <button
                  className={styles.primaryButton}
                  type="button"
                  disabled={
                    !interactive ||
                    busyAction !== null ||
                    !!skipRecovery ||
                    childCommandBlocked ||
                    memoryWithdrawalRecovery !== null ||
                    learningGenerationHold !== null ||
                    learningDecisionHold !== null ||
                    !learningSourceMatchesOutcome
                  }
                  onClick={generateLearningProposal}
                >
                  {busyAction === "learning-generate"
                    ? "Drafting privately..."
                    : "Draft a private memory note"}
                </button>
              </>
            ) : null}

            {learning.proposal?.status === "draft" ? (
              <div className={styles.proposalReview}>
                <div className={styles.memoryMeta}>
                  <span>Proposal v{learning.proposal.version}</span>
                  <span>Private profile</span>
                  <span>Until you withdraw</span>
                </div>
                <label>
                  <span>Wording to review</span>
                  <textarea
                    disabled={!interactive}
                    rows={4}
                    maxLength={1_500}
                    value={proposalText}
                    onChange={(event) => {
                      learningTextRevision.current += 1;
                      updateProposalText(event.target.value);
                    }}
                  />
                </label>
                <p>
                  If you approve this wording as written, only your companion
                  may use it, in your future private conversations. It never
                  goes into the shared Room or becomes a fact about your
                  partner.
                </p>
                <div className={styles.memoryActions}>
                  <button
                    className={styles.secondaryButton}
                    type="button"
                    disabled={
                      !interactive ||
                      busyAction !== null ||
                      !!skipRecovery ||
                      childCommandBlocked ||
                      memoryWithdrawalRecovery !== null ||
                      learningGenerationHold !== null ||
                      learningDecisionHold !== null ||
                      learningEditUnknown ||
                      !!learningEditReview
                    }
                    onClick={editLearningProposal}
                  >
                    {busyAction === "learning-edit"
                      ? "Saving..."
                      : "Save wording"}
                  </button>
                  <button
                    className={styles.secondaryButton}
                    type="button"
                    disabled={
                      !interactive ||
                      busyAction !== null ||
                      childCommandBlocked ||
                      memoryWithdrawalRecovery !== null ||
                      learningGenerationHold !== null ||
                      learningDecisionHold !== null ||
                      learningEditUnknown ||
                      !!learningEditReview
                    }
                    onClick={() => decideLearningProposal("reject")}
                  >
                    {busyAction === "learning-reject"
                      ? "Rejecting..."
                      : "Reject"}
                  </button>
                  <button
                    className={styles.primaryButton}
                    type="button"
                    disabled={
                      !interactive ||
                      busyAction !== null ||
                      !!skipRecovery ||
                      childCommandBlocked ||
                      memoryWithdrawalRecovery !== null ||
                      learningGenerationHold !== null ||
                      learningDecisionHold !== null ||
                      learningEditUnknown ||
                      !!learningEditReview ||
                      proposalText !== learning.proposal.exactText
                    }
                    onClick={() => decideLearningProposal("approve")}
                  >
                    {busyAction === "learning-approve"
                      ? "Approving..."
                      : "Approve for private use"}
                  </button>
                </div>
              </div>
            ) : null}

            {(learningEditUnknown ||
              learningEditReview ||
              learningDecisionHold ||
              learningDecisionLaterDraft) &&
            learning.proposal?.status !== "draft" ? (
              <label>
                <span>Unsaved private wording</span>
                <textarea readOnly rows={4} value={proposalText} />
                <small>
                  Copy this unsaved wording before reloading. It was not
                  approved.
                </small>
              </label>
            ) : null}

            {learning.proposal?.status === "rejected" ? (
              <p className={styles.memoryState}>
                Rejected privately. This proposal has no future-use effect.
              </p>
            ) : null}

            {learning.memory?.status === "active" ? (
              <div className={styles.confirmedMemory}>
                <div className={styles.memoryMeta}>
                  <span>
                    {memoryWithdrawalRecovery
                      ? "Private memory · status unconfirmed"
                      : "Confirmed private memory"}
                  </span>
                  <span>Future private support only</span>
                </div>
                <blockquote>{learning.memory.exactText}</blockquote>
                {memoryWithdrawalRecovery ? (
                  <p>
                    This wording remains visible while its status is
                    unconfirmed.
                  </p>
                ) : (
                  <p>
                    From your submitted private follow-up. Only your companion
                    may use this wording, in your future private conversations.
                    It is checked again each time before it is used.
                  </p>
                )}
                <button
                  className={styles.secondaryButton}
                  type="button"
                  disabled={
                    !interactive ||
                    busyAction !== null ||
                    childCommandBlocked ||
                    memoryWithdrawalRecovery !== null
                  }
                  onClick={() => void withdrawPrivateMemory()}
                >
                  {busyAction === "memory-withdraw"
                    ? "Stopping future use..."
                    : "Withdraw future use"}
                </button>
              </div>
            ) : null}

            {learning.memory?.status === "withdrawn" ||
            learning.memory?.status === "invalidated" ? (
              <p className={styles.memoryState}>
                Your companion no longer uses this. Replies you already saw are
                not erased.
              </p>
            ) : null}

            {!learningGenerationHold &&
            learning.latestRun?.status === "withheld" &&
            !learning.proposal ? (
              learning.latestRun.failureKind ===
              "private_safety_check_requested" ? (
                <div className={styles.memoryState} role="status">
                  <p>
                    A recent private drafting result may have offered a
                    content-free check. Review its current status privately.
                  </p>
                  <a href={`/cases/${outcome.caseId}/safety`}>
                    Review private check
                  </a>
                </div>
              ) : (
                <p className={styles.memoryState} role="status">
                  A recent private drafting result could not be validated.
                  Review the current private memory state before continuing.
                </p>
              )
            ) : null}
          </section>
        ) : null}

        {outcome.status === "submitted" || dependentHeld ? (
          <SharedMemoryPrivatePanel
            actorUserId={actorUserId}
            caseId={outcome.caseId}
            initialState={initialSharedMemoryState}
            refreshKey={`${outcome.version}:${learning.proposal?.id ?? "none"}:${learning.proposal?.version ?? 0}:${learning.memory?.version ?? 0}`}
            coordination={{
              held: dependentHeld,
              heldRef: dependentHoldRef,
              generationRef: dependentGenerationRef,
              withdrawalHeld:
                busyAction === "memory-withdraw" ||
                memoryWithdrawalRecovery !== null,
              learningRequestHeld:
                busyAction === "learning-approve" ||
                busyAction === "learning-reject" ||
                busyAction === "learning-generate" ||
                learningDecisionHold !== null ||
                learningGenerationHold !== null,
              learningRequestPending:
                busyAction === "learning-approve" ||
                busyAction === "learning-reject" ||
                busyAction === "learning-generate",
              learningRequestHeldRef: learningRequestReadHeldRef,
              learningRequestGenerationRef: learningRequestGenerationRef,
              withdrawalHeldRef: memoryWithdrawalReadHeldRef,
              withdrawalGenerationRef: memoryWithdrawalGenerationRef,
              acquire: (action) => {
                if (
                  dependentHoldRef.current ||
                  commandInFlight.current ||
                  (skipAttemptRef.current && action !== "reject") ||
                  outcomeAttemptRef.current ||
                  childCommandActiveRef.current ||
                  (learningGenerationAttemptRef.current &&
                    action !== "reject") ||
                  (learningDecisionAttemptRef.current && action !== "reject") ||
                  (memoryWithdrawalAttemptRef.current && action !== "reject")
                )
                  return false;
                childCommandActiveRef.current = true;
                setChildCommandBlocked(true);
                return true;
              },
              release: (unresolved) => {
                childCommandActiveRef.current = false;
                childCommandUnresolvedRef.current = unresolved;
                setChildCommandBlocked(unresolved);
              },
            }}
          />
        ) : null}
      </div>

      {!canWrite && !skipDraftRetained ? outcomeReviewNotice : null}
      {!canWrite && !skipDraftRetained ? outcomeUnknownNotice : null}
      {!canWrite && !skipDraftRetained ? skipRecoveryNotice : null}
      {!outcomeReviewRequired && notice ? (
        <p className={styles.notice} data-kind={notice.kind} role="status">
          {notice.text}
        </p>
      ) : null}

      <footer className={styles.footerActions}>
        <a href={`/cases/${outcome.caseId}/room`}>Return to shared room</a>
        <a href="/private">Open your companion</a>
      </footer>
    </article>
  );
}

function PromptSelect({
  disabled,
  label,
  value,
  onChange,
}: Readonly<{
  disabled: boolean;
  label: string;
  value: OptionalAnswer;
  onChange: (value: OptionalAnswer) => void;
}>) {
  return (
    <label className={styles.promptRow}>
      <strong>{label}</strong>
      <select
        disabled={disabled}
        required
        value={value}
        onChange={(event) => onChange(event.target.value as OptionalAnswer)}
      >
        <option value="">Choose a private response</option>
        {answerOptions.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}
