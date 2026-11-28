import { z } from "zod";

import {
  canonicalDigest,
  isWellFormedUnicode,
  sha256Schema,
  sha256Utf8,
  sourceIdSchema,
} from "@/server/ai/contracts/model-input-vnext-primitives";
import {
  modelInputVNextContractVersion,
  modelInputVNextTaskProfiles,
} from "@/server/ai/contracts/model-input-vnext-task-profiles";
import {
  sharedExactLongHistoryAuthorityEnvelopeSchema,
  sharedExactLongHistoryAuthorityVersion,
  sharedExactLongHistoryParticipantSlots,
  sharedExactLongHistoryParticipantSlotSchema,
  type SharedExactLongHistoryAuthorityEnvelope,
} from "@/server/ai/contracts/model-input-vnext-shared-long-history-authority";
import {
  sharedAiSourceTimeCompatibilityRevision,
  sharedAiSourceTimeSelectorRevision,
} from "@/server/config/shared-ai-source-time-environment";

export {
  buildSharedExactLongHistoryAuthorityEnvelope,
  sharedExactLongHistoryAuthorityEnvelopeSchema,
  type SharedExactLongHistoryAuthorityEnvelope,
  type SharedExactLongHistoryAuthorityInput,
} from "@/server/ai/contracts/model-input-vnext-shared-long-history-authority";

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    if (!Object.isFrozen(value)) Object.freeze(value);
  }
  return value;
}

const identitySchema = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const instantSchema = z.string().datetime({ offset: true });

export const sharedExactLongHistoryCandidateProfileVersion =
  "shared_exact_long_history_candidate_input_profile.v1" as const;
export const sharedExactLongHistoryCandidateProfileId =
  "shared_exact_long_history_candidate_v1" as const;
export const sharedExactLongHistorySelectionReceiptVersion =
  "shared_exact_long_history_selection_receipt.v1" as const;
export const sharedExactLongHistorySelectorVersion =
  "ctx004b.exact_long_history_selector.v1" as const;

export const sharedExactLongHistoryCandidateLimits = deepFreeze({
  exactSources: {
    maxItems: 16 as const,
    maxUtf16CodeUnits: 16_000 as const,
  },
  optionalHumanPerParticipant: {
    maxItems: 7 as const,
    maxUtf16CodeUnits: 7_000 as const,
    maxEstimatedTokens: 7_000 as const,
  },
  historicalAiItems: 0 as const,
  providerReplayItems: 0 as const,
  opaqueItems: 0 as const,
});

export const sharedDirectMentionProductionProfileDigest = canonicalDigest(
  modelInputVNextTaskProfiles.shared_direct_mention_v2,
);

const profileDescriptor = {
  profileVersion: sharedExactLongHistoryCandidateProfileVersion,
  profileId: sharedExactLongHistoryCandidateProfileId,
  state: "foundation_candidate_only" as const,
  taskId: "AI-SHR-CONVERSE-001" as const,
  taskVersion:
    modelInputVNextTaskProfiles.shared_direct_mention_v2.taskConfiguration
      .taskVersion,
  promptVersion:
    modelInputVNextTaskProfiles.shared_direct_mention_v2.taskConfiguration
      .promptVersion,
  schemaVersion:
    modelInputVNextTaskProfiles.shared_direct_mention_v2.taskConfiguration
      .schemaVersion,
  purpose: "shared_conversation" as const,
  baseInputContractVersion: modelInputVNextContractVersion,
  baseInputProfileId: "shared_direct_mention_v2" as const,
  baseInputProfileDigest: sharedDirectMentionProductionProfileDigest,
  authorityVersion: sharedExactLongHistoryAuthorityVersion,
  selectionReceiptVersion: sharedExactLongHistorySelectionReceiptVersion,
  selectorVersion: sharedExactLongHistorySelectorVersion,
  sourceTimeCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
  sourceTimeSelectorRevision: sharedAiSourceTimeSelectorRevision,
  limits: sharedExactLongHistoryCandidateLimits,
  runtimeReachability: {
    registeredModelInputProfile: false as const,
    selectableModes: [] as const,
    selectorImplemented: false as const,
    providerProjectionImplemented: false as const,
    productionDispatchAuthorized: false as const,
  },
};

export const sharedExactLongHistoryCandidateProfile = deepFreeze({
  ...profileDescriptor,
  profileDigest: canonicalDigest(profileDescriptor),
});

export const sharedExactLongHistorySelectorBackedCandidateProfileVersion =
  "shared_exact_long_history_candidate_input_profile.v2" as const;
export const sharedExactLongHistorySelectorBackedCandidateProfileId =
  "shared_exact_long_history_candidate_v2" as const;

const selectorBackedProfileDescriptor = {
  ...profileDescriptor,
  profileVersion: sharedExactLongHistorySelectorBackedCandidateProfileVersion,
  profileId: sharedExactLongHistorySelectorBackedCandidateProfileId,
  state: "product_selector_candidate_only" as const,
  runtimeReachability: {
    registeredModelInputProfile: false as const,
    selectableModes: [] as const,
    selectorImplemented: true as const,
    providerProjectionImplemented: false as const,
    productionDispatchAuthorized: false as const,
  },
};

export const sharedExactLongHistorySelectorBackedCandidateProfile = deepFreeze({
  ...selectorBackedProfileDescriptor,
  profileDigest: canonicalDigest(selectorBackedProfileDescriptor),
});

const sourceTimeAuthoritySchema = z
  .object({
    charterVersionAtCreation: z.number().int().positive(),
    creationSharedAiUseClass: z.enum([
      "ordinary_allowed",
      "ordinary_prohibited",
    ]),
    sourceAuthorFutureUseVersion: z.number().int().positive(),
    sourceAuthorFutureUseState: z.literal("eligible"),
    futureSharedAiUseStatus: z.literal("eligible"),
    retrospectiveGrantId: identitySchema.nullable(),
    retrospectiveGrantVersion: z.number().int().positive().nullable(),
    sourceTimeCompatibilityRevision: z.literal(
      sharedAiSourceTimeCompatibilityRevision,
    ),
  })
  .strict()
  .superRefine((sourceTime, context) => {
    const hasGrant =
      sourceTime.retrospectiveGrantId !== null &&
      sourceTime.retrospectiveGrantVersion !== null;
    const hasPartialGrant =
      (sourceTime.retrospectiveGrantId === null) !==
      (sourceTime.retrospectiveGrantVersion === null);
    if (
      hasPartialGrant ||
      (sourceTime.creationSharedAiUseClass === "ordinary_prohibited" &&
        !hasGrant) ||
      (sourceTime.creationSharedAiUseClass === "ordinary_allowed" && hasGrant)
    ) {
      context.addIssue({
        code: "custom",
        path: ["retrospectiveGrantId"],
        message:
          "Source-time authority requires an exact grant only for prohibited creation use.",
      });
    }
  });

const sourceRequirementSchema = z.enum([
  "current_human",
  "required_exact",
  "optional_exact",
]);

const exactSourceInputSchema = z
  .object({
    sourceId: sourceIdSchema,
    sourceVersion: z.number().int().positive(),
    participantSlot: sharedExactLongHistoryParticipantSlotSchema,
    requirement: sourceRequirementSchema,
    messageSequence: z.number().int().positive(),
    text: z
      .string()
      .min(1)
      .max(16_000)
      .refine(isWellFormedUnicode, "Exact Shared text must be valid Unicode."),
    sourceTime: sourceTimeAuthoritySchema,
    dependencySourceIds: z.array(sourceIdSchema).max(15),
  })
  .strict();

export type SharedExactLongHistorySourceInput = z.input<
  typeof exactSourceInputSchema
>;

const dependencyReferenceSchema = z
  .object({
    sourceId: sourceIdSchema,
    sourceVersion: z.number().int().positive(),
    contentHash: sha256Schema,
  })
  .strict();

const dependencyClosureBaseSchema = z
  .object({
    closureVersion: z.literal("shared_exact_dependency_closure.v1"),
    status: z.literal("complete"),
    dependencies: z.array(dependencyReferenceSchema).max(15),
    closureDigest: sha256Schema,
  })
  .strict();

const dependencyClosureSchema = dependencyClosureBaseSchema.superRefine(
  (closure, context) => {
    const { closureDigest, ...unsigned } = closure;
    if (closureDigest !== canonicalDigest(unsigned)) {
      context.addIssue({
        code: "custom",
        path: ["closureDigest"],
        message: "Shared exact dependency closure digest is invalid.",
      });
    }
  },
);

const exactSourceSchema = z
  .object({
    sourceId: exactSourceInputSchema.shape.sourceId,
    sourceVersion: exactSourceInputSchema.shape.sourceVersion,
    authority: z.literal("shared_human_message"),
    participantSlot: exactSourceInputSchema.shape.participantSlot,
    requirement: exactSourceInputSchema.shape.requirement,
    messageSequence: exactSourceInputSchema.shape.messageSequence,
    text: exactSourceInputSchema.shape.text,
    contentHash: sha256Schema,
    sourceTime: exactSourceInputSchema.shape.sourceTime,
    dependencyClosure: dependencyClosureSchema,
  })
  .strict();

export type SharedExactLongHistorySource = z.infer<typeof exactSourceSchema>;

const unsignedSelectionInputSchema = z
  .object({
    eligibleSourceCount: z.number().int().positive(),
    omittedSourceCount: z.number().int().nonnegative(),
    optionalItemQuotaPerSlot: z.number().int().min(0).max(7),
    optionalUtf16CodeUnitQuotaPerSlot: z.number().int().min(0).max(7_000),
    optionalEstimatedTokenQuotaPerSlot: z.number().int().min(0).max(7_000),
  })
  .strict();

export type SharedExactLongHistorySelectionInput = z.input<
  typeof unsignedSelectionInputSchema
>;

const slotUsageSchema = z
  .object({
    participantSlot: sharedExactLongHistoryParticipantSlotSchema,
    selectedItems: z.number().int().nonnegative(),
    selectedUtf16CodeUnits: z.number().int().nonnegative(),
    selectedEstimatedTokens: z.number().int().nonnegative(),
  })
  .strict();

const selectionReceiptBaseSchema = z
  .object({
    receiptVersion: z.literal(sharedExactLongHistorySelectionReceiptVersion),
    selectorVersion: z.literal(sharedExactLongHistorySelectorVersion),
    authorityDigest: sha256Schema,
    eligibleSourceSetDigest: sha256Schema,
    selectedSourceSetDigest: sha256Schema,
    eligibleSourceCount: z.number().int().positive(),
    selectedSourceCount: z.number().int().positive().max(16),
    omittedSourceCount: z.number().int().nonnegative(),
    requiredSourceCount: z.number().int().positive().max(16),
    selectionPolicy: z.literal("required_then_equal_optional"),
    optionalItemQuotaPerSlot: z.number().int().min(0).max(7),
    optionalUtf16CodeUnitQuotaPerSlot: z.number().int().min(0).max(7_000),
    optionalEstimatedTokenQuotaPerSlot: z.number().int().min(0).max(7_000),
    optionalSlotUsage: z.tuple([slotUsageSchema, slotUsageSchema]),
    participantVisibleDetail: z.literal("shared_aggregate_only"),
    fallbackState: z.literal("none"),
    selectionDigest: sha256Schema,
  })
  .strict();

function selectedSourceSetDigest(
  sources: readonly SharedExactLongHistorySource[],
) {
  return canonicalDigest(
    sources.map((source) => ({
      sourceId: source.sourceId,
      sourceVersion: source.sourceVersion,
      authority: source.authority,
      participantSlot: source.participantSlot,
      requirement: source.requirement,
      messageSequence: source.messageSequence,
      contentHash: source.contentHash,
      sourceTime: source.sourceTime,
      dependencyClosureDigest: source.dependencyClosure.closureDigest,
    })),
  );
}

function selectionDigestFields<T extends Readonly<Record<string, unknown>>>(
  receipt: T,
) {
  return receipt;
}

const selectionReceiptSchema = selectionReceiptBaseSchema.superRefine(
  (receipt, context) => {
    const { selectionDigest, ...unsigned } = receipt;
    if (selectionDigest !== canonicalDigest(selectionDigestFields(unsigned))) {
      context.addIssue({
        code: "custom",
        path: ["selectionDigest"],
        message: "Shared exact selection receipt digest is invalid.",
      });
    }
    if (
      receipt.eligibleSourceCount !==
      receipt.selectedSourceCount + receipt.omittedSourceCount
    ) {
      context.addIssue({
        code: "custom",
        path: ["eligibleSourceCount"],
        message: "Shared exact selected and omitted counts do not close.",
      });
    }
    if (
      receipt.optionalSlotUsage[0].participantSlot !== "participant_slot_1" ||
      receipt.optionalSlotUsage[1].participantSlot !== "participant_slot_2"
    ) {
      context.addIssue({
        code: "custom",
        path: ["optionalSlotUsage"],
        message: "Shared exact optional usage must use canonical slot order.",
      });
    }
    for (const usage of receipt.optionalSlotUsage) {
      if (
        usage.selectedItems > receipt.optionalItemQuotaPerSlot ||
        usage.selectedUtf16CodeUnits >
          receipt.optionalUtf16CodeUnitQuotaPerSlot ||
        usage.selectedEstimatedTokens >
          receipt.optionalEstimatedTokenQuotaPerSlot
      ) {
        context.addIssue({
          code: "custom",
          path: ["optionalSlotUsage"],
          message:
            "Shared exact optional usage cannot transfer unused participant quota.",
        });
      }
    }
  },
);

export type SharedExactLongHistorySelectionReceipt = z.infer<
  typeof selectionReceiptSchema
>;

const candidateOptionsSchema = z
  .object({
    operationId: identitySchema,
    evaluatedAt: instantSchema,
    currentSourceId: sourceIdSchema,
    authority: sharedExactLongHistoryAuthorityEnvelopeSchema,
    sources: z.array(exactSourceInputSchema).min(1).max(16),
    selection: unsignedSelectionInputSchema,
  })
  .strict();

export type SharedExactLongHistoryCandidateOptions = Readonly<{
  operationId: string;
  evaluatedAt: string;
  currentSourceId: string;
  authority: SharedExactLongHistoryAuthorityEnvelope;
  sources: readonly SharedExactLongHistorySourceInput[];
  selection: SharedExactLongHistorySelectionInput;
}>;

function sourceIsCoveredByAuthority(
  source: SharedExactLongHistorySource,
  authority: SharedExactLongHistoryAuthorityEnvelope,
) {
  return (
    source.messageSequence >= authority.prospectiveStartSequence ||
    (authority.retrospectiveRange !== null &&
      source.messageSequence >= authority.retrospectiveRange.fromSequence &&
      source.messageSequence <= authority.retrospectiveRange.throughSequence)
  );
}

function buildSources(
  rawSources: readonly z.output<typeof exactSourceInputSchema>[],
): readonly SharedExactLongHistorySource[] {
  const partial = rawSources.map((source) => ({
    sourceId: source.sourceId,
    sourceVersion: source.sourceVersion,
    authority: "shared_human_message" as const,
    participantSlot: source.participantSlot,
    requirement: source.requirement,
    messageSequence: source.messageSequence,
    text: source.text,
    contentHash: sha256Utf8(source.text),
    sourceTime: source.sourceTime,
    dependencySourceIds: source.dependencySourceIds,
  }));
  const sourceById = new Map(
    partial.map((source) => [source.sourceId, source]),
  );
  return partial.map(({ dependencySourceIds, ...source }) => {
    const dependencies = dependencySourceIds.map((dependencySourceId) => {
      const dependency = sourceById.get(dependencySourceId);
      if (!dependency || dependency.messageSequence >= source.messageSequence) {
        throw new Error(
          "Shared exact dependencies must resolve to earlier selected sources.",
        );
      }
      return {
        sourceId: dependency.sourceId,
        sourceVersion: dependency.sourceVersion,
        contentHash: dependency.contentHash,
      };
    });
    if (new Set(dependencySourceIds).size !== dependencySourceIds.length) {
      throw new Error("Shared exact dependency IDs must be unique.");
    }
    const unsignedClosure = {
      closureVersion: "shared_exact_dependency_closure.v1" as const,
      status: "complete" as const,
      dependencies,
    };
    return exactSourceSchema.parse({
      ...source,
      dependencyClosure: {
        ...unsignedClosure,
        closureDigest: canonicalDigest(unsignedClosure),
      },
    });
  });
}

function assertCandidateSemantics(
  evaluatedAt: string,
  currentSourceId: string,
  authority: SharedExactLongHistoryAuthorityEnvelope,
  sources: readonly SharedExactLongHistorySource[],
  selection: z.output<typeof unsignedSelectionInputSchema>,
) {
  const evaluatedTime = Date.parse(evaluatedAt);
  if (
    evaluatedTime < Date.parse(authority.effectiveAt) ||
    (authority.expiresAt !== null &&
      evaluatedTime >= Date.parse(authority.expiresAt))
  ) {
    throw new Error(
      "Shared exact long-history authority is not currently effective.",
    );
  }
  const sourceIds = new Set<string>();
  const selectedById = new Map<string, SharedExactLongHistorySource>();
  for (const [index, source] of sources.entries()) {
    const previous = sources[index - 1];
    if (sourceIds.has(source.sourceId)) {
      throw new Error("Shared exact source IDs must be unique.");
    }
    if (previous && previous.messageSequence >= source.messageSequence) {
      throw new Error("Shared exact sources must be strictly chronological.");
    }
    if (!sourceIsCoveredByAuthority(source, authority)) {
      throw new Error("Shared exact source is outside long-history authority.");
    }
    if (source.contentHash !== sha256Utf8(source.text)) {
      throw new Error("Shared exact source content hash is invalid.");
    }
    for (const dependency of source.dependencyClosure.dependencies) {
      const selectedDependency = selectedById.get(dependency.sourceId);
      if (
        !selectedDependency ||
        selectedDependency.sourceVersion !== dependency.sourceVersion ||
        selectedDependency.contentHash !== dependency.contentHash
      ) {
        throw new Error(
          "Shared exact dependency closure must match earlier selected sources.",
        );
      }
    }
    sourceIds.add(source.sourceId);
    selectedById.set(source.sourceId, source);
  }
  const current = sources.at(-1)!;
  if (
    current.sourceId !== currentSourceId ||
    current.requirement !== "current_human"
  ) {
    throw new Error(
      "Shared exact input must retain the final current human trigger.",
    );
  }
  if (current.messageSequence < authority.prospectiveStartSequence) {
    throw new Error(
      "Shared exact current trigger must follow prospective authority.",
    );
  }
  if (
    sources.filter((source) => source.requirement === "current_human")
      .length !== 1
  ) {
    throw new Error(
      "Shared exact input requires exactly one current human trigger.",
    );
  }
  const textUnits = sources.reduce(
    (total, source) => total + source.text.length,
    0,
  );
  if (
    textUnits >
    sharedExactLongHistoryCandidateLimits.exactSources.maxUtf16CodeUnits
  ) {
    throw new Error("Shared exact sources exceed the closed text budget.");
  }
  if (
    selection.eligibleSourceCount !== authority.eligibleSourceCount ||
    selection.eligibleSourceCount !==
      sources.length + selection.omittedSourceCount
  ) {
    throw new Error(
      "Shared exact selection does not close over the eligible source set.",
    );
  }
}

function optionalSlotUsageFor(
  sources: readonly SharedExactLongHistorySource[],
) {
  return sharedExactLongHistoryParticipantSlots.map((participantSlot) => {
    const optional = sources.filter(
      (source) =>
        source.participantSlot === participantSlot &&
        source.requirement === "optional_exact",
    );
    return {
      participantSlot,
      selectedItems: optional.length,
      selectedUtf16CodeUnits: optional.reduce(
        (total, source) => total + source.text.length,
        0,
      ),
      selectedEstimatedTokens: optional.reduce(
        (total, source) => total + Buffer.byteLength(source.text, "utf8"),
        0,
      ),
    };
  }) as [z.infer<typeof slotUsageSchema>, z.infer<typeof slotUsageSchema>];
}

function buildSelectionReceipt(
  authority: SharedExactLongHistoryAuthorityEnvelope,
  sources: readonly SharedExactLongHistorySource[],
  selection: z.output<typeof unsignedSelectionInputSchema>,
): SharedExactLongHistorySelectionReceipt {
  const optionalSlotUsage = optionalSlotUsageFor(sources);
  const unsigned = {
    receiptVersion: sharedExactLongHistorySelectionReceiptVersion,
    selectorVersion: sharedExactLongHistorySelectorVersion,
    authorityDigest: authority.authorityDigest,
    eligibleSourceSetDigest: authority.eligibleSourceSetDigest,
    selectedSourceSetDigest: selectedSourceSetDigest(sources),
    eligibleSourceCount: selection.eligibleSourceCount,
    selectedSourceCount: sources.length,
    omittedSourceCount: selection.omittedSourceCount,
    requiredSourceCount: sources.filter(
      (source) => source.requirement !== "optional_exact",
    ).length,
    selectionPolicy: "required_then_equal_optional" as const,
    optionalItemQuotaPerSlot: selection.optionalItemQuotaPerSlot,
    optionalUtf16CodeUnitQuotaPerSlot:
      selection.optionalUtf16CodeUnitQuotaPerSlot,
    optionalEstimatedTokenQuotaPerSlot:
      selection.optionalEstimatedTokenQuotaPerSlot,
    optionalSlotUsage,
    participantVisibleDetail: "shared_aggregate_only" as const,
    fallbackState: "none" as const,
  };
  return selectionReceiptSchema.parse({
    ...unsigned,
    selectionDigest: canonicalDigest(selectionDigestFields(unsigned)),
  });
}

const candidateBaseSchema = z
  .object({
    profileVersion: z.literal(sharedExactLongHistoryCandidateProfileVersion),
    profileId: z.literal(sharedExactLongHistoryCandidateProfileId),
    profileDigest: z.literal(
      sharedExactLongHistoryCandidateProfile.profileDigest,
    ),
    state: z.literal("foundation_candidate_only"),
    taskId: z.literal("AI-SHR-CONVERSE-001"),
    taskVersion: z.literal(profileDescriptor.taskVersion),
    promptVersion: z.literal(profileDescriptor.promptVersion),
    schemaVersion: z.literal(profileDescriptor.schemaVersion),
    purpose: z.literal("shared_conversation"),
    baseInputContractVersion: z.literal(modelInputVNextContractVersion),
    baseInputProfileId: z.literal("shared_direct_mention_v2"),
    baseInputProfileDigest: z.literal(
      sharedDirectMentionProductionProfileDigest,
    ),
    operationId: candidateOptionsSchema.shape.operationId,
    evaluatedAt: candidateOptionsSchema.shape.evaluatedAt,
    currentSourceId: candidateOptionsSchema.shape.currentSourceId,
    authority: sharedExactLongHistoryAuthorityEnvelopeSchema,
    sources: z.array(exactSourceSchema).min(1).max(16),
    selectionReceipt: selectionReceiptSchema,
    providerReplayItems: z.tuple([]),
    opaqueContinuity: z.null(),
    runtimeReachability: z
      .object({
        registeredModelInputProfile: z.literal(false),
        selectableModes: z.tuple([]),
        selectorImplemented: z.literal(false),
        providerProjectionImplemented: z.literal(false),
        productionDispatchAuthorized: z.literal(false),
      })
      .strict(),
    candidateDigest: sha256Schema,
  })
  .strict();

function candidateDigestFields<T extends Readonly<Record<string, unknown>>>(
  candidate: T,
) {
  return candidate;
}

type CandidateRefinementInput = Readonly<{
  candidateDigest: string;
  evaluatedAt: string;
  currentSourceId: string;
  authority: SharedExactLongHistoryAuthorityEnvelope;
  sources: readonly SharedExactLongHistorySource[];
  selectionReceipt: SharedExactLongHistorySelectionReceipt;
}> &
  Readonly<Record<string, unknown>>;

function refineCandidate(
  candidate: CandidateRefinementInput,
  context: z.RefinementCtx,
) {
  const { candidateDigest, ...unsigned } = candidate;
  if (candidateDigest !== canonicalDigest(candidateDigestFields(unsigned))) {
    context.addIssue({
      code: "custom",
      path: ["candidateDigest"],
      message: "Shared exact candidate digest is invalid.",
    });
  }
  if (
    candidate.selectionReceipt.authorityDigest !==
      candidate.authority.authorityDigest ||
    candidate.selectionReceipt.eligibleSourceSetDigest !==
      candidate.authority.eligibleSourceSetDigest ||
    candidate.selectionReceipt.selectedSourceSetDigest !==
      selectedSourceSetDigest(candidate.sources)
  ) {
    context.addIssue({
      code: "custom",
      path: ["selectionReceipt"],
      message: "Shared exact selection receipt is not bound to the candidate.",
    });
  }
  const expectedOptionalUsage = optionalSlotUsageFor(candidate.sources);
  const expectedRequiredCount = candidate.sources.filter(
    (source) => source.requirement !== "optional_exact",
  ).length;
  if (
    candidate.selectionReceipt.selectedSourceCount !==
      candidate.sources.length ||
    candidate.selectionReceipt.requiredSourceCount !== expectedRequiredCount ||
    canonicalDigest(candidate.selectionReceipt.optionalSlotUsage) !==
      canonicalDigest(expectedOptionalUsage)
  ) {
    context.addIssue({
      code: "custom",
      path: ["selectionReceipt"],
      message:
        "Shared exact selection accounting does not match selected sources.",
    });
  }
  try {
    assertCandidateSemantics(
      candidate.evaluatedAt,
      candidate.currentSourceId,
      candidate.authority,
      candidate.sources,
      {
        eligibleSourceCount: candidate.selectionReceipt.eligibleSourceCount,
        omittedSourceCount: candidate.selectionReceipt.omittedSourceCount,
        optionalItemQuotaPerSlot:
          candidate.selectionReceipt.optionalItemQuotaPerSlot,
        optionalUtf16CodeUnitQuotaPerSlot:
          candidate.selectionReceipt.optionalUtf16CodeUnitQuotaPerSlot,
        optionalEstimatedTokenQuotaPerSlot:
          candidate.selectionReceipt.optionalEstimatedTokenQuotaPerSlot,
      },
    );
  } catch (error) {
    context.addIssue({
      code: "custom",
      path: [],
      message:
        error instanceof Error
          ? error.message
          : "Shared exact candidate semantics are invalid.",
    });
  }
}

export const sharedExactLongHistoryCandidateSchema =
  candidateBaseSchema.superRefine(refineCandidate);

export type SharedExactLongHistoryCandidate = z.infer<
  typeof sharedExactLongHistoryCandidateSchema
>;

export function buildSharedExactLongHistoryCandidate(
  rawOptions: SharedExactLongHistoryCandidateOptions,
): SharedExactLongHistoryCandidate {
  const options = candidateOptionsSchema.parse(rawOptions);
  const sources = buildSources(options.sources);
  assertCandidateSemantics(
    options.evaluatedAt,
    options.currentSourceId,
    options.authority,
    sources,
    options.selection,
  );
  const selectionReceipt = buildSelectionReceipt(
    options.authority,
    sources,
    options.selection,
  );
  const unsigned = {
    profileVersion: sharedExactLongHistoryCandidateProfileVersion,
    profileId: sharedExactLongHistoryCandidateProfileId,
    profileDigest: sharedExactLongHistoryCandidateProfile.profileDigest,
    state: "foundation_candidate_only" as const,
    taskId: "AI-SHR-CONVERSE-001" as const,
    taskVersion: profileDescriptor.taskVersion,
    promptVersion: profileDescriptor.promptVersion,
    schemaVersion: profileDescriptor.schemaVersion,
    purpose: "shared_conversation" as const,
    baseInputContractVersion: modelInputVNextContractVersion,
    baseInputProfileId: "shared_direct_mention_v2" as const,
    baseInputProfileDigest: sharedDirectMentionProductionProfileDigest,
    operationId: options.operationId,
    evaluatedAt: options.evaluatedAt,
    currentSourceId: options.currentSourceId,
    authority: options.authority,
    sources,
    selectionReceipt,
    providerReplayItems: [] as [],
    opaqueContinuity: null,
    runtimeReachability: {
      registeredModelInputProfile: false as const,
      selectableModes: [] as [],
      selectorImplemented: false as const,
      providerProjectionImplemented: false as const,
      productionDispatchAuthorized: false as const,
    },
  };
  return deepFreeze(
    sharedExactLongHistoryCandidateSchema.parse({
      ...unsigned,
      candidateDigest: canonicalDigest(candidateDigestFields(unsigned)),
    }),
  );
}

const selectorBackedCandidateBaseSchema = candidateBaseSchema.extend({
  profileVersion: z.literal(
    sharedExactLongHistorySelectorBackedCandidateProfileVersion,
  ),
  profileId: z.literal(sharedExactLongHistorySelectorBackedCandidateProfileId),
  profileDigest: z.literal(
    sharedExactLongHistorySelectorBackedCandidateProfile.profileDigest,
  ),
  state: z.literal("product_selector_candidate_only"),
  runtimeReachability: z
    .object({
      registeredModelInputProfile: z.literal(false),
      selectableModes: z.tuple([]),
      selectorImplemented: z.literal(true),
      providerProjectionImplemented: z.literal(false),
      productionDispatchAuthorized: z.literal(false),
    })
    .strict(),
});

export const sharedExactLongHistorySelectorBackedCandidateSchema =
  selectorBackedCandidateBaseSchema.superRefine(refineCandidate);

export type SharedExactLongHistorySelectorBackedCandidate = z.infer<
  typeof sharedExactLongHistorySelectorBackedCandidateSchema
>;

export function buildSharedExactLongHistorySelectorBackedCandidate(
  rawOptions: SharedExactLongHistoryCandidateOptions,
): SharedExactLongHistorySelectorBackedCandidate {
  const legacyCandidate = buildSharedExactLongHistoryCandidate(rawOptions);
  const {
    profileVersion: _profileVersion,
    profileId: _profileId,
    profileDigest: _profileDigest,
    state: _state,
    runtimeReachability: _runtimeReachability,
    candidateDigest: _candidateDigest,
    ...candidateFields
  } = legacyCandidate;
  void _profileVersion;
  void _profileId;
  void _profileDigest;
  void _state;
  void _runtimeReachability;
  void _candidateDigest;
  const unsigned = {
    profileVersion: sharedExactLongHistorySelectorBackedCandidateProfileVersion,
    profileId: sharedExactLongHistorySelectorBackedCandidateProfileId,
    profileDigest:
      sharedExactLongHistorySelectorBackedCandidateProfile.profileDigest,
    state: "product_selector_candidate_only" as const,
    ...candidateFields,
    runtimeReachability: {
      registeredModelInputProfile: false as const,
      selectableModes: [] as [],
      selectorImplemented: true as const,
      providerProjectionImplemented: false as const,
      productionDispatchAuthorized: false as const,
    },
  };
  return deepFreeze(
    sharedExactLongHistorySelectorBackedCandidateSchema.parse({
      ...unsigned,
      candidateDigest: canonicalDigest(candidateDigestFields(unsigned)),
    }),
  );
}
