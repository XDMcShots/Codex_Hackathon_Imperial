import { z } from "zod";

import {
  privateConversationCandidateInputProfile,
  privateConversationCandidateInputLimits,
} from "@/server/ai/contracts/model-input-vnext-private-candidate-profile";
import {
  assertPrivateCandidateRawReplayEnvelope,
  type PrivateCandidateRawReplayEnvelope,
} from "@/server/ai/contracts/private-candidate-responses-projection";
import {
  canonicalJson,
  sha256Schema,
} from "@/server/ai/contracts/model-input-vnext-primitives";
import {
  contentFreeCanonicalDigest,
  evaluateProviderCommonSemanticEvidenceForContinuity,
  freezeProviderExecutionProfile,
  providerSemanticEvidenceSchema,
  type ProviderExecutionProfile,
  type ProviderSemanticEvidence,
} from "@/server/ai/provider-control/provider-execution-profile";

export const providerContinuityCompatibilityProfileVersion =
  "provider_continuity_compatibility_profile.v1" as const;
export const providerContinuityEvidenceVersion =
  "provider_continuity_evidence.v1" as const;
export const providerContinuityLifecycleEvidenceVersion =
  "provider_continuity_lifecycle_evidence.v1" as const;

const positiveSafeInteger = z
  .number()
  .int()
  .min(1)
  .max(Number.MAX_SAFE_INTEGER);
const nonnegativeSafeInteger = z
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER);

const lifecycleEvidenceSchema = z
  .object({
    version: z.literal(providerContinuityLifecycleEvidenceVersion),
    continuityProfileDigest: sha256Schema,
    providerExecutionProfileDigest: sha256Schema,
    operationalProfileDigest: sha256Schema,
    principalScopeDigest: sha256Schema,
    contextSegmentDigest: sha256Schema,
    continuityEpoch: nonnegativeSafeInteger,
    eligibilityEpoch: nonnegativeSafeInteger,
    sourceVersionClosureDigest: sha256Schema,
    dependencyClosureDigest: sha256Schema,
    chronologyClosureDigest: sha256Schema,
    invalidationDecision: z.enum(["validated", "rejected"]),
    invalidationDecisionDigest: sha256Schema,
  })
  .strict();

export type ProviderContinuityLifecycleEvidence = Readonly<
  z.infer<typeof lifecycleEvidenceSchema>
>;

type ProviderContinuityLifecycleEvidenceInput = Readonly<
  Omit<ProviderContinuityLifecycleEvidence, "invalidationDecisionDigest">
>;

export type ProviderContinuityCompatibilityProfile = Readonly<{
  version: typeof providerContinuityCompatibilityProfileVersion;
  providerExecutionProfileDigest: string;
  candidateInputProfileDigest: string;
  operationalProfileVersion: string;
  operationalProfileDigest: string;
  mapperVersion: string;
  replayVersion: string;
  transport: "manual_complete_response_output_item_replay";
  requestPosture: Readonly<{
    store: false;
    truncation: "disabled";
    previousResponseId: "absent";
    conversation: "absent";
    reasoningContext: "current_turn";
    reasoningMode: string;
    reasoningEffort: string;
    reasoningSummary: "disabled";
    textVerbosity: "low" | "medium" | "high";
    toolsEnabled: false;
  }>;
  limits: typeof privateConversationCandidateInputLimits.providerReplay;
}>;

export type ProviderContinuityEvidence = Readonly<{
  version: typeof providerContinuityEvidenceVersion;
  continuityProfileDigest: string;
  providerExecutionProfileDigest: string;
  operationalProfileDigest: string;
  semanticEvidence: ProviderSemanticEvidence;
  rawReplayEnvelope: PrivateCandidateRawReplayEnvelope;
  lifecycleEvidence: ProviderContinuityLifecycleEvidence;
  dependencyDepth: number;
  coverageEntries: number;
}>;

export type ProviderContinuityValidationResult = Readonly<{
  decision: "validated" | "rejected";
  outcomeCode: string;
  faultDomain: "base_transport" | "continuity_profile";
}>;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function reject(
  outcomeCode: string,
  faultDomain: ProviderContinuityValidationResult["faultDomain"] = "continuity_profile",
): ProviderContinuityValidationResult {
  return { decision: "rejected", outcomeCode, faultDomain };
}

export function freezeProviderContinuityCompatibilityProfile(
  input: Readonly<{
    providerExecutionProfile: ProviderExecutionProfile;
    operationalProfileDigest: string;
  }>,
): Readonly<{
  profile: ProviderContinuityCompatibilityProfile;
  digest: string;
}> {
  const execution = freezeProviderExecutionProfile(
    input.providerExecutionProfile,
  );
  if (!sha256Schema.safeParse(input.operationalProfileDigest).success) {
    throw new Error("provider_continuity_operational_profile_digest_invalid");
  }
  const posture = execution.profile.requestPosture;
  if (
    posture.store !== false ||
    posture.truncation !== "disabled" ||
    posture.conversation !== "absent" ||
    posture.previousResponseId !== "absent" ||
    posture.reasoning.context !== "current_turn" ||
    posture.reasoning.mode === null ||
    posture.reasoning.effort === null ||
    posture.reasoning.summary !== "disabled" ||
    posture.tools.count !== 0
  ) {
    throw new Error("provider_continuity_request_posture_invalid");
  }
  const profile = deepFreeze({
    version: providerContinuityCompatibilityProfileVersion,
    providerExecutionProfileDigest: execution.digest,
    candidateInputProfileDigest:
      privateConversationCandidateInputProfile.profileDigest,
    operationalProfileVersion:
      privateConversationCandidateInputProfile.operationalReplayBinding
        .profileVersion,
    operationalProfileDigest: input.operationalProfileDigest,
    mapperVersion:
      privateConversationCandidateInputProfile.operationalReplayBinding
        .mapperVersion,
    replayVersion:
      privateConversationCandidateInputProfile.operationalReplayBinding
        .replayVersion,
    transport:
      privateConversationCandidateInputProfile.operationalReplayBinding
        .transport,
    requestPosture: {
      store: false as const,
      truncation: "disabled" as const,
      previousResponseId: "absent" as const,
      conversation: "absent" as const,
      reasoningContext: "current_turn" as const,
      reasoningMode: posture.reasoning.mode,
      reasoningEffort: posture.reasoning.effort,
      reasoningSummary: "disabled" as const,
      textVerbosity: posture.text.verbosity,
      toolsEnabled: false as const,
    },
    limits: privateConversationCandidateInputLimits.providerReplay,
  });
  return Object.freeze({
    profile,
    digest: contentFreeCanonicalDigest(
      "emorapy.provider_continuity_compatibility_profile.v1",
      profile,
    ),
  });
}

export function freezeProviderContinuityLifecycleEvidence(
  input: ProviderContinuityLifecycleEvidenceInput,
): ProviderContinuityLifecycleEvidence {
  const parsed = lifecycleEvidenceSchema
    .omit({ invalidationDecisionDigest: true })
    .safeParse(input);
  if (!parsed.success) {
    throw new Error("provider_continuity_lifecycle_evidence_invalid");
  }
  return deepFreeze({
    ...parsed.data,
    invalidationDecisionDigest: contentFreeCanonicalDigest(
      "emorapy.provider_continuity_lifecycle_decision.v1",
      parsed.data,
    ),
  });
}

function outputFaultDomain(items: readonly unknown[]) {
  for (const item of items) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return "base_transport" as const;
    }
    const candidate = item as Record<string, unknown>;
    if (!["message", "reasoning"].includes(String(candidate.type))) {
      return "base_transport" as const;
    }
    if (candidate.type === "message" && candidate.role !== "assistant") {
      return "base_transport" as const;
    }
  }
  return "continuity_profile" as const;
}

export function evaluateProviderContinuityEvidence(
  providerExecutionProfile: ProviderExecutionProfile,
  continuityProfile: ProviderContinuityCompatibilityProfile,
  evidence: ProviderContinuityEvidence,
): ProviderContinuityValidationResult {
  let frozenProfile: ReturnType<
    typeof freezeProviderContinuityCompatibilityProfile
  >;
  try {
    frozenProfile = freezeProviderContinuityCompatibilityProfile({
      providerExecutionProfile,
      operationalProfileDigest: continuityProfile.operationalProfileDigest,
    });
  } catch {
    return reject("continuity_profile_invalid");
  }
  if (
    evidence.version !== providerContinuityEvidenceVersion ||
    canonicalJson(frozenProfile.profile) !== canonicalJson(continuityProfile) ||
    evidence.continuityProfileDigest !== frozenProfile.digest ||
    evidence.providerExecutionProfileDigest !==
      frozenProfile.profile.providerExecutionProfileDigest ||
    evidence.operationalProfileDigest !==
      frozenProfile.profile.operationalProfileDigest
  ) {
    return reject("continuity_profile_digest_mismatch");
  }
  const semantic = providerSemanticEvidenceSchema.safeParse(
    evidence.semanticEvidence,
  );
  if (!semantic.success) return reject("continuity_semantic_evidence_invalid");
  const common = evaluateProviderCommonSemanticEvidenceForContinuity(
    providerExecutionProfile,
    semantic.data,
  );
  if (common.decision === "rejected") {
    return reject(common.outcomeCode, "base_transport");
  }
  const expectedPosture = frozenProfile.profile.requestPosture;
  if (
    semantic.data.reasoningContext !== expectedPosture.reasoningContext ||
    semantic.data.reasoningMode !== expectedPosture.reasoningMode ||
    semantic.data.reasoningEffort !== expectedPosture.reasoningEffort ||
    semantic.data.reasoningSummary !== "null" ||
    semantic.data.textVerbosity !== expectedPosture.textVerbosity
  ) {
    return reject("continuity_effective_posture_mismatch");
  }
  try {
    assertPrivateCandidateRawReplayEnvelope(
      evidence.rawReplayEnvelope,
      evidence.rawReplayEnvelope.scope,
    );
  } catch {
    return reject(
      "continuity_output_shape_invalid",
      outputFaultDomain(
        Array.isArray(evidence.rawReplayEnvelope?.items)
          ? evidence.rawReplayEnvelope.items
          : [],
      ),
    );
  }
  const itemTypes = evidence.rawReplayEnvelope.items.map((item) => item.type);
  if (!(
    (itemTypes.length === 1 && itemTypes[0] === "message") ||
    (itemTypes.length === 2 &&
      itemTypes[0] === "reasoning" &&
      itemTypes[1] === "message")
  )) {
    return reject("continuity_output_order_invalid");
  }
  const canonicalByteLength = Buffer.byteLength(
    canonicalJson(evidence.rawReplayEnvelope.items),
    "utf8",
  );
  if (
    canonicalByteLength > frozenProfile.profile.limits.maxCanonicalBytes ||
    canonicalByteLength > frozenProfile.profile.limits.maxEstimatedTokens ||
    !positiveSafeInteger.safeParse(evidence.dependencyDepth).success ||
    evidence.dependencyDepth >
      frozenProfile.profile.limits.maxSemanticDependencyDepth ||
    !positiveSafeInteger.safeParse(evidence.coverageEntries).success ||
    evidence.coverageEntries > frozenProfile.profile.limits.maxCoverageEntries
  ) {
    return reject("continuity_growth_limit_exceeded");
  }
  const lifecycle = lifecycleEvidenceSchema.safeParse(
    evidence.lifecycleEvidence,
  );
  let canonicalLifecycle: ProviderContinuityLifecycleEvidence | undefined;
  if (lifecycle.success) {
    try {
      canonicalLifecycle = freezeProviderContinuityLifecycleEvidence({
        version: lifecycle.data.version,
        continuityProfileDigest: lifecycle.data.continuityProfileDigest,
        providerExecutionProfileDigest:
          lifecycle.data.providerExecutionProfileDigest,
        operationalProfileDigest: lifecycle.data.operationalProfileDigest,
        principalScopeDigest: lifecycle.data.principalScopeDigest,
        contextSegmentDigest: lifecycle.data.contextSegmentDigest,
        continuityEpoch: lifecycle.data.continuityEpoch,
        eligibilityEpoch: lifecycle.data.eligibilityEpoch,
        sourceVersionClosureDigest: lifecycle.data.sourceVersionClosureDigest,
        dependencyClosureDigest: lifecycle.data.dependencyClosureDigest,
        chronologyClosureDigest: lifecycle.data.chronologyClosureDigest,
        invalidationDecision: lifecycle.data.invalidationDecision,
      });
    } catch {
      canonicalLifecycle = undefined;
    }
  }
  if (
    !lifecycle.success ||
    !canonicalLifecycle ||
    canonicalLifecycle.invalidationDecisionDigest !==
      lifecycle.data.invalidationDecisionDigest ||
    lifecycle.data.continuityProfileDigest !== frozenProfile.digest ||
    lifecycle.data.providerExecutionProfileDigest !==
      frozenProfile.profile.providerExecutionProfileDigest ||
    lifecycle.data.operationalProfileDigest !==
      frozenProfile.profile.operationalProfileDigest ||
    lifecycle.data.principalScopeDigest !==
      evidence.rawReplayEnvelope.scope.principalScopeDigest ||
    lifecycle.data.contextSegmentDigest !==
      evidence.rawReplayEnvelope.scope.contextSegmentDigest ||
    lifecycle.data.continuityEpoch !==
      evidence.rawReplayEnvelope.scope.continuityEpoch ||
    lifecycle.data.eligibilityEpoch !==
      evidence.rawReplayEnvelope.scope.eligibilityEpoch ||
    lifecycle.data.invalidationDecision !== "validated"
  ) {
    return reject("continuity_lifecycle_evidence_rejected");
  }
  return {
    decision: "validated",
    outcomeCode: "continuity_profile_validated",
    faultDomain: "continuity_profile",
  };
}

export function providerContinuityEvidenceDigest(
  evidence: ProviderContinuityEvidence,
) {
  return contentFreeCanonicalDigest("emorapy.provider_continuity_evidence.v1", {
    ...evidence,
    rawReplayEnvelope: {
      ...evidence.rawReplayEnvelope,
      items: evidence.rawReplayEnvelope.items.map((item) =>
        contentFreeCanonicalDigest("emorapy.provider_continuity_item.v1", item),
      ),
    },
    semanticEvidence: contentFreeCanonicalDigest(
      "emorapy.provider_semantic_evidence.v1",
      evidence.semanticEvidence,
    ),
  });
}
