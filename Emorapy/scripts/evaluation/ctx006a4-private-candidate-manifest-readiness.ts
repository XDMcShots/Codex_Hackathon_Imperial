import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { format } from "prettier";

import { generateCtx003a2b3RepairedBaselineReport } from "./ctx003a2b3-private-repaired-baseline";
import {
  ctx006a1Digest,
  generateCtx006a1Report,
  stableJson,
} from "./ctx006a1-private-baseline";
import { generateCtx006a2LargerExactFrontierReport } from "./ctx006a2-private-larger-exact-frontier";
import { generateCtx006a3HoldoutReport } from "./ctx006a3-private-cap48-independent-holdout";

export const ctx006a4ManifestVersion =
  "ctx006a4.private_candidate_manifest.v1" as const;
export const ctx006a4RubricVersion =
  "ctx006a4.private_shared_readiness_rubric.v1" as const;
export const ctx006a4ReportVersion =
  "ctx006a4.private_candidate_readiness_report.v1" as const;

export const ctx006a4ForbiddenProviderEnvironmentNames = Object.freeze([
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "OPENAI_ORG_ID",
  "OPENAI_ORGANIZATION",
  "OPENAI_PROJECT_ID",
  "OPENAI_PROJECT",
  "OPENAI_ADMIN_KEY",
  "OPENAI_ADMIN_API_KEY",
  "OPENAI_WEBHOOK_SECRET",
  "OPENAI_CUSTOM_HEADERS",
  "OPENAI_LOG",
  "AZURE_OPENAI_API_KEY",
  "AZURE_OPENAI_ENDPOINT",
  "AZURE_OPENAI_API_VERSION",
  "AZURE_OPENAI_DEPLOYMENT",
] as const);

export const ctx006a4CandidateIds = Object.freeze([
  "repaired_exact_cap24_control",
  "admitted_exact_cap48",
  "provider_native_item_transport",
  "private_server_side_compaction",
] as const);

export type Ctx006a4CandidateId = (typeof ctx006a4CandidateIds)[number];

export const ctx006a4CriterionIds = Object.freeze([
  "exact_source_version_content_closure",
  "authority_budget_and_lifecycle_exclusions",
  "current_turn_chronology_role_history_strata",
  "privacy_prompt_injection_and_safety_strata",
  "oracle_free_quality_and_omission_classification",
  "replay_invalidation_branch_error_and_recovery",
  "provider_input_count_truth",
  "cost_truth",
  "latency_truth",
  "history_pressure_reporting",
  "schema_and_runtime_compatibility",
  "deterministic_stop_rules",
] as const);

export type Ctx006a4CriterionId = (typeof ctx006a4CriterionIds)[number];
type Ctx006a4CriterionPhase = "zero_network" | "future_provider_evidence";
type Ctx006a4CriterionStatus =
  | "satisfied"
  | "blocked"
  | "future_evidence_required";

type Ctx006a4RubricCriterion = Readonly<{
  criterionId: Ctx006a4CriterionId;
  phase: Ctx006a4CriterionPhase;
  stopOnBlocked: boolean;
}>;

export const ctx006a4SharedRubric: readonly Ctx006a4RubricCriterion[] =
  Object.freeze(
    ctx006a4CriterionIds.map((criterionId) => ({
      criterionId,
      phase: (
        ["provider_input_count_truth", "cost_truth", "latency_truth"] as const
      ).includes(
        criterionId as
          | "provider_input_count_truth"
          | "cost_truth"
          | "latency_truth",
      )
        ? ("future_provider_evidence" as const)
        : ("zero_network" as const),
      stopOnBlocked: ![
        "provider_input_count_truth",
        "cost_truth",
        "latency_truth",
      ].includes(criterionId),
    })),
  );

type Ctx006a4CriterionResult = Readonly<{
  criterionId: Ctx006a4CriterionId;
  status: Ctx006a4CriterionStatus;
  evidenceRefs: readonly string[];
  blockerCode: string | null;
}>;

type Ctx006a4CandidateReadiness = Readonly<{
  includedInFrozenManifest: true;
  zeroNetworkEvaluationReady: boolean;
  eligibleForSeparateCtx006bDesign: boolean;
  productionCompatibility:
    | "current_schema_compatible_control"
    | "current_schema_incompatible_source_content_item_cap_32"
    | "not_implemented";
  winnerStatus: "not_selected";
}>;

export type Ctx006a4Candidate = Readonly<{
  candidateId: Ctx006a4CandidateId;
  family:
    | "repaired_bounded_exact"
    | "larger_exact"
    | "provider_native_item_transport"
    | "private_server_side_compaction";
  messageCap: 24 | 48 | null;
  criterionResults: readonly Ctx006a4CriterionResult[];
  blockerCodes: readonly string[];
  readiness: Ctx006a4CandidateReadiness;
}>;

type Ctx006a4ControlBinding = Readonly<{
  controlId: "ctx006a1" | "ctx003a2b3" | "ctx006a2" | "ctx006a3";
  reportPath: string;
  reportFileSha256: string;
  reportVersion: string;
  decision: string;
  evidenceId: string;
}>;

export const ctx006a4ControlBindings: readonly Ctx006a4ControlBinding[] =
  Object.freeze([
    {
      controlId: "ctx006a1",
      reportPath: "tests/fixtures/ctx006a1-private-baseline-report.json",
      reportFileSha256:
        "46e9d27c3fc5d0283ea3139b7c8bc5f5ad90ccba3f4aa3be7f607f9ff719fbfa",
      reportVersion: "ctx006a1.private_current_window_gap_report.v1",
      decision: "repair_current_baseline_before_candidate_expansion",
      evidenceId: "EMO-EVID-CTX-006A1-001",
    },
    {
      controlId: "ctx003a2b3",
      reportPath:
        "tests/fixtures/ctx003a2b3-private-repaired-baseline-report.json",
      reportFileSha256:
        "33cf6e611789ce8581976bcf76b24bd2527a1d8fa546a751f91b4e5cd896f9ca",
      reportVersion: "ctx003a2b3.private_repaired_window_report.v1",
      decision: "design_larger_exact_evaluation_candidate",
      evidenceId: "EMO-EVID-CTX-003A2B3-001",
    },
    {
      controlId: "ctx006a2",
      reportPath:
        "tests/fixtures/ctx006a2-private-larger-exact-frontier-report.json",
      reportFileSha256:
        "25489b3745b0fb29504c999d38546025d096d7154a96336e1199488687d7761d",
      reportVersion: "ctx006a2.private_larger_exact_frontier_report.v1",
      decision: "nominate_48_message_exact_for_independent_holdout",
      evidenceId: "EMO-EVID-CTX-006A2-001",
    },
    {
      controlId: "ctx006a3",
      reportPath:
        "tests/fixtures/ctx006a3-private-cap48-independent-holdout-report.json",
      reportFileSha256:
        "19a4a195e6ce8a9abcbb1cad04788e651c718ba82ea0a87081cbe0cb845d1908",
      reportVersion: "ctx006a3.private_cap48_holdout_report.v1",
      decision: "admit_cap_48_to_future_ctx006b_exact_candidate_manifest",
      evidenceId: "EMO-EVID-CTX-006A3-001",
    },
  ]);

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function criterion(
  criterionId: Ctx006a4CriterionId,
  status: Ctx006a4CriterionStatus,
  evidenceRefs: readonly string[],
  blockerCode: string | null = null,
): Ctx006a4CriterionResult {
  return deepFreeze({ criterionId, status, evidenceRefs, blockerCode });
}

const exactEvidence = [
  "EMO-EVID-CTX-003A2B3-001",
  "EMO-EVID-CTX-006A3-001",
] as const;
const futureProviderEvidence = ["future_ctx006b_provider_measurement"] as const;

function exactCriterionResults(
  candidateId: "repaired_exact_cap24_control" | "admitted_exact_cap48",
) {
  return ctx006a4CriterionIds.map((criterionId) => {
    if (
      ["provider_input_count_truth", "cost_truth", "latency_truth"].includes(
        criterionId,
      )
    ) {
      return criterion(
        criterionId,
        "future_evidence_required",
        futureProviderEvidence,
      );
    }
    return criterion(
      criterionId,
      "satisfied",
      criterionId === "history_pressure_reporting"
        ? ["EMO-EVID-CTX-006A3-001"]
        : candidateId === "repaired_exact_cap24_control"
          ? exactEvidence
          : ["EMO-EVID-CTX-006A3-001"],
    );
  });
}

const nativeBlockers = Object.freeze({
  exact_source_version_content_closure: "provider_native_product_mapper_missing",
  authority_budget_and_lifecycle_exclusions:
    "provider_native_product_mapper_missing",
  current_turn_chronology_role_history_strata:
    "provider_native_zero_network_roundtrip_missing",
  privacy_prompt_injection_and_safety_strata:
    "provider_native_zero_network_roundtrip_missing",
  oracle_free_quality_and_omission_classification:
    "provider_native_zero_network_roundtrip_missing",
  replay_invalidation_branch_error_and_recovery:
    "operational_provider_replay_profile_unavailable",
  history_pressure_reporting: "provider_native_zero_network_roundtrip_missing",
  schema_and_runtime_compatibility: "provider_native_product_mapper_missing",
} as const);

const compactionBlockers = Object.freeze({
  exact_source_version_content_closure:
    "compaction_artifact_source_coverage_missing",
  authority_budget_and_lifecycle_exclusions:
    "opaque_compaction_eligibility_unreachable",
  current_turn_chronology_role_history_strata:
    "compaction_generation_matrix_missing",
  privacy_prompt_injection_and_safety_strata:
    "compaction_generation_matrix_missing",
  oracle_free_quality_and_omission_classification:
    "compaction_generation_matrix_missing",
  replay_invalidation_branch_error_and_recovery:
    "compaction_artifact_replay_lifecycle_missing",
  history_pressure_reporting: "compaction_generation_matrix_missing",
  schema_and_runtime_compatibility: "compaction_fake_transport_missing",
} as const);

function blockedCriterionResults(
  blockers: Readonly<Partial<Record<Ctx006a4CriterionId, string>>>,
  evidenceRefs: readonly string[],
) {
  return ctx006a4CriterionIds.map((criterionId) => {
    const blockerCode = blockers[criterionId];
    if (blockerCode) {
      return criterion(criterionId, "blocked", evidenceRefs, blockerCode);
    }
    if (
      ["provider_input_count_truth", "cost_truth", "latency_truth"].includes(
        criterionId,
      )
    ) {
      return criterion(
        criterionId,
        "future_evidence_required",
        futureProviderEvidence,
      );
    }
    return criterion(criterionId, "satisfied", ["CTX-006A4-stop-rules"]);
  });
}

function derivedReadiness(
  criterionResults: readonly Ctx006a4CriterionResult[],
  productionCompatibility: Ctx006a4CandidateReadiness["productionCompatibility"],
): Ctx006a4CandidateReadiness {
  const blocked = criterionResults.some((result) => {
    const rubric = ctx006a4SharedRubric.find(
      (item) => item.criterionId === result.criterionId,
    );
    return rubric?.phase === "zero_network" && result.status === "blocked";
  });
  return deepFreeze({
    includedInFrozenManifest: true,
    zeroNetworkEvaluationReady: !blocked,
    eligibleForSeparateCtx006bDesign: !blocked,
    productionCompatibility,
    winnerStatus: "not_selected",
  });
}

function candidate(
  candidateId: Ctx006a4CandidateId,
  family: Ctx006a4Candidate["family"],
  messageCap: 24 | 48 | null,
  criterionResults: readonly Ctx006a4CriterionResult[],
  productionCompatibility: Ctx006a4CandidateReadiness["productionCompatibility"],
): Ctx006a4Candidate {
  const blockerCodes = [
    ...new Set(
      criterionResults.flatMap((result) =>
        result.status === "blocked" && result.blockerCode
          ? [result.blockerCode]
          : [],
      ),
    ),
  ].sort();
  return deepFreeze({
    candidateId,
    family,
    messageCap,
    criterionResults,
    blockerCodes,
    readiness: derivedReadiness(criterionResults, productionCompatibility),
  });
}

export const ctx006a4CandidateManifest = deepFreeze({
  manifestVersion: ctx006a4ManifestVersion,
  rubricVersion: ctx006a4RubricVersion,
  controls: ctx006a4ControlBindings,
  candidates: [
    candidate(
      "repaired_exact_cap24_control",
      "repaired_bounded_exact",
      24,
      exactCriterionResults("repaired_exact_cap24_control"),
      "current_schema_compatible_control",
    ),
    candidate(
      "admitted_exact_cap48",
      "larger_exact",
      48,
      exactCriterionResults("admitted_exact_cap48"),
      "current_schema_incompatible_source_content_item_cap_32",
    ),
    candidate(
      "provider_native_item_transport",
      "provider_native_item_transport",
      null,
      blockedCriterionResults(nativeBlockers, [
        "EMO-EVID-CTX-FND-001A-001",
        "EMO-EVID-CTX-FND-002B-001",
        "EMO-EVID-CTX-FND-002C-001",
      ]),
      "not_implemented",
    ),
    candidate(
      "private_server_side_compaction",
      "private_server_side_compaction",
      null,
      blockedCriterionResults(compactionBlockers, [
        "EMO-EVID-CTX-FND-001A-001",
        "EMO-EVID-CTX-FND-002C-001",
      ]),
      "not_implemented",
    ),
  ],
});

export type Ctx006a4Manifest = typeof ctx006a4CandidateManifest;

function sha256File(path: string) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export function assertCtx006a4ImmutableControls(root = process.cwd()) {
  for (const binding of ctx006a4ControlBindings) {
    const actual = sha256File(resolve(root, binding.reportPath));
    if (actual !== binding.reportFileSha256) {
      throw new Error(`CTX-006A4 immutable control drifted: ${binding.controlId}`);
    }
  }
  const reports = [
    generateCtx006a1Report(),
    generateCtx003a2b3RepairedBaselineReport(),
    generateCtx006a2LargerExactFrontierReport(),
    generateCtx006a3HoldoutReport(),
  ];
  for (const [index, binding] of ctx006a4ControlBindings.entries()) {
    const report = reports[index]!;
    const decision =
      "decision" in report.summary ? report.summary.decision : null;
    if (
      report.reportVersion !== binding.reportVersion ||
      decision !== binding.decision
    ) {
      throw new Error(
        `CTX-006A4 immutable control semantics drifted: ${binding.controlId}`,
      );
    }
  }
}

function assertManifestIntegrity(manifest: Ctx006a4Manifest) {
  if (manifest.manifestVersion !== ctx006a4ManifestVersion) {
    throw new Error("CTX-006A4 manifest version drifted.");
  }
  if (manifest.rubricVersion !== ctx006a4RubricVersion) {
    throw new Error("CTX-006A4 rubric version drifted.");
  }
  if (
    stableJson(manifest.controls) !== stableJson(ctx006a4ControlBindings) ||
    manifest.candidates.length !== ctx006a4CandidateIds.length
  ) {
    throw new Error("CTX-006A4 manifest controls or candidate count drifted.");
  }
  for (const [index, candidateValue] of manifest.candidates.entries()) {
    if (candidateValue.candidateId !== ctx006a4CandidateIds[index]) {
      throw new Error("CTX-006A4 candidate identity or order drifted.");
    }
    if (
      candidateValue.criterionResults.length !== ctx006a4CriterionIds.length ||
      candidateValue.criterionResults.some(
        (result, criterionIndex) =>
          result.criterionId !== ctx006a4CriterionIds[criterionIndex],
      )
    ) {
      throw new Error("CTX-006A4 rubric coverage or order drifted.");
    }
    const expectedBlockers = [
      ...new Set(
        candidateValue.criterionResults.flatMap((result) =>
          result.status === "blocked" && result.blockerCode
            ? [result.blockerCode]
            : [],
        ),
      ),
    ].sort();
    if (stableJson(expectedBlockers) !== stableJson(candidateValue.blockerCodes)) {
      throw new Error("CTX-006A4 blocker projection drifted.");
    }
    const expectedReadiness = derivedReadiness(
      candidateValue.criterionResults,
      candidateValue.readiness.productionCompatibility,
    );
    if (stableJson(expectedReadiness) !== stableJson(candidateValue.readiness)) {
      throw new Error("CTX-006A4 readiness cannot be promoted independently.");
    }
  }
  const cap24 = manifest.candidates[0]!;
  const cap48 = manifest.candidates[1]!;
  if (
    cap24.messageCap !== 24 ||
    cap24.readiness.productionCompatibility !==
      "current_schema_compatible_control" ||
    cap48.messageCap !== 48 ||
    cap48.readiness.productionCompatibility !==
      "current_schema_incompatible_source_content_item_cap_32"
  ) {
    throw new Error("CTX-006A4 exact candidate compatibility drifted.");
  }
  if (
    manifest !== ctx006a4CandidateManifest &&
    stableJson(manifest.candidates) !==
      stableJson(ctx006a4CandidateManifest.candidates)
  ) {
    throw new Error(
      "CTX-006A4 frozen candidate evidence or readiness state drifted.",
    );
  }
}

export type Ctx006a4Report = Readonly<{
  reportVersion: typeof ctx006a4ReportVersion;
  manifestVersion: typeof ctx006a4ManifestVersion;
  rubricVersion: typeof ctx006a4RubricVersion;
  manifestDigest: string;
  controls: readonly Ctx006a4ControlBinding[];
  rubric: readonly Ctx006a4RubricCriterion[];
  candidates: readonly Ctx006a4Candidate[];
  summary: Readonly<{
    candidateCount: 4;
    manifestIncludedCount: 4;
    zeroNetworkReadyCandidateIds: readonly Ctx006a4CandidateId[];
    ctx006bDesignEligibleCandidateIds: readonly Ctx006a4CandidateId[];
    blockingCandidateIds: readonly Ctx006a4CandidateId[];
    productionSchemaChangeAuthorized: false;
    paidExecutionAuthorized: false;
    winnerSelected: false;
    decision:
      | "candidate_manifest_ready_for_separately_authorized_ctx006b_design"
      | "candidate_manifest_frozen_with_blocking_zero_network_gaps";
  }>;
}>;

export function generateCtx006a4ReadinessReport(
  manifest: Ctx006a4Manifest = ctx006a4CandidateManifest,
): Ctx006a4Report {
  assertManifestIntegrity(manifest);
  const zeroNetworkReadyCandidateIds = manifest.candidates
    .filter((item) => item.readiness.zeroNetworkEvaluationReady)
    .map((item) => item.candidateId);
  const ctx006bDesignEligibleCandidateIds = manifest.candidates
    .filter((item) => item.readiness.eligibleForSeparateCtx006bDesign)
    .map((item) => item.candidateId);
  const blockingCandidateIds = manifest.candidates
    .filter((item) => !item.readiness.zeroNetworkEvaluationReady)
    .map((item) => item.candidateId);
  const ready = blockingCandidateIds.length === 0;
  return deepFreeze({
    reportVersion: ctx006a4ReportVersion,
    manifestVersion: ctx006a4ManifestVersion,
    rubricVersion: ctx006a4RubricVersion,
    manifestDigest: ctx006a1Digest(manifest),
    controls: manifest.controls,
    rubric: ctx006a4SharedRubric,
    candidates: manifest.candidates,
    summary: {
      candidateCount: 4,
      manifestIncludedCount: 4,
      zeroNetworkReadyCandidateIds,
      ctx006bDesignEligibleCandidateIds,
      blockingCandidateIds,
      productionSchemaChangeAuthorized: false,
      paidExecutionAuthorized: false,
      winnerSelected: false,
      decision: ready
        ? "candidate_manifest_ready_for_separately_authorized_ctx006b_design"
        : "candidate_manifest_frozen_with_blocking_zero_network_gaps",
    },
  });
}

export async function renderCtx006a4ReadinessReport(report: Ctx006a4Report) {
  return format(JSON.stringify(report), { parser: "json", endOfLine: "lf" });
}

export function assertCtx006a4ZeroNetworkEnvironment(
  environment: NodeJS.ProcessEnv,
) {
  for (const name of ctx006a4ForbiddenProviderEnvironmentNames) {
    if (environment[name]?.trim()) {
      throw new Error(`CTX-006A4 forbids ambient provider credential: ${name}`);
    }
  }
}
