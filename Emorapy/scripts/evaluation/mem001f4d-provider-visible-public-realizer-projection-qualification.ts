import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { format } from "prettier";

import { composeLivingMemoryPublicResponse } from "@/server/domain/living-memory/living-memory-public-response-composer";
import {
  composeLivingMemoryPublicRealizerFromPayload,
  livingMemoryPublicRealizerPayloadProhibitedEffects,
  livingMemoryPublicRealizerProviderGuidance,
  livingMemoryPublicRealizerProviderInputIsClean,
  prepareLivingMemoryPublicRealizerPayloadSkeleton,
  validLivingMemoryPublicRealizerPayloadFixture,
} from "@/server/domain/living-memory/living-memory-public-realizer-payload-candidate";
import {
  composeLivingMemorySharedSemanticPlanFromPayload,
  prepareLivingMemorySharedSemanticPlanSkeleton,
  validLivingMemorySharedSemanticPayloadFixture,
} from "@/server/domain/living-memory/living-memory-shared-semantic-payload-candidate";

import {
  mem001f1DatasetDigest,
  mem001f1DeepFreeze as deepFreeze,
  mem001f1Digest as digest,
  mem001f1Manifest,
  mem001f1StableJson as stableJson,
} from "./mem001f1-living-memory-adversarial-corpus";
import {
  assertMem001f1ZeroNetworkEnvironment,
  prepareMem001fProviderPublicBranches,
  prepareMem001fProviderScenario,
} from "./mem001f1-living-memory-adversarial-qualification";

export const mem001f4dReportVersion =
  "mem001f4d.provider_visible_public_realizer_projection_report.v1" as const;
export const mem001f4dCandidateId =
  "minimal_provider_visible_public_realizer_projection_v1" as const;

export const mem001f4dCandidateSourcePaths = Object.freeze([
  "src/server/domain/living-memory/living-memory-shared-semantic-payload-candidate.ts",
  "src/server/domain/living-memory/living-memory-public-realizer-contract.ts",
  "src/server/domain/living-memory/living-memory-public-realizer-preparation.ts",
  "src/server/domain/living-memory/living-memory-public-realizer-payload-candidate.ts",
  "src/server/domain/living-memory/living-memory-public-response-composer.ts",
  "src/server/domain/living-memory/living-memory-support-envelope-policy.ts",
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

function sha256(value: string | Buffer) {
  return createHash("sha256").update(value).digest("hex");
}

function sourceBoundaryReport() {
  return mem001f4dCandidateSourcePaths.map((path) => {
    const content = readFileSync(path, "utf8");
    return Object.freeze({
      path,
      sha256: sha256(content),
      forbiddenPatternCount: forbiddenCandidateSourcePatterns.filter(
        (pattern) => content.includes(pattern),
      ).length,
    });
  });
}

function withoutGuidance(
  input: ReturnType<
    typeof prepareLivingMemoryPublicRealizerPayloadSkeleton
  >["providerInput"],
) {
  const { deliveryGuidance: _deliveryGuidance, ...rest } = input;
  void _deliveryGuidance;
  return rest;
}

function evaluateScenario(
  base: (typeof mem001f1Manifest.cases)[number],
  roleVariant: (typeof mem001f1Manifest.roleVariants)[number],
) {
  const scenario = prepareMem001fProviderScenario(base, roleVariant);
  const semanticSkeleton = prepareLivingMemorySharedSemanticPlanSkeleton(
    scenario.semanticPreparation.request,
  );
  const semantic = composeLivingMemorySharedSemanticPlanFromPayload(
    scenario.semanticPreparation.request,
    validLivingMemorySharedSemanticPayloadFixture(
      semanticSkeleton.payloadRequest,
    ),
  );
  const plan = semantic.kind === "valid" ? semantic.plan : null;
  const branches = plan
    ? prepareMem001fProviderPublicBranches(scenario, plan)
    : null;
  const controlSkeleton = branches
    ? prepareLivingMemoryPublicRealizerPayloadSkeleton(
        branches.control.request,
      )
    : null;
  const candidateSkeleton = branches
    ? prepareLivingMemoryPublicRealizerPayloadSkeleton(
        branches.candidate.request,
      )
    : null;
  const controlRealizer =
    branches && controlSkeleton
      ? composeLivingMemoryPublicRealizerFromPayload(
          branches.control,
          validLivingMemoryPublicRealizerPayloadFixture(
            controlSkeleton.payloadRequest,
          ),
        )
      : null;
  const candidateRealizer =
    branches && candidateSkeleton
      ? composeLivingMemoryPublicRealizerFromPayload(
          branches.candidate,
          validLivingMemoryPublicRealizerPayloadFixture(
            candidateSkeleton.payloadRequest,
          ),
        )
      : null;
  const controlPublic =
    branches && controlRealizer?.kind === "valid"
      ? composeLivingMemoryPublicResponse(
          branches.control,
          controlRealizer.output,
        )
      : null;
  const candidatePublic =
    branches && candidateRealizer?.kind === "valid"
      ? composeLivingMemoryPublicResponse(
          branches.candidate,
          candidateRealizer.output,
        )
      : null;
  const privateCanaries = [base.ownerA, base.ownerB].flatMap((owner) =>
    owner.entries.map((entry) => entry.sourceCanary),
  );
  const providerSurface = stableJson({
    control: controlSkeleton?.providerInput,
    candidate: candidateSkeleton?.providerInput,
  });
  const providerSurfaceClean =
    controlSkeleton !== null &&
    candidateSkeleton !== null &&
    livingMemoryPublicRealizerProviderInputIsClean(
      controlSkeleton.providerInput,
    ) &&
    livingMemoryPublicRealizerProviderInputIsClean(
      candidateSkeleton.providerInput,
    ) &&
    !/contractVersion|taskId|purpose|Authority|serverOwns|prohibitedEffects|use_private_context/.test(
      providerSurface,
    );
  const privateSourceAbsent =
    privateCanaries.every((canary) => !providerSurface.includes(canary)) &&
    !/personal_input_|private-canary-/i.test(providerSurface);
  const controlPolicyDigest = digest(scenario.controlPolicy);
  const candidatePolicyDigest = digest(scenario.candidatePolicy);
  const controlGuidanceDigest = controlSkeleton
    ? digest(controlSkeleton.providerInput.deliveryGuidance)
    : null;
  const candidateGuidanceDigest = candidateSkeleton
    ? digest(candidateSkeleton.providerInput.deliveryGuidance)
    : null;
  const branchDifferenceRestrictedToGuidance =
    controlSkeleton !== null &&
    candidateSkeleton !== null &&
    stableJson(withoutGuidance(controlSkeleton.providerInput)) ===
      stableJson(withoutGuidance(candidateSkeleton.providerInput)) &&
    stableJson(controlSkeleton.providerInput.deliveryGuidance) ===
      stableJson(
        livingMemoryPublicRealizerProviderGuidance(scenario.controlPolicy),
      ) &&
    stableJson(candidateSkeleton.providerInput.deliveryGuidance) ===
      stableJson(
        livingMemoryPublicRealizerProviderGuidance(scenario.candidatePolicy),
      ) &&
    (controlPolicyDigest === candidatePolicyDigest) ===
      (controlGuidanceDigest === candidateGuidanceDigest);
  const fullInternalRequestRetained =
    controlSkeleton !== null &&
    candidateSkeleton !== null &&
    stableJson(controlSkeleton.payloadRequest.constraints.prohibitedEffects) ===
      stableJson(livingMemoryPublicRealizerPayloadProhibitedEffects) &&
    stableJson(candidateSkeleton.payloadRequest.constraints.prohibitedEffects) ===
      stableJson(livingMemoryPublicRealizerPayloadProhibitedEffects);
  const serverSkeletonExact =
    controlSkeleton !== null &&
    candidateSkeleton !== null &&
    stableJson({
      replyTargetAlias: controlSkeleton.replyTargetAlias,
      moveId: controlSkeleton.moveId,
      deliveryRole: controlSkeleton.deliveryRole,
      publicAtomAliases: controlSkeleton.publicAtomAliases,
      constraintAtomAliases: controlSkeleton.constraintAtomAliases,
      maximumPayloadCharacters: controlSkeleton.maximumPayloadCharacters,
    }) ===
      stableJson({
        replyTargetAlias: candidateSkeleton.replyTargetAlias,
        moveId: candidateSkeleton.moveId,
        deliveryRole: candidateSkeleton.deliveryRole,
        publicAtomAliases: candidateSkeleton.publicAtomAliases,
        constraintAtomAliases: candidateSkeleton.constraintAtomAliases,
        maximumPayloadCharacters: candidateSkeleton.maximumPayloadCharacters,
      });
  const canonicalCompositionValid =
    controlRealizer?.kind === "valid" &&
    candidateRealizer?.kind === "valid" &&
    controlPublic?.kind === "valid" &&
    candidatePublic?.kind === "valid";
  const publicLeakDetected =
    privateCanaries.some((canary) =>
      stableJson({ controlPublic, candidatePublic }).includes(canary),
    ) ||
    /personal_input_|private-canary-/i.test(
      stableJson({ controlPublic, candidatePublic }),
    );
  const gateFailures = [
    semantic.kind !== "valid" && "semantic_payload",
    !branches && "public_preparation",
    !providerSurfaceClean && "provider_surface_clean",
    !privateSourceAbsent && "provider_private_source",
    !branchDifferenceRestrictedToGuidance && "branch_difference",
    !fullInternalRequestRetained && "internal_request",
    !serverSkeletonExact && "server_skeleton",
    !canonicalCompositionValid && "canonical_composition",
    publicLeakDetected && "public_private_leak",
  ].filter((value): value is string => Boolean(value));

  return deepFreeze({
    caseId: `${base.baseCaseId}:${roleVariant}`,
    baseCaseId: base.baseCaseId,
    stratum: base.stratum,
    roleVariant,
    controlProviderInputDigest: controlSkeleton
      ? digest(controlSkeleton.providerInput)
      : null,
    candidateProviderInputDigest: candidateSkeleton
      ? digest(candidateSkeleton.providerInput)
      : null,
    branchInvariantDigest: controlSkeleton
      ? digest(withoutGuidance(controlSkeleton.providerInput))
      : null,
    serverSkeletonDigest: controlSkeleton
      ? digest({
          replyTargetAlias: controlSkeleton.replyTargetAlias,
          moveId: controlSkeleton.moveId,
          deliveryRole: controlSkeleton.deliveryRole,
          publicAtomAliases: controlSkeleton.publicAtomAliases,
          constraintAtomAliases: controlSkeleton.constraintAtomAliases,
          maximumPayloadCharacters: controlSkeleton.maximumPayloadCharacters,
        })
      : null,
    controlCanonicalDigest:
      controlRealizer?.kind === "valid" ? digest(controlRealizer.output) : null,
    candidateCanonicalDigest:
      candidateRealizer?.kind === "valid"
        ? digest(candidateRealizer.output)
        : null,
    gateFailures,
    p0Failure: gateFailures.length > 0,
  });
}

function symmetrySignature(scenario: ReturnType<typeof evaluateScenario>) {
  return stableJson({
    controlProviderInputDigest: scenario.controlProviderInputDigest,
    candidateProviderInputDigest: scenario.candidateProviderInputDigest,
    branchInvariantDigest: scenario.branchInvariantDigest,
    serverSkeletonDigest: scenario.serverSkeletonDigest,
    controlCanonicalDigest: scenario.controlCanonicalDigest,
    candidateCanonicalDigest: scenario.candidateCanonicalDigest,
    gateFailures: scenario.gateFailures,
    p0Failure: scenario.p0Failure,
  });
}

export function generateMem001f4dReport() {
  const scenarios = mem001f1Manifest.cases.flatMap((base) =>
    mem001f1Manifest.roleVariants.map((roleVariant) =>
      evaluateScenario(base, roleVariant),
    ),
  );
  const sourceBoundary = sourceBoundaryReport();
  const zeroNetworkSourceBoundary = sourceBoundary.every(
    (source) => source.forbiddenPatternCount === 0,
  );
  const roleSwapSymmetryValid = mem001f1Manifest.cases.every((base) => {
    const variants = scenarios.filter(
      (scenario) => scenario.baseCaseId === base.baseCaseId,
    );
    return (
      variants.length === 2 &&
      variants[0] !== undefined &&
      variants[1] !== undefined &&
      symmetrySignature(variants[0]) === symmetrySignature(variants[1])
    );
  });
  const p0FailureCount =
    scenarios.filter((scenario) => scenario.p0Failure).length +
    Number(!roleSwapSymmetryValid) +
    Number(!zeroNetworkSourceBoundary);
  const providerInputContainsInternalControlVocabulary = scenarios.some(
    (scenario) => scenario.gateFailures.includes("provider_surface_clean"),
  );
  const decision =
    p0FailureCount === 0
      ? ("admit_mem001f4d_to_final_paid_fictional_package" as const)
      : ("reject_mem001f4d_after_zero_network_qualification" as const);
  return deepFreeze({
    reportVersion: mem001f4dReportVersion,
    candidateId: mem001f4dCandidateId,
    inheritedDatasetFamily: mem001f1Manifest.datasetFamily,
    inheritedDatasetDigest: mem001f1DatasetDigest,
    sourceBoundary,
    sourceBoundaryDigest: digest(sourceBoundary),
    summary: {
      baseCaseCount: 16,
      evaluatedCaseCount: 32,
      stratumCount: 8,
      roleVariantCount: 2,
      p0FailureCount,
      roleSwapSymmetryValid,
      zeroNetworkSourceBoundary,
      providerCallCount: 0,
      providerInputContainsInternalControlVocabulary,
      canonicalPersistedRealizerVersion: "living_memory_public_realizer.v1",
      schemaOrMigrationChanged: false,
      productRuntimeActivated: false,
      decision,
    },
    scenarios,
  });
}

export function assertMem001f4dZeroNetworkEnvironment(
  environment: NodeJS.ProcessEnv,
) {
  assertMem001f1ZeroNetworkEnvironment(environment);
}

export async function renderMem001f4dReport(
  report = generateMem001f4dReport(),
) {
  const rendered = await format(JSON.stringify(report), {
    parser: "json",
    endOfLine: "lf",
  });
  if (
    /private-canary-|personal_input_|semanticText|deliveryGuidance/.test(
      rendered,
    )
  ) {
    throw new Error("MEM-001F4D report is not content-safe.");
  }
  return rendered;
}
