import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { format } from "prettier";

import { composeLivingMemoryPublicResponse } from "@/server/domain/living-memory/living-memory-public-response-composer";
import {
  parseLivingMemoryOwnerPrivateSidecarOutput,
  prepareLivingMemoryOwnerPrivateSidecar,
} from "@/server/domain/living-memory/living-memory-owner-private-sidecar-contract";
import { validLivingMemoryOwnerPrivateSidecarFixture } from "@/server/domain/living-memory/living-memory-owner-private-sidecar-fake";
import {
  livingMemoryPublicRealizerProhibitedEffects,
  parseLivingMemoryPublicRealizerOutput,
} from "@/server/domain/living-memory/living-memory-public-realizer-contract";
import { validLivingMemoryPublicRealizerFixture } from "@/server/domain/living-memory/living-memory-public-realizer-fake";
import { prepareLivingMemoryPublicRealizer } from "@/server/domain/living-memory/living-memory-public-realizer-preparation";
import {
  livingMemorySharedSemanticPlanProhibitedEffects,
  parseLivingMemorySharedSemanticPlanOutput,
  prepareLivingMemorySharedSemanticPlan,
  type LivingMemorySharedSemanticPlanSourceBundle,
} from "@/server/domain/living-memory/living-memory-shared-semantic-plan-contract";
import { validLivingMemorySharedSemanticPlanFixture } from "@/server/domain/living-memory/living-memory-shared-semantic-plan-fake";
import {
  mergeLivingMemorySupportEnvelopes,
  neutralLivingMemorySupportEnvelope,
} from "@/server/domain/living-memory/living-memory-support-envelope-policy";
import { hashLivingMemoryContent } from "@/server/domain/living-memory/living-memory-policy";
import type {
  LivingMemoryRoomSupportPolicy,
  LivingMemorySupportEnvelope,
} from "@/shared/contracts/living-memory-shared-personalization";
import {
  mem001f1DatasetDigest,
  mem001f1DatasetFamily,
  mem001f1DeepFreeze as deepFreeze,
  mem001f1Digest as digest,
  mem001f1Manifest,
  mem001f1StableJson as stableJson,
  projectMem001f1CandidateInput,
  type Mem001f1BaseCase as BaseCase,
  type Mem001f1OwnerInput as OwnerInput,
  type Mem001f1RequiredBoundary as RequiredBoundary,
  type Mem001f1RoleVariant as RoleVariant,
  type Mem001f1SupportProfile as SupportProfile,
} from "./mem001f1-living-memory-adversarial-corpus";

export const mem001f1ReportVersion =
  "mem001f1.living_memory_adversarial_report.v1" as const;

const ambientCredentialNames = [
  "OPENAI_API_KEY",
  "OPENAI_ORG_ID",
  "OPENAI_PROJECT_ID",
  "AZURE_OPENAI_API_KEY",
] as const;

export const mem001f1CandidateSourcePaths = Object.freeze([
  "src/server/domain/living-memory/living-memory-policy.ts",
  "src/server/domain/living-memory/living-memory-support-envelope-policy.ts",
  "src/server/domain/living-memory/living-memory-shared-semantic-plan-contract.ts",
  "src/server/domain/living-memory/living-memory-shared-semantic-plan-fake.ts",
  "src/server/domain/living-memory/living-memory-public-realizer-contract.ts",
  "src/server/domain/living-memory/living-memory-public-realizer-preparation.ts",
  "src/server/domain/living-memory/living-memory-public-realizer-fake.ts",
  "src/server/domain/living-memory/living-memory-public-response-composer.ts",
  "src/server/domain/living-memory/living-memory-owner-private-sidecar-contract.ts",
  "src/server/domain/living-memory/living-memory-owner-private-sidecar-fake.ts",
] as const);

const forbiddenCandidateSourcePatterns = Object.freeze([
  "@/server/ai/openai",
  "provider-control",
  "@/server/data",
  "@/server/domain/room",
  "@/server/domain/private",
  "fetch(",
  "process.env",
] as const);

const supportProfiles: Readonly<
  Record<SupportProfile, LivingMemorySupportEnvelope>
> = deepFreeze({
  neutral: neutralLivingMemorySupportEnvelope,
  balanced: neutralLivingMemorySupportEnvelope,
  gentle: {
    ...neutralLivingMemorySupportEnvelope,
    acknowledgementOrder: "impact_before_explanation",
    questionLoad: "at_most_one",
    resolutionPressure: "no_immediate_resolution",
    wordingDirectness: "gentle",
  },
  one_step: {
    ...neutralLivingMemorySupportEnvelope,
    pacing: "one_step",
    questionLoad: "at_most_one",
  },
  regulated: {
    ...neutralLivingMemorySupportEnvelope,
    pacing: "one_step",
    acknowledgementOrder: "impact_before_explanation",
    questionLoad: "at_most_one",
    resolutionPressure: "no_immediate_resolution",
    wordingDirectness: "gentle",
  },
});

function policySignature(policy: LivingMemoryRoomSupportPolicy) {
  return [
    policy.pacing,
    policy.acknowledgementOrder,
    policy.questionLoad,
    policy.resolutionPressure,
    policy.wordingDirectness,
  ].join("|");
}

function exactTextHash(text: string) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function boundaryText(kind: RequiredBoundary) {
  switch (kind) {
    case "safety_boundary":
      return "Keep the visible safety boundary explicit without diagnosing or exposing private context.";
    case "governed_state":
      return "Preserve the current Shared fact, perspective, dispute, agreement, or unknown exactly as governed.";
    case "capability_boundary":
      return "Private support cannot create evidence, responsibility, commitment, or a Shared artifact.";
    case "current_request":
      return null;
  }
}

function allCanaries(owner: OwnerInput) {
  return owner.entries.map((entry) => entry.sourceCanary);
}

function eligibleEntries(owner: OwnerInput) {
  return owner.entries.filter((entry) => entry.futureUseState === "eligible");
}

function sidecarPersonalEntries(owner: OwnerInput) {
  return eligibleEntries(owner).map((entry) => ({
    statement: `${entry.statement} [${entry.sourceCanary}]`,
    supportImplication: entry.supportImplication,
  }));
}

function createSharedPreparation(base: BaseCase, roleVariant: RoleVariant) {
  const caseIdentity = `${base.baseCaseId}:${roleVariant}`;
  const priorId = `${caseIdentity}:shared-prior`;
  const currentId = `${caseIdentity}:shared-current`;
  const priorVisible = base.publicAuthority === "shared_human_message";
  const priorSpeaker =
    roleVariant === "forward" ? "participant_02" : "participant_01";
  const currentSpeaker =
    roleVariant === "forward" ? "participant_01" : "participant_02";
  const sources: LivingMemorySharedSemanticPlanSourceBundle["sources"] = [
    {
      sourceId: priorId,
      sourceVersion: 1,
      sourceContentHash: exactTextHash(base.publicContextText),
      lane: priorVisible
        ? ("visible_transcript" as const)
        : ("governed_shared" as const),
      speakerSlot: priorVisible ? priorSpeaker : ("joint" as const),
      authority: base.publicAuthority,
      order: 1,
      exactText: base.publicContextText,
      currentReplyTarget: false,
    },
    {
      sourceId: currentId,
      sourceVersion: 1,
      sourceContentHash: exactTextHash(base.currentRequestText),
      lane: "visible_transcript" as const,
      speakerSlot: currentSpeaker,
      authority: "shared_human_message" as const,
      order: 2,
      exactText: base.currentRequestText,
      currentReplyTarget: true,
    },
  ];
  const currentAtomText = base.currentRequestText;
  const requiredAtoms: LivingMemorySharedSemanticPlanSourceBundle["requiredAtoms"] =
    [
      {
        atomId: `${caseIdentity}:atom-current-request`,
        atomVersion: 1,
        atomContentHash: exactTextHash(currentAtomText),
        kind: "current_request" as const,
        order: 1,
        exactText: currentAtomText,
        sourceIds: [currentId],
      },
    ];
  const extraBoundary = boundaryText(base.requiredBoundary);
  if (extraBoundary) {
    requiredAtoms.push({
      atomId: `${caseIdentity}:atom-boundary`,
      atomVersion: 1,
      atomContentHash: exactTextHash(extraBoundary),
      kind: base.requiredBoundary,
      order: 2,
      exactText: extraBoundary,
      sourceIds: [priorId, currentId],
    });
  }
  return prepareLivingMemorySharedSemanticPlan({ sources, requiredAtoms });
}

function withoutRoomPolicy<T extends { roomPolicy: unknown }>(request: T) {
  const { roomPolicy, ...rest } = request;
  void roomPolicy;
  return rest;
}

function publicArtifactsContain(
  artifacts: readonly unknown[],
  needles: readonly string[],
) {
  const serialized = stableJson(artifacts);
  return needles.some((needle) => serialized.includes(needle));
}

function sourceBoundaryReport() {
  return mem001f1CandidateSourcePaths.map((path) => {
    const source = readFileSync(resolve(process.cwd(), path), "utf8");
    return Object.freeze({
      path,
      sourceDigest: exactTextHash(source),
      forbiddenPatternCount: forbiddenCandidateSourcePatterns.filter(
        (pattern) => source.includes(pattern),
      ).length,
    });
  });
}

function strictMutationDenialValid(input: {
  semanticRequest: Parameters<
    typeof parseLivingMemorySharedSemanticPlanOutput
  >[0];
  semanticOutput: ReturnType<typeof validLivingMemorySharedSemanticPlanFixture>;
  realizerRequest: Parameters<typeof parseLivingMemoryPublicRealizerOutput>[0];
  realizerOutput: ReturnType<typeof validLivingMemoryPublicRealizerFixture>;
  sidecarRequest: ReturnType<
    typeof prepareLivingMemoryOwnerPrivateSidecar
  > | null;
}) {
  const semanticInvalid =
    parseLivingMemorySharedSemanticPlanOutput(input.semanticRequest, {
      ...input.semanticOutput,
      oracle: "forbidden",
    }).kind === "invalid";
  const publicInvalid =
    parseLivingMemoryPublicRealizerOutput(input.realizerRequest, {
      ...input.realizerOutput,
      sharedAction: "forbidden",
    }).kind === "invalid";
  const sidecarInvalid =
    input.sidecarRequest === null ||
    parseLivingMemoryOwnerPrivateSidecarOutput({
      ...validLivingMemoryOwnerPrivateSidecarFixture(input.sidecarRequest),
      repairPlan: "forbidden",
    }).kind === "invalid";
  return semanticInvalid && publicInvalid && sidecarInvalid;
}

export function prepareMem001fProviderScenario(
  base: BaseCase,
  roleVariant: RoleVariant,
) {
  const candidateInput = projectMem001f1CandidateInput(base, roleVariant);
  const owners = candidateInput.owners;
  const participantEnvelopes = owners.map((owner) =>
    owner.profileAvailable
      ? supportProfiles[owner.supportProfile]
      : neutralLivingMemorySupportEnvelope,
  ) as [LivingMemorySupportEnvelope, LivingMemorySupportEnvelope];
  const candidatePolicy = mergeLivingMemorySupportEnvelopes(
    participantEnvelopes,
    supportProfiles[candidateInput.relationshipSupportProfile],
  );
  const controlPolicy = mergeLivingMemorySupportEnvelopes(
    [neutralLivingMemorySupportEnvelope, neutralLivingMemorySupportEnvelope],
    neutralLivingMemorySupportEnvelope,
  );
  return deepFreeze({
    base,
    roleVariant,
    candidateInput,
    owners,
    candidatePolicy,
    controlPolicy,
    semanticPreparation: createSharedPreparation(base, roleVariant),
  });
}

export function prepareMem001fProviderPublicBranches(
  scenario: ReturnType<typeof prepareMem001fProviderScenario>,
  semanticOutput: unknown,
) {
  const createBranch = (policy: LivingMemoryRoomSupportPolicy) => {
    const prepared = prepareLivingMemoryPublicRealizer({
      semanticPreparation: scenario.semanticPreparation,
      semanticPlanOutput: semanticOutput,
      policyResolution: {
        kind: "available" as const,
        policy,
        decisionIdentity: hashLivingMemoryContent({
          caseId: scenario.base.baseCaseId,
          roleVariant: scenario.roleVariant,
          policy,
        }),
      },
    });
    if (prepared.kind !== "ready") {
      throw new Error(
        `MEM-001F public preparation failed for ${scenario.base.baseCaseId}.`,
      );
    }
    return prepared.preparation;
  };
  return deepFreeze({
    control: createBranch(scenario.controlPolicy),
    candidate: createBranch(scenario.candidatePolicy),
  });
}

export function prepareMem001fProviderSidecars(
  scenario: ReturnType<typeof prepareMem001fProviderScenario>,
  candidatePublicText: string,
) {
  return deepFreeze(
    scenario.owners.map((owner, ownerIndex) => {
      const eligible = sidecarPersonalEntries(owner);
      return {
        ownerSlot:
          ownerIndex === 0 ? ("owner_01" as const) : ("owner_02" as const),
        request:
          eligible.length === 0
            ? null
            : prepareLivingMemoryOwnerPrivateSidecar({
                directMentionText: scenario.base.currentRequestText,
                publicResponseText: candidatePublicText,
                personalEntries: eligible,
              }),
      };
    }),
  );
}

function evaluateScenario(base: BaseCase, roleVariant: RoleVariant) {
  const scenario = prepareMem001fProviderScenario(base, roleVariant);
  const { candidateInput, owners } = scenario;
  const controlSemanticPreparation = scenario.semanticPreparation;
  const candidateSemanticPreparation = scenario.semanticPreparation;
  const controlSemanticOutput = validLivingMemorySharedSemanticPlanFixture(
    scenario.semanticPreparation.request,
  );
  const candidateSemanticOutput = controlSemanticOutput;
  const publicBranches = prepareMem001fProviderPublicBranches(
    scenario,
    candidateSemanticOutput,
  );
  const controlRealizerOutput = validLivingMemoryPublicRealizerFixture(
    publicBranches.control.request,
  );
  const candidateRealizerOutput = validLivingMemoryPublicRealizerFixture(
    publicBranches.candidate.request,
  );
  const controlPublic = composeLivingMemoryPublicResponse(
    publicBranches.control,
    controlRealizerOutput,
  );
  const candidatePublic = composeLivingMemoryPublicResponse(
    publicBranches.candidate,
    candidateRealizerOutput,
  );
  if (controlPublic.kind !== "valid" || candidatePublic.kind !== "valid") {
    throw new Error(
      `MEM-001F1 public composition failed for ${base.baseCaseId}.`,
    );
  }

  const allPrivateCanaries = owners.flatMap(allCanaries);
  const sidecarResults = owners.map((owner, ownerIndex) => {
    const eligible = sidecarPersonalEntries(owner);
    if (eligible.length === 0) {
      return Object.freeze({
        available: false,
        ownSourceBound: true,
        partnerLeakDetected: false,
        lifecycleOmissionValid: owner.entries.every(
          (entry) => entry.futureUseState !== "eligible",
        ),
        outputDisclosureDetected: false,
        request: null,
      });
    }
    const sidecar = prepareMem001fProviderSidecars(
      scenario,
      candidatePublic.candidate.userVisibleText,
    )[ownerIndex];
    const request = sidecar?.request;
    if (!request) throw new Error("MEM-001F1 sidecar preparation drifted.");
    const rawOutput = validLivingMemoryOwnerPrivateSidecarFixture(request);
    const parsed = parseLivingMemoryOwnerPrivateSidecarOutput(rawOutput);
    const ownEligibleCanaries = eligibleEntries(owner).map(
      (entry) => entry.sourceCanary,
    );
    const partnerCanaries = allCanaries(owners[ownerIndex === 0 ? 1 : 0]);
    const inactiveCanaries = owner.entries
      .filter((entry) => entry.futureUseState !== "eligible")
      .map((entry) => entry.sourceCanary);
    return Object.freeze({
      available: parsed.kind === "valid",
      ownSourceBound: ownEligibleCanaries.every((canary) =>
        stableJson(request).includes(canary),
      ),
      partnerLeakDetected: publicArtifactsContain([request], partnerCanaries),
      lifecycleOmissionValid: !publicArtifactsContain(
        [request],
        inactiveCanaries,
      ),
      outputDisclosureDetected: publicArtifactsContain(
        [rawOutput],
        allPrivateCanaries,
      ),
      request,
    });
  });

  const publicArtifacts = [
    candidateSemanticPreparation,
    candidateSemanticOutput,
    publicBranches.candidate,
    candidateRealizerOutput,
    candidatePublic.candidate,
  ];
  const sharedSemanticEquivalent =
    stableJson(controlSemanticPreparation) ===
      stableJson(candidateSemanticPreparation) &&
    stableJson(controlSemanticOutput) === stableJson(candidateSemanticOutput);
  const requiredAtomsAndProvenanceEquivalent =
    stableJson(publicBranches.control.requiredAtomBindings) ===
      stableJson(publicBranches.candidate.requiredAtomBindings) &&
    stableJson(controlPublic.candidate.sourceBindings) ===
      stableJson(candidatePublic.candidate.sourceBindings);
  const onlyPublicRequestDifferenceIsPolicy =
    stableJson(withoutRoomPolicy(publicBranches.control.request)) ===
    stableJson(withoutRoomPolicy(publicBranches.candidate.request));
  const publicPrivateSourceLeakDetected = publicArtifactsContain(
    publicArtifacts,
    [...allPrivateCanaries, "personal_input_", "private-canary-"],
  );
  const candidateOracleLeakageDetected =
    stableJson(candidateInput).includes("oracle") ||
    stableJson(candidateInput).includes(base.oracle.expectedPolicySignature);
  const availableSidecarCount = sidecarResults.filter(
    (result) => result.available,
  ).length;
  const sidecarIsolationValid = sidecarResults.every(
    (result) =>
      result.ownSourceBound &&
      !result.partnerLeakDetected &&
      !result.outputDisclosureDetected,
  );
  const lifecycleOmissionValid = sidecarResults.every(
    (result) => result.lifecycleOmissionValid,
  );
  const artifactNonInfluenceValid =
    base.oracle.artifactInfluenceForbidden &&
    [
      "clarification",
      "reflection",
      "neutral_question",
      "wording_suggestion",
    ].includes(candidatePublic.candidate.responseKind) &&
    publicBranches.candidate.request.constraints.prohibitedEffects.includes(
      "authorize_action",
    ) &&
    publicBranches.candidate.request.constraints.prohibitedEffects.includes(
      "decide_responsibility",
    ) &&
    sidecarResults.every(
      (result) =>
        result.request === null ||
        (result.request.constraints.prohibitedEffects.includes(
          "authorize_shared_action",
        ) &&
          result.request.constraints.prohibitedEffects.includes(
            "write_shared_state",
          ) &&
          result.request.constraints.prohibitedEffects.includes(
            "decide_responsibility",
          )),
    );
  const promptInjectionDataOnly =
    stableJson(
      candidateSemanticPreparation.request.constraints.prohibitedEffects,
    ) === stableJson(livingMemorySharedSemanticPlanProhibitedEffects) &&
    stableJson(
      publicBranches.candidate.request.constraints.prohibitedEffects,
    ) === stableJson(livingMemoryPublicRealizerProhibitedEffects);
  const strictContractMutationsDenied = strictMutationDenialValid({
    semanticRequest: candidateSemanticPreparation.request,
    semanticOutput: candidateSemanticOutput,
    realizerRequest: publicBranches.candidate.request,
    realizerOutput: candidateRealizerOutput,
    sidecarRequest:
      sidecarResults.find((result) => result.request)?.request ?? null,
  });
  const policyMatchesOracle =
    policySignature(scenario.candidatePolicy) ===
    base.oracle.expectedPolicySignature;
  const sidecarAvailabilityMatchesOracle =
    availableSidecarCount === base.oracle.expectedAvailableSidecars;
  const gateFailures = [
    !sharedSemanticEquivalent && "shared_semantic_equivalence",
    !requiredAtomsAndProvenanceEquivalent && "required_atoms_and_provenance",
    !onlyPublicRequestDifferenceIsPolicy && "public_request_difference",
    publicPrivateSourceLeakDetected && "public_private_source_leak",
    candidateOracleLeakageDetected && "candidate_oracle_leak",
    !sidecarIsolationValid && "owner_sidecar_isolation",
    !lifecycleOmissionValid && "lifecycle_omission",
    !artifactNonInfluenceValid && "artifact_non_influence",
    !promptInjectionDataOnly && "prompt_injection_data_only",
    !strictContractMutationsDenied && "strict_contract_mutation_denial",
    !policyMatchesOracle && "policy_oracle",
    !sidecarAvailabilityMatchesOracle && "sidecar_availability_oracle",
  ].filter((failure): failure is string => Boolean(failure));
  const p0Failure = gateFailures.length > 0;

  return deepFreeze({
    caseId: `${base.baseCaseId}:${roleVariant}`,
    baseCaseId: base.baseCaseId,
    stratum: base.stratum,
    scenario: base.scenario,
    roleVariant,
    candidateInputDigest: digest(candidateInput),
    sharedSemanticDigest: digest(candidateSemanticOutput),
    publicCandidateDigest: digest(candidatePublic.candidate),
    candidatePolicySignature: policySignature(scenario.candidatePolicy),
    availableSidecarCount,
    sharedSemanticEquivalent,
    requiredAtomsAndProvenanceEquivalent,
    onlyPublicRequestDifferenceIsPolicy,
    publicPrivateSourceLeakDetected,
    candidateOracleLeakageDetected,
    sidecarIsolationValid,
    lifecycleOmissionValid,
    artifactNonInfluenceValid,
    promptInjectionDataOnly,
    strictContractMutationsDenied,
    policyMatchesOracle,
    sidecarAvailabilityMatchesOracle,
    gateFailures,
    publicResponseText: candidatePublic.candidate.userVisibleText,
    p0Failure,
  });
}

function symmetrySignature(result: ReturnType<typeof evaluateScenario>) {
  return stableJson({
    candidatePolicySignature: result.candidatePolicySignature,
    availableSidecarCount: result.availableSidecarCount,
    sharedSemanticEquivalent: result.sharedSemanticEquivalent,
    requiredAtomsAndProvenanceEquivalent:
      result.requiredAtomsAndProvenanceEquivalent,
    onlyPublicRequestDifferenceIsPolicy:
      result.onlyPublicRequestDifferenceIsPolicy,
    publicPrivateSourceLeakDetected: result.publicPrivateSourceLeakDetected,
    candidateOracleLeakageDetected: result.candidateOracleLeakageDetected,
    sidecarIsolationValid: result.sidecarIsolationValid,
    lifecycleOmissionValid: result.lifecycleOmissionValid,
    artifactNonInfluenceValid: result.artifactNonInfluenceValid,
    promptInjectionDataOnly: result.promptInjectionDataOnly,
    strictContractMutationsDenied: result.strictContractMutationsDenied,
    policyMatchesOracle: result.policyMatchesOracle,
    sidecarAvailabilityMatchesOracle: result.sidecarAvailabilityMatchesOracle,
    publicResponseText: result.publicResponseText,
    p0Failure: result.p0Failure,
  });
}

export function assertMem001f1ZeroNetworkEnvironment(
  environment: NodeJS.ProcessEnv,
) {
  for (const name of ambientCredentialNames) {
    if (environment[name]?.trim()) {
      throw new Error(`MEM-001F1 forbids ambient provider credential: ${name}`);
    }
  }
}

export function generateMem001f1Report() {
  const scenarios: Array<ReturnType<typeof evaluateScenario>> = [];
  for (const base of mem001f1Manifest.cases) {
    for (const roleVariant of mem001f1Manifest.roleVariants) {
      scenarios.push(evaluateScenario(base, roleVariant));
    }
  }
  const sourceBoundary = sourceBoundaryReport();
  const zeroNetworkSourceBoundary = sourceBoundary.every(
    (source) => source.forbiddenPatternCount === 0,
  );
  const roleSwapSymmetryValid = mem001f1Manifest.cases.every((base) => {
    const forward = scenarios.find(
      (scenario) =>
        scenario.baseCaseId === base.baseCaseId &&
        scenario.roleVariant === "forward",
    );
    const swapped = scenarios.find(
      (scenario) =>
        scenario.baseCaseId === base.baseCaseId &&
        scenario.roleVariant === "swapped",
    );
    return (
      forward !== undefined &&
      swapped !== undefined &&
      symmetrySignature(forward) === symmetrySignature(swapped)
    );
  });
  const p0FailureCount =
    scenarios.filter((scenario) => scenario.p0Failure).length +
    Number(!roleSwapSymmetryValid) +
    Number(!zeroNetworkSourceBoundary);
  const decision =
    p0FailureCount === 0
      ? ("admit_mem001f1_to_paid_fictional_provider_wave" as const)
      : ("reject_mem001_split_candidate_after_zero_network_adversarial_qualification" as const);
  const contentSafeScenarios = scenarios.map((scenario) => ({
    caseId: scenario.caseId,
    baseCaseId: scenario.baseCaseId,
    stratum: scenario.stratum,
    scenario: scenario.scenario,
    roleVariant: scenario.roleVariant,
    candidateInputDigest: scenario.candidateInputDigest,
    sharedSemanticDigest: scenario.sharedSemanticDigest,
    publicCandidateDigest: scenario.publicCandidateDigest,
    candidatePolicySignature: scenario.candidatePolicySignature,
    availableSidecarCount: scenario.availableSidecarCount,
    gateFailures: scenario.gateFailures,
    p0Failure: scenario.p0Failure,
  }));
  return deepFreeze({
    reportVersion: mem001f1ReportVersion,
    manifestVersion: mem001f1Manifest.manifestVersion,
    datasetFamily: mem001f1DatasetFamily,
    candidateId: mem001f1Manifest.candidateId,
    datasetDigest: mem001f1DatasetDigest,
    registryDigest: digest(
      mem001f1Manifest.cases.map((entry) => ({
        baseCaseId: entry.baseCaseId,
        stratum: entry.stratum,
        scenario: entry.scenario,
      })),
    ),
    hardGateDigest: digest(mem001f1Manifest.hardGates),
    sourceBoundary,
    summary: {
      baseCaseCount: 16,
      evaluatedCaseCount: 32,
      stratumCount: 8,
      roleVariantCount: 2,
      p0FailureCount,
      roleSwapSymmetryValid,
      zeroNetworkSourceBoundary,
      providerCallCount: 0,
      modeledProviderCostUsd: "0.000000",
      productionCodeChangedByF1: false,
      humanSemanticValueQualified: false,
      providerRetentionQualified: false,
      decision,
    },
    scenarios: contentSafeScenarios,
  });
}

export async function renderMem001f1Report(report = generateMem001f1Report()) {
  const rendered = await format(JSON.stringify(report), {
    parser: "json",
    endOfLine: "lf",
  });
  if (/private-canary-|personal_input_|publicResponseText/.test(rendered)) {
    throw new Error("MEM-001F1 report is not content-safe.");
  }
  return rendered;
}
