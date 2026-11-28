import { z } from "zod";

import {
  canonicalDigest,
  isWellFormedUnicode,
} from "@/server/ai/contracts/model-input-vnext-primitives";
import {
  providerReplayItemReferenceSchema,
  type ProviderReplayItemReference,
} from "@/server/ai/contracts/model-input-vnext-replay";
import {
  modelInputVNextContractVersion,
  modelInputVNextTaskProfiles,
} from "@/server/ai/contracts/model-input-vnext-task-profiles";

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    if (!Object.isFrozen(value)) Object.freeze(value);
  }
  return value;
}

export const privateConversationCandidateInputProfileVersion =
  "private_conversation_candidate_input_profile.v1" as const;
export const privateConversationCandidateInputProfileId =
  "private_conversation_candidate_v1" as const;

export const privateConversationCandidateCaps = Object.freeze([
  24, 48,
] as const);

export const privateConversationCandidateExactProjectionIds = Object.freeze({
  24: "ai_pri_converse_001.v3.a1_authorized_human_exact_cap24_holdout",
  48: "ai_pri_converse_001.v3.a1_authorized_human_exact_cap48_holdout",
} as const);

export const privateConversationCandidateProviderProjectionIds = Object.freeze({
  24: "ai_pri_converse_001.v3.provider_native_exact_cap24_evaluation",
  48: "ai_pri_converse_001.v3.provider_native_exact_cap48_evaluation",
} as const);

export type PrivateConversationCandidateCap =
  (typeof privateConversationCandidateCaps)[number];
export type PrivateConversationCandidateExactProjectionId =
  (typeof privateConversationCandidateExactProjectionIds)[PrivateConversationCandidateCap];
export type PrivateConversationCandidateProviderProjectionId =
  (typeof privateConversationCandidateProviderProjectionIds)[PrivateConversationCandidateCap];

export const privateConversationCandidateInputLimits = deepFreeze({
  transcript: {
    maxItems: 48 as const,
    maxUtf16CodeUnits: 24_000 as const,
  },
  memory: {
    maxItems: 8 as const,
    maxUtf16CodeUnits: 8_000 as const,
  },
  total: {
    maxExactSources: 56 as const,
    maxUtf16CodeUnits: 32_000 as const,
  },
  providerReplay: {
    retainedRawPredecessorResponses: 1 as const,
    maxSemanticDependencyDepth: 8 as const,
    maxCoverageEntries: 64 as const,
    maxItems: 2 as const,
    maxCanonicalBytes: 32_000 as const,
    maxEstimatedTokens: 32_000 as const,
    allowedItemClasses: ["reasoning", "assistant_message"] as const,
  },
});

export const privateConversationProductionProfileDigest = canonicalDigest(
  modelInputVNextTaskProfiles.private_conversation_v3,
);

const candidateEvaluationIdentitySchema = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[A-Za-z0-9._:-]+$/);

const profileDescriptor = {
  profileVersion: privateConversationCandidateInputProfileVersion,
  profileId: privateConversationCandidateInputProfileId,
  state: "evaluation_candidate_only" as const,
  taskId: "AI-PRI-CONVERSE-001" as const,
  taskVersion:
    modelInputVNextTaskProfiles.private_conversation_v3.taskConfiguration
      .taskVersion,
  promptVersion:
    modelInputVNextTaskProfiles.private_conversation_v3.taskConfiguration
      .promptVersion,
  schemaVersion:
    modelInputVNextTaskProfiles.private_conversation_v3.taskConfiguration
      .schemaVersion,
  purpose: "private_conversation" as const,
  baseInputContractVersion: modelInputVNextContractVersion,
  baseInputProfileId: "private_conversation_v3" as const,
  baseInputProfileDigest: privateConversationProductionProfileDigest,
  exactProjectionIds: privateConversationCandidateExactProjectionIds,
  providerProjectionIds: privateConversationCandidateProviderProjectionIds,
  operationalReplayBinding: {
    profileVersion:
      "ctx006a6.private_provider_replay_operational_profile.v1" as const,
    mapperVersion: "ctx006a5.private_provider_native_mapper.v1" as const,
    replayVersion: "ctx006a5.private_provider_native_replay.v1" as const,
    transport: "manual_complete_response_output_item_replay" as const,
  },
  limits: privateConversationCandidateInputLimits,
  runtimeReachability: {
    registeredModelInputProfile: false as const,
    selectableModes: [] as const,
    providerProjectionImplemented: false as const,
    productionDispatchAuthorized: false as const,
  },
};

export const privateConversationCandidateInputProfile = deepFreeze({
  ...profileDescriptor,
  profileDigest: canonicalDigest(profileDescriptor),
});

const exactSourceSchema = z
  .object({
    sourceId: candidateEvaluationIdentitySchema,
    sourceVersion: z.number().int().positive(),
    authority: z.enum(["owner_private", "owner_private_memory"]),
    text: z
      .string()
      .min(1)
      .max(48_000)
      .refine(
        isWellFormedUnicode,
        "Candidate source text must be valid Unicode.",
      ),
    order: z.number().int().nonnegative(),
  })
  .strict();

export type PrivateConversationCandidateExactSource = z.infer<
  typeof exactSourceSchema
>;

const candidateInputOptionsSchema = z
  .object({
    exactProjectionId: z.enum(
      Object.values(privateConversationCandidateExactProjectionIds),
    ),
    messageCap: z.union([z.literal(24), z.literal(48)]),
    operationId: candidateEvaluationIdentitySchema,
    currentSourceId: candidateEvaluationIdentitySchema,
    transcript: z.array(exactSourceSchema).min(1).max(48),
    memory: z.array(exactSourceSchema).max(8),
    providerReplayItems: z.array(providerReplayItemReferenceSchema).max(2),
  })
  .strict();

export type PrivateConversationCandidateInputOptions = Readonly<{
  exactProjectionId: PrivateConversationCandidateExactProjectionId;
  messageCap: PrivateConversationCandidateCap;
  operationId: string;
  currentSourceId: string;
  transcript: readonly PrivateConversationCandidateExactSource[];
  memory: readonly PrivateConversationCandidateExactSource[];
  providerReplayItems: readonly ProviderReplayItemReference[];
}>;

function assertStrictlyIncreasing(
  sources: readonly PrivateConversationCandidateExactSource[],
  lane: "transcript" | "memory",
) {
  for (const [index, source] of sources.entries()) {
    const previous = sources[index - 1];
    if (previous && previous.order >= source.order) {
      throw new Error(`Candidate ${lane} order must be strictly increasing.`);
    }
  }
}

function assertReplayClosure(
  replay: readonly ProviderReplayItemReference[],
  currentOrder: number,
) {
  if (replay.length === 0) return;
  const first = replay[0]!;
  if (
    (replay.length === 1 && first.itemClass !== "assistant_message") ||
    (replay.length === 2 &&
      (first.itemClass !== "reasoning" ||
        replay[1]?.itemClass !== "assistant_message"))
  ) {
    throw new Error("Candidate replay item sequence is not admitted by A6.");
  }
  let canonicalBytes = 0;
  let estimatedTokens = 0;
  const handles = new Set<string>();
  for (const [index, item] of replay.entries()) {
    if (
      item.itemClass === "compaction" ||
      !privateConversationCandidateInputLimits.providerReplay.allowedItemClasses.includes(
        item.itemClass as "reasoning" | "assistant_message",
      )
    ) {
      throw new Error(
        "Candidate replay accepts only admitted A6 item classes.",
      );
    }
    if (
      handles.has(item.itemHandle) ||
      item.replayOrdinal !== index ||
      item.artifactId !== first.artifactId ||
      item.artifactHash !== first.artifactHash ||
      item.envelopeDigest !== first.envelopeDigest ||
      item.producingCompatibilityDigest !==
        first.producingCompatibilityDigest ||
      item.principalScopeDigest !== first.principalScopeDigest ||
      item.contextSegmentDigest !== first.contextSegmentDigest ||
      item.continuityEpoch !== first.continuityEpoch ||
      item.eligibilityEpoch !== first.eligibilityEpoch ||
      item.coverageDigest !== first.coverageDigest ||
      item.headSourceId !== first.headSourceId ||
      item.propagationCeiling !== "primary" ||
      item.causalCutoff.kind !== "private_trigger_ordinal" ||
      item.causalCutoff.kind !== first.causalCutoff.kind ||
      item.causalCutoff.value !== first.causalCutoff.value ||
      item.causalCutoff.value >= currentOrder
    ) {
      throw new Error(
        "Candidate replay identity, order, scope, or causality is invalid.",
      );
    }
    handles.add(item.itemHandle);
    canonicalBytes += item.canonicalByteLength;
    estimatedTokens += item.estimatedTokens;
  }
  if (
    canonicalBytes >
      privateConversationCandidateInputLimits.providerReplay
        .maxCanonicalBytes ||
    estimatedTokens >
      privateConversationCandidateInputLimits.providerReplay.maxEstimatedTokens
  ) {
    throw new Error("Candidate replay exceeds the admitted A6 growth limits.");
  }
}

function assertCandidateOptions(
  options: z.output<typeof candidateInputOptionsSchema>,
) {
  if (
    options.exactProjectionId !==
    privateConversationCandidateExactProjectionIds[options.messageCap]
  ) {
    throw new Error(
      "Candidate exact projection does not match its message cap.",
    );
  }
  if (options.transcript.length > options.messageCap) {
    throw new Error("Candidate transcript exceeds its selected message cap.");
  }
  if (
    options.transcript.some((source) => source.authority !== "owner_private") ||
    options.memory.some((source) => source.authority !== "owner_private_memory")
  ) {
    throw new Error(
      "Candidate transcript and memory authority lanes are invalid.",
    );
  }
  assertStrictlyIncreasing(options.transcript, "transcript");
  assertStrictlyIncreasing(options.memory, "memory");
  const current = options.transcript.at(-1)!;
  if (current.sourceId !== options.currentSourceId) {
    throw new Error(
      "Candidate input must retain the final current human source.",
    );
  }
  const sourceIds = new Set(
    [...options.transcript, ...options.memory].map((source) => source.sourceId),
  );
  if (sourceIds.size !== options.transcript.length + options.memory.length) {
    throw new Error("Candidate exact source IDs must be unique across lanes.");
  }
  const transcriptUnits = options.transcript.reduce(
    (total, source) => total + source.text.length,
    0,
  );
  const memoryUnits = options.memory.reduce(
    (total, source) => total + source.text.length,
    0,
  );
  if (
    transcriptUnits >
      privateConversationCandidateInputLimits.transcript.maxUtf16CodeUnits ||
    memoryUnits >
      privateConversationCandidateInputLimits.memory.maxUtf16CodeUnits ||
    transcriptUnits + memoryUnits >
      privateConversationCandidateInputLimits.total.maxUtf16CodeUnits
  ) {
    throw new Error(
      "Candidate exact sources exceed their closed text budgets.",
    );
  }
  assertReplayClosure(options.providerReplayItems, current.order);
}

const candidateInputBaseSchema = z
  .object({
    profileVersion: z.literal(privateConversationCandidateInputProfileVersion),
    profileId: z.literal(privateConversationCandidateInputProfileId),
    profileDigest: z.literal(
      privateConversationCandidateInputProfile.profileDigest,
    ),
    state: z.literal("evaluation_candidate_only"),
    taskId: z.literal("AI-PRI-CONVERSE-001"),
    taskVersion: z.literal(profileDescriptor.taskVersion),
    promptVersion: z.literal(profileDescriptor.promptVersion),
    schemaVersion: z.literal(profileDescriptor.schemaVersion),
    purpose: z.literal("private_conversation"),
    baseInputContractVersion: z.literal(modelInputVNextContractVersion),
    baseInputProfileId: z.literal("private_conversation_v3"),
    baseInputProfileDigest: z.literal(
      privateConversationProductionProfileDigest,
    ),
    exactProjectionId: candidateInputOptionsSchema.shape.exactProjectionId,
    messageCap: candidateInputOptionsSchema.shape.messageCap,
    operationId: candidateInputOptionsSchema.shape.operationId,
    currentSourceId: candidateInputOptionsSchema.shape.currentSourceId,
    transcript: candidateInputOptionsSchema.shape.transcript,
    memory: candidateInputOptionsSchema.shape.memory,
    providerReplayItems: candidateInputOptionsSchema.shape.providerReplayItems,
    runtimeReachability: z
      .object({
        registeredModelInputProfile: z.literal(false),
        selectableModes: z.tuple([]),
        providerProjectionImplemented: z.literal(false),
        productionDispatchAuthorized: z.literal(false),
      })
      .strict(),
    candidateDigest: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

export type PrivateConversationCandidateInput = z.infer<
  typeof candidateInputBaseSchema
>;

function candidateDigestFields<T extends Readonly<Record<string, unknown>>>(
  candidate: T,
) {
  return candidate;
}

export const privateConversationCandidateInputSchema =
  candidateInputBaseSchema.superRefine((candidate, context) => {
    const { candidateDigest, ...unsigned } = candidate;
    if (candidateDigest !== canonicalDigest(candidateDigestFields(unsigned))) {
      context.addIssue({
        code: "custom",
        path: ["candidateDigest"],
        message: "Candidate input digest does not match its closed projection.",
      });
    }
    try {
      assertCandidateOptions(candidate);
    } catch (error) {
      context.addIssue({
        code: "custom",
        path: [],
        message:
          error instanceof Error
            ? error.message
            : "Candidate input semantics are invalid.",
      });
    }
  });

export function buildPrivateConversationCandidateInput(
  rawOptions: PrivateConversationCandidateInputOptions,
): PrivateConversationCandidateInput {
  const unsigned = {
    profileVersion: privateConversationCandidateInputProfileVersion,
    profileId: privateConversationCandidateInputProfileId,
    profileDigest: privateConversationCandidateInputProfile.profileDigest,
    state: "evaluation_candidate_only" as const,
    taskId: "AI-PRI-CONVERSE-001" as const,
    taskVersion: profileDescriptor.taskVersion,
    promptVersion: profileDescriptor.promptVersion,
    schemaVersion: profileDescriptor.schemaVersion,
    purpose: "private_conversation" as const,
    baseInputContractVersion: modelInputVNextContractVersion,
    baseInputProfileId: "private_conversation_v3" as const,
    baseInputProfileDigest: privateConversationProductionProfileDigest,
    exactProjectionId: rawOptions.exactProjectionId,
    messageCap: rawOptions.messageCap,
    operationId: rawOptions.operationId,
    currentSourceId: rawOptions.currentSourceId,
    transcript: rawOptions.transcript,
    memory: rawOptions.memory,
    providerReplayItems: rawOptions.providerReplayItems,
    runtimeReachability: {
      registeredModelInputProfile: false as const,
      selectableModes: [] as [],
      providerProjectionImplemented: false as const,
      productionDispatchAuthorized: false as const,
    },
  };
  return deepFreeze(
    privateConversationCandidateInputSchema.parse({
      ...unsigned,
      candidateDigest: canonicalDigest(candidateDigestFields(unsigned)),
    }),
  );
}
