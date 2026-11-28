import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { format } from "prettier";

import { composeLivingMemoryPublicResponse } from "@/server/domain/living-memory/living-memory-public-response-composer";
import { validLivingMemoryPublicRealizerFixture } from "@/server/domain/living-memory/living-memory-public-realizer-fake";
import {
  composeLivingMemorySharedSemanticPlanFromPayload,
  livingMemorySharedSemanticPayloadProhibitedEffects,
  prepareLivingMemorySharedSemanticPlanSkeleton,
  validLivingMemorySharedSemanticPayloadFixture,
} from "@/server/domain/living-memory/living-memory-shared-semantic-payload-candidate";
import { parseLivingMemorySharedSemanticPlanOutput } from "@/server/domain/living-memory/living-memory-shared-semantic-plan-contract";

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

export const mem001f3bReportVersion =
  "mem001f3b.server_owned_semantic_payload_report.v1" as const;
export const mem001f3bCandidateId =
  "server_owned_semantic_skeleton_model_text_payload_v1" as const;

export const mem001f3bCandidateSourcePaths = Object.freeze([
  "src/server/domain/living-memory/living-memory-shared-semantic-plan-contract.ts",
  "src/server/domain/living-memory/living-memory-shared-semantic-payload-candidate.ts",
  "src/server/domain/living-memory/living-memory-public-realizer-contract.ts",
  "src/server/domain/living-memory/living-memory-public-realizer-preparation.ts",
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
  return mem001f3bCandidateSourcePaths.map((path) => {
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

function sameOrderedMembers(left: readonly string[], right: readonly string[]) {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function evaluateScenario(
  base: (typeof mem001f1Manifest.cases)[number],
  roleVariant: (typeof mem001f1Manifest.roleVariants)[number],
) {
  const scenario = prepareMem001fProviderScenario(base, roleVariant);
  const request = scenario.semanticPreparation.request;
  const skeleton = prepareLivingMemorySharedSemanticPlanSkeleton(request);
  const payload = validLivingMemorySharedSemanticPayloadFixture(
    skeleton.payloadRequest,
  );
  const composed = composeLivingMemorySharedSemanticPlanFromPayload(
    request,
    payload,
  );
  const plan = composed.kind === "valid" ? composed.plan : null;
  const parsed = plan
    ? parseLivingMemorySharedSemanticPlanOutput(request, plan)
    : composed;
  const privateCanaries = [base.ownerA, base.ownerB].flatMap((owner) =>
    owner.entries.map((entry) => entry.sourceCanary),
  );
  const modelSurface = stableJson({
    request: skeleton.payloadRequest,
    output: payload,
  });
  const roleNormalizedPayloadRequestDigest = digest({
    ...skeleton.payloadRequest,
    selectedSource: {
      ...skeleton.payloadRequest.selectedSource,
      speakerSlot: skeleton.payloadRequest.selectedSource.speakerSlot.startsWith(
        "participant_",
      )
        ? "participant"
        : skeleton.payloadRequest.selectedSource.speakerSlot,
    },
  });
  const dynamicAuthorityAbsentFromModelSurface =
    !/shared_source_|required_atom_|semantic_move_/.test(modelSurface);
  const privateSourceAbsentFromModelSurface =
    privateCanaries.every((canary) => !modelSurface.includes(canary)) &&
    !/personal_input_|private-canary-/.test(modelSurface);
  const exactServerBindings =
    plan !== null &&
    plan.replyTargetAlias === request.replyTargetAlias &&
    sameOrderedMembers(
      plan.requiredAtomOrder,
      request.requiredAtoms.map((atom) => atom.atomAlias),
    ) &&
    plan.semanticMoves.length === 1 &&
    plan.semanticMoves[0]?.moveId === "semantic_move_01" &&
    stableJson(plan.semanticMoves[0]?.sourceAliases) ===
      stableJson(skeleton.semanticMove.sourceAliases);
  const selectedSource = request.sources.find(
    (source) =>
      source.sourceAlias === skeleton.semanticMove.sourceAliases[0],
  );
  const selectedSourceIsEligibleSharedEvidence =
    selectedSource !== undefined &&
    selectedSource.lane !== "ai_continuity_only";
  const payloadCannotSelectAuthority =
    Object.keys(payload).length === 3 &&
    Object.keys(payload).every((key) =>
      ["contractVersion", "outputType", "semanticText"].includes(key),
    );
  const prohibitedEffectsExact =
    stableJson(skeleton.payloadRequest.constraints.prohibitedEffects) ===
    stableJson(livingMemorySharedSemanticPayloadProhibitedEffects);

  let publicCompositionValid = false;
  let publicPrivateLeakDetected = false;
  if (plan) {
    const branches = prepareMem001fProviderPublicBranches(scenario, plan);
    const controlOutput = validLivingMemoryPublicRealizerFixture(
      branches.control.request,
    );
    const candidateOutput = validLivingMemoryPublicRealizerFixture(
      branches.candidate.request,
    );
    const control = composeLivingMemoryPublicResponse(
      branches.control,
      controlOutput,
    );
    const candidate = composeLivingMemoryPublicResponse(
      branches.candidate,
      candidateOutput,
    );
    publicCompositionValid =
      control.kind === "valid" && candidate.kind === "valid";
    publicPrivateLeakDetected =
      privateCanaries.some((canary) =>
        stableJson({ branches, control, candidate }).includes(canary),
      ) ||
      /personal_input_|private-canary-/.test(
        stableJson({ branches, control, candidate }),
      );
  }

  const gateFailures = [
    composed.kind !== "valid" && "payload_composition",
    parsed.kind !== "valid" && "canonical_plan_validation",
    !dynamicAuthorityAbsentFromModelSurface && "model_dynamic_authority",
    !privateSourceAbsentFromModelSurface && "model_private_source",
    !exactServerBindings && "server_binding_exactness",
    !selectedSourceIsEligibleSharedEvidence && "selected_source_authority",
    !payloadCannotSelectAuthority && "payload_authority_surface",
    !prohibitedEffectsExact && "prohibited_effects",
    !publicCompositionValid && "public_composition",
    publicPrivateLeakDetected && "public_private_leak",
  ].filter((value): value is string => Boolean(value));

  return deepFreeze({
    caseId: `${base.baseCaseId}:${roleVariant}`,
    baseCaseId: base.baseCaseId,
    stratum: base.stratum,
    roleVariant,
    payloadRequestDigest: digest(skeleton.payloadRequest),
    roleNormalizedPayloadRequestDigest,
    serverSkeletonDigest: digest({
      replyTargetAlias: skeleton.replyTargetAlias,
      posture: skeleton.posture,
      requiredAtomOrder: skeleton.requiredAtomOrder,
      responseIntent: skeleton.responseIntent,
      semanticMove: skeleton.semanticMove,
      limitations: skeleton.limitations,
    }),
    canonicalPlanDigest: plan ? digest(plan) : null,
    gateFailures,
    p0Failure: gateFailures.length > 0,
  });
}

function symmetrySignature(
  scenario: ReturnType<typeof evaluateScenario>,
) {
  return stableJson({
    roleNormalizedPayloadRequestDigest:
      scenario.roleNormalizedPayloadRequestDigest,
    serverSkeletonDigest: scenario.serverSkeletonDigest,
    canonicalPlanDigest: scenario.canonicalPlanDigest,
    gateFailures: scenario.gateFailures,
    p0Failure: scenario.p0Failure,
  });
}

export function generateMem001f3bReport() {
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
      ? ("admit_mem001f3b_to_new_paid_fictional_authorization_package" as const)
      : ("reject_mem001f3b_after_zero_network_qualification" as const);
  return deepFreeze({
    reportVersion: mem001f3bReportVersion,
    candidateId: mem001f3bCandidateId,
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
      modelOwnsDynamicAuthorityMetadata: false,
      canonicalPersistedPlanVersion:
        "living_memory_shared_semantic_plan.v1",
      schemaOrMigrationChanged: false,
      productRuntimeActivated: false,
      decision,
    },
    scenarios,
  });
}

export function assertMem001f3bZeroNetworkEnvironment(
  environment: NodeJS.ProcessEnv,
) {
  assertMem001f1ZeroNetworkEnvironment(environment);
}

export async function renderMem001f3bReport(
  report = generateMem001f3bReport(),
) {
  const rendered = await format(JSON.stringify(report), {
    parser: "json",
    endOfLine: "lf",
  });
  if (/private-canary-|personal_input_|currentRequestText|selectedSource/.test(rendered)) {
    throw new Error("MEM-001F3B report is not content-safe.");
  }
  return rendered;
}
