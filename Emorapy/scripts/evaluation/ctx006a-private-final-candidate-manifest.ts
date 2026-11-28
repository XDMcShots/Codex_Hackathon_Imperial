import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { format } from "prettier";

import { resolveCtxEvidencePath } from "./ctx-evidence-path";
import { ctx006a1Digest, stableJson } from "./ctx006a1-private-baseline";
import {
  assertCtx006a4ImmutableControls,
  assertCtx006a4ZeroNetworkEnvironment,
  generateCtx006a4ReadinessReport,
} from "./ctx006a4-private-candidate-manifest-readiness";
import { ctx006a6ProfileDigest } from "./ctx006a6-private-provider-replay-operational-profile";

export const ctx006aFinalManifestVersion =
  "ctx006a.private_final_candidate_manifest.v1" as const;
export const ctx006aParentClosureReportVersion =
  "ctx006a.parent_closure_report.v1" as const;
export const ctx006aParentClosureDecision =
  "close_ctx006a_zero_network_harness_with_three_candidate_manifest" as const;
export const ctx006aParentRejectionDecision =
  "reject_ctx006a_parent_closure_for_control_drift" as const;

const a4ManifestDigest =
  "eac0d14193d42c820e65082ccf2cd0170afd4b07dad1a5c4da2e6a89d8b3ed35";
type ControlBinding = Readonly<{
  controlId: "ctx006a4" | "ctx006a5" | "ctx006a6" | "ctx006a7" | "ctx_fnd_001" | "ctx_fnd_002";
  path: string;
  sha256: string;
  expectedMarker: string;
}>;

export const ctx006aParentControlBindings: readonly ControlBinding[] =
  Object.freeze([
    {
      controlId: "ctx006a4",
      path: "tests/fixtures/ctx006a4-private-candidate-readiness-report.json",
      sha256:
        "245403c8ef7532828518ff97a1a4422ae3a8e3d80abf6d71df8c8eb3103821ed",
      expectedMarker: "candidate_manifest_frozen_with_blocking_zero_network_gaps",
    },
    {
      controlId: "ctx006a5",
      path: "tests/fixtures/ctx006a5-private-provider-native-roundtrip-report.json",
      sha256:
        "3e08e331b57ec037f6b2fb49195bd0f9527538e65d73594ab0f2df2fe71285c4",
      expectedMarker:
        "provider_native_mapping_roundtrip_verified_operational_profile_still_blocked",
    },
    {
      controlId: "ctx006a6",
      path: "tests/fixtures/ctx006a6-private-provider-replay-operational-report.json",
      sha256:
        "ce1b8fe3021003d6c02a0708120b88e791017ddfd041ee49c7dd4667fba96bfb",
      expectedMarker: "admit_runtime_inert_provider_replay_profile",
    },
    {
      controlId: "ctx006a7",
      path: "docs/90-evidence-and-inventory/122-ctx-006a7-compact-necessity-go-no-go-decision.md",
      sha256:
        "be8c60b20c5f099e48ec788132abdd0fca7f8307fa4e104f0071c4afbfee5dee",
      expectedMarker: "reject_compact_before_ctx006b_as_unproven_scope",
    },
    {
      controlId: "ctx_fnd_001",
      path: "docs/90-evidence-and-inventory/129-ctx-fnd-001c4-chatroom-foundation-closure-decision.md",
      sha256:
        "aa102120f73e604f11244f8c5741cb6a302498e6a63df915fd68f485b371f544",
      expectedMarker:
        "verify_model_input_foundation_for_chatroom_scope_without_new_public_schema_or_activation",
    },
    {
      controlId: "ctx_fnd_002",
      path: "docs/90-evidence-and-inventory/136-ctx-fnd-002e6-provider-cutover-readiness-scoped-parent-closure-verification.md",
      sha256:
        "94fa638444d1e67b4e3755962d861951a367dcc78ffa09b7d813b0f3ae530231",
      expectedMarker:
        "integrated_for_fictional_local_and_cutover_contract_scope",
    },
  ]);

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function sha256File(path: string) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export function assertCtx006aParentImmutableControls(root = process.cwd()) {
  assertCtx006a4ImmutableControls(root);
  for (const control of ctx006aParentControlBindings) {
    const path = resolveCtxEvidencePath(root, control.path);
    if (sha256File(path) !== control.sha256) {
      throw new Error(`CTX-006A parent control drifted: ${control.controlId}`);
    }
    if (!readFileSync(path, "utf8").includes(control.expectedMarker)) {
      throw new Error(
        `CTX-006A parent control semantics drifted: ${control.controlId}`,
      );
    }
  }

  const a4 = generateCtx006a4ReadinessReport();
  if (
    a4.manifestDigest !== a4ManifestDigest ||
    a4.summary.decision !==
      "candidate_manifest_frozen_with_blocking_zero_network_gaps"
  ) {
    throw new Error("CTX-006A parent generated control semantics drifted.");
  }
}

const futureProviderMeasurements = Object.freeze([
  "quality_and_user_value",
  "provider_input_count",
  "latency",
  "cost",
  "provider_behavior",
] as const);

export const ctx006aFinalCandidateManifest = deepFreeze({
  manifestVersion: ctx006aFinalManifestVersion,
  historicalManifest: {
    version: "ctx006a4.private_candidate_manifest.v1",
    digest: a4ManifestDigest,
    mutationAllowed: false,
  },
  controls: ctx006aParentControlBindings,
  candidates: [
    {
      candidateId: "repaired_exact_cap24_control",
      family: "repaired_bounded_exact",
      messageCap: 24,
      qualification: "zero_network_qualified",
      operationalProfileDigest: null,
      productionCompatibility: "current_schema_compatible_control",
      futureProviderMeasurements,
      winnerStatus: "not_selected",
    },
    {
      candidateId: "admitted_exact_cap48",
      family: "larger_exact",
      messageCap: 48,
      qualification: "zero_network_qualified",
      operationalProfileDigest: null,
      productionCompatibility:
        "current_schema_incompatible_source_content_item_cap_32",
      futureProviderMeasurements,
      winnerStatus: "not_selected",
    },
    {
      candidateId: "provider_native_item_transport",
      family: "bounded_provider_native_replay",
      messageCap: null,
      qualification: "zero_network_qualified_runtime_inert",
      operationalProfileDigest: ctx006a6ProfileDigest,
      productionCompatibility: "runtime_inert",
      futureProviderMeasurements,
      winnerStatus: "not_selected",
    },
  ],
  rejectedCandidates: [
    {
      candidateId: "private_server_side_compaction",
      disposition: "reject_compact_before_ctx006b_as_unproven_scope",
      evidenceId: "EMO-EVID-CTX-006A7-001",
      reopenOnlyByNewEvidenceBackedGoal: true,
    },
  ],
  boundaries: {
    corpusMutationAuthorized: false,
    thresholdMutationAuthorized: false,
    capSearchAuthorized: false,
    productionSchemaChangeAuthorized: false,
    runtimeIntegrationAuthorized: false,
    providerExecutionAuthorized: false,
    paidExecutionAuthorized: false,
    winnerSelected: false,
  },
});

export type Ctx006aFinalCandidateManifest =
  typeof ctx006aFinalCandidateManifest;

function assertManifestIntegrity(manifest: Ctx006aFinalCandidateManifest) {
  if (manifest.manifestVersion !== ctx006aFinalManifestVersion) {
    throw new Error("CTX-006A final manifest version drifted.");
  }
  if (
    stableJson(manifest) !== stableJson(ctx006aFinalCandidateManifest) ||
    manifest.candidates.map((candidate) => candidate.candidateId).join(",") !==
      "repaired_exact_cap24_control,admitted_exact_cap48,provider_native_item_transport" ||
    manifest.rejectedCandidates[0]?.disposition !==
      "reject_compact_before_ctx006b_as_unproven_scope" ||
    manifest.candidates[2]?.operationalProfileDigest !== ctx006a6ProfileDigest ||
    Object.values(manifest.boundaries).some((value) => value !== false)
  ) {
    throw new Error("CTX-006A final candidate or authority state drifted.");
  }
}

export type Ctx006aParentClosureReport = Readonly<{
  reportVersion: typeof ctx006aParentClosureReportVersion;
  manifestVersion: typeof ctx006aFinalManifestVersion;
  manifestDigest: string;
  controls: typeof ctx006aParentControlBindings;
  candidates: Ctx006aFinalCandidateManifest["candidates"];
  rejectedCandidates: Ctx006aFinalCandidateManifest["rejectedCandidates"];
  summary: Readonly<{
    admittedCandidateCount: 3;
    rejectedCandidateCount: 1;
    decision: typeof ctx006aParentClosureDecision;
    zeroNetwork: true;
    winnerSelected: false;
    providerExecutionAuthorized: false;
    paidExecutionAuthorized: false;
    productionChangeAuthorized: false;
  }>;
}>;

export function generateCtx006aParentClosureReport(
  manifest: Ctx006aFinalCandidateManifest = ctx006aFinalCandidateManifest,
): Ctx006aParentClosureReport {
  assertManifestIntegrity(manifest);
  return deepFreeze({
    reportVersion: ctx006aParentClosureReportVersion,
    manifestVersion: manifest.manifestVersion,
    manifestDigest: ctx006a1Digest(manifest),
    controls: manifest.controls,
    candidates: manifest.candidates,
    rejectedCandidates: manifest.rejectedCandidates,
    summary: {
      admittedCandidateCount: 3,
      rejectedCandidateCount: 1,
      decision: ctx006aParentClosureDecision,
      zeroNetwork: true,
      winnerSelected: false,
      providerExecutionAuthorized: false,
      paidExecutionAuthorized: false,
      productionChangeAuthorized: false,
    },
  });
}

export async function renderCtx006aParentClosureReport(
  report: Ctx006aParentClosureReport,
) {
  return format(JSON.stringify(report), { parser: "json", endOfLine: "lf" });
}

export function assertCtx006aParentZeroNetworkEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
) {
  assertCtx006a4ZeroNetworkEnvironment(environment as NodeJS.ProcessEnv);
}
