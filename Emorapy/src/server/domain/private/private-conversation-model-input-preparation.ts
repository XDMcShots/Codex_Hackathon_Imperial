import { z } from "zod";

import {
  compileModelInputVNext,
  type CompileModelInputVNextOptions,
  type CompileModelInputVNextResult,
} from "@/server/ai/contracts/model-input-vnext-admission";
import {
  compareSourceOrder,
  authorityFenceSchema,
  continuityEligibilitySchema,
  sealDependencyClosure,
  sourceAuthorityBindingFor,
  unresolvedCompatibilityForProfile,
  type AuthorityFence,
  type ContinuityEligibility,
  type ExactSourceCandidate,
  type SourceAuthorityFence,
} from "@/server/ai/contracts/model-input-vnext-contract";
import {
  canonicalDigest,
  canonicalJson,
  isWellFormedUnicode,
  sha256Schema,
  sha256Utf8,
  sourceIdSchema,
} from "@/server/ai/contracts/model-input-vnext-primitives";
import {
  buildPrivateConversationShadowComparisonEvent,
  type PrivateConversationShadowComparisonClass,
  type PrivateConversationShadowComparisonEvent,
  type PrivateConversationShadowComparisonReasonClass,
} from "@/server/ai/contracts/model-input-vnext-shadow-comparison";
import { modelInputVNextContractVersion } from "@/server/ai/contracts/model-input-vnext-task-profiles";
import { privateConversationDeliveryPolicySchema } from "@/server/ai/contracts/model-input-vnext-task-state";
import {
  modelTaskRequestSchema,
  type ModelTaskRequest,
} from "@/server/ai/contracts/model-task-request";
import {
  effectivePrivateMessageFutureUse,
  privateContextAuthorityContractVersion,
  privateContextModes,
  type PrivateContextMode,
} from "@/server/domain/private/private-context-authority";
import { personalContextPrivatePurpose } from "@/server/domain/personal-context/personal-context-policy";
import { privateConversationContextLimits } from "@/shared/contracts/private-conversation-context";
import { privateMemoryClaimTypes } from "@/shared/contracts/memory";

export const privateConversationModelInputPreparationVersion =
  "private_conversation_model_input_preparation.v6" as const;

const principalScopeDigestDomain =
  "emorapy.private_conversation_model_input_scope.v1" as const;
const identitySchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[A-Za-z0-9_-]+$/);
const namespaceSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);
const exactTextSchema = z
  .string()
  .min(1)
  .max(4_000)
  .refine(isWellFormedUnicode, "Text must contain well-formed Unicode.");
const futureUseStatusSchema = z.enum([
  "eligible",
  "withdrawn",
  "deleted_or_ineligible",
  "legacy_unknown",
]);
const effectiveFutureUseSchema = z
  .object({
    eligible: z.boolean(),
    reason: z.enum([
      "eligible",
      "thread_inactive",
      "message_not_committed",
      "future_model_use_not_eligible",
      "outside_current_continuity_epoch",
      "outside_current_context_segment",
    ]),
  })
  .strict();

const transcriptItemSchema = z
  .object({
    messageId: identitySchema,
    messageVersion: z.number().int().positive(),
    content: exactTextSchema,
    contentHash: sha256Schema,
    selectionOrdinal: z.number().int().nonnegative(),
    threadSequence: z.number().int().positive(),
  })
  .strict();

const producingSourceSchema = z
  .object({
    runId: identitySchema,
    sourceMessageId: identitySchema,
    sourceMessageVersion: z.number().int().positive(),
    sourceContentHash: sha256Schema,
    futureUseStatus: futureUseStatusSchema,
  })
  .strict();

const authorityMessageCommonShape = {
  messageId: identitySchema,
  threadId: identitySchema,
  ownerUserId: identitySchema,
  fixtureNamespace: namespaceSchema,
  status: z.enum(["committed", "invalidated"]),
  version: z.number().int().positive(),
  threadSequence: z.number().int().positive(),
  contextSegmentId: identitySchema,
  continuityEpoch: z.number().int().positive(),
  futureModelUseState: futureUseStatusSchema,
  futureModelUseVersion: z.number().int().nonnegative(),
  effectiveFutureUse: effectiveFutureUseSchema,
} as const;

const authorityMessageSchema = z
  .discriminatedUnion("authorType", [
    z
      .object({
        ...authorityMessageCommonShape,
        authorType: z.literal("human"),
        modelRunId: z.null(),
        triggerOrdinal: z.number().int().nonnegative(),
        replyToTriggerOrdinal: z.null(),
        producingSource: z.null(),
      })
      .strict(),
    z
      .object({
        ...authorityMessageCommonShape,
        authorType: z.literal("private_ai"),
        modelRunId: identitySchema,
        triggerOrdinal: z.null(),
        replyToTriggerOrdinal: z.number().int().nonnegative(),
        futureModelUseState: z.literal("legacy_unknown"),
        producingSource: producingSourceSchema,
      })
      .strict(),
  ])
  .superRefine((message, context) => {
    const versionMatchesState =
      message.futureModelUseState === "legacy_unknown"
        ? message.futureModelUseVersion === 0
        : message.futureModelUseVersion > 0;
    if (!versionMatchesState) {
      context.addIssue({
        code: "custom",
        path: ["futureModelUseVersion"],
        message:
          "Future-use version must be zero only for legacy-unknown authority.",
      });
    }
  });

const authorityProjectionSchema = z
  .object({
    contractVersion: z.literal(privateContextAuthorityContractVersion),
    thread: z
      .object({
        threadId: identitySchema,
        ownerUserId: identitySchema,
        fixtureNamespace: namespaceSchema,
        status: z.literal("active"),
        version: z.number().int().positive(),
      })
      .strict(),
    authority: z
      .object({
        currentContextSegmentId: identitySchema,
        continuityEpoch: z.number().int().positive(),
        eligibilityEpoch: z.number().int().positive(),
        lastTriggerOrdinal: z.number().int().nonnegative(),
        authorityVersion: z.number().int().positive(),
        lifecycleVersion: z.number().int().positive(),
        correctionVersion: z.number().int().nonnegative(),
        safetyVersion: z.number().int().nonnegative(),
        contextMode: z.enum(privateContextModes),
        contextModeVersion: z.number().int().positive(),
      })
      .strict(),
    currentSegment: z
      .object({
        segmentId: identitySchema,
        contextSegmentDigest: sha256Schema,
      })
      .strict(),
    messages: z
      .array(authorityMessageSchema)
      .min(1)
      .max(privateConversationContextLimits.transcriptMessages),
  })
  .strict();

const memoryItemSchema = z
  .object({
    id: identitySchema,
    version: z.number().int().positive(),
    exactText: exactTextSchema,
    claimType: z.enum(privateMemoryClaimTypes),
    purpose: z.literal("future_private_support"),
    ordinal: z.number().int().nonnegative(),
    contentHash: sha256Schema,
  })
  .strict();

const personalContextDependencySchema = z
  .object({
    itemId: identitySchema,
    itemVersion: z.number().int().positive(),
    ordinal: z.number().int().nonnegative(),
    purpose: z.literal(personalContextPrivatePurpose),
    policyVersion: z.literal("personal_context_delivery_v1"),
    contentHash: sha256Schema,
  })
  .strict();

const preparationInputSchema = z
  .object({
    namespace: namespaceSchema,
    operationId: z.uuid(),
    ownerUserId: identitySchema,
    threadId: identitySchema,
    currentMessageId: identitySchema,
    selectedTranscript: z
      .array(transcriptItemSchema)
      .min(1)
      .max(privateConversationContextLimits.transcriptMessages),
    confirmedMemory: z
      .array(memoryItemSchema)
      .max(privateConversationContextLimits.memoryItems),
    personalContext: z
      .object({
        deliveryPolicy: privateConversationDeliveryPolicySchema,
        dependencies: z.array(personalContextDependencySchema).max(5),
      })
      .strict(),
    continuityEligibility: continuityEligibilitySchema,
    authorityProjection: authorityProjectionSchema,
  })
  .strict();

type ParsedPreparationInput = z.infer<typeof preparationInputSchema>;
type ParsedAuthorityMessage =
  ParsedPreparationInput["authorityProjection"]["messages"][number];

export type PrivateConversationModelInputPreparationInput = z.input<
  typeof preparationInputSchema
>;

export type PrivateConversationModelInputPreparation = Readonly<{
  preparationVersion: typeof privateConversationModelInputPreparationVersion;
  namespace: string;
  operationId: string;
  ownerUserId: string;
  threadId: string;
  currentMessageId: string;
  currentSourceId: string;
  principalScopeDigest: string;
  legacyAuthorityVersion: number;
  contextMode: PrivateContextMode;
  contextModeVersion: number;
  sourceAuthorityFence: SourceAuthorityFence;
  selectedTranscript: readonly Readonly<{
    sourceId: string;
    messageId: string;
    messageVersion: number;
    content: string;
    contentHash: string;
    selectionOrdinal: number;
    threadSequence: number;
    authority: ParsedAuthorityMessage;
  }>[];
  confirmedMemory: readonly Readonly<{
    sourceId: string;
    id: string;
    version: number;
    exactText: string;
    claimType: (typeof privateMemoryClaimTypes)[number];
    purpose: "future_private_support";
    ordinal: number;
    contentHash: string;
  }>[];
  personalContext: ParsedPreparationInput["personalContext"];
  continuityEligibility: ContinuityEligibility;
}>;

export type PrivateConversationShadowComparison = Readonly<{
  comparisonClass: PrivateConversationShadowComparisonClass;
  legacySelectedCount: number;
  shadowSelectedCount: number;
  shadowOmittedCount: number;
  reasonClasses: readonly PrivateConversationShadowComparisonReasonClass[];
  event: PrivateConversationShadowComparisonEvent;
}>;

export type PrivateConversationShadowComparisonOutcome =
  | Readonly<{ kind: "compiled"; result: CompileModelInputVNextResult }>
  | Readonly<{ kind: "shadow_internal_error" }>
  | Readonly<{ kind: "stale_operation" }>;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function messageSourceId(messageId: string, version: number) {
  return sourceIdSchema.parse(`private_message:${messageId}:v${version}`);
}

function memorySourceId(itemId: string, version: number) {
  return sourceIdSchema.parse(`private_memory:${itemId}:v${version}`);
}

function effectiveFutureUseStatus(message: ParsedAuthorityMessage) {
  if (message.authorType === "private_ai") return "legacy_unknown" as const;
  if (message.effectiveFutureUse.eligible) return "eligible" as const;
  if (message.futureModelUseState === "withdrawn") return "withdrawn" as const;
  if (message.futureModelUseState === "legacy_unknown") {
    return "legacy_unknown" as const;
  }
  return "deleted_or_ineligible" as const;
}

function validatePreparationInput(input: ParsedPreparationInput) {
  const transcriptCharacters = input.selectedTranscript.reduce(
    (total, item) => total + item.content.length,
    0,
  );
  const memoryCharacters = input.confirmedMemory.reduce(
    (total, item) => total + item.exactText.length,
    0,
  );
  if (
    transcriptCharacters >
      privateConversationContextLimits.transcriptCharacters ||
    memoryCharacters > privateConversationContextLimits.memoryCharacters ||
    transcriptCharacters + memoryCharacters >
      privateConversationContextLimits.totalSourceCharacters
  ) {
    throw new Error("Private Conversation preparation exceeds source limits.");
  }

  const projection = input.authorityProjection;
  if (
    projection.thread.threadId !== input.threadId ||
    projection.thread.ownerUserId !== input.ownerUserId ||
    projection.thread.fixtureNamespace !== input.namespace ||
    projection.currentSegment.segmentId !==
      projection.authority.currentContextSegmentId
  ) {
    throw new Error("Private Conversation authority scope is inconsistent.");
  }

  const authorityById = new Map(
    projection.messages.map((message) => [message.messageId, message]),
  );
  const transcriptById = new Map(
    input.selectedTranscript.map((item) => [item.messageId, item]),
  );
  if (
    authorityById.size !== projection.messages.length ||
    authorityById.size !== input.selectedTranscript.length
  ) {
    throw new Error(
      "Authority projection must contain exactly the selected transcript.",
    );
  }

  let previousSequence = 0;
  for (const [index, item] of input.selectedTranscript.entries()) {
    const authority = authorityById.get(item.messageId);
    if (
      item.selectionOrdinal !== index ||
      item.threadSequence <= previousSequence ||
      item.contentHash !== sha256Utf8(item.content) ||
      authority?.version !== item.messageVersion ||
      authority.threadSequence !== item.threadSequence
    ) {
      throw new Error(
        "Selected transcript identity, order, or content is invalid.",
      );
    }
    if (
      authority.threadId !== input.threadId ||
      authority.ownerUserId !== input.ownerUserId ||
      authority.fixtureNamespace !== input.namespace
    ) {
      throw new Error("Selected authority message scope is inconsistent.");
    }
    const canonicalEffectiveFutureUse = effectivePrivateMessageFutureUse(
      projection.thread,
      projection.authority,
      authority,
    );
    if (
      canonicalJson(authority.effectiveFutureUse) !==
      canonicalJson(canonicalEffectiveFutureUse)
    ) {
      throw new Error("Selected authority future-use state is inconsistent.");
    }
    if (
      authority.authorType === "private_ai" &&
      (authority.producingSource.runId !== authority.modelRunId ||
        authority.producingSource.sourceMessageId === authority.messageId)
    ) {
      throw new Error("Historical AI producing dependency is inconsistent.");
    }
    if (authority.authorType === "private_ai") {
      const producingSource = transcriptById.get(
        authority.producingSource.sourceMessageId,
      );
      if (
        producingSource &&
        (producingSource.messageVersion !==
          authority.producingSource.sourceMessageVersion ||
          producingSource.contentHash !==
            authority.producingSource.sourceContentHash ||
          authority.producingSource.futureUseStatus !==
            effectiveFutureUseStatus(
              authorityById.get(producingSource.messageId)!,
            ))
      ) {
        throw new Error("Historical AI producing dependency is inconsistent.");
      }
    }
    previousSequence = item.threadSequence;
  }

  const current = authorityById.get(input.currentMessageId);
  const lastTranscript = input.selectedTranscript.at(-1);
  if (
    !current ||
    current.authorType !== "human" ||
    current.status !== "committed" ||
    !current.effectiveFutureUse.eligible ||
    current.contextSegmentId !== projection.authority.currentContextSegmentId ||
    current.continuityEpoch !== projection.authority.continuityEpoch ||
    current.triggerOrdinal !== projection.authority.lastTriggerOrdinal ||
    lastTranscript?.messageId !== input.currentMessageId
  ) {
    throw new Error(
      "Current Private Conversation source is not authoritative.",
    );
  }

  for (const [index, item] of input.confirmedMemory.entries()) {
    if (
      item.ordinal !== index ||
      item.contentHash !== sha256Utf8(item.exactText)
    ) {
      throw new Error(
        "Confirmed Memory identity, order, or content is invalid.",
      );
    }
  }
  for (const [index, item] of input.personalContext.dependencies.entries()) {
    if (item.ordinal !== index) {
      throw new Error("Personal Context dependency order is invalid.");
    }
  }
}

export function createPrivateConversationModelInputPreparation(
  rawInput: PrivateConversationModelInputPreparationInput,
): PrivateConversationModelInputPreparation {
  const input = preparationInputSchema.parse(rawInput);
  validatePreparationInput(input);
  const authorityById = new Map(
    input.authorityProjection.messages.map((message) => [
      message.messageId,
      message,
    ]),
  );
  const sourceAuthorityFence: SourceAuthorityFence = {
    authorityVersion: input.authorityProjection.authority.authorityVersion,
    lifecycleVersion: input.authorityProjection.authority.lifecycleVersion,
    correctionVersion: input.authorityProjection.authority.correctionVersion,
    safetyVersion: input.authorityProjection.authority.safetyVersion,
    participantSetVersion: null,
    continuityEpoch: input.authorityProjection.authority.continuityEpoch,
    eligibilityEpoch: input.authorityProjection.authority.eligibilityEpoch,
    contextSegmentDigest:
      input.authorityProjection.currentSegment.contextSegmentDigest,
    contextStatus: "active",
    charterMode: null,
  };
  const principalScopeDigest = canonicalDigest({
    domain: principalScopeDigestDomain,
    inputContractVersion: modelInputVNextContractVersion,
    namespace: input.namespace,
    ownerUserId: input.ownerUserId,
    threadId: input.threadId,
  });
  const selectedTranscript = input.selectedTranscript.map((item) => ({
    ...item,
    sourceId: messageSourceId(item.messageId, item.messageVersion),
    authority: authorityById.get(item.messageId)!,
  }));
  const confirmedMemory = input.confirmedMemory.map((item) => ({
    ...item,
    sourceId: memorySourceId(item.id, item.version),
  }));

  return deepFreeze({
    preparationVersion: privateConversationModelInputPreparationVersion,
    namespace: input.namespace,
    operationId: input.operationId,
    ownerUserId: input.ownerUserId,
    threadId: input.threadId,
    currentMessageId: input.currentMessageId,
    currentSourceId: selectedTranscript.at(-1)!.sourceId,
    principalScopeDigest,
    legacyAuthorityVersion: input.authorityProjection.thread.version,
    contextMode: input.authorityProjection.authority.contextMode,
    contextModeVersion: input.authorityProjection.authority.contextModeVersion,
    sourceAuthorityFence,
    selectedTranscript,
    confirmedMemory,
    personalContext: input.personalContext,
    continuityEligibility: input.continuityEligibility,
  });
}

export function projectPrivateConversationLegacyRequest(
  preparation: PrivateConversationModelInputPreparation,
): ModelTaskRequest {
  const request = modelTaskRequestSchema.parse({
    taskId: "AI-PRI-CONVERSE-001",
    taskVersion: "3.0.0",
    promptVersion: "p1",
    schemaVersion: "1",
    operationId: preparation.operationId,
    principalScope: `owner:${preparation.ownerUserId}`,
    purpose: "private_conversation",
    locale: "en",
    sourceManifest: [
      ...preparation.confirmedMemory.map((item) => ({
        sourceId: item.sourceId,
        sourceVersion: item.version,
        authority: "owner_private_memory" as const,
      })),
      ...preparation.selectedTranscript.map((item) => ({
        sourceId: item.sourceId,
        sourceVersion: item.messageVersion,
        authority:
          item.authority.authorType === "private_ai"
            ? ("private_ai_message_context" as const)
            : ("owner_private" as const),
      })),
    ],
    content: [
      ...preparation.confirmedMemory.map((item) => ({
        sourceId: item.sourceId,
        text: item.exactText,
      })),
      ...preparation.selectedTranscript.map((item) => ({
        sourceId: item.sourceId,
        text: item.content,
      })),
    ],
    deliveryPolicy: preparation.personalContext.deliveryPolicy,
    currentState: {
      authorityVersion: preparation.legacyAuthorityVersion,
      contextStatus: "active",
      charterMode: null,
    },
    constraints: {
      allowedProposedActions: ["continue_without_ai"],
      prohibitedEffects: [
        "authorize",
        "consent",
        "share",
        "transition_state",
        "notify",
      ],
    },
  });
  return deepFreeze(request);
}

function authorityFence(
  source: SourceAuthorityFence,
  continuityEligibility: ContinuityEligibility,
): AuthorityFence {
  return authorityFenceSchema.parse({
    source,
    continuityEligibility,
  });
}

export function projectPrivateConversationVNextOptions(
  preparation: PrivateConversationModelInputPreparation,
): CompileModelInputVNextOptions {
  const principalScope = {
    kind: "owner_private" as const,
    scopeDigest: preparation.principalScopeDigest,
  };
  const authorityBinding = sourceAuthorityBindingFor(
    principalScope,
    preparation.sourceAuthorityFence,
  );
  const currentAuthority = preparation.selectedTranscript.at(-1)!.authority;
  if (currentAuthority.authorType !== "human") {
    throw new Error("Current source authority is not human.");
  }
  const cutoff = currentAuthority.triggerOrdinal;
  const primaryContinuityPropagation =
    preparation.contextMode === "current_segment_only"
      ? ("current_segment_only" as const)
      : ("primary" as const);

  const transcriptCandidates = preparation.selectedTranscript.map(
    (item): ExactSourceCandidate => {
      const authority = item.authority;
      const current = item.messageId === preparation.currentMessageId;
      const futureUseStatus = effectiveFutureUseStatus(authority);
      const dependencyClosure =
        authority.authorType === "private_ai"
          ? sealDependencyClosure({
              resolutionVersion: 1,
              authorityBinding,
              status: "complete",
              dependencies: [
                {
                  sourceId: messageSourceId(
                    authority.producingSource.sourceMessageId,
                    authority.producingSource.sourceMessageVersion,
                  ),
                  sourceVersion: authority.producingSource.sourceMessageVersion,
                  contentHash: authority.producingSource.sourceContentHash,
                  futureUseStatus: authority.producingSource.futureUseStatus,
                },
              ],
            })
          : sealDependencyClosure({
              resolutionVersion: 1,
              authorityBinding,
              status: "complete",
              dependencies: [],
            });
      const causalOrdinal =
        authority.authorType === "human"
          ? authority.triggerOrdinal
          : authority.replyToTriggerOrdinal;
      return {
        sourceId: item.sourceId,
        sourceVersion: item.messageVersion,
        sourceClassId:
          authority.authorType === "private_ai"
            ? "private_conversation_historical_ai"
            : current
              ? "private_conversation_current_human"
              : "private_conversation_recent_human",
        usePurpose: "private_conversation",
        authority:
          authority.authorType === "private_ai"
            ? "private_ai_message_context"
            : "owner_private",
        speaker:
          authority.authorType === "private_ai"
            ? "private_companion_context"
            : "self",
        origin: authority.authorType === "private_ai" ? "ai" : "human",
        requirement: current ? "mandatory" : "optional",
        selectionLane: current ? "current_human" : "optional_recent_history",
        order: {
          causalOrdinal,
          phase: authority.authorType === "private_ai" ? "assistant" : "human",
          stableId: item.sourceId,
        },
        temporalPosition: {
          kind: "private_trigger_ordinal",
          value: causalOrdinal,
        },
        contentHash: item.contentHash,
        mayUseNow: authority.effectiveFutureUse.eligible,
        continuityPropagation:
          authority.authorType === "private_ai"
            ? "prohibited"
            : primaryContinuityPropagation,
        authorityBinding,
        futureUseStatus,
        dependencyClosure,
        historicalAi:
          authority.authorType === "private_ai"
            ? {
                classification: "non_evidentiary",
                producingCompatibility: unresolvedCompatibilityForProfile(
                  "private_conversation_v3",
                ),
              }
            : null,
        text: item.content,
      };
    },
  );
  const memoryCandidates = preparation.confirmedMemory.map(
    (item): ExactSourceCandidate => ({
      sourceId: item.sourceId,
      sourceVersion: item.version,
      sourceClassId: "private_conversation_memory",
      usePurpose: "private_conversation",
      authority: "owner_private_memory",
      speaker: "self",
      origin: "governed",
      requirement: "optional",
      selectionLane: "optional_memory",
      order: {
        causalOrdinal: cutoff,
        phase: "governed",
        stableId: item.sourceId,
      },
      temporalPosition: {
        kind: "private_trigger_ordinal",
        value: cutoff,
      },
      contentHash: item.contentHash,
      mayUseNow: true,
      continuityPropagation: primaryContinuityPropagation,
      authorityBinding,
      futureUseStatus: "eligible",
      dependencyClosure: sealDependencyClosure({
        resolutionVersion: 1,
        authorityBinding,
        status: "complete",
        dependencies: [],
      }),
      historicalAi: null,
      text: item.exactText,
    }),
  );
  const candidates = [...transcriptCandidates, ...memoryCandidates].sort(
    (left, right) => compareSourceOrder(left.order, right.order),
  );
  return deepFreeze({
    taskId: "AI-PRI-CONVERSE-001",
    inputProfileId: "private_conversation_v3",
    operationId: preparation.operationId,
    principalScope,
    locale: "en",
    causalCutoff: {
      kind: "private_trigger_ordinal",
      value: cutoff,
    },
    candidates,
    currentSourceId: preparation.currentSourceId,
    providerReplayItems: [],
    authorityFence: authorityFence(
      preparation.sourceAuthorityFence,
      preparation.continuityEligibility,
    ),
    taskState: {
      inputProfileId: "private_conversation_v3",
      deliveryPolicy: preparation.personalContext.deliveryPolicy,
    },
  });
}

function expectedOmissionReason(
  reason: NonNullable<
    CompileModelInputVNextResult["receipt"]["privateDetails"]
  >["omittedSources"][number]["reason"],
): PrivateConversationShadowComparisonReasonClass {
  switch (reason) {
    case "future_use_ineligible":
      return "expected_future_use_omission";
    case "current_use_ineligible":
      return "source_identity_mismatch";
    case "dependency_closure_ineligible":
      return "expected_dependency_omission";
    case "historical_ai_provider_profile_unresolved":
      return "expected_historical_ai_omission";
    case "optional_budget_exhausted":
      return "expected_optional_budget_omission";
    case "outside_temporal_cutoff":
      return "causal_order_mismatch";
  }
}

function closedComparison(
  preparation: PrivateConversationModelInputPreparation,
  comparisonClass: PrivateConversationShadowComparisonClass,
  legacySelectedCount: number,
  shadowSelectedCount: number,
  shadowOmittedCount: number,
  reasonClasses: readonly PrivateConversationShadowComparisonReasonClass[],
): PrivateConversationShadowComparison {
  const normalizedReasons = [...new Set(reasonClasses)].sort();
  const event = buildPrivateConversationShadowComparisonEvent({
    namespace: preparation.namespace,
    operationId: preparation.operationId,
    comparisonClass,
    legacySelectedCount,
    shadowSelectedCount,
    shadowOmittedCount,
    reasonClasses: normalizedReasons,
  });
  return deepFreeze({
    comparisonClass,
    legacySelectedCount,
    shadowSelectedCount,
    shadowOmittedCount,
    reasonClasses: normalizedReasons,
    event,
  });
}

export function buildPrivateConversationPreparedShadowComparison(
  preparation: PrivateConversationModelInputPreparation,
  outcome: PrivateConversationShadowComparisonOutcome,
): PrivateConversationShadowComparison {
  const legacy = projectPrivateConversationLegacyRequest(preparation);
  const legacySelectedCount = legacy.sourceManifest.length;
  if (outcome.kind === "shadow_internal_error") {
    return closedComparison(
      preparation,
      "shadow_internal_error",
      legacySelectedCount,
      0,
      0,
      ["shadow_internal_error"],
    );
  }
  if (outcome.kind === "stale_operation") {
    return closedComparison(
      preparation,
      "not_compared_stale_operation",
      legacySelectedCount,
      0,
      0,
      ["stale_operation"],
    );
  }
  if (outcome.result.status === "rejected") {
    return closedComparison(
      preparation,
      "rejected",
      legacySelectedCount,
      0,
      0,
      ["shadow_contract_rejected"],
    );
  }
  const expectedOptions = projectPrivateConversationVNextOptions(preparation);
  const expectedById = new Map(
    expectedOptions.candidates.map((candidate) => [
      candidate.sourceId,
      candidate,
    ]),
  );
  const legacyById = new Map(
    legacy.sourceManifest.map((source, index) => [
      source.sourceId,
      {
        ...source,
        contentHash: sha256Utf8(legacy.content[index]!.text),
      },
    ]),
  );
  const shadow =
    outcome.result.status === "accepted"
      ? outcome.result.input
      : outcome.result.candidate;
  const shadowIds = new Set(
    shadow.exactSources.manifest.map((source) => source.sourceId),
  );
  const reasons: PrivateConversationShadowComparisonReasonClass[] = [];

  for (const source of shadow.exactSources.manifest) {
    const legacySource = legacyById.get(source.sourceId);
    const expectedSource = expectedById.get(source.sourceId);
    if (!legacySource || !expectedSource) {
      reasons.push("unexpected_vnext_source");
      continue;
    }
    if (legacySource.sourceVersion !== source.sourceVersion) {
      reasons.push("source_version_mismatch");
    }
    if (legacySource.contentHash !== source.contentHash) {
      reasons.push("source_content_mismatch");
    }
    if (canonicalJson(expectedSource.order) !== canonicalJson(source.order)) {
      reasons.push("causal_order_mismatch");
    }
  }

  const privateDetails = outcome.result.receipt.privateDetails;
  if (!privateDetails) {
    return closedComparison(
      preparation,
      "shadow_internal_error",
      legacySelectedCount,
      0,
      0,
      ["shadow_internal_error"],
    );
  }
  const omitted = privateDetails.omittedSources;
  const omittedIds = new Set(omitted.map((source) => source.sourceId));
  for (const source of omitted) {
    if (!legacyById.has(source.sourceId) || shadowIds.has(source.sourceId)) {
      reasons.push("source_identity_mismatch");
      continue;
    }
    reasons.push(expectedOmissionReason(source.reason));
    if (expectedById.get(source.sourceId)?.origin === "ai") {
      reasons.push("expected_historical_ai_omission");
    }
  }

  const missingLegacyIds = [...legacyById.keys()].filter(
    (sourceId) => !shadowIds.has(sourceId),
  );
  if (missingLegacyIds.some((sourceId) => !omittedIds.has(sourceId))) {
    reasons.push("source_identity_mismatch");
  }
  if (!shadowIds.has(preparation.currentSourceId)) {
    reasons.push("current_source_missing");
  }
  if (
    canonicalJson(shadow.protectedCurrentState.authorityFence) !==
      canonicalJson(expectedOptions.authorityFence) ||
    canonicalJson(shadow.protectedCurrentState.taskState) !==
      canonicalJson(expectedOptions.taskState)
  ) {
    reasons.push("protected_state_mismatch");
  }
  if (
    canonicalJson(outcome.result.receipt.budgetUsage.usage) !==
    canonicalJson(shadow.budget.usage)
  ) {
    reasons.push("budget_usage_mismatch");
  }

  const commonLegacyOrder = legacy.sourceManifest
    .map((source) => source.sourceId)
    .filter((sourceId) => shadowIds.has(sourceId));
  const shadowOrder = shadow.exactSources.manifest.map(
    (source) => source.sourceId,
  );
  if (canonicalJson(commonLegacyOrder) !== canonicalJson(shadowOrder)) {
    reasons.push("provider_wire_order_delta");
  }

  const divergentReasons =
    new Set<PrivateConversationShadowComparisonReasonClass>([
      "budget_usage_mismatch",
      "causal_order_mismatch",
      "current_source_missing",
      "protected_state_mismatch",
      "provider_wire_order_delta",
      "source_content_mismatch",
      "source_identity_mismatch",
      "source_version_mismatch",
      "unexpected_vnext_source",
    ]);
  const comparisonClass = reasons.some((reason) => divergentReasons.has(reason))
    ? "divergent"
    : missingLegacyIds.length > 0
      ? "vnext_stricter_expected"
      : "equivalent";
  return closedComparison(
    preparation,
    comparisonClass,
    legacySelectedCount,
    shadow.exactSources.manifest.length,
    missingLegacyIds.length,
    reasons,
  );
}

export function compilePrivateConversationPreparedShadow(
  preparation: PrivateConversationModelInputPreparation,
) {
  const options = projectPrivateConversationVNextOptions(preparation);
  try {
    const result = deepFreeze(compileModelInputVNext(options));
    return deepFreeze({
      options,
      result,
      comparison: buildPrivateConversationPreparedShadowComparison(
        preparation,
        { kind: "compiled", result },
      ),
    });
  } catch {
    return deepFreeze({
      options,
      result: null,
      comparison: buildPrivateConversationPreparedShadowComparison(
        preparation,
        { kind: "shadow_internal_error" },
      ),
    });
  }
}
