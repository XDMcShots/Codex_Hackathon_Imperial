import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import { sharedCaseBriefMaintenanceResponseFormatName } from "@/server/ai/conversation-runtime/contracts/context";
import {
  conversationRuntimeAttemptFinishResultSchema,
  type ConversationRuntimeAttemptFinishResult,
  type ConversationRuntimeAttemptServiceResult,
} from "@/server/ai/conversation-runtime/contracts/attempt-admission";
import {
  buildCaseBriefMaintenanceInputCountProjection,
  type ConversationInputCountProjection,
  type ProviderRequestPreview,
} from "@/server/ai/conversation-runtime/conversation-request-preflight";
import {
  caseIssueGroupItemsSchema,
  type CaseBrief,
  type CaseDelta,
  type CaseIssueGroupItem,
} from "@/server/ai/conversation-runtime/contracts/case";
import {
  executeOpenAICaseBriefMaintenance,
  type OpenAICaseBriefMaintenanceProviderOutcome,
} from "@/server/ai/conversation-runtime/openai-provider";
import { buildSharedCaseBriefMaintenanceResponseRequest } from "@/server/ai/conversation-runtime/shared-case-brief-maintenance-wire";
import {
  createSharedCaseBriefMaintenanceProposal,
  type SharedCaseBriefMaintenanceIndexFocus,
  type SharedCaseBriefMaintenanceReadyPlan,
} from "@/server/ai/conversation-runtime/shared-case-brief-maintenance-proposal";
import {
  freezeConversationRuntimeProviderProfile,
  frozenConversationRuntimeProviderProfileSchema,
  type FrozenConversationRuntimeProviderProfile,
} from "@/server/ai/conversation-runtime/provider-request-binding";
import {
  readPublishedSharedCaseBriefAuthorityUsing,
  readPublishedSharedCaseBriefRebuildAuthorityUsing,
} from "@/server/domain/room/shared-runtime-case-brief-maintenance-authority";
import type { createSharedRuntimeCaseBriefStore } from "@/server/domain/room/shared-runtime-case-brief-store";
import type {
  ConversationRuntimeBeginDispatchInput,
  ConversationRuntimeTransaction,
} from "@/server/runtime/conversation-runtime-authority-port";

type MaintenanceMode = "ordinary" | "rebuild";
type MaintenanceProjection = "full" | "issue_index";
type MaintenanceStore = Pick<
  ReturnType<typeof createSharedRuntimeCaseBriefStore>,
  | "readPublishedMaintenanceInputs"
  | "readPublishedMaintenanceInputsWithin"
  | "applyPublishedDeltaWithin"
  | "applyPublishedIntakeDeltaWithin"
  | "rebuildPublishedBriefWithin"
>;
type MaintenanceInputs = Awaited<
  ReturnType<MaintenanceStore["readPublishedMaintenanceInputs"]>
>;
type AvailableMaintenanceInputs = Extract<
  MaintenanceInputs,
  { status: "available" }
>;
type MaintenanceInputFailure = Exclude<
  MaintenanceInputs,
  { status: "available" }
>;
type MaintenanceOrigin = Readonly<{
  principalId: string;
  threadId: string;
  operationId: string;
  publicationReceiptId: string;
  attemptId: string;
  runtimeRevision: string;
  policyRevision: string;
  expectedBriefRevision: string;
}>;
const uuidSchema = z.uuid();
const revisionSchema = z.string().regex(/^(0|[1-9][0-9]*)$/);
const originSchema = z
  .object({
    principalId: uuidSchema,
    threadId: uuidSchema,
    operationId: uuidSchema,
    publicationReceiptId: uuidSchema,
    attemptId: uuidSchema,
    runtimeRevision: z.string().min(1),
    policyRevision: z.string().min(1),
    expectedBriefRevision: revisionSchema,
  })
  .strict();
const waterlineContinuationSchema = z
  .object({
    sourceIds: z.array(uuidSchema).min(1),
    proofDigest: z.string().regex(/^[a-f0-9]{64}$/u),
  })
  .strict();
const prepareInputSchema = z
  .object({
    fixtureNamespace: z.string().min(1).max(128),
    mode: z.enum(["ordinary", "rebuild"]),
    origin: originSchema,
    sourceIds: z.array(uuidSchema).min(1),
    profile: frozenConversationRuntimeProviderProfileSchema,
    issueId: uuidSchema,
    safetyIdentifier: z.string().min(1),
    projection: z.enum(["full", "issue_index"]).optional(),
    prepareMode: z.literal("reply_issue").optional(),
    issueItems: caseIssueGroupItemsSchema.optional(),
    waterlineContinuation: waterlineContinuationSchema.optional(),
  })
  .strict()
  .superRefine((input, context) => {
    if (input.projection === "issue_index" && input.mode !== "ordinary") {
      context.addIssue({
        code: "custom",
        path: ["projection"],
        message:
          "The issue-index projection is only available for ordinary maintenance.",
      });
    }
    if (
      input.prepareMode === "reply_issue" &&
      (input.mode !== "ordinary" || input.projection === "full")
    ) {
      context.addIssue({
        code: "custom",
        path: ["prepareMode"],
        message:
          "Reply-issue preparation requires ordinary maintenance and cannot use the full projection.",
      });
    }
    if (
      input.issueItems !== undefined &&
      (input.mode !== "ordinary" ||
        input.sourceIds.length !== 1 ||
        input.prepareMode !== undefined ||
        input.projection === "full")
    ) {
      context.addIssue({
        code: "custom",
        path: ["issueItems"],
        message:
          "Issue grouping requires one ordinary source and cannot use Reply preparation or the full projection.",
      });
    }
  })
  .superRefine((input, context) => {
    if (new Set(input.sourceIds).size !== input.sourceIds.length) {
      context.addIssue({
        code: "custom",
        path: ["sourceIds"],
        message: "Maintenance sources must be unique.",
      });
    }
  });
export type SharedCaseBriefMaintenancePreparedHandle = Readonly<{
  schemaVersion: "shared_case_brief_maintenance_handle/1";
  mode: MaintenanceMode;
  scopeDigest: string;
  indexFocus?: SharedCaseBriefMaintenanceIndexFocus;
  issueItems?: readonly CaseIssueGroupItem[];
  requestKind: "case_maintenance";
  issueIndexAvailable: boolean;
  profile: FrozenConversationRuntimeProviderProfile;
  preview: ProviderRequestPreview;
  countProjection: ConversationInputCountProjection;
}>;

export type SharedCaseBriefMaintenancePrepareResult =
  | Readonly<{
      status: "prepared";
      handle: SharedCaseBriefMaintenancePreparedHandle;
    }>
  | MaintenanceInputFailure
  | Readonly<{ status: "invalid_input" }>;

export type SharedCaseBriefMaintenanceWaterlineContinuation = z.infer<
  typeof waterlineContinuationSchema
>;
type WaterlineContinuationVerificationResult =
  | Readonly<{
      status: "authorized";
      sourceIds: readonly string[];
      proofDigest: string;
    }>
  | Readonly<{
      status:
        | "not_applicable"
        | "stale"
        | "authority_changed"
        | "invalid_input"
        | "unavailable";
    }>;

type StoreEffectResult =
  | Awaited<ReturnType<MaintenanceStore["applyPublishedDeltaWithin"]>>
  | Awaited<ReturnType<MaintenanceStore["rebuildPublishedBriefWithin"]>>;

type PreparedState = Readonly<{
  fixtureNamespace: string;
  mode: MaintenanceMode;
  origin: MaintenanceOrigin;
  sourceIds: readonly string[];
  sourceRefs?: readonly AvailableMaintenanceInputs["sources"][number]["ref"][];
  issueId: string;
  prepareMode?: "reply_issue";
  waterlineContinuation?: SharedCaseBriefMaintenanceWaterlineContinuation;
  verifyWaterlineContinuationUsing?: (
    transaction: ConversationRuntimeTransaction,
    expected: SharedCaseBriefMaintenanceWaterlineContinuation,
  ) => Promise<WaterlineContinuationVerificationResult>;
  plan: SharedCaseBriefMaintenanceReadyPlan;
  minimumThroughSeq: string;
  caseBrief: AvailableMaintenanceInputs["caseBrief"];
  safetyIdentifier: string;
  store: MaintenanceStore;
}>;

const preparedStates = new WeakMap<
  SharedCaseBriefMaintenancePreparedHandle,
  PreparedState
>();

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) {
    return value;
  }
  for (const child of Object.values(value as Record<string, unknown>)) {
    deepFreeze(child);
  }
  return Object.freeze(value);
}

function capture<T>(value: T): T | null {
  try {
    return structuredClone(value);
  } catch {
    return null;
  }
}

function createCountArtifacts(
  proposal: SharedCaseBriefMaintenanceReadyPlan,
  profile: FrozenConversationRuntimeProviderProfile,
  safetyIdentifier: string,
): Readonly<{
  preview: ProviderRequestPreview;
  countProjection: ConversationInputCountProjection;
}> | null {
  try {
    const request = buildSharedCaseBriefMaintenanceResponseRequest(
      proposal,
      profile.profile.modelProfile,
      safetyIdentifier,
    );
    const preview = deepFreeze({
      schemaVersion: "provider_request_preview/1" as const,
      serializedRequest: JSON.stringify(request),
      priorObservations: [],
    });
    const countProjection = deepFreeze(
      buildCaseBriefMaintenanceInputCountProjection(preview),
    );
    return { preview, countProjection };
  } catch {
    return null;
  }
}

export async function prepareSharedCaseBriefMaintenance(
  input: Readonly<{
    fixtureNamespace: string;
    store: MaintenanceStore;
    mode: MaintenanceMode;
    origin: MaintenanceOrigin;
    sourceIds: readonly string[];
    profile: FrozenConversationRuntimeProviderProfile;
    issueId: string;
    safetyIdentifier: string;
    projection?: MaintenanceProjection;
    prepareMode?: "reply_issue";
    issueItems?: readonly CaseIssueGroupItem[];
    waterlineContinuation?: SharedCaseBriefMaintenanceWaterlineContinuation;
    verifyWaterlineContinuationUsing?: (
      transaction: ConversationRuntimeTransaction,
      expected: SharedCaseBriefMaintenanceWaterlineContinuation,
    ) => Promise<WaterlineContinuationVerificationResult>;
  }>,
): Promise<SharedCaseBriefMaintenancePrepareResult> {
  const store = input.store;
  const verifyWaterlineContinuationUsing =
    input.verifyWaterlineContinuationUsing;
  const capturedInput = capture({
    fixtureNamespace: input.fixtureNamespace,
    mode: input.mode,
    origin: input.origin,
    sourceIds: input.sourceIds,
    profile: input.profile,
    issueId: input.issueId,
    safetyIdentifier: input.safetyIdentifier,
    ...(input.projection === undefined ? {} : { projection: input.projection }),
    ...(input.prepareMode === undefined
      ? {}
      : { prepareMode: input.prepareMode }),
    ...(input.issueItems === undefined ? {} : { issueItems: input.issueItems }),
    ...(input.waterlineContinuation === undefined
      ? {}
      : { waterlineContinuation: input.waterlineContinuation }),
  });
  if (capturedInput === null) return { status: "invalid_input" };
  const parsed = prepareInputSchema.safeParse(capturedInput);
  if (!parsed.success) return { status: "invalid_input" };
  if (
    (parsed.data.waterlineContinuation === undefined) !==
      (verifyWaterlineContinuationUsing === undefined) ||
    (parsed.data.waterlineContinuation !== undefined &&
      (new Set(parsed.data.waterlineContinuation.sourceIds).size !==
        parsed.data.waterlineContinuation.sourceIds.length ||
        parsed.data.waterlineContinuation.sourceIds.some(
          (sourceId) => !parsed.data.sourceIds.includes(sourceId),
        )))
  ) {
    return { status: "invalid_input" };
  }

  let profile: FrozenConversationRuntimeProviderProfile;
  try {
    profile = freezeConversationRuntimeProviderProfile(
      parsed.data.profile.profile,
    );
  } catch {
    return { status: "invalid_input" };
  }
  if (
    profile.digest !== parsed.data.profile.digest ||
    profile.profile.modelProfile.responseFormat !==
      sharedCaseBriefMaintenanceResponseFormatName
  ) {
    return { status: "invalid_input" };
  }

  let maintenanceInputs: MaintenanceInputs;
  try {
    maintenanceInputs = await store.readPublishedMaintenanceInputs({
      ...parsed.data.origin,
      mode: parsed.data.mode,
      sourceIds: parsed.data.sourceIds,
      ...(parsed.data.prepareMode === "reply_issue"
        ? { replyFocus: true }
        : {}),
    });
  } catch {
    return { status: "unavailable" };
  }
  if (maintenanceInputs.status !== "available") return maintenanceInputs;
  const proposal = createSharedCaseBriefMaintenanceProposal({
    mode: parsed.data.mode,
    maintenanceInputs,
    newIssueId: parsed.data.issueId,
    ...(parsed.data.prepareMode === "reply_issue" &&
    parsed.data.projection === undefined
      ? { projection: "issue_index" as const }
      : {}),
    ...(parsed.data.prepareMode === undefined
      ? {}
      : { prepareMode: parsed.data.prepareMode }),
    ...(parsed.data.issueItems === undefined
      ? {}
      : { issueItems: parsed.data.issueItems }),
    ...(parsed.data.waterlineContinuation === undefined
      ? {}
      : {
          continuationSourceIds: parsed.data.waterlineContinuation.sourceIds,
        }),
    ...(parsed.data.projection === undefined
      ? {}
      : { projection: parsed.data.projection }),
  });
  if (proposal.status !== "ready") return { status: "invalid_input" };
  const selectedSourceRefs =
    proposal.issueItems === undefined
      ? null
      : capture(maintenanceInputs.sources.map(({ ref }) => ref));
  if (proposal.issueItems !== undefined && selectedSourceRefs === null) {
    return { status: "invalid_input" };
  }

  const countArtifacts = createCountArtifacts(
    proposal,
    profile,
    parsed.data.safetyIdentifier,
  );
  if (!countArtifacts) return { status: "invalid_input" };
  const { preview, countProjection } = countArtifacts;

  const earliestSourceAuthorId =
    maintenanceInputs.sources[0]?.ref.author.kind === "human"
      ? maintenanceInputs.sources[0].ref.author.actorId
      : null;
  const handle = deepFreeze({
    schemaVersion: "shared_case_brief_maintenance_handle/1" as const,
    mode: parsed.data.mode,
    scopeDigest: maintenanceInputs.scopeDigest,
    ...(proposal.indexFocus === undefined
      ? {}
      : { indexFocus: proposal.indexFocus }),
    ...(proposal.issueItems === undefined
      ? {}
      : { issueItems: proposal.issueItems }),
    requestKind: "case_maintenance" as const,
    issueIndexAvailable:
      parsed.data.mode === "ordinary" &&
      earliestSourceAuthorId !== null &&
      maintenanceInputs.caseBrief?.issues.some(
        (issue) =>
          issue.status !== "resolved" &&
          issue.perspectives.some(
            (perspective) => perspective.actorId === earliestSourceAuthorId,
          ),
      ) === true,
    profile,
    preview,
    countProjection,
  });
  preparedStates.set(handle, {
    fixtureNamespace: parsed.data.fixtureNamespace,
    mode: parsed.data.mode,
    origin: parsed.data.origin,
    sourceIds: [...parsed.data.sourceIds],
    ...(selectedSourceRefs === null
      ? {}
      : { sourceRefs: deepFreeze(selectedSourceRefs) }),
    issueId: parsed.data.issueId,
    ...(parsed.data.prepareMode === undefined
      ? {}
      : { prepareMode: parsed.data.prepareMode }),
    ...(parsed.data.waterlineContinuation === undefined
      ? {}
      : { waterlineContinuation: parsed.data.waterlineContinuation }),
    ...(verifyWaterlineContinuationUsing === undefined
      ? {}
      : { verifyWaterlineContinuationUsing }),
    plan: proposal,
    minimumThroughSeq: maintenanceInputs.minimumThroughSeq,
    caseBrief: maintenanceInputs.caseBrief,
    safetyIdentifier: parsed.data.safetyIdentifier,
    store,
  });
  return { status: "prepared", handle };
}

function sourceRefKey(
  ref: Readonly<{
    threadId: string;
    sourceId: string;
    revision: string;
    seq: string;
    author: Readonly<{ kind: string; actorId: string | null }>;
    eligibilityRevision: string;
  }>,
): string {
  return JSON.stringify([
    ref.threadId,
    ref.sourceId,
    ref.revision,
    ref.seq,
    ref.author.kind,
    ref.author.actorId,
    ref.eligibilityRevision,
  ]);
}

function deltaUsesWaterlineContinuation(
  delta: CaseDelta,
  brief: CaseBrief | null,
  minimumThroughSeq: string,
): boolean {
  if (!brief) return false;
  const change = delta.changes[0];
  if (!change || change.op !== "upsert_issue") return false;
  const previousIssue = brief.issues.find(({ id }) => id === change.targetId);
  if (!previousIssue) return false;
  const previousByActor = new Map(
    previousIssue.perspectives.map((perspective) => [
      perspective.actorId,
      perspective,
    ]),
  );
  return change.value.perspectives.some((perspective) => {
    const previous = previousByActor.get(perspective.actorId);
    if (!previous || previous.statement === perspective.statement) return false;
    const previousRefKeys = new Set(previous.sourceRefs.map(sourceRefKey));
    return perspective.sourceRefs.some(
      (ref) =>
        !previousRefKeys.has(sourceRefKey(ref)) &&
        BigInt(ref.seq) <= BigInt(minimumThroughSeq),
    );
  });
}

export async function verifySharedCaseBriefMaintenanceWaterlineContinuationUsing(
  transaction: ConversationRuntimeTransaction,
  handle: SharedCaseBriefMaintenancePreparedHandle,
): Promise<
  | Readonly<{ status: "verified" | "not_applicable" }>
  | Readonly<{
      status: "authority_changed" | "unavailable" | "invalid_input";
    }>
> {
  const prepared = preparedStates.get(handle);
  if (!prepared) return { status: "invalid_input" };
  if (!prepared.waterlineContinuation) return { status: "not_applicable" };
  const verify = prepared.verifyWaterlineContinuationUsing;
  if (!verify) return { status: "authority_changed" };
  const result = await verify(transaction, prepared.waterlineContinuation);
  if (result.status === "unavailable") return { status: "unavailable" };
  if (
    result.status !== "authorized" ||
    result.proofDigest !== prepared.waterlineContinuation.proofDigest ||
    !isDeepStrictEqual(
      result.sourceIds,
      prepared.waterlineContinuation.sourceIds,
    )
  ) {
    return { status: "authority_changed" };
  }
  return { status: "verified" };
}

export async function verifySharedCaseBriefMaintenanceFocusUsing(
  transaction: ConversationRuntimeTransaction,
  handle: SharedCaseBriefMaintenancePreparedHandle,
): Promise<
  | Readonly<{ status: "verified" | "not_applicable" }>
  | Readonly<{ status: "authority_changed" | "unavailable" | "invalid_input" }>
> {
  const prepared = preparedStates.get(handle);
  if (!prepared) return { status: "invalid_input" };
  if (!handle.indexFocus) return { status: "not_applicable" };
  if (
    prepared.mode !== "ordinary" ||
    prepared.prepareMode !== "reply_issue" ||
    !prepared.sourceIds.length
  ) {
    return { status: "authority_changed" };
  }

  const maintenanceInputs =
    await prepared.store.readPublishedMaintenanceInputsWithin(
      transaction as Parameters<
        MaintenanceStore["readPublishedMaintenanceInputsWithin"]
      >[0],
      {
        ...prepared.origin,
        mode: prepared.mode,
        sourceIds: prepared.sourceIds,
        replyFocus: true,
      },
    );
  if (maintenanceInputs.status === "unavailable") {
    return { status: "unavailable" };
  }
  if (
    maintenanceInputs.status !== "available" ||
    maintenanceInputs.scopeDigest !== handle.scopeDigest
  ) {
    return { status: "authority_changed" };
  }
  const proposal = createSharedCaseBriefMaintenanceProposal({
    mode: prepared.mode,
    maintenanceInputs,
    newIssueId: prepared.issueId,
    projection: "issue_index",
    prepareMode: "reply_issue",
  });
  if (
    proposal.status !== "ready" ||
    !proposal.indexFocus ||
    !isDeepStrictEqual(proposal.indexFocus, handle.indexFocus)
  ) {
    return { status: "authority_changed" };
  }
  return { status: "verified" };
}

export async function verifySharedCaseBriefMaintenanceIssueGroupUsing(
  transaction: ConversationRuntimeTransaction,
  handle: SharedCaseBriefMaintenancePreparedHandle,
): Promise<
  | Readonly<{ status: "verified" | "not_applicable" }>
  | Readonly<{ status: "authority_changed" | "unavailable" | "invalid_input" }>
> {
  const prepared = preparedStates.get(handle);
  if (!prepared) return { status: "invalid_input" };
  const issueItems = prepared.plan.issueItems;
  if (!issueItems) return { status: "not_applicable" };
  if (
    prepared.mode !== "ordinary" ||
    prepared.prepareMode !== undefined ||
    prepared.sourceIds.length !== 1 ||
    !isDeepStrictEqual(issueItems, handle.issueItems)
  ) {
    return { status: "authority_changed" };
  }

  const maintenanceInputs =
    await prepared.store.readPublishedMaintenanceInputsWithin(
      transaction as Parameters<
        MaintenanceStore["readPublishedMaintenanceInputsWithin"]
      >[0],
      {
        ...prepared.origin,
        mode: "ordinary",
        sourceIds: prepared.sourceIds,
      },
    );
  if (maintenanceInputs.status === "unavailable") {
    return { status: "unavailable" };
  }
  if (
    maintenanceInputs.status !== "available" ||
    maintenanceInputs.scopeDigest !== handle.scopeDigest ||
    maintenanceInputs.minimumThroughSeq !== prepared.minimumThroughSeq ||
    !prepared.sourceRefs ||
    !isDeepStrictEqual(
      maintenanceInputs.sources.map(({ ref }) => ref),
      prepared.sourceRefs,
    )
  ) {
    return { status: "authority_changed" };
  }

  const proposal = createSharedCaseBriefMaintenanceProposal({
    mode: "ordinary",
    maintenanceInputs,
    newIssueId: prepared.issueId,
    projection: "issue_index",
    issueItems,
    ...(prepared.waterlineContinuation === undefined
      ? {}
      : {
          continuationSourceIds: prepared.waterlineContinuation.sourceIds,
        }),
  });
  if (
    proposal.status !== "ready" ||
    !proposal.issueItems ||
    !isDeepStrictEqual(proposal.issueItems, issueItems)
  ) {
    return { status: "authority_changed" };
  }

  const countArtifacts = createCountArtifacts(
    proposal,
    handle.profile,
    prepared.safetyIdentifier,
  );
  if (
    !countArtifacts ||
    !isDeepStrictEqual(countArtifacts.countProjection, handle.countProjection)
  ) {
    return { status: "authority_changed" };
  }
  return { status: "verified" };
}

type CallerBeginDispatchInput = Omit<
  ConversationRuntimeBeginDispatchInput,
  "profile" | "requestKind" | "preview" | "applyCaseMaintenanceProposalWithin"
>;

export type SharedCaseBriefMaintenanceExecuteResult =
  | Exclude<ConversationRuntimeAttemptServiceResult, { status: "issued" }>
  | Readonly<{
      status: "finished";
      providerOutcomeKind: OpenAICaseBriefMaintenanceProviderOutcome["kind"];
      finish: ConversationRuntimeAttemptFinishResult;
      effect:
        StoreEffectResult | Readonly<{ status: "not_run" | "unconfirmed" }>;
    }>;

export async function executeSharedCaseBriefMaintenance(
  input: Readonly<{
    handle: SharedCaseBriefMaintenancePreparedHandle;
    beginDispatch: (
      input: ConversationRuntimeBeginDispatchInput,
    ) => Promise<ConversationRuntimeAttemptServiceResult>;
    beginDispatchInput: CallerBeginDispatchInput;
    observedAt: () => string;
    abortSignal?: AbortSignal;
    recordProposalEffectWithin?: (
      transaction: ConversationRuntimeTransaction,
      effect: Readonly<{
        operationId: string;
        attemptId: string;
        resultDigest: string;
      }>,
      effectStatus: StoreEffectResult["status"],
    ) => Promise<void>;
  }>,
): Promise<SharedCaseBriefMaintenanceExecuteResult> {
  const handle = input.handle;
  const beginDispatch = input.beginDispatch;
  const beginDispatchInput = input.beginDispatchInput;
  const observedAt = input.observedAt;
  const abortSignal = input.abortSignal;
  const recordProposalEffectWithin = input.recordProposalEffectWithin;
  const prepared = preparedStates.get(handle);
  if (!prepared) return { status: "invalid_input" };
  const store = prepared.store;
  const operationId = beginDispatchInput.operationId;
  const originalAuthorizeWithin = beginDispatchInput.authorizeWithin;
  let effectResult: StoreEffectResult | null = null;
  let issuedAttemptId: string | null = null;

  const authorizeWithin: ConversationRuntimeBeginDispatchInput["authorizeWithin"] =
    async (transaction, identity) => {
      const capturedOrigin = {
        fixtureNamespace: prepared.fixtureNamespace,
        ...prepared.origin,
      };
      const authority =
        prepared.mode === "ordinary"
          ? await readPublishedSharedCaseBriefAuthorityUsing(
              transaction,
              capturedOrigin,
            )
          : await readPublishedSharedCaseBriefRebuildAuthorityUsing(
              transaction,
              capturedOrigin,
            );
      if (authority.status !== "available") {
        return authority.status === "unavailable"
          ? { status: "unavailable" as const }
          : { status: "denied" as const };
      }
      if (authority.scope.scopeDigest !== handle.scopeDigest) {
        return { status: "denied" as const };
      }

      const focusVerification =
        await verifySharedCaseBriefMaintenanceFocusUsing(transaction, handle);
      if (
        focusVerification.status !== "verified" &&
        focusVerification.status !== "not_applicable"
      ) {
        return focusVerification.status === "unavailable"
          ? { status: "unavailable" as const }
          : { status: "denied" as const };
      }
      const issueGroupVerification =
        await verifySharedCaseBriefMaintenanceIssueGroupUsing(
          transaction,
          handle,
        );
      if (
        issueGroupVerification.status !== "verified" &&
        issueGroupVerification.status !== "not_applicable"
      ) {
        return issueGroupVerification.status === "unavailable"
          ? { status: "unavailable" as const }
          : { status: "denied" as const };
      }
      const continuationVerification =
        await verifySharedCaseBriefMaintenanceWaterlineContinuationUsing(
          transaction,
          handle,
        );
      if (
        continuationVerification.status !== "verified" &&
        continuationVerification.status !== "not_applicable"
      ) {
        return continuationVerification.status === "unavailable"
          ? { status: "unavailable" as const }
          : { status: "denied" as const };
      }

      const callerAuthorization = await originalAuthorizeWithin(
        transaction,
        identity,
      );
      if (callerAuthorization.status !== "authorized") {
        return callerAuthorization;
      }
      return {
        ...callerAuthorization,
        proof: {
          ...callerAuthorization.proof,
          authorityDigest: handle.scopeDigest,
        },
      };
    };

  const applyCaseMaintenanceProposalWithin = async (
    transaction: ConversationRuntimeTransaction,
    effect: Readonly<{
      delta: CaseDelta;
      operationId: string;
      attemptId: string;
      resultDigest: string;
    }>,
  ) => {
    if (
      issuedAttemptId === null ||
      effect.operationId !== operationId ||
      effect.attemptId !== issuedAttemptId ||
      !z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .safeParse(effect.resultDigest).success
    ) {
      throw new Error("shared_case_brief_maintenance_effect_identity_mismatch");
    }
    const effectInput = {
      ...prepared.origin,
      delta: effect.delta,
    };
    const focusVerification = await verifySharedCaseBriefMaintenanceFocusUsing(
      transaction,
      handle,
    );
    if (focusVerification.status === "unavailable") {
      throw new Error("shared_case_brief_maintenance_focus_unavailable");
    }
    if (
      focusVerification.status !== "verified" &&
      focusVerification.status !== "not_applicable"
    ) {
      effectResult = { status: "authority_changed" };
      await recordProposalEffectWithin?.(
        transaction,
        {
          operationId: effect.operationId,
          attemptId: effect.attemptId,
          resultDigest: effect.resultDigest,
        },
        effectResult.status,
      );
      return;
    }
    const issueGroupVerification =
      await verifySharedCaseBriefMaintenanceIssueGroupUsing(
        transaction,
        handle,
      );
    if (issueGroupVerification.status === "unavailable") {
      throw new Error("shared_case_brief_maintenance_issue_group_unavailable");
    }
    if (
      issueGroupVerification.status !== "verified" &&
      issueGroupVerification.status !== "not_applicable"
    ) {
      effectResult = { status: "authority_changed" };
      await recordProposalEffectWithin?.(
        transaction,
        {
          operationId: effect.operationId,
          attemptId: effect.attemptId,
          resultDigest: effect.resultDigest,
        },
        effectResult.status,
      );
      return;
    }
    const usesWaterlineContinuation =
      prepared.mode === "ordinary" &&
      deltaUsesWaterlineContinuation(
        effect.delta,
        prepared.caseBrief,
        prepared.minimumThroughSeq,
      );
    if (usesWaterlineContinuation) {
      if (!prepared.waterlineContinuation) {
        effectResult = { status: "authority_changed" };
        await recordProposalEffectWithin?.(
          transaction,
          {
            operationId: effect.operationId,
            attemptId: effect.attemptId,
            resultDigest: effect.resultDigest,
          },
          effectResult.status,
        );
        return;
      }
      const continuationVerification =
        await verifySharedCaseBriefMaintenanceWaterlineContinuationUsing(
          transaction,
          handle,
        );
      if (continuationVerification.status === "unavailable") {
        throw new Error(
          "shared_case_brief_maintenance_continuation_unavailable",
        );
      }
      if (continuationVerification.status !== "verified") {
        effectResult = { status: "authority_changed" };
        await recordProposalEffectWithin?.(
          transaction,
          {
            operationId: effect.operationId,
            attemptId: effect.attemptId,
            resultDigest: effect.resultDigest,
          },
          effectResult.status,
        );
        return;
      }
      effectResult = await store.applyPublishedIntakeDeltaWithin(
        transaction as Parameters<
          MaintenanceStore["applyPublishedIntakeDeltaWithin"]
        >[0],
        effectInput,
        prepared.waterlineContinuation,
        handle.issueItems,
      );
    } else {
      effectResult =
        prepared.mode === "ordinary"
          ? await store.applyPublishedDeltaWithin(
              transaction as Parameters<
                MaintenanceStore["applyPublishedDeltaWithin"]
              >[0],
              effectInput,
              handle.issueItems,
            )
          : await store.rebuildPublishedBriefWithin(
              transaction as Parameters<
                MaintenanceStore["rebuildPublishedBriefWithin"]
              >[0],
              effectInput,
            );
    }
    if (effectResult.status === "unavailable") {
      throw new Error("shared_case_brief_maintenance_effect_unavailable");
    }
    await recordProposalEffectWithin?.(
      transaction,
      {
        operationId: effect.operationId,
        attemptId: effect.attemptId,
        resultDigest: effect.resultDigest,
      },
      effectResult.status,
    );
  };

  const beginResult = await beginDispatch({
    ...beginDispatchInput,
    profile: handle.profile,
    requestKind: "case_maintenance",
    preview: handle.preview,
    authorizeWithin,
    applyCaseMaintenanceProposalWithin,
  });
  if (beginResult.status !== "issued") return beginResult;
  if (!beginResult.sendAuthorized) return { status: "denied" };

  issuedAttemptId = beginResult.receipt.attemptId;
  const admission = beginResult.receipt.admission;
  if (
    admission.purpose !== "case_maintenance" ||
    admission.ordinal !== 1 ||
    admission.operationId !== beginResult.receipt.operationId ||
    beginResult.receipt.operationId !== operationId
  ) {
    return { status: "conflict" };
  }
  const providerOutcome: OpenAICaseBriefMaintenanceProviderOutcome =
    await executeOpenAICaseBriefMaintenance({
      plan: prepared.plan,
      operation: {
        operationId: beginResult.receipt.operationId,
        snapshotId: admission.snapshotId,
      },
      attempt: {
        attemptId: beginResult.receipt.attemptId,
        ordinal: admission.ordinal,
        purpose: admission.purpose,
        modelProfileRevision: handle.profile.profile.modelProfile.revision,
      },
      profile: handle.profile.profile.modelProfile,
      safetyIdentifier: prepared.safetyIdentifier,
      allowedReturnedModels: handle.profile.profile.allowedReturnedModels,
      boundary: beginResult.boundary,
      observedAt,
      ...(abortSignal ? { abortSignal } : {}),
    });
  const finish = conversationRuntimeAttemptFinishResultSchema.parse(
    await beginResult.finish(providerOutcome),
  );
  return {
    status: "finished",
    providerOutcomeKind: providerOutcome.kind,
    finish,
    effect:
      finish.status === "recorded" && finish.disposition === "first_terminal"
        ? (effectResult ?? { status: "not_run" })
        : effectResult
          ? { status: "unconfirmed" }
          : { status: "not_run" },
  };
}
