import { z } from "zod";

import {
  authorityFenceSchema,
  budgetUsageSchema,
  budgetUsageExceedsLimits,
  buildResolvedContractCandidateModelInputVNext,
  buildShadowOnlyModelInputVNext,
  candidateDependencyIsEligible,
  compareSourceOrder,
  continuityPropagationMeet,
  exactSourceCandidateSchema,
  measureModelInputVNext,
  profileAuthorityFenceIsValid,
  resolvedAuthorityFenceSchema,
  sealProtectedCurrentState,
  sourceClassFor,
  sourceAuthorityBindingIsValid,
  sourceDependencyContractIsValid,
  sourceMatchesFilter,
  taskStateSemanticsAreValid,
  temporalRuleMatches,
  unavailableExactTokenMeasurementSchema,
  unresolvedExactShadowOnlyAuthorityFenceSchema,
  unresolvedCompatibilityForProfile,
  type AuthorityFence,
  type ExactSourceCandidate,
  type ModelInputVNext,
  type ResolvedContractCandidateModelInputVNext,
  type ShadowOnlyModelInputVNext,
  type UnhashedModelInputVNext,
  type UnhashedResolvedContractCandidateModelInputVNext,
  type UnhashedShadowOnlyModelInputVNext,
} from "@/server/ai/contracts/model-input-vnext-contract";
import {
  continuityPropagationModes,
  modelInputVNextContractVersion,
  modelInputVNextProfileIds,
  modelInputVNextTaskProfiles,
  type ExactSourceSelectionLane,
  type ModelInputVNextProfileId,
  type ModelInputVNextTaskProfile,
} from "@/server/ai/contracts/model-input-vnext-task-profiles";
import {
  causalCutoffSchema,
  sha256Schema,
  sha256Utf8,
  sourceIdSchema,
} from "@/server/ai/contracts/model-input-vnext-primitives";
import { providerReplayItemReferenceSchema } from "@/server/ai/contracts/model-input-vnext-replay";
import {
  modelInputVNextTaskStateSchema,
  type ModelInputVNextTaskState,
} from "@/server/ai/contracts/model-input-vnext-task-state";
import { modelTaskIds } from "@/server/ai/contracts/task-registry";

const compileOptionsSchema = z
  .object({
    taskId: z.enum(modelTaskIds),
    inputProfileId: z.enum(modelInputVNextProfileIds),
    operationId: z.uuid(),
    principalScope: z
      .object({
        kind: z.enum(["owner_private", "case_shared"]),
        scopeDigest: sha256Schema,
      })
      .strict(),
    locale: z.literal("en"),
    causalCutoff: causalCutoffSchema,
    candidates: z.array(exactSourceCandidateSchema).max(128),
    currentSourceId: sourceIdSchema.nullable(),
    providerReplayItems: z.array(providerReplayItemReferenceSchema).max(64),
    authorityFence: authorityFenceSchema,
    taskState: modelInputVNextTaskStateSchema,
  })
  .strict();

export type CompileModelInputVNextOptions = z.infer<
  typeof compileOptionsSchema
>;

const omittedSourceReasonSchema = z.enum([
  "future_use_ineligible",
  "current_use_ineligible",
  "dependency_closure_ineligible",
  "historical_ai_provider_profile_unresolved",
  "outside_temporal_cutoff",
  "optional_budget_exhausted",
]);

const privateReceiptDetailsSchema = z
  .object({
    selectedSourceIds: z.array(sourceIdSchema).max(32),
    omittedSources: z
      .array(
        z
          .object({
            sourceId: sourceIdSchema,
            reason: omittedSourceReasonSchema,
          })
          .strict(),
      )
      .max(128),
  })
  .strict();

const sharedAggregateBudgetUsageSchema = budgetUsageSchema.omit({
  sourceGroups: true,
});

const receiptBudgetUsageSchema = z.discriminatedUnion("visibility", [
  z
    .object({
      visibility: z.literal("owner_private_exact"),
      usage: budgetUsageSchema,
    })
    .strict(),
  z
    .object({
      visibility: z.literal("shared_aggregate"),
      usage: sharedAggregateBudgetUsageSchema,
    })
    .strict(),
]);

const shadowOnlyBudgetUsageSchema = budgetUsageSchema
  .extend({
    providerReplayItemCount: z.literal(0),
    providerReplayCanonicalBytes: z.literal(0),
    providerReplayEstimatedTokens: z.literal(0),
    exactInputTokens: unavailableExactTokenMeasurementSchema,
  })
  .strict();

const shadowOnlyReceiptBudgetUsageSchema = z
  .object({
    visibility: z.literal("owner_private_exact"),
    usage: shadowOnlyBudgetUsageSchema,
  })
  .strict();

export const modelInputVNextSelectionReceiptVersion =
  "model_input_vnext_selection_receipt.v3" as const;

const rejectionReasonSchema = z.enum([
  "profile_task_mismatch",
  "profile_not_dispatchable",
  "authority_contract_invalid",
  "source_contract_invalid",
  "current_source_invalid",
  "mandatory_source_ineligible",
  "mandatory_budget_overflow",
  "quota_requirement_unmet",
  "minimum_source_requirement",
  "provider_replay_invalid",
  "task_state_invalid",
  "shared_input_unavailable",
]);

const receiptFallbackSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }).strict(),
  z
    .object({
      kind: z.literal("bounded_exact"),
      reason: z.literal("optional_exact_budget_exhausted"),
    })
    .strict(),
]);

const receiptCommonShape = {
  receiptVersion: z.literal(modelInputVNextSelectionReceiptVersion),
  inputContractVersion: z.literal(modelInputVNextContractVersion),
  taskId: z.enum(modelTaskIds),
  inputProfileId: z.enum(modelInputVNextProfileIds),
  operationId: z.uuid(),
  selectedSourceCount: z.number().int().positive(),
  omittedSourceCount: z.number().int().nonnegative(),
  omittedReplayItemCount: z.literal(0),
  privateDetails: privateReceiptDetailsSchema.nullable(),
  fallback: receiptFallbackSchema,
} as const;

const resolvedSelectedReceiptSchema = z
  .object({
    ...receiptCommonShape,
    decision: z.literal("selected"),
    omittedSourceCount: z.literal(0),
    fallback: z.object({ kind: z.literal("none") }).strict(),
    rejectionReason: z.null(),
    sourceDerivedContinuityCeiling: z.enum(continuityPropagationModes),
    executionContinuityDisposition: z.literal("requires_operation_admission"),
    authorityInputHash: sha256Schema,
    providerProjectionHash: sha256Schema,
    budgetUsage: receiptBudgetUsageSchema,
  })
  .strict();

const resolvedSelectedWithOmissionsReceiptSchema = z
  .object({
    ...receiptCommonShape,
    decision: z.literal("selected_with_omissions"),
    omittedSourceCount: z.number().int().positive(),
    rejectionReason: z.null(),
    sourceDerivedContinuityCeiling: z.enum(continuityPropagationModes),
    executionContinuityDisposition: z.literal("requires_operation_admission"),
    authorityInputHash: sha256Schema,
    providerProjectionHash: sha256Schema,
    budgetUsage: receiptBudgetUsageSchema,
  })
  .strict();

const shadowSelectedReceiptSchema = z
  .object({
    ...receiptCommonShape,
    taskId: z.literal("AI-PRI-CONVERSE-001"),
    inputProfileId: z.literal("private_conversation_v3"),
    decision: z.literal("selected_shadow_only"),
    omittedSourceCount: z.literal(0),
    fallback: z.object({ kind: z.literal("none") }).strict(),
    rejectionReason: z.null(),
    sourceDerivedContinuityCeiling: z.enum(continuityPropagationModes),
    executionContinuityDisposition: z.literal("prohibited_shadow_only"),
    authorityInputHash: sha256Schema,
    providerProjectionHash: z.null(),
    privateDetails: privateReceiptDetailsSchema,
    budgetUsage: shadowOnlyReceiptBudgetUsageSchema,
  })
  .strict();

const shadowSelectedWithOmissionsReceiptSchema = z
  .object({
    ...receiptCommonShape,
    taskId: z.literal("AI-PRI-CONVERSE-001"),
    inputProfileId: z.literal("private_conversation_v3"),
    decision: z.literal("selected_shadow_only_with_omissions"),
    omittedSourceCount: z.number().int().positive(),
    rejectionReason: z.null(),
    sourceDerivedContinuityCeiling: z.enum(continuityPropagationModes),
    executionContinuityDisposition: z.literal("prohibited_shadow_only"),
    authorityInputHash: sha256Schema,
    providerProjectionHash: z.null(),
    privateDetails: privateReceiptDetailsSchema,
    budgetUsage: shadowOnlyReceiptBudgetUsageSchema,
  })
  .strict();

const rejectedReceiptSchema = z
  .object({
    receiptVersion: z.literal(modelInputVNextSelectionReceiptVersion),
    inputContractVersion: z.literal(modelInputVNextContractVersion),
    taskId: z.enum(modelTaskIds),
    inputProfileId: z.enum(modelInputVNextProfileIds),
    operationId: z.uuid(),
    decision: z.literal("rejected"),
    selectedSourceCount: z.literal(0),
    omittedSourceCount: z.literal(0),
    omittedReplayItemCount: z.literal(0),
    privateDetails: privateReceiptDetailsSchema.nullable(),
    fallback: z.object({ kind: z.literal("none") }).strict(),
    rejectionReason: rejectionReasonSchema,
    sourceDerivedContinuityCeiling: z.null(),
    executionContinuityDisposition: z.null(),
    authorityInputHash: z.null(),
    providerProjectionHash: z.null(),
    budgetUsage: z.null(),
  })
  .strict();

const modelInputVNextSelectionReceiptBaseSchema = z.discriminatedUnion(
  "decision",
  [
    resolvedSelectedReceiptSchema,
    resolvedSelectedWithOmissionsReceiptSchema,
    shadowSelectedReceiptSchema,
    shadowSelectedWithOmissionsReceiptSchema,
    rejectedReceiptSchema,
  ],
);

export const modelInputVNextSelectionReceiptSchema =
  modelInputVNextSelectionReceiptBaseSchema.superRefine((receipt, context) => {
    const profile = modelInputVNextTaskProfiles[receipt.inputProfileId];
    const ownerPrivate = profile.receiptVisibility === "owner_private_exact";
    if (ownerPrivate !== (receipt.privateDetails !== null)) {
      context.addIssue({
        code: "custom",
        path: ["privateDetails"],
        message: "Receipt details must match the profile privacy boundary.",
      });
    }
    if (
      receipt.privateDetails !== null &&
      (receipt.privateDetails.selectedSourceIds.length !==
        receipt.selectedSourceCount ||
        receipt.privateDetails.omittedSources.length !==
          receipt.omittedSourceCount)
    ) {
      context.addIssue({
        code: "custom",
        path: ["privateDetails"],
        message: "Private receipt details must match aggregate source counts.",
      });
    }
    if (
      receipt.budgetUsage !== null &&
      receipt.budgetUsage.visibility !== profile.receiptVisibility
    ) {
      context.addIssue({
        code: "custom",
        path: ["budgetUsage", "visibility"],
        message: "Receipt budget visibility must match the profile.",
      });
    }
    if (
      (receipt.decision === "selected" ||
        receipt.decision === "selected_with_omissions") &&
      receipt.budgetUsage.usage.exactInputTokens.status === "measured" &&
      receipt.budgetUsage.usage.exactInputTokens.countedProjectionHash !==
        receipt.providerProjectionHash
    ) {
      context.addIssue({
        code: "custom",
        path: ["budgetUsage", "usage", "exactInputTokens"],
        message:
          "Receipt exact-token measurement must bind the provider projection hash.",
      });
    }
  });

export type ResolvedModelInputVNextSelectionReceipt =
  | z.infer<typeof resolvedSelectedReceiptSchema>
  | z.infer<typeof resolvedSelectedWithOmissionsReceiptSchema>;
export type ShadowOnlyModelInputVNextSelectionReceipt =
  | z.infer<typeof shadowSelectedReceiptSchema>
  | z.infer<typeof shadowSelectedWithOmissionsReceiptSchema>;
export type RejectedModelInputVNextSelectionReceipt = z.infer<
  typeof rejectedReceiptSchema
>;
export type ModelInputVNextSelectionReceipt = z.infer<
  typeof modelInputVNextSelectionReceiptSchema
>;

type ServerPrivateRejectionReason = Exclude<
  z.infer<typeof rejectionReasonSchema>,
  "shared_input_unavailable"
>;

export type CompileModelInputVNextResult =
  | Readonly<{
      status: "accepted";
      input: ResolvedContractCandidateModelInputVNext;
      receipt: ResolvedModelInputVNextSelectionReceipt;
    }>
  | Readonly<{
      status: "accepted_shadow_only";
      candidate: ShadowOnlyModelInputVNext;
      receipt: ShadowOnlyModelInputVNextSelectionReceipt;
    }>
  | Readonly<{
      status: "rejected";
      serverPrivateReason: ServerPrivateRejectionReason;
      receipt: RejectedModelInputVNextSelectionReceipt;
    }>;

type OmittedSource = NonNullable<
  ModelInputVNextSelectionReceipt["privateDetails"]
>["omittedSources"][number];

const lanePriority: Record<ExactSourceSelectionLane, number> = {
  current_human: 0,
  required_exact: 1,
  protected_recent_exact: 2,
  governed_state: 3,
  optional_memory: 5,
  optional_exact_retrieval: 6,
  optional_recent_history: 7,
};

function privateDetails(
  profile: ModelInputVNextTaskProfile,
  selected: readonly ExactSourceCandidate[],
  omitted: readonly OmittedSource[],
) {
  return profile.receiptVisibility === "owner_private_exact"
    ? {
        selectedSourceIds: selected.map((source) => source.sourceId),
        omittedSources: [...omitted],
      }
    : null;
}

function receiptBudgetUsage(
  profile: ModelInputVNextTaskProfile,
  usage: ModelInputVNext["budget"]["usage"],
): z.infer<typeof receiptBudgetUsageSchema> {
  if (profile.receiptVisibility === "owner_private_exact") {
    return { visibility: "owner_private_exact", usage };
  }
  const { sourceGroups, ...aggregateUsage } = usage;
  void sourceGroups;
  return { visibility: "shared_aggregate", usage: aggregateUsage };
}

function rejection(
  options: Pick<
    CompileModelInputVNextOptions,
    "taskId" | "inputProfileId" | "operationId"
  >,
  profile: ModelInputVNextTaskProfile,
  reason: ServerPrivateRejectionReason,
): CompileModelInputVNextResult {
  const publicReason =
    profile.receiptVisibility === "shared_aggregate"
      ? "shared_input_unavailable"
      : reason;
  return {
    status: "rejected",
    serverPrivateReason: reason,
    receipt: rejectedReceiptSchema.parse({
      receiptVersion: modelInputVNextSelectionReceiptVersion,
      inputContractVersion: modelInputVNextContractVersion,
      taskId: options.taskId,
      inputProfileId: options.inputProfileId,
      operationId: options.operationId,
      decision: "rejected",
      selectedSourceCount: 0,
      omittedSourceCount: 0,
      omittedReplayItemCount: 0,
      privateDetails:
        profile.receiptVisibility === "owner_private_exact"
          ? { selectedSourceIds: [], omittedSources: [] }
          : null,
      fallback: { kind: "none" },
      rejectionReason: publicReason,
      sourceDerivedContinuityCeiling: null,
      executionContinuityDisposition: null,
      authorityInputHash: null,
      providerProjectionHash: null,
      budgetUsage: null,
    }),
  };
}

function staticCandidateContractIsValid(
  candidates: readonly ExactSourceCandidate[],
  profile: ModelInputVNextTaskProfile,
  options: Pick<
    CompileModelInputVNextOptions,
    "causalCutoff" | "currentSourceId" | "principalScope" | "authorityFence"
  >,
): boolean {
  const ids = new Set<string>();
  return candidates.every((candidate, index) => {
    const sourceClass = sourceClassFor(
      candidate,
      profile,
      options.causalCutoff,
      false,
    );
    const previous = candidates[index - 1];
    if (
      ids.has(candidate.sourceId) ||
      candidate.order.stableId !== candidate.sourceId ||
      candidate.order.causalOrdinal !== candidate.temporalPosition.value ||
      sha256Utf8(candidate.text) !== candidate.contentHash ||
      candidate.usePurpose !== profile.taskConfiguration.purpose ||
      !sourceAuthorityBindingIsValid(
        candidate,
        options.principalScope,
        options.authorityFence.source,
      ) ||
      sourceClass === null ||
      !sourceDependencyContractIsValid(candidate, sourceClass) ||
      (candidate.origin === "ai" && candidate.historicalAi === null) ||
      (candidate.origin !== "ai" && candidate.historicalAi !== null) ||
      (candidate.selectionLane === "current_human" &&
        candidate.sourceId !== options.currentSourceId) ||
      (previous !== undefined &&
        compareSourceOrder(previous.order, candidate.order) >= 0)
    ) {
      return false;
    }
    ids.add(candidate.sourceId);
    return true;
  });
}

function ineligibilityReason(
  candidate: ExactSourceCandidate,
  profile: ModelInputVNextTaskProfile,
  options: Pick<CompileModelInputVNextOptions, "causalCutoff">,
): OmittedSource["reason"] | null {
  const sourceClass = sourceClassFor(
    candidate,
    profile,
    options.causalCutoff,
    false,
  );
  if (!sourceClass) return "outside_temporal_cutoff";
  if (
    !temporalRuleMatches(
      sourceClass,
      candidate.temporalPosition,
      options.causalCutoff,
    )
  ) {
    return "outside_temporal_cutoff";
  }
  if (candidate.futureUseStatus !== "eligible") {
    return "future_use_ineligible";
  }
  if (!candidate.mayUseNow) return "current_use_ineligible";
  if (!candidateDependencyIsEligible(candidate)) {
    return "dependency_closure_ineligible";
  }
  if (
    candidate.origin === "ai" &&
    profile.historicalAiPolicy === "prohibited_until_provider_profile_registry"
  ) {
    return "historical_ai_provider_profile_unresolved";
  }
  return null;
}

function protectedEvidenceIds(taskState: ModelInputVNextTaskState) {
  if (!("requestedIntervention" in taskState)) return new Set<string>();
  if ("triggerEvidenceSourceIds" in taskState.requestedIntervention) {
    return new Set(taskState.requestedIntervention.triggerEvidenceSourceIds);
  }
  return new Set(taskState.requestedIntervention.evidenceSourceIds);
}

function chronologicalSelection(
  candidates: readonly ExactSourceCandidate[],
  selectedIds: ReadonlySet<string>,
) {
  return candidates.filter((candidate) => selectedIds.has(candidate.sourceId));
}

function exactSourceManifestFields(source: ExactSourceCandidate) {
  return {
    sourceId: source.sourceId,
    sourceVersion: source.sourceVersion,
    sourceClassId: source.sourceClassId,
    usePurpose: source.usePurpose,
    authority: source.authority,
    speaker: source.speaker,
    origin: source.origin,
    requirement: source.requirement,
    selectionLane: source.selectionLane,
    order: {
      causalOrdinal: source.order.causalOrdinal,
      phase: source.order.phase,
      stableId: source.order.stableId,
    },
    temporalPosition: {
      kind: source.temporalPosition.kind,
      value: source.temporalPosition.value,
    },
    contentHash: source.contentHash,
    mayUseNow: source.mayUseNow,
    continuityPropagation: source.continuityPropagation,
    authorityBinding: source.authorityBinding,
    futureUseStatus: source.futureUseStatus,
    dependencyClosure: source.dependencyClosure,
    historicalAi: source.historicalAi,
  };
}

function toUnsignedInput(
  options: CompileModelInputVNextOptions,
  selected: readonly ExactSourceCandidate[],
): UnhashedModelInputVNext {
  const profile = modelInputVNextTaskProfiles[options.inputProfileId];
  const exactSources = {
    manifest: selected.map(exactSourceManifestFields),
    content: selected.map((source) => ({
      sourceId: source.sourceId,
      text: source.text,
    })),
  };
  const sourceDerivedContinuityCeiling = continuityPropagationMeet(selected);

  if (options.authorityFence.continuityEligibility.status === "resolved") {
    return {
      inputContractVersion: modelInputVNextContractVersion,
      taskId: options.taskId,
      inputProfileId: options.inputProfileId,
      operationId: options.operationId,
      principalScope: options.principalScope,
      purpose: profile.taskConfiguration.purpose,
      locale: options.locale,
      compatibility: unresolvedCompatibilityForProfile(options.inputProfileId),
      causalCutoff: options.causalCutoff,
      exactSources,
      currentSourceId: options.currentSourceId,
      sourceDerivedContinuityCeiling,
      executionDisposition: "resolved_contract_candidate",
      executionContinuityDisposition: "requires_operation_admission",
      providerReplayItems: [],
      protectedCurrentState: sealProtectedCurrentState(
        resolvedAuthorityFenceSchema.parse(options.authorityFence),
        options.taskState,
      ),
    } satisfies UnhashedResolvedContractCandidateModelInputVNext;
  }

  if (
    options.inputProfileId !== "private_conversation_v3" ||
    options.taskId !== "AI-PRI-CONVERSE-001" ||
    options.principalScope.kind !== "owner_private" ||
    options.causalCutoff.kind !== "private_trigger_ordinal" ||
    options.currentSourceId === null
  ) {
    throw new Error(
      "Unresolved continuity eligibility is restricted to Private Conversation exact shadow.",
    );
  }

  return {
    inputContractVersion: modelInputVNextContractVersion,
    taskId: options.taskId,
    inputProfileId: options.inputProfileId,
    operationId: options.operationId,
    principalScope: {
      kind: "owner_private",
      scopeDigest: options.principalScope.scopeDigest,
    },
    purpose:
      modelInputVNextTaskProfiles.private_conversation_v3.taskConfiguration
        .purpose,
    locale: options.locale,
    compatibility: unresolvedCompatibilityForProfile(options.inputProfileId),
    causalCutoff: {
      kind: "private_trigger_ordinal",
      value: options.causalCutoff.value,
    },
    exactSources,
    currentSourceId: options.currentSourceId,
    sourceDerivedContinuityCeiling,
    executionDisposition: "shadow_only",
    executionContinuityDisposition: "prohibited_shadow_only",
    providerReplayItems: [],
    protectedCurrentState: sealProtectedCurrentState(
      unresolvedExactShadowOnlyAuthorityFenceSchema.parse(
        options.authorityFence,
      ),
      options.taskState,
    ),
  } satisfies UnhashedShadowOnlyModelInputVNext;
}

function quotasWithinMaximum(
  selected: readonly ExactSourceCandidate[],
  profile: ModelInputVNextTaskProfile,
): boolean {
  return profile.sourceQuotas.every(
    (quota) =>
      selected.filter((source) => sourceMatchesFilter(source, quota.filter))
        .length <= quota.maxItems,
  );
}

function selectionFits(
  options: CompileModelInputVNextOptions,
  selected: readonly ExactSourceCandidate[],
  profile: ModelInputVNextTaskProfile,
): boolean {
  if (
    selected.length > profile.budget.maxExactSources ||
    !quotasWithinMaximum(selected, profile)
  ) {
    return false;
  }
  const unsigned = toUnsignedInput(options, selected);
  const usage = measureModelInputVNext(unsigned);
  return !budgetUsageExceedsLimits(usage, profile.budget, profile);
}

function optionalByAdmissionPriority(
  candidates: readonly ExactSourceCandidate[],
) {
  return [...candidates].sort(
    (left, right) =>
      lanePriority[left.selectionLane] - lanePriority[right.selectionLane] ||
      compareSourceOrder(right.order, left.order),
  );
}

function selectQuotaMinimums(
  options: CompileModelInputVNextOptions,
  profile: ModelInputVNextTaskProfile,
  prioritizedOptional: readonly ExactSourceCandidate[],
  selectedIds: Set<string>,
): boolean {
  const selected = () =>
    chronologicalSelection(options.candidates, selectedIds);

  const search = (): boolean => {
    const unsatisfiedQuota = profile.sourceQuotas.find(
      (quota) =>
        selected().filter((source) => sourceMatchesFilter(source, quota.filter))
          .length < quota.minItems,
    );
    if (!unsatisfiedQuota) return true;

    for (const candidate of prioritizedOptional) {
      if (
        selectedIds.has(candidate.sourceId) ||
        !sourceMatchesFilter(candidate, unsatisfiedQuota.filter)
      ) {
        continue;
      }
      selectedIds.add(candidate.sourceId);
      if (selectionFits(options, selected(), profile) && search()) {
        return true;
      }
      selectedIds.delete(candidate.sourceId);
    }
    return false;
  };

  return search();
}

function authorityEnvelopeIsValid(
  options: CompileModelInputVNextOptions,
  profile: ModelInputVNextTaskProfile,
): boolean {
  const protectedCurrentState = sealProtectedCurrentState(
    options.authorityFence,
    options.taskState,
  );
  return profileAuthorityFenceIsValid(
    {
      principalScope: options.principalScope,
      causalCutoff: options.causalCutoff,
      protectedCurrentState,
    },
    profile,
  );
}

function currentSourceIsValid(
  options: CompileModelInputVNextOptions,
  profile: ModelInputVNextTaskProfile,
): boolean {
  if (profile.currentSource === "forbidden") {
    return options.currentSourceId === null;
  }
  const current = options.candidates.find(
    (candidate) => candidate.sourceId === options.currentSourceId,
  );
  return (
    options.currentSourceId !== null &&
    current?.origin === "human" &&
    current.requirement === "mandatory" &&
    current.selectionLane === "current_human" &&
    profile.currentSourceAuthorities.some(
      (authority) => authority === current.authority,
    ) &&
    sourceClassFor(current, profile, options.causalCutoff) !== null
  );
}

export function compileModelInputVNext(
  rawOptions: CompileModelInputVNextOptions,
): CompileModelInputVNextResult {
  const options = compileOptionsSchema.parse(rawOptions);
  const profile = modelInputVNextTaskProfiles[options.inputProfileId];
  if (profile.taskId !== options.taskId) {
    return rejection(options, profile, "profile_task_mismatch");
  }
  if (profile.state !== "contract_candidate") {
    return rejection(options, profile, "profile_not_dispatchable");
  }
  if (!authorityEnvelopeIsValid(options, profile)) {
    return rejection(options, profile, "authority_contract_invalid");
  }
  if (options.providerReplayItems.length > 0) {
    return rejection(options, profile, "provider_replay_invalid");
  }
  if (!staticCandidateContractIsValid(options.candidates, profile, options)) {
    return rejection(options, profile, "source_contract_invalid");
  }
  if (!currentSourceIsValid(options, profile)) {
    return rejection(options, profile, "current_source_invalid");
  }

  const evidenceIds = protectedEvidenceIds(options.taskState);
  if (
    [...evidenceIds].some(
      (sourceId) =>
        !options.candidates.some(
          (candidate) => candidate.sourceId === sourceId,
        ),
    )
  ) {
    return rejection(options, profile, "task_state_invalid");
  }

  const omitted: OmittedSource[] = [];
  const required: ExactSourceCandidate[] = [];
  const eligibleOptional: ExactSourceCandidate[] = [];
  for (const candidate of options.candidates) {
    const reason = ineligibilityReason(candidate, profile, options);
    const protectedByTaskState = evidenceIds.has(candidate.sourceId);
    if (
      reason &&
      (candidate.requirement === "mandatory" || protectedByTaskState)
    ) {
      return rejection(options, profile, "mandatory_source_ineligible");
    }
    if (reason) {
      omitted.push({ sourceId: candidate.sourceId, reason });
    } else if (candidate.requirement === "mandatory" || protectedByTaskState) {
      required.push(candidate);
    } else {
      eligibleOptional.push(candidate);
    }
  }

  const selectedIds = new Set(required.map((source) => source.sourceId));
  const selected = () =>
    chronologicalSelection(options.candidates, selectedIds);
  if (!selectionFits(options, selected(), profile)) {
    return rejection(options, profile, "mandatory_budget_overflow");
  }

  const prioritizedOptional = optionalByAdmissionPriority(eligibleOptional);
  if (
    !selectQuotaMinimums(options, profile, prioritizedOptional, selectedIds)
  ) {
    return rejection(options, profile, "quota_requirement_unmet");
  }

  for (const candidate of prioritizedOptional) {
    if (selectedIds.has(candidate.sourceId)) continue;
    selectedIds.add(candidate.sourceId);
    if (!selectionFits(options, selected(), profile)) {
      selectedIds.delete(candidate.sourceId);
      omitted.push({
        sourceId: candidate.sourceId,
        reason: "optional_budget_exhausted",
      });
    }
  }

  const finalSelection = selected();
  if (finalSelection.length < profile.minimumExactSources) {
    return rejection(options, profile, "minimum_source_requirement");
  }

  const unsigned = toUnsignedInput(options, finalSelection);
  if (
    !taskStateSemanticsAreValid({
      inputProfileId: unsigned.inputProfileId,
      currentSourceId: unsigned.currentSourceId,
      exactSources: unsigned.exactSources,
      protectedCurrentState: unsigned.protectedCurrentState,
    })
  ) {
    return rejection(options, profile, "task_state_invalid");
  }

  const hasBudgetOmission = omitted.some(
    (source) => source.reason === "optional_budget_exhausted",
  );
  const fallback = hasBudgetOmission
    ? ({
        kind: "bounded_exact",
        reason: "optional_exact_budget_exhausted",
      } as const)
    : ({ kind: "none" } as const);
  const receiptDetails = {
    receiptVersion: modelInputVNextSelectionReceiptVersion,
    inputContractVersion: modelInputVNextContractVersion,
    taskId: options.taskId,
    inputProfileId: options.inputProfileId,
    operationId: options.operationId,
    selectedSourceCount: finalSelection.length,
    omittedSourceCount: omitted.length,
    omittedReplayItemCount: 0 as const,
    privateDetails: privateDetails(profile, finalSelection, omitted),
    fallback,
    rejectionReason: null,
  };

  if (unsigned.executionDisposition === "resolved_contract_candidate") {
    const input = buildResolvedContractCandidateModelInputVNext(unsigned);
    const receipt =
      omitted.length > 0
        ? resolvedSelectedWithOmissionsReceiptSchema.parse({
            ...receiptDetails,
            decision: "selected_with_omissions",
            sourceDerivedContinuityCeiling:
              input.sourceDerivedContinuityCeiling,
            executionContinuityDisposition:
              input.executionContinuityDisposition,
            authorityInputHash: input.authorityInputHash,
            providerProjectionHash: input.providerProjectionHash,
            budgetUsage: receiptBudgetUsage(profile, input.budget.usage),
          })
        : resolvedSelectedReceiptSchema.parse({
            ...receiptDetails,
            decision: "selected",
            sourceDerivedContinuityCeiling:
              input.sourceDerivedContinuityCeiling,
            executionContinuityDisposition:
              input.executionContinuityDisposition,
            authorityInputHash: input.authorityInputHash,
            providerProjectionHash: input.providerProjectionHash,
            budgetUsage: receiptBudgetUsage(profile, input.budget.usage),
          });
    return { status: "accepted", input, receipt };
  }

  const candidate = buildShadowOnlyModelInputVNext(unsigned);
  const receipt =
    omitted.length > 0
      ? shadowSelectedWithOmissionsReceiptSchema.parse({
          ...receiptDetails,
          decision: "selected_shadow_only_with_omissions",
          sourceDerivedContinuityCeiling:
            candidate.sourceDerivedContinuityCeiling,
          executionContinuityDisposition:
            candidate.executionContinuityDisposition,
          authorityInputHash: candidate.authorityInputHash,
          providerProjectionHash: null,
          budgetUsage: receiptBudgetUsage(profile, candidate.budget.usage),
        })
      : shadowSelectedReceiptSchema.parse({
          ...receiptDetails,
          decision: "selected_shadow_only",
          sourceDerivedContinuityCeiling:
            candidate.sourceDerivedContinuityCeiling,
          executionContinuityDisposition:
            candidate.executionContinuityDisposition,
          authorityInputHash: candidate.authorityInputHash,
          providerProjectionHash: null,
          budgetUsage: receiptBudgetUsage(profile, candidate.budget.usage),
        });
  return { status: "accepted_shadow_only", candidate, receipt };
}

export const fictionalScopeDigest = sha256Utf8(
  "fictional-model-input-vnext-scope",
);

export type { ModelInputVNextProfileId, AuthorityFence };
