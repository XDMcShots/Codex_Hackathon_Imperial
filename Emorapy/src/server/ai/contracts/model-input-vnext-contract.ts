import { z } from "zod";

import {
  canonicalSourceAuthorities,
  continuityEligibilityCeilings,
  continuityPropagationModes,
  exactSourceSelectionLanes,
  modelInputVNextBudgetVersion,
  modelInputVNextContractVersion,
  modelInputVNextProfileIds,
  modelInputVNextTaskProfiles,
  neutralSpeakerSlots,
  type ModelInputBudgetLimits,
  type ContinuityPropagation,
  type ModelInputVNextProfileId,
  type ModelInputVNextSourceClass,
  type ModelInputVNextSourceFilter,
  type ModelInputVNextTaskProfile,
} from "@/server/ai/contracts/model-input-vnext-task-profiles";
import {
  canonicalDigest,
  canonicalJson,
  causalCutoffSchema,
  isWellFormedUnicode,
  sha256Schema,
  sha256Utf8,
  sourceIdSchema,
  versionIdSchema,
  type CausalCutoff,
} from "@/server/ai/contracts/model-input-vnext-primitives";
import { providerReplayItemReferenceSchema } from "@/server/ai/contracts/model-input-vnext-replay";
import {
  modelInputVNextTaskStateSchema,
  type ModelInputVNextTaskState,
} from "@/server/ai/contracts/model-input-vnext-task-state";
import { modelTaskIds } from "@/server/ai/contracts/task-registry";

const sourceOrderSchema = z
  .object({
    causalOrdinal: z.number().int().nonnegative(),
    phase: z.enum(["human", "assistant", "governed"]),
    stableId: sourceIdSchema,
  })
  .strict();

const futureUseStatusSchema = z.enum([
  "eligible",
  "withdrawn",
  "deleted_or_ineligible",
  "legacy_unknown",
]);

export const sourceAuthorityBindingVersion =
  "source_authority_binding.v2" as const;
export const protectedStateHashVersion = "protected_state_hash.v4" as const;
export const authorityInputHashVersion = "authority_input_hash.v4" as const;
export const providerProjectionHashVersion =
  "provider_projection_hash.v2" as const;

export const principalScopeSchema = z
  .object({
    kind: z.enum(["owner_private", "case_shared"]),
    scopeDigest: sha256Schema,
  })
  .strict();

export type ModelInputPrincipalScope = z.infer<typeof principalScopeSchema>;

export const sourceAuthorityFenceSchema = z
  .object({
    authorityVersion: z.number().int().positive(),
    lifecycleVersion: z.number().int().nonnegative(),
    correctionVersion: z.number().int().nonnegative(),
    safetyVersion: z.number().int().nonnegative(),
    participantSetVersion: z.number().int().positive().nullable(),
    continuityEpoch: z.number().int().nonnegative(),
    eligibilityEpoch: z.number().int().nonnegative(),
    contextSegmentDigest: sha256Schema.nullable(),
    contextStatus: z.enum(["active", "paused", "closed", "safety_hold"]),
    charterMode: z
      .enum(["listen", "mention", "guide", "coaching", "structured"])
      .nullable(),
  })
  .strict();

export const resolvedContinuityEligibilitySchema = z
  .object({
    status: z.literal("resolved"),
    ceiling: z.enum(continuityEligibilityCeilings),
    policyVersion: versionIdSchema,
  })
  .strict();

export const unresolvedContinuityEligibilitySchema = z
  .object({
    status: z.literal("unresolved"),
    ceiling: z.null(),
    policyVersion: z.null(),
    reason: z.literal("verified_continuity_eligibility_unavailable"),
  })
  .strict();

export const continuityEligibilitySchema = z.discriminatedUnion("status", [
  resolvedContinuityEligibilitySchema,
  unresolvedContinuityEligibilitySchema,
]);

export const resolvedAuthorityFenceSchema = z
  .object({
    source: sourceAuthorityFenceSchema,
    continuityEligibility: resolvedContinuityEligibilitySchema,
  })
  .strict();

export const unresolvedExactShadowOnlyAuthorityFenceSchema = z
  .object({
    source: sourceAuthorityFenceSchema,
    continuityEligibility: unresolvedContinuityEligibilitySchema,
  })
  .strict();

export const authorityFenceSchema = z.union([
  resolvedAuthorityFenceSchema,
  unresolvedExactShadowOnlyAuthorityFenceSchema,
]);

export type SourceAuthorityFence = z.infer<typeof sourceAuthorityFenceSchema>;
export type ResolvedContinuityEligibility = z.infer<
  typeof resolvedContinuityEligibilitySchema
>;
export type UnresolvedContinuityEligibility = z.infer<
  typeof unresolvedContinuityEligibilitySchema
>;
export type ContinuityEligibility = z.infer<typeof continuityEligibilitySchema>;
export type ResolvedAuthorityFence = z.infer<
  typeof resolvedAuthorityFenceSchema
>;
export type UnresolvedExactShadowOnlyAuthorityFence = z.infer<
  typeof unresolvedExactShadowOnlyAuthorityFenceSchema
>;
export type AuthorityFence = z.infer<typeof authorityFenceSchema>;

export const sourceAuthorityBindingSchema = z
  .object({
    bindingVersion: z.literal(sourceAuthorityBindingVersion),
    bindingDigest: sha256Schema,
    principalScopeKind: z.enum(["owner_private", "case_shared"]),
    principalScopeDigest: sha256Schema,
    authorityVersion: z.number().int().positive(),
    eligibilityEpoch: z.number().int().nonnegative(),
  })
  .strict();

export type SourceAuthorityBinding = z.infer<
  typeof sourceAuthorityBindingSchema
>;

const dependencyItemSchema = z
  .object({
    sourceId: sourceIdSchema,
    sourceVersion: z.number().int().positive(),
    contentHash: sha256Schema,
    futureUseStatus: futureUseStatusSchema,
  })
  .strict();

const dependencyClosureBaseSchema = z
  .object({
    resolutionVersion: z.number().int().positive(),
    authorityBinding: sourceAuthorityBindingSchema,
    status: z.enum(["complete", "incomplete_or_unknown"]),
    dependencies: z.array(dependencyItemSchema).max(64),
    closureDigest: sha256Schema,
  })
  .strict();

type DependencyClosureBase = z.infer<typeof dependencyClosureBaseSchema>;

function dependencyClosureDigestFields(
  closure: Omit<DependencyClosureBase, "closureDigest">,
) {
  return closure;
}

export const dependencyClosureSchema = dependencyClosureBaseSchema.superRefine(
  (closure, context) => {
    const ids = new Set<string>();
    for (const [index, dependency] of closure.dependencies.entries()) {
      if (ids.has(dependency.sourceId)) {
        context.addIssue({
          code: "custom",
          path: ["dependencies", index, "sourceId"],
          message: "Dependency closure source IDs must be unique.",
        });
      }
      ids.add(dependency.sourceId);
      const previous = closure.dependencies[index - 1];
      if (previous && previous.sourceId >= dependency.sourceId) {
        context.addIssue({
          code: "custom",
          path: ["dependencies", index],
          message: "Dependency closure must have a stable source-ID order.",
        });
      }
    }
    const { closureDigest, ...unsigned } = closure;
    if (
      closureDigest !== canonicalDigest(dependencyClosureDigestFields(unsigned))
    ) {
      context.addIssue({
        code: "custom",
        path: ["closureDigest"],
        message: "Dependency closure digest does not match its metadata.",
      });
    }
  },
);

export type DependencyClosure = z.infer<typeof dependencyClosureSchema>;

export function sealDependencyClosure(
  closure: Omit<DependencyClosureBase, "closureDigest">,
): DependencyClosure {
  return dependencyClosureSchema.parse({
    ...closure,
    closureDigest: canonicalDigest(dependencyClosureDigestFields(closure)),
  });
}

const compatibilityBaseSchema = z
  .object({
    inputContractVersion: z.literal(modelInputVNextContractVersion),
    taskId: z.enum(modelTaskIds),
    inputProfileId: z.enum(modelInputVNextProfileIds),
    taskVersion: versionIdSchema,
    promptVersion: versionIdSchema,
    schemaVersion: versionIdSchema,
    purpose: versionIdSchema,
    providerExecutionProfile: z.discriminatedUnion("status", [
      z
        .object({
          status: z.literal("unresolved"),
          profileDigest: z.null(),
        })
        .strict(),
      z
        .object({
          status: z.literal("resolved"),
          profileDigest: sha256Schema,
        })
        .strict(),
    ]),
    compatibilityDigest: sha256Schema,
  })
  .strict();

type CompatibilityBase = z.infer<typeof compatibilityBaseSchema>;

function compatibilityDigestFields(
  compatibility: Omit<CompatibilityBase, "compatibilityDigest">,
) {
  return {
    inputContractVersion: compatibility.inputContractVersion,
    taskId: compatibility.taskId,
    inputProfileId: compatibility.inputProfileId,
    taskVersion: compatibility.taskVersion,
    promptVersion: compatibility.promptVersion,
    schemaVersion: compatibility.schemaVersion,
    purpose: compatibility.purpose,
    providerExecutionProfile: {
      status: compatibility.providerExecutionProfile.status,
      profileDigest: compatibility.providerExecutionProfile.profileDigest,
    },
  };
}

export const modelInputCompatibilitySchema =
  compatibilityBaseSchema.superRefine((compatibility, context) => {
    const { compatibilityDigest, ...unsigned } = compatibility;
    if (
      compatibilityDigest !==
      canonicalDigest(compatibilityDigestFields(unsigned))
    ) {
      context.addIssue({
        code: "custom",
        path: ["compatibilityDigest"],
        message: "Compatibility digest does not match its registry preimage.",
      });
    }
  });

export type ModelInputCompatibility = z.infer<
  typeof modelInputCompatibilitySchema
>;

export function unresolvedCompatibilityForProfile(
  inputProfileId: ModelInputVNextProfileId,
): ModelInputCompatibility {
  const profile = modelInputVNextTaskProfiles[inputProfileId];
  const unsigned = {
    inputContractVersion: modelInputVNextContractVersion,
    taskId: profile.taskId,
    inputProfileId,
    taskVersion: profile.taskConfiguration.taskVersion,
    promptVersion: profile.taskConfiguration.promptVersion,
    schemaVersion: profile.taskConfiguration.schemaVersion,
    purpose: profile.taskConfiguration.purpose,
    providerExecutionProfile: {
      status: "unresolved" as const,
      profileDigest: null,
    },
  };
  return modelInputCompatibilitySchema.parse({
    ...unsigned,
    compatibilityDigest: canonicalDigest(compatibilityDigestFields(unsigned)),
  });
}

export function resolvedCompatibilityForProfile(
  inputProfileId: ModelInputVNextProfileId,
  profileDigest: string,
): ModelInputCompatibility {
  const profile = modelInputVNextTaskProfiles[inputProfileId];
  const unsigned = {
    inputContractVersion: modelInputVNextContractVersion,
    taskId: profile.taskId,
    inputProfileId,
    taskVersion: profile.taskConfiguration.taskVersion,
    promptVersion: profile.taskConfiguration.promptVersion,
    schemaVersion: profile.taskConfiguration.schemaVersion,
    purpose: profile.taskConfiguration.purpose,
    providerExecutionProfile: {
      status: "resolved" as const,
      profileDigest,
    },
  };
  return modelInputCompatibilitySchema.parse({
    ...unsigned,
    compatibilityDigest: canonicalDigest(compatibilityDigestFields(unsigned)),
  });
}

const historicalAiSchema = z
  .object({
    classification: z.literal("non_evidentiary"),
    producingCompatibility: modelInputCompatibilitySchema,
  })
  .strict();

const exactSourceManifestItemSchema = z
  .object({
    sourceId: sourceIdSchema,
    sourceVersion: z.number().int().positive(),
    sourceClassId: versionIdSchema,
    usePurpose: versionIdSchema,
    authority: z.enum(canonicalSourceAuthorities),
    speaker: z.enum(neutralSpeakerSlots),
    origin: z.enum(["human", "governed", "ai"]),
    requirement: z.enum(["mandatory", "optional"]),
    selectionLane: z.enum(exactSourceSelectionLanes),
    order: sourceOrderSchema,
    temporalPosition: causalCutoffSchema,
    contentHash: sha256Schema,
    mayUseNow: z.boolean(),
    continuityPropagation: z.enum(continuityPropagationModes),
    authorityBinding: sourceAuthorityBindingSchema,
    futureUseStatus: futureUseStatusSchema,
    dependencyClosure: dependencyClosureSchema,
    historicalAi: historicalAiSchema.nullable(),
  })
  .strict();

const exactSourceTextSchema = z
  .string()
  .min(1)
  .max(48_000)
  .refine(isWellFormedUnicode, {
    message: "Exact source text must contain well-formed Unicode.",
  });

const exactSourceContentItemSchema = z
  .object({
    sourceId: sourceIdSchema,
    text: exactSourceTextSchema,
  })
  .strict();

const protectedCurrentStateBaseSchema = z
  .object({
    authorityFence: authorityFenceSchema,
    taskState: modelInputVNextTaskStateSchema,
    stateDigest: sha256Schema,
  })
  .strict();

function principalScopeFields(scope: ModelInputPrincipalScope) {
  return {
    kind: scope.kind,
    scopeDigest: scope.scopeDigest,
  };
}

function sourceAuthorityFenceFields(fence: SourceAuthorityFence) {
  return {
    authorityVersion: fence.authorityVersion,
    lifecycleVersion: fence.lifecycleVersion,
    correctionVersion: fence.correctionVersion,
    safetyVersion: fence.safetyVersion,
    participantSetVersion: fence.participantSetVersion,
    continuityEpoch: fence.continuityEpoch,
    eligibilityEpoch: fence.eligibilityEpoch,
    contextSegmentDigest: fence.contextSegmentDigest,
    contextStatus: fence.contextStatus,
    charterMode: fence.charterMode,
  };
}

function continuityEligibilityFields(eligibility: ContinuityEligibility) {
  if (eligibility.status === "resolved") {
    return {
      status: eligibility.status,
      ceiling: eligibility.ceiling,
      policyVersion: eligibility.policyVersion,
    };
  }
  return {
    status: eligibility.status,
    ceiling: eligibility.ceiling,
    policyVersion: eligibility.policyVersion,
    reason: eligibility.reason,
  };
}

function stateDigestFields(
  authorityFence: AuthorityFence,
  taskState: ModelInputVNextTaskState,
) {
  return {
    domain: "emorapy.model_input.protected_state.v4",
    version: protectedStateHashVersion,
    payload: {
      sourceAuthorityFence: sourceAuthorityFenceFields(authorityFence.source),
      continuityEligibility: continuityEligibilityFields(
        authorityFence.continuityEligibility,
      ),
      taskState,
    },
  };
}

function validateProtectedCurrentState(
  state: z.infer<typeof protectedCurrentStateBaseSchema>,
  context: z.RefinementCtx,
) {
  if (
    state.stateDigest !==
    canonicalDigest(stateDigestFields(state.authorityFence, state.taskState))
  ) {
    context.addIssue({
      code: "custom",
      path: ["stateDigest"],
      message: "Protected state digest does not match its authority input.",
    });
  }
}

export const protectedCurrentStateSchema =
  protectedCurrentStateBaseSchema.superRefine(validateProtectedCurrentState);

export const resolvedProtectedCurrentStateSchema = z
  .object({
    authorityFence: resolvedAuthorityFenceSchema,
    taskState: modelInputVNextTaskStateSchema,
    stateDigest: sha256Schema,
  })
  .strict()
  .superRefine(validateProtectedCurrentState);

export const shadowOnlyProtectedCurrentStateSchema = z
  .object({
    authorityFence: unresolvedExactShadowOnlyAuthorityFenceSchema,
    taskState: modelInputVNextTaskStateSchema,
    stateDigest: sha256Schema,
  })
  .strict()
  .superRefine(validateProtectedCurrentState);

export type ProtectedCurrentState = z.infer<typeof protectedCurrentStateSchema>;
export type ResolvedProtectedCurrentState = z.infer<
  typeof resolvedProtectedCurrentStateSchema
>;
export type ShadowOnlyProtectedCurrentState = z.infer<
  typeof shadowOnlyProtectedCurrentStateSchema
>;

export function sealProtectedCurrentState(
  authorityFence: ResolvedAuthorityFence,
  taskState: ModelInputVNextTaskState,
): ResolvedProtectedCurrentState;
export function sealProtectedCurrentState(
  authorityFence: UnresolvedExactShadowOnlyAuthorityFence,
  taskState: ModelInputVNextTaskState,
): ShadowOnlyProtectedCurrentState;
export function sealProtectedCurrentState(
  authorityFence: AuthorityFence,
  taskState: ModelInputVNextTaskState,
): ProtectedCurrentState;
export function sealProtectedCurrentState(
  authorityFence: AuthorityFence,
  taskState: ModelInputVNextTaskState,
): ProtectedCurrentState {
  return protectedCurrentStateSchema.parse({
    authorityFence,
    taskState,
    stateDigest: canonicalDigest(stateDigestFields(authorityFence, taskState)),
  });
}

function sourceAuthorityBindingDigestFields(
  principalScope: ModelInputPrincipalScope,
  sourceAuthorityFence: SourceAuthorityFence,
) {
  return {
    domain: "emorapy.model_input.source_authority_binding.v2",
    version: sourceAuthorityBindingVersion,
    payload: {
      principalScope: principalScopeFields(principalScope),
      sourceAuthorityFence: sourceAuthorityFenceFields(sourceAuthorityFence),
    },
  };
}

export function sourceAuthorityBindingFor(
  principalScope: ModelInputPrincipalScope,
  sourceAuthorityFence: SourceAuthorityFence,
): SourceAuthorityBinding {
  const parsedScope = principalScopeSchema.parse(principalScope);
  const parsedFence = sourceAuthorityFenceSchema.parse(sourceAuthorityFence);
  return sourceAuthorityBindingSchema.parse({
    bindingVersion: sourceAuthorityBindingVersion,
    bindingDigest: canonicalDigest(
      sourceAuthorityBindingDigestFields(parsedScope, parsedFence),
    ),
    principalScopeKind: parsedScope.kind,
    principalScopeDigest: parsedScope.scopeDigest,
    authorityVersion: parsedFence.authorityVersion,
    eligibilityEpoch: parsedFence.eligibilityEpoch,
  });
}

const outputReservationSchema = z
  .object({
    primaryTokens: z.number().int().nonnegative(),
    registeredRecoveryTokens: z.number().int().nonnegative().nullable(),
    admissionReservationTokens: z.number().int().nonnegative(),
  })
  .strict();

const budgetLimitsSchema = z
  .object({
    maxExactSources: z.number().int().nonnegative(),
    maxProviderReplayItems: z.number().int().nonnegative(),
    maxProviderReplayCanonicalBytes: z.number().int().nonnegative(),
    maxProviderReplayEstimatedTokens: z.number().int().nonnegative(),
    maxInputItems: z.number().int().nonnegative(),
    maxSerializedUtf8Bytes: z.number().int().nonnegative(),
    maxTextUtf8Bytes: z.number().int().nonnegative(),
    maxTextCodePoints: z.number().int().nonnegative(),
    maxTextUtf16CodeUnits: z.number().int().nonnegative(),
    maxEstimatedInputTokens: z.number().int().nonnegative(),
    maxExactInputTokens: z.number().int().nonnegative(),
    reservedInstructionTokens: z.number().int().nonnegative(),
    outputReservation: outputReservationSchema,
  })
  .strict();

export const unavailableExactTokenMeasurementSchema = z
  .object({ status: z.literal("unavailable"), value: z.null() })
  .strict();

export const measuredExactTokenMeasurementSchema = z
  .object({
    status: z.literal("measured"),
    value: z.number().int().nonnegative(),
    counterProfileDigest: sha256Schema,
    countedProjectionHash: sha256Schema,
  })
  .strict();

export const exactTokenMeasurementSchema = z.discriminatedUnion("status", [
  unavailableExactTokenMeasurementSchema,
  measuredExactTokenMeasurementSchema,
]);

const sourceGroupUsageSchema = z
  .object({
    groupId: versionIdSchema,
    itemCount: z.number().int().nonnegative(),
    textUtf16CodeUnits: z.number().int().nonnegative(),
    estimatedTokens: z.number().int().nonnegative(),
  })
  .strict();

export const budgetUsageSchema = z
  .object({
    exactSourceCount: z.number().int().nonnegative(),
    providerReplayItemCount: z.number().int().nonnegative(),
    providerReplayCanonicalBytes: z.number().int().nonnegative(),
    providerReplayEstimatedTokens: z.number().int().nonnegative(),
    inputItemCount: z.number().int().nonnegative(),
    serializedUtf8Bytes: z.number().int().nonnegative(),
    textUtf8Bytes: z.number().int().nonnegative(),
    textCodePoints: z.number().int().nonnegative(),
    textUtf16CodeUnits: z.number().int().nonnegative(),
    estimatedInputTokens: z.number().int().nonnegative(),
    exactInputTokens: exactTokenMeasurementSchema,
    reservedInstructionTokens: z.number().int().nonnegative(),
    outputReservation: outputReservationSchema,
    sourceGroups: z.array(sourceGroupUsageSchema).max(16),
  })
  .strict();

const modelInputBudgetSchema = z
  .object({
    budgetVersion: z.literal(modelInputVNextBudgetVersion),
    inputProfileId: z.enum(modelInputVNextProfileIds),
    limits: budgetLimitsSchema,
    usage: budgetUsageSchema,
  })
  .strict();

const shadowOnlyBudgetUsageSchema = budgetUsageSchema
  .extend({ exactInputTokens: unavailableExactTokenMeasurementSchema })
  .strict();

const shadowOnlyModelInputBudgetSchema = z
  .object({
    budgetVersion: z.literal(modelInputVNextBudgetVersion),
    inputProfileId: z.enum(modelInputVNextProfileIds),
    limits: budgetLimitsSchema,
    usage: shadowOnlyBudgetUsageSchema,
  })
  .strict();

const exactSourcesSchema = z
  .object({
    manifest: z.array(exactSourceManifestItemSchema).max(32),
    content: z.array(exactSourceContentItemSchema).max(32),
  })
  .strict();

const modelInputVNextCommonShape = {
  inputContractVersion: z.literal(modelInputVNextContractVersion),
  taskId: z.enum(modelTaskIds),
  inputProfileId: z.enum(modelInputVNextProfileIds),
  operationId: z.uuid(),
  principalScope: principalScopeSchema,
  purpose: versionIdSchema,
  locale: z.literal("en"),
  compatibility: modelInputCompatibilitySchema,
  causalCutoff: causalCutoffSchema,
  exactSources: exactSourcesSchema,
  currentSourceId: sourceIdSchema.nullable(),
  sourceDerivedContinuityCeiling: z.enum(continuityPropagationModes),
  authorityInputHash: sha256Schema,
} as const;

const resolvedContractCandidateModelInputVNextBaseSchema = z
  .object({
    ...modelInputVNextCommonShape,
    executionDisposition: z.literal("resolved_contract_candidate"),
    executionContinuityDisposition: z.literal("requires_operation_admission"),
    providerReplayItems: z.array(providerReplayItemReferenceSchema).max(64),
    protectedCurrentState: resolvedProtectedCurrentStateSchema,
    budget: modelInputBudgetSchema,
    providerProjectionHash: sha256Schema,
  })
  .strict();

const shadowOnlyModelInputVNextBaseSchema = z
  .object({
    ...modelInputVNextCommonShape,
    taskId: z.literal("AI-PRI-CONVERSE-001"),
    inputProfileId: z.literal("private_conversation_v3"),
    principalScope: z
      .object({
        kind: z.literal("owner_private"),
        scopeDigest: sha256Schema,
      })
      .strict(),
    purpose: z.literal("private_conversation"),
    causalCutoff: z
      .object({
        kind: z.literal("private_trigger_ordinal"),
        value: z.number().int().nonnegative(),
      })
      .strict(),
    currentSourceId: sourceIdSchema,
    executionDisposition: z.literal("shadow_only"),
    executionContinuityDisposition: z.literal("prohibited_shadow_only"),
    providerReplayItems: z.tuple([]),
    protectedCurrentState: shadowOnlyProtectedCurrentStateSchema,
    budget: shadowOnlyModelInputBudgetSchema,
    providerProjectionHash: z.null(),
  })
  .strict();

export const unhashedResolvedContractCandidateModelInputVNextSchema =
  resolvedContractCandidateModelInputVNextBaseSchema.omit({
    budget: true,
    authorityInputHash: true,
    providerProjectionHash: true,
  });

export const unhashedShadowOnlyModelInputVNextSchema =
  shadowOnlyModelInputVNextBaseSchema.omit({
    budget: true,
    authorityInputHash: true,
    providerProjectionHash: true,
  });

export const unhashedModelInputVNextSchema = z.discriminatedUnion(
  "executionDisposition",
  [
    unhashedResolvedContractCandidateModelInputVNextSchema,
    unhashedShadowOnlyModelInputVNextSchema,
  ],
);

const modelInputVNextBaseSchema = z.discriminatedUnion("executionDisposition", [
  resolvedContractCandidateModelInputVNextBaseSchema,
  shadowOnlyModelInputVNextBaseSchema,
]);

export type ResolvedContractCandidateModelInputVNext = z.infer<
  typeof resolvedContractCandidateModelInputVNextBaseSchema
>;
export type ShadowOnlyModelInputVNext = z.infer<
  typeof shadowOnlyModelInputVNextBaseSchema
>;
export type ModelInputVNext = z.infer<typeof modelInputVNextBaseSchema>;
export type UnhashedResolvedContractCandidateModelInputVNext = z.infer<
  typeof unhashedResolvedContractCandidateModelInputVNextSchema
>;
export type UnhashedShadowOnlyModelInputVNext = z.infer<
  typeof unhashedShadowOnlyModelInputVNextSchema
>;
export type UnhashedModelInputVNext = z.infer<
  typeof unhashedModelInputVNextSchema
>;
export type ExactSourceManifestItem = z.infer<
  typeof exactSourceManifestItemSchema
>;
export type ExactTokenMeasurement = z.infer<typeof exactTokenMeasurementSchema>;
export type UnavailableExactTokenMeasurement = z.infer<
  typeof unavailableExactTokenMeasurementSchema
>;

export const exactSourceCandidateSchema = exactSourceManifestItemSchema
  .extend({ text: exactSourceTextSchema })
  .strict();

export type ExactSourceCandidate = z.infer<typeof exactSourceCandidateSchema>;

const phaseOrder = { human: 0, assistant: 1, governed: 2 } as const;
const continuityPropagationRank: Record<ContinuityPropagation, number> = {
  prohibited: 0,
  disposable_only: 1,
  current_segment_only: 2,
  primary: 3,
};

export function continuityPropagationMeet(
  sources: readonly Pick<ExactSourceManifestItem, "continuityPropagation">[],
): ContinuityPropagation {
  return sources.reduce<ContinuityPropagation>(
    (meet, source) =>
      continuityPropagationRank[source.continuityPropagation] <
      continuityPropagationRank[meet]
        ? source.continuityPropagation
        : meet,
    "primary",
  );
}

function continuityPropagationIsWithinProfile(
  propagation: ContinuityPropagation,
  profile: ModelInputVNextTaskProfile,
): boolean {
  return (
    continuityPropagationRank[propagation] <=
    continuityPropagationRank[profile.continuityPropagationCeiling]
  );
}

export function compareSourceOrder(
  left: ExactSourceManifestItem["order"],
  right: ExactSourceManifestItem["order"],
): number {
  return (
    left.causalOrdinal - right.causalOrdinal ||
    phaseOrder[left.phase] - phaseOrder[right.phase] ||
    (left.stableId === right.stableId
      ? 0
      : left.stableId < right.stableId
        ? -1
        : 1)
  );
}

export function temporalRuleMatches(
  sourceClass: ModelInputVNextSourceClass,
  position: CausalCutoff,
  cutoff: CausalCutoff,
): boolean {
  if (position.kind !== cutoff.kind) return false;
  if (sourceClass.temporalRule === "at_cutoff") {
    return position.value === cutoff.value;
  }
  if (sourceClass.temporalRule === "strictly_before_cutoff") {
    return position.value < cutoff.value;
  }
  return position.value <= cutoff.value;
}

export function sourceClassFor(
  item: Pick<
    ExactSourceManifestItem,
    | "sourceClassId"
    | "authority"
    | "origin"
    | "speaker"
    | "requirement"
    | "selectionLane"
    | "continuityPropagation"
    | "order"
    | "temporalPosition"
  >,
  profile: ModelInputVNextTaskProfile,
  cutoff: CausalCutoff,
  enforceTemporal = true,
): ModelInputVNextSourceClass | null {
  return (
    profile.sourceClasses.find(
      (sourceClass) =>
        sourceClass.classId === item.sourceClassId &&
        sourceClass.authority === item.authority &&
        sourceClass.origin === item.origin &&
        sourceClass.speakers.some((speaker) => speaker === item.speaker) &&
        sourceClass.phases.some((phase) => phase === item.order.phase) &&
        sourceClass.selectionLanes.some(
          (lane) => lane === item.selectionLane,
        ) &&
        sourceClass.requirements.some(
          (requirement) => requirement === item.requirement,
        ) &&
        continuityPropagationIsWithinProfile(
          item.continuityPropagation,
          profile,
        ) &&
        (!enforceTemporal ||
          temporalRuleMatches(sourceClass, item.temporalPosition, cutoff)),
    ) ?? null
  );
}

export function sourceMatchesFilter(
  item: ExactSourceManifestItem,
  filter: ModelInputVNextSourceFilter,
): boolean {
  return (
    (!filter.classIds ||
      filter.classIds.some((classId) => classId === item.sourceClassId)) &&
    (!filter.authorities ||
      filter.authorities.some((authority) => authority === item.authority)) &&
    (!filter.origins ||
      filter.origins.some((origin) => origin === item.origin)) &&
    (!filter.speakers ||
      filter.speakers.some((speaker) => speaker === item.speaker)) &&
    (!filter.selectionLanes ||
      filter.selectionLanes.some((lane) => lane === item.selectionLane)) &&
    (!filter.requirements ||
      filter.requirements.some(
        (requirement) => requirement === item.requirement,
      ))
  );
}

function dependencyClosureIsEligible(item: ExactSourceManifestItem): boolean {
  return (
    item.dependencyClosure.status === "complete" &&
    item.dependencyClosure.dependencies.every(
      (dependency) =>
        dependency.futureUseStatus === "eligible" &&
        dependency.sourceId !== item.sourceId,
    )
  );
}

export function sourceDependencyContractIsValid(
  item: ExactSourceManifestItem,
  sourceClass: ModelInputVNextSourceClass,
): boolean {
  if (
    canonicalJson(item.authorityBinding) !==
      canonicalJson(item.dependencyClosure.authorityBinding) ||
    item.dependencyClosure.dependencies.some(
      (dependency) => dependency.sourceId === item.sourceId,
    )
  ) {
    return false;
  }
  return !(
    sourceClass.dependencyPolicy === "complete_nonempty" &&
    item.dependencyClosure.status === "complete" &&
    item.dependencyClosure.dependencies.length === 0
  );
}

export function sourceAuthorityBindingIsValid(
  item: ExactSourceManifestItem,
  principalScope: ModelInputPrincipalScope,
  sourceAuthorityFence: SourceAuthorityFence,
): boolean {
  return (
    canonicalJson(item.authorityBinding) ===
    canonicalJson(
      sourceAuthorityBindingFor(principalScope, sourceAuthorityFence),
    )
  );
}

function expectedCompatibility(
  profile: ModelInputVNextTaskProfile,
): ModelInputCompatibility {
  return unresolvedCompatibilityForProfile(profile.inputProfileId);
}

function compatibilityMatchesRegistry(
  compatibility: ModelInputCompatibility,
  profile: ModelInputVNextTaskProfile,
): boolean {
  const expected = expectedCompatibility(profile);
  return (
    compatibility.inputContractVersion === expected.inputContractVersion &&
    compatibility.taskId === expected.taskId &&
    compatibility.inputProfileId === expected.inputProfileId &&
    compatibility.taskVersion === expected.taskVersion &&
    compatibility.promptVersion === expected.promptVersion &&
    compatibility.schemaVersion === expected.schemaVersion &&
    compatibility.purpose === expected.purpose
  );
}

export function taskStateSemanticsAreValid(
  input: Pick<
    ModelInputVNext,
    | "inputProfileId"
    | "currentSourceId"
    | "exactSources"
    | "protectedCurrentState"
  >,
): boolean {
  const state = input.protectedCurrentState.taskState;
  if (state.inputProfileId !== input.inputProfileId) return false;
  if (state.inputProfileId === "private_conversation_personal_support_v1") {
    return !input.exactSources.manifest.some(
      (source) => source.authority === "owner_private_memory",
    );
  }
  if (!("requestedIntervention" in state)) return true;

  const intervention = state.requestedIntervention;
  const manifestById = new Map(
    input.exactSources.manifest.map((source) => [source.sourceId, source]),
  );
  if ("triggerEvidenceSourceIds" in intervention) {
    const triggerSourceId = intervention.triggerEvidenceSourceIds[0];
    const triggerSource = manifestById.get(triggerSourceId);
    return (
      (state.inputProfileId === "shared_direct_mention_v2" ||
        state.inputProfileId ===
          "shared_direct_mention_relationship_support_v1") &&
      input.currentSourceId !== null &&
      triggerSourceId === input.currentSourceId &&
      intervention.referenceableEvidencePolicy ===
        (state.inputProfileId === "shared_direct_mention_v2"
          ? "selected_exact_human_sources"
          : "selected_exact_evidence_sources") &&
      triggerSource?.authority === "shared_human_message" &&
      triggerSource.origin === "human"
    );
  }

  const evidenceIds = new Set(intervention.evidenceSourceIds);
  const evidenceIsExactHuman =
    evidenceIds.size === intervention.evidenceSourceIds.length &&
    intervention.evidenceSourceIds.every((sourceId) => {
      const source = manifestById.get(sourceId);
      return (
        source?.authority === "shared_human_message" &&
        source.origin === "human"
      );
    });
  if (!evidenceIsExactHuman || input.currentSourceId === null) return false;

  if (state.inputProfileId === "shared_guide_selected_message_v2") {
    return (
      intervention.triggerId === "clarify_fact_perspective_boundary" &&
      intervention.charterRuleId === "guide_selected_message_v1" &&
      intervention.timing === "participant_request" &&
      intervention.allowedModuleOffer === null &&
      intervention.evidenceSourceIds.length === 1 &&
      intervention.evidenceSourceIds[0] === input.currentSourceId
    );
  }
  if (state.inputProfileId === "shared_guide_boundary_v2") {
    return (
      intervention.triggerId !== "explicit_mention" &&
      intervention.charterRuleId === "guide_trigger_v1" &&
      intervention.timing === "conversational_boundary" &&
      intervention.evidenceSourceIds.length === 2 &&
      intervention.evidenceSourceIds.at(-1) === input.currentSourceId &&
      (intervention.triggerId === "offer_perspective_exchange"
        ? intervention.allowedModuleOffer === "perspective_exchange"
        : intervention.allowedModuleOffer === null)
    );
  }
  if (state.inputProfileId === "shared_intervention_direct_frame_v2") {
    return (
      intervention.triggerId === "explicit_mention" &&
      intervention.charterRuleId === "direct_mention_v1" &&
      intervention.timing === "direct_request" &&
      intervention.allowedModuleOffer === null &&
      intervention.evidenceSourceIds.length === 1 &&
      intervention.evidenceSourceIds[0] === input.currentSourceId
    );
  }
  return false;
}

export function referenceableInterventionEvidenceSourceIds(
  input: Pick<ModelInputVNext, "exactSources" | "protectedCurrentState">,
): readonly string[] {
  const state = input.protectedCurrentState.taskState;
  if (!("requestedIntervention" in state)) return [];
  const intervention = state.requestedIntervention;
  if ("evidenceSourceIds" in intervention) {
    return intervention.evidenceSourceIds;
  }
  return input.exactSources.manifest
    .filter(
      (source) =>
        source.authority === "shared_human_message" &&
        source.origin === "human",
    )
    .map((source) => source.sourceId);
}

export function profileAuthorityFenceIsValid(
  input: Readonly<{
    principalScope: ModelInputPrincipalScope;
    causalCutoff: CausalCutoff;
    protectedCurrentState: ProtectedCurrentState;
  }>,
  profile: ModelInputVNextTaskProfile,
): boolean {
  const fence = input.protectedCurrentState.authorityFence;
  const sourceFence = fence.source;
  const participantSetMatches =
    profile.participantSetRule === "required"
      ? sourceFence.participantSetVersion !== null
      : sourceFence.participantSetVersion === null;
  const segmentMatches =
    profile.contextSegmentRule === "required"
      ? sourceFence.contextSegmentDigest !== null
      : profile.contextSegmentRule === "forbidden"
        ? sourceFence.contextSegmentDigest === null
        : true;
  const continuityEligibilityMatches =
    fence.continuityEligibility.status === "resolved"
      ? profile.allowedContinuityEligibilityCeilings.some(
          (ceiling) => ceiling === fence.continuityEligibility.ceiling,
        )
      : profile.inputProfileId === "private_conversation_v3" &&
        profile.unresolvedContinuityEligibilityPolicy === "exact_shadow_only";
  return (
    input.principalScope.kind === profile.scopeKind &&
    input.causalCutoff.kind === profile.cutoffKind &&
    profile.allowedContextStatuses.some(
      (status) => status === sourceFence.contextStatus,
    ) &&
    continuityEligibilityMatches &&
    participantSetMatches &&
    segmentMatches &&
    profile.allowedCharterModes.some((mode) => mode === sourceFence.charterMode)
  );
}

function sourceQuotasAreValid(
  manifest: readonly ExactSourceManifestItem[],
  profile: ModelInputVNextTaskProfile,
): boolean {
  return profile.sourceQuotas.every((quota) => {
    const count = manifest.filter((item) =>
      sourceMatchesFilter(item, quota.filter),
    ).length;
    return count >= quota.minItems && count <= quota.maxItems;
  });
}

function sourceGroupUsage(
  manifest: readonly ExactSourceManifestItem[],
  contentById: ReadonlyMap<string, string>,
  profile: ModelInputVNextTaskProfile,
) {
  return profile.sourceGroupBudgets.map((group) => {
    const matching = manifest.filter((item) =>
      sourceMatchesFilter(item, group.filter),
    );
    return {
      groupId: group.groupId,
      itemCount: matching.length,
      textUtf16CodeUnits: matching.reduce(
        (total, item) => total + (contentById.get(item.sourceId)?.length ?? 0),
        0,
      ),
      estimatedTokens: matching.reduce(
        (total, item) =>
          total +
          Buffer.byteLength(contentById.get(item.sourceId) ?? "", "utf8"),
        0,
      ),
    };
  });
}

function sourceGroupsFit(
  usage: readonly z.infer<typeof sourceGroupUsageSchema>[],
  profile: ModelInputVNextTaskProfile,
): boolean {
  return profile.sourceGroupBudgets.every((limit) => {
    const measured = usage.find((group) => group.groupId === limit.groupId);
    return (
      measured !== undefined &&
      measured.itemCount <= limit.maxItems &&
      measured.textUtf16CodeUnits <= limit.maxUtf16CodeUnits &&
      measured.estimatedTokens <= limit.maxEstimatedTokens
    );
  });
}

type CandidateMeasurementSource = Pick<
  UnhashedModelInputVNext,
  | "taskId"
  | "inputProfileId"
  | "purpose"
  | "locale"
  | "exactSources"
  | "currentSourceId"
  | "providerReplayItems"
  | "protectedCurrentState"
>;

function candidateMeasurementFields(
  input: CandidateMeasurementSource,
  profile: ModelInputVNextTaskProfile,
) {
  return {
    taskId: input.taskId,
    taskVersion: profile.taskConfiguration.taskVersion,
    promptVersion: profile.taskConfiguration.promptVersion,
    schemaVersion: profile.taskConfiguration.schemaVersion,
    purpose: input.purpose,
    locale: input.locale,
    sourceManifest: input.exactSources.manifest.map((source) => ({
      sourceId: source.sourceId,
      sourceVersion: source.sourceVersion,
      authority: source.authority,
      speaker: source.speaker,
      origin: source.origin,
    })),
    content: input.exactSources.content.map((item) => ({
      sourceId: item.sourceId,
      text: item.text,
    })),
    currentSourceId: input.currentSourceId,
    providerReplayItems: input.providerReplayItems,
    currentState: {
      authorityVersion:
        input.protectedCurrentState.authorityFence.source.authorityVersion,
      contextStatus:
        input.protectedCurrentState.authorityFence.source.contextStatus,
      charterMode:
        input.protectedCurrentState.authorityFence.source.charterMode,
    },
    taskState: input.protectedCurrentState.taskState,
    constraints: {
      id: profile.constraintPolicy.id,
      allowedProposedActions: profile.constraintPolicy.allowedProposedActions,
      prohibitedEffects: profile.constraintPolicy.prohibitedEffects,
    },
  };
}

function providerProjectionHashFields(
  input: UnhashedResolvedContractCandidateModelInputVNext,
  profile: ModelInputVNextTaskProfile,
) {
  return {
    domain: "emorapy.model_input.provider_projection.v2",
    version: providerProjectionHashVersion,
    payload: candidateMeasurementFields(input, profile),
  };
}

function providerProjectionHashForParsedInput(
  input: UnhashedResolvedContractCandidateModelInputVNext,
): string {
  return canonicalDigest(
    providerProjectionHashFields(
      input,
      modelInputVNextTaskProfiles[input.inputProfileId],
    ),
  );
}

export function computeProviderProjectionHash(
  input: UnhashedResolvedContractCandidateModelInputVNext,
): string {
  const resolved =
    unhashedResolvedContractCandidateModelInputVNextSchema.parse(input);
  return providerProjectionHashForParsedInput(resolved);
}

function authorityInputFields(input: UnhashedModelInputVNext) {
  return {
    domain: "emorapy.model_input.authority_input.v4",
    version: authorityInputHashVersion,
    payload: {
      inputContractVersion: input.inputContractVersion,
      taskId: input.taskId,
      inputProfileId: input.inputProfileId,
      operationId: input.operationId,
      principalScope: input.principalScope,
      purpose: input.purpose,
      locale: input.locale,
      compatibility: input.compatibility,
      causalCutoff: input.causalCutoff,
      exactSources: input.exactSources,
      currentSourceId: input.currentSourceId,
      sourceDerivedContinuityCeiling: input.sourceDerivedContinuityCeiling,
      executionDisposition: input.executionDisposition,
      executionContinuityDisposition: input.executionContinuityDisposition,
      providerReplayItems: input.providerReplayItems,
      protectedCurrentState: input.protectedCurrentState,
    },
  };
}

function authorityInputHashForParsedInput(
  input: UnhashedModelInputVNext,
): string {
  return canonicalDigest(authorityInputFields(input));
}

export function computeAuthorityInputHash(
  input: UnhashedModelInputVNext,
): string {
  const parsed = unhashedModelInputVNextSchema.parse(input);
  return authorityInputHashForParsedInput(parsed);
}

function measureCandidateModelInputVNext(
  input: UnhashedModelInputVNext,
  exactInputTokens: ExactTokenMeasurement,
) {
  const profile = modelInputVNextTaskProfiles[input.inputProfileId];
  const projection = candidateMeasurementFields(input, profile);
  const providerReplayCanonicalBytes = input.providerReplayItems.reduce(
    (total, item) => total + item.canonicalByteLength,
    0,
  );
  const providerReplayEstimatedTokens = input.providerReplayItems.reduce(
    (total, item) => total + item.estimatedTokens,
    0,
  );
  const serializedUtf8Bytes =
    Buffer.byteLength(canonicalJson(projection), "utf8") +
    providerReplayCanonicalBytes;
  const texts = input.exactSources.content.map((item) => item.text);
  const contentById = new Map(
    input.exactSources.content.map((item) => [item.sourceId, item.text]),
  );
  const supplementalContextItemCount =
    "personalSupportContext" in input.protectedCurrentState.taskState
      ? input.protectedCurrentState.taskState.personalSupportContext.entries
          .length
      : "relationshipSupportContext" in input.protectedCurrentState.taskState
        ? input.protectedCurrentState.taskState.relationshipSupportContext
            .entries.length
        : 0;
  return {
    exactSourceCount: input.exactSources.manifest.length,
    providerReplayItemCount: input.providerReplayItems.length,
    providerReplayCanonicalBytes,
    providerReplayEstimatedTokens,
    inputItemCount:
      input.exactSources.manifest.length +
      input.providerReplayItems.length +
      supplementalContextItemCount +
      1,
    serializedUtf8Bytes,
    textUtf8Bytes: texts.reduce(
      (total, text) => total + Buffer.byteLength(text, "utf8"),
      0,
    ),
    textCodePoints: texts.reduce(
      (total, text) => total + Array.from(text).length,
      0,
    ),
    textUtf16CodeUnits: texts.reduce((total, text) => total + text.length, 0),
    estimatedInputTokens:
      serializedUtf8Bytes +
      providerReplayEstimatedTokens +
      profile.budget.reservedInstructionTokens,
    exactInputTokens,
    reservedInstructionTokens: profile.budget.reservedInstructionTokens,
    outputReservation: profile.budget.outputReservation,
    sourceGroups: sourceGroupUsage(
      input.exactSources.manifest,
      contentById,
      profile,
    ),
  } satisfies z.infer<typeof budgetUsageSchema>;
}

export function measureModelInputVNext(
  input: UnhashedModelInputVNext,
): z.infer<typeof budgetUsageSchema> {
  const parsed = unhashedModelInputVNextSchema.parse(input);
  return measureCandidateModelInputVNext(parsed, {
    status: "unavailable",
    value: null,
  });
}

function unsignedModelInputFields(
  input: ModelInputVNext,
): UnhashedModelInputVNext {
  if (input.executionDisposition === "resolved_contract_candidate") {
    return {
      inputContractVersion: input.inputContractVersion,
      taskId: input.taskId,
      inputProfileId: input.inputProfileId,
      operationId: input.operationId,
      principalScope: input.principalScope,
      purpose: input.purpose,
      locale: input.locale,
      compatibility: input.compatibility,
      causalCutoff: input.causalCutoff,
      exactSources: input.exactSources,
      currentSourceId: input.currentSourceId,
      sourceDerivedContinuityCeiling: input.sourceDerivedContinuityCeiling,
      executionDisposition: input.executionDisposition,
      executionContinuityDisposition: input.executionContinuityDisposition,
      providerReplayItems: input.providerReplayItems,
      protectedCurrentState: input.protectedCurrentState,
    };
  }
  return {
    inputContractVersion: input.inputContractVersion,
    taskId: input.taskId,
    inputProfileId: input.inputProfileId,
    operationId: input.operationId,
    principalScope: input.principalScope,
    purpose: input.purpose,
    locale: input.locale,
    compatibility: input.compatibility,
    causalCutoff: input.causalCutoff,
    exactSources: input.exactSources,
    currentSourceId: input.currentSourceId,
    sourceDerivedContinuityCeiling: input.sourceDerivedContinuityCeiling,
    executionDisposition: input.executionDisposition,
    executionContinuityDisposition: input.executionContinuityDisposition,
    providerReplayItems: input.providerReplayItems,
    protectedCurrentState: input.protectedCurrentState,
  };
}

export function budgetUsageExceedsLimits(
  usage: z.infer<typeof budgetUsageSchema>,
  limits: ModelInputBudgetLimits,
  profile: ModelInputVNextTaskProfile,
): boolean {
  return (
    usage.exactSourceCount > limits.maxExactSources ||
    usage.providerReplayItemCount > limits.maxProviderReplayItems ||
    usage.providerReplayCanonicalBytes >
      limits.maxProviderReplayCanonicalBytes ||
    usage.providerReplayEstimatedTokens >
      limits.maxProviderReplayEstimatedTokens ||
    usage.inputItemCount > limits.maxInputItems ||
    usage.serializedUtf8Bytes > limits.maxSerializedUtf8Bytes ||
    usage.textUtf8Bytes > limits.maxTextUtf8Bytes ||
    usage.textCodePoints > limits.maxTextCodePoints ||
    usage.textUtf16CodeUnits > limits.maxTextUtf16CodeUnits ||
    usage.estimatedInputTokens > limits.maxEstimatedInputTokens ||
    (usage.exactInputTokens.status === "measured" &&
      usage.exactInputTokens.value > limits.maxExactInputTokens) ||
    usage.reservedInstructionTokens !== limits.reservedInstructionTokens ||
    canonicalJson(usage.outputReservation) !==
      canonicalJson(limits.outputReservation) ||
    !sourceGroupsFit(usage.sourceGroups, profile)
  );
}

function addIssue(
  context: z.RefinementCtx,
  path: PropertyKey[],
  message: string,
) {
  context.addIssue({ code: "custom", path, message });
}

export const modelInputVNextSchema = modelInputVNextBaseSchema.superRefine(
  (input, context) => {
    const profile = modelInputVNextTaskProfiles[input.inputProfileId];
    const manifest = input.exactSources.manifest;
    const content = input.exactSources.content;
    if (profile.state !== "contract_candidate") {
      addIssue(context, ["inputProfileId"], "Profile is not dispatchable.");
    }
    if (
      input.taskId !== profile.taskId ||
      input.purpose !== profile.taskConfiguration.purpose
    ) {
      addIssue(
        context,
        ["taskId"],
        "Task identity does not match the registered input profile.",
      );
    }
    if (!compatibilityMatchesRegistry(input.compatibility, profile)) {
      addIssue(
        context,
        ["compatibility"],
        "Compatibility does not match current registry truth.",
      );
    }
    if (
      input.executionDisposition === "shadow_only" &&
      input.compatibility.providerExecutionProfile.status !== "unresolved"
    ) {
      addIssue(
        context,
        ["compatibility", "providerExecutionProfile"],
        "Shadow-only input cannot bind a resolved provider execution profile.",
      );
    }
    if (!profileAuthorityFenceIsValid(input, profile)) {
      addIssue(
        context,
        ["protectedCurrentState", "authorityFence"],
        "Scope, cutoff, lifecycle, continuity eligibility, participant, segment, or charter authority is invalid.",
      );
    }
    if (!taskStateSemanticsAreValid(input)) {
      addIssue(
        context,
        ["protectedCurrentState", "taskState"],
        "Task state does not match its registered input profile or exact evidence.",
      );
    }
    if (manifest.length !== content.length) {
      addIssue(
        context,
        ["exactSources"],
        "Exact source manifest and content lengths must match.",
      );
    }

    const manifestIds = new Set<string>();
    const contentIds = new Set<string>();
    manifest.forEach((item, index) => {
      const contentItem = content[index];
      if (manifestIds.has(item.sourceId)) {
        addIssue(
          context,
          ["exactSources", "manifest", index, "sourceId"],
          "Exact source manifest IDs must be unique.",
        );
      }
      manifestIds.add(item.sourceId);
      if (contentItem?.sourceId !== item.sourceId) {
        addIssue(
          context,
          ["exactSources", "content", index, "sourceId"],
          "Exact source manifest and content must have the same order.",
        );
      }
      if (contentItem && sha256Utf8(contentItem.text) !== item.contentHash) {
        addIssue(
          context,
          ["exactSources", "manifest", index, "contentHash"],
          "Exact source content hash does not match its content.",
        );
      }
      if (
        item.order.stableId !== item.sourceId ||
        item.order.causalOrdinal !== item.temporalPosition.value
      ) {
        addIssue(
          context,
          ["exactSources", "manifest", index, "order"],
          "Source order must bind its stable ID and causal position.",
        );
      }
      if (
        item.usePurpose !== input.purpose ||
        !item.mayUseNow ||
        !sourceAuthorityBindingIsValid(
          item,
          input.principalScope,
          input.protectedCurrentState.authorityFence.source,
        )
      ) {
        addIssue(
          context,
          ["exactSources", "manifest", index, "authorityBinding"],
          "Selected source use, purpose, scope, or authority resolution is stale or invalid.",
        );
      }
      const sourceClass = sourceClassFor(item, profile, input.causalCutoff);
      if (!sourceClass || !sourceDependencyContractIsValid(item, sourceClass)) {
        addIssue(
          context,
          ["exactSources", "manifest", index, "sourceClassId"],
          "Source does not match one complete profile-owned source class.",
        );
      }
      if (
        item.futureUseStatus !== "eligible" ||
        !dependencyClosureIsEligible(item)
      ) {
        addIssue(
          context,
          ["exactSources", "manifest", index, "futureUseStatus"],
          "Selected sources and their complete dependency closure must remain eligible.",
        );
      }
      if (
        item.origin === "ai" &&
        profile.historicalAiPolicy ===
          "prohibited_until_provider_profile_registry"
      ) {
        addIssue(
          context,
          ["exactSources", "manifest", index, "historicalAi"],
          "Historical AI is denied until a provider execution profile registry exists.",
        );
      } else if (item.historicalAi !== null) {
        addIssue(
          context,
          ["exactSources", "manifest", index, "historicalAi"],
          "Only historical AI sources may carry producing compatibility.",
        );
      }
      if (
        item.selectionLane === "current_human" &&
        item.sourceId !== input.currentSourceId
      ) {
        addIssue(
          context,
          ["exactSources", "manifest", index, "selectionLane"],
          "Only the exact current source may use the current-human lane.",
        );
      }
      const previous = manifest[index - 1];
      if (previous && compareSourceOrder(previous.order, item.order) >= 0) {
        addIssue(
          context,
          ["exactSources", "manifest", index, "order"],
          "Exact sources must have a stable strict total order.",
        );
      }
    });

    content.forEach((item, index) => {
      if (contentIds.has(item.sourceId)) {
        addIssue(
          context,
          ["exactSources", "content", index, "sourceId"],
          "Exact source content IDs must be unique.",
        );
      }
      contentIds.add(item.sourceId);
    });

    if (
      manifest.length < profile.minimumExactSources ||
      manifest.length > profile.budget.maxExactSources ||
      !sourceQuotasAreValid(manifest, profile)
    ) {
      addIssue(
        context,
        ["exactSources"],
        "Exact source count or profile-owned source quota is invalid.",
      );
    }

    if (
      input.sourceDerivedContinuityCeiling !==
      continuityPropagationMeet(manifest)
    ) {
      addIssue(
        context,
        ["sourceDerivedContinuityCeiling"],
        "Source-derived continuity ceiling must be the meet of all selected source ceilings.",
      );
    }

    if (profile.currentSource === "required") {
      const current = manifest.find(
        (item) => item.sourceId === input.currentSourceId,
      );
      if (
        input.currentSourceId === null ||
        current?.origin !== "human" ||
        current.requirement !== "mandatory" ||
        current.selectionLane !== "current_human" ||
        !profile.currentSourceAuthorities.some(
          (authority) => authority === current.authority,
        )
      ) {
        addIssue(
          context,
          ["currentSourceId"],
          "The profile requires one exact current human source of the registered authority.",
        );
      }
    } else if (input.currentSourceId !== null) {
      addIssue(
        context,
        ["currentSourceId"],
        "The profile does not accept a current source.",
      );
    }

    if (
      profile.providerReplayPolicy === "prohibited" &&
      input.providerReplayItems.length > 0
    ) {
      addIssue(
        context,
        ["providerReplayItems"],
        "Operational provider replay is prohibited in this contract increment.",
      );
    }

    if (
      input.budget.inputProfileId !== input.inputProfileId ||
      canonicalJson(input.budget.limits) !== canonicalJson(profile.budget)
    ) {
      addIssue(
        context,
        ["budget", "limits"],
        "Budget limits do not match the registered input profile.",
      );
    }

    const unsignedInput = unsignedModelInputFields(input);
    const expectedProviderProjectionHash =
      unsignedInput.executionDisposition === "resolved_contract_candidate"
        ? providerProjectionHashForParsedInput(unsignedInput)
        : null;
    const expectedAuthorityInputHash =
      authorityInputHashForParsedInput(unsignedInput);
    const measured = measureCandidateModelInputVNext(
      unsignedInput,
      input.budget.usage.exactInputTokens,
    );
    if (canonicalJson(measured) !== canonicalJson(input.budget.usage)) {
      addIssue(
        context,
        ["budget", "usage"],
        "Budget usage does not match deterministic projection measurement.",
      );
    }
    if (budgetUsageExceedsLimits(measured, profile.budget, profile)) {
      addIssue(
        context,
        ["budget", "usage"],
        "Model input exceeds its multidimensional or source-group budget.",
      );
    }
    if (input.providerProjectionHash !== expectedProviderProjectionHash) {
      addIssue(
        context,
        ["providerProjectionHash"],
        "Provider projection hash does not match provider-visible input.",
      );
    }
    if (input.authorityInputHash !== expectedAuthorityInputHash) {
      addIssue(
        context,
        ["authorityInputHash"],
        "Authority input hash does not match application-owned truth.",
      );
    }
    if (
      input.executionDisposition === "resolved_contract_candidate" &&
      input.budget.usage.exactInputTokens.status === "measured" &&
      (input.budget.usage.exactInputTokens.countedProjectionHash !==
        expectedProviderProjectionHash ||
        input.compatibility.providerExecutionProfile.status !== "resolved" ||
        input.budget.usage.exactInputTokens.counterProfileDigest !==
          input.compatibility.providerExecutionProfile.profileDigest)
    ) {
      addIssue(
        context,
        ["budget", "usage", "exactInputTokens"],
        "Exact token measurement must bind the frozen projection and resolved provider execution profile.",
      );
    }
  },
);

export function buildResolvedContractCandidateModelInputVNext(
  rawUnsignedInput: UnhashedResolvedContractCandidateModelInputVNext,
  exactInputTokens: ExactTokenMeasurement = {
    status: "unavailable",
    value: null,
  },
): ResolvedContractCandidateModelInputVNext {
  const unsignedInput =
    unhashedResolvedContractCandidateModelInputVNextSchema.parse(
      rawUnsignedInput,
    );
  const parsedExactInputTokens =
    exactTokenMeasurementSchema.parse(exactInputTokens);
  const profile = modelInputVNextTaskProfiles[unsignedInput.inputProfileId];
  const usage = measureCandidateModelInputVNext(
    unsignedInput,
    parsedExactInputTokens,
  );
  const parsed = modelInputVNextSchema.parse({
    inputContractVersion: unsignedInput.inputContractVersion,
    taskId: unsignedInput.taskId,
    inputProfileId: unsignedInput.inputProfileId,
    operationId: unsignedInput.operationId,
    principalScope: unsignedInput.principalScope,
    purpose: unsignedInput.purpose,
    locale: unsignedInput.locale,
    compatibility: unsignedInput.compatibility,
    causalCutoff: unsignedInput.causalCutoff,
    exactSources: unsignedInput.exactSources,
    currentSourceId: unsignedInput.currentSourceId,
    sourceDerivedContinuityCeiling:
      unsignedInput.sourceDerivedContinuityCeiling,
    executionDisposition: unsignedInput.executionDisposition,
    executionContinuityDisposition:
      unsignedInput.executionContinuityDisposition,
    providerReplayItems: unsignedInput.providerReplayItems,
    protectedCurrentState: unsignedInput.protectedCurrentState,
    budget: {
      budgetVersion: modelInputVNextBudgetVersion,
      inputProfileId: unsignedInput.inputProfileId,
      limits: profile.budget,
      usage,
    },
    authorityInputHash: computeAuthorityInputHash(unsignedInput),
    providerProjectionHash: computeProviderProjectionHash(unsignedInput),
  });
  if (parsed.executionDisposition !== "resolved_contract_candidate") {
    throw new Error("Resolved builder produced a non-resolved model input.");
  }
  return parsed;
}

export function buildShadowOnlyModelInputVNext(
  rawUnsignedInput: UnhashedShadowOnlyModelInputVNext,
): ShadowOnlyModelInputVNext {
  const unsignedInput =
    unhashedShadowOnlyModelInputVNextSchema.parse(rawUnsignedInput);
  const profile = modelInputVNextTaskProfiles[unsignedInput.inputProfileId];
  const usage = measureModelInputVNext(unsignedInput);
  const parsed = modelInputVNextSchema.parse({
    inputContractVersion: unsignedInput.inputContractVersion,
    taskId: unsignedInput.taskId,
    inputProfileId: unsignedInput.inputProfileId,
    operationId: unsignedInput.operationId,
    principalScope: unsignedInput.principalScope,
    purpose: unsignedInput.purpose,
    locale: unsignedInput.locale,
    compatibility: unsignedInput.compatibility,
    causalCutoff: unsignedInput.causalCutoff,
    exactSources: unsignedInput.exactSources,
    currentSourceId: unsignedInput.currentSourceId,
    sourceDerivedContinuityCeiling:
      unsignedInput.sourceDerivedContinuityCeiling,
    executionDisposition: unsignedInput.executionDisposition,
    executionContinuityDisposition:
      unsignedInput.executionContinuityDisposition,
    providerReplayItems: unsignedInput.providerReplayItems,
    protectedCurrentState: unsignedInput.protectedCurrentState,
    budget: {
      budgetVersion: modelInputVNextBudgetVersion,
      inputProfileId: unsignedInput.inputProfileId,
      limits: profile.budget,
      usage,
    },
    authorityInputHash: computeAuthorityInputHash(unsignedInput),
    providerProjectionHash: null,
  });
  if (parsed.executionDisposition !== "shadow_only") {
    throw new Error("Shadow builder produced a resolved model input.");
  }
  return parsed;
}

export function buildModelInputVNext(
  unsignedInput: UnhashedResolvedContractCandidateModelInputVNext,
  exactInputTokens?: ExactTokenMeasurement,
): ResolvedContractCandidateModelInputVNext;
export function buildModelInputVNext(
  unsignedInput: UnhashedShadowOnlyModelInputVNext,
): ShadowOnlyModelInputVNext;
export function buildModelInputVNext(
  unsignedInput: UnhashedModelInputVNext,
  exactInputTokens?: ExactTokenMeasurement,
): ModelInputVNext {
  if (unsignedInput.executionDisposition === "resolved_contract_candidate") {
    return buildResolvedContractCandidateModelInputVNext(
      unsignedInput,
      exactInputTokens,
    );
  }
  if (exactInputTokens !== undefined) {
    throw new Error("Shadow-only input cannot accept exact token measurement.");
  }
  return buildShadowOnlyModelInputVNext(unsignedInput);
}

export function attachExactTokenMeasurement(
  input: ResolvedContractCandidateModelInputVNext,
  value: number,
  counterProfileDigest: string,
): ResolvedContractCandidateModelInputVNext {
  if (
    input.compatibility.providerExecutionProfile.status !== "resolved" ||
    input.compatibility.providerExecutionProfile.profileDigest !==
      counterProfileDigest
  ) {
    throw new Error(
      "Exact token measurement requires the resolved provider execution profile.",
    );
  }
  return buildResolvedContractCandidateModelInputVNext(
    {
      inputContractVersion: input.inputContractVersion,
      taskId: input.taskId,
      inputProfileId: input.inputProfileId,
      operationId: input.operationId,
      principalScope: input.principalScope,
      purpose: input.purpose,
      locale: input.locale,
      compatibility: input.compatibility,
      causalCutoff: input.causalCutoff,
      exactSources: input.exactSources,
      currentSourceId: input.currentSourceId,
      sourceDerivedContinuityCeiling: input.sourceDerivedContinuityCeiling,
      executionDisposition: input.executionDisposition,
      executionContinuityDisposition: input.executionContinuityDisposition,
      providerReplayItems: input.providerReplayItems,
      protectedCurrentState: input.protectedCurrentState,
    },
    {
      status: "measured",
      value,
      counterProfileDigest,
      countedProjectionHash: input.providerProjectionHash,
    },
  );
}

export function candidateDependencyIsEligible(
  candidate: ExactSourceCandidate,
): boolean {
  return dependencyClosureIsEligible(candidate);
}
