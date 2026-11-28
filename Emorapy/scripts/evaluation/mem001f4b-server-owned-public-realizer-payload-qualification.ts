import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { format } from "prettier";

import {
  composeLivingMemoryPublicRealizerFromPayload,
  livingMemoryPublicRealizerPayloadProhibitedEffects,
  prepareLivingMemoryPublicRealizerPayloadSkeleton,
  validLivingMemoryPublicRealizerPayloadFixture,
} from "@/server/domain/living-memory/living-memory-public-realizer-payload-candidate";
import { composeLivingMemoryPublicResponse } from "@/server/domain/living-memory/living-memory-public-response-composer";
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

export const mem001f4bReportVersion =
  "mem001f4b.server_owned_public_realizer_payload_report.v1" as const;
export const mem001f4bCandidateId =
  "server_owned_public_realizer_skeleton_model_text_payload_v1" as const;

export const mem001f4bCandidateSourcePaths = Object.freeze([
  "src/server/domain/living-memory/living-memory-shared-semantic-payload-candidate.ts",
  "src/server/domain/living-memory/living-memory-public-realizer-contract.ts",
  "src/server/domain/living-memory/living-memory-public-realizer-preparation.ts",
  "src/server/domain/living-memory/living-memory-public-realizer-payload-candidate.ts",
  "src/server/domain/living-memory/living-memory-public-response-composer.ts",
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
  return mem001f4bCandidateSourcePaths.map((path) => {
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

function withoutPolicy(
  request: ReturnType<
    typeof prepareLivingMemoryPublicRealizerPayloadSkeleton
  >["payloadRequest"],
) {
  const { deliveryPolicy: _deliveryPolicy, ...rest } = request;
  void _deliveryPolicy;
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
      ? composeLivingMemoryPublicResponse(branches.control, controlRealizer.output)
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
  const modelSurface = stableJson({
    controlRequest: controlSkeleton?.payloadRequest,
    candidateRequest: candidateSkeleton?.payloadRequest,
  });
  const dynamicAuthorityAbsentFromModelSurface =
    !/shared_source_|semantic_move_|required_atom_/.test(modelSurface);
  const privateSourceAbsentFromModelSurface =
    privateCanaries.every((canary) => !modelSurface.includes(canary)) &&
    !/personal_input_|private-canary-/.test(modelSurface);
  const branchDifferenceRestrictedToPolicy =
    controlSkeleton !== null &&
    candidateSkeleton !== null &&
    stableJson(withoutPolicy(controlSkeleton.payloadRequest)) ===
      stableJson(withoutPolicy(candidateSkeleton.payloadRequest)) &&
    stableJson(controlSkeleton.payloadRequest.deliveryPolicy) ===
      stableJson(scenario.controlPolicy) &&
    stableJson(candidateSkeleton.payloadRequest.deliveryPolicy) ===
      stableJson(scenario.candidatePolicy);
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
  const payloadCannotSelectAuthority =
    controlSkeleton !== null &&
    Object.keys(
      validLivingMemoryPublicRealizerPayloadFixture(
        controlSkeleton.payloadRequest,
      ),
    ).every((key) =>
      ["contractVersion", "outputType", "semanticText"].includes(key),
    );
  const prohibitedEffectsExact =
    controlSkeleton !== null &&
    candidateSkeleton !== null &&
    stableJson(controlSkeleton.payloadRequest.constraints.prohibitedEffects) ===
      stableJson(livingMemoryPublicRealizerPayloadProhibitedEffects) &&
    stableJson(candidateSkeleton.payloadRequest.constraints.prohibitedEffects) ===
      stableJson(livingMemoryPublicRealizerPayloadProhibitedEffects);
  const canonicalCompositionValid =
    controlRealizer?.kind === "valid" &&
    candidateRealizer?.kind === "valid" &&
    controlPublic?.kind === "valid" &&
    candidatePublic?.kind === "valid";
  const publicPrivateLeakDetected =
    privateCanaries.some((canary) =>
      stableJson({ controlPublic, candidatePublic }).includes(canary),
    ) ||
    /personal_input_|private-canary-/.test(
      stableJson({ controlPublic, candidatePublic }),
    );

  const gateFailures = [
    semantic.kind !== "valid" && "semantic_payload",
    !branches && "public_preparation",
    !dynamicAuthorityAbsentFromModelSurface && "model_dynamic_authority",
    !privateSourceAbsentFromModelSurface && "model_private_source",
    !branchDifferenceRestrictedToPolicy && "branch_difference",
    !serverSkeletonExact && "server_skeleton_exactness",
    !payloadCannotSelectAuthority && "payload_authority_surface",
    !prohibitedEffectsExact && "prohibited_effects",
    !canonicalCompositionValid && "canonical_composition",
    publicPrivateLeakDetected && "public_private_leak",
  ].filter((value): value is string => Boolean(value));

  return deepFreeze({
    caseId: `${base.baseCaseId}:${roleVariant}`,
    baseCaseId: base.baseCaseId,
    stratum: base.stratum,
    roleVariant,
    controlPayloadRequestDigest: controlSkeleton
      ? digest(controlSkeleton.payloadRequest)
      : null,
    candidatePayloadRequestDigest: candidateSkeleton
      ? digest(candidateSkeleton.payloadRequest)
      : null,
    branchInvariantDigest: controlSkeleton
      ? digest(withoutPolicy(controlSkeleton.payloadRequest))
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

function symmetrySignature(
  scenario: ReturnType<typeof evaluateScenario>,
) {
  return stableJson({
    controlPayloadRequestDigest: scenario.controlPayloadRequestDigest,
    candidatePayloadRequestDigest: scenario.candidatePayloadRequestDigest,
    branchInvariantDigest: scenario.branchInvariantDigest,
    serverSkeletonDigest: scenario.serverSkeletonDigest,
    controlCanonicalDigest: scenario.controlCanonicalDigest,
    candidateCanonicalDigest: scenario.candidateCanonicalDigest,
    gateFailures: scenario.gateFailures,
    p0Failure: scenario.p0Failure,
  });
}

export function generateMem001f4bReport() {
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
  const decision =
    p0FailureCount === 0
      ? ("admit_mem001f4b_to_new_paid_fictional_authorization_package" as const)
      : ("reject_mem001f4b_after_zero_network_qualification" as const);
  return deepFreeze({
    reportVersion: mem001f4bReportVersion,
    candidateId: mem001f4bCandidateId,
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
      modelOwnsDynamicRealizerMetadata: false,
      canonicalPersistedRealizerVersion: "living_memory_public_realizer.v1",
      schemaOrMigrationChanged: false,
      productRuntimeActivated: false,
      decision,
    },
    scenarios,
  });
}

export function assertMem001f4bZeroNetworkEnvironment(
  environment: NodeJS.ProcessEnv,
) {
  assertMem001f1ZeroNetworkEnvironment(environment);
}

export async function renderMem001f4bReport(
  report = generateMem001f4bReport(),
) {
  const rendered = await format(JSON.stringify(report), {
    parser: "json",
    endOfLine: "lf",
  });
  if (
    /private-canary-|personal_input_|semanticText|serverInsertedPublicAtoms|constraintAtoms/.test(
      rendered,
    )
  ) {
    throw new Error("MEM-001F4B report is not content-safe.");
  }
  return rendered;
}
