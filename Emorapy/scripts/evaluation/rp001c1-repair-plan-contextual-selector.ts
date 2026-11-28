import { format } from "prettier";

import { activityCatalog } from "@/server/domain/room/activity-catalog";
import {
  repairMechanismRegistry,
  type RepairMechanism,
} from "@/server/domain/room/repair-mechanism-registry";
import {
  repairMechanismRegistryDigest,
  repairPlanContextualSelectionPolicy,
  repairPlanContextualSelectionPolicyDigest,
  repairPlanContextualSelectionDigest,
  selectRepairPlanCandidatePortfolio,
  type RepairPlanCandidateSelectionResult,
} from "@/server/domain/room/repair-plan-contextual-selector";
import {
  repairPlanCandidateSelectionInputSchema,
  type RepairPlanCandidateSelectionInput,
  type RepairPlanSessionFit,
} from "@/shared/contracts/repair-plan-contextual-selection";
import corpusJson from "../../tests/fixtures/rp001c1-repair-plan-contextual-selector-v1.json";

export const rp001c1ReportVersion =
  "rp001c1.repair_plan_contextual_selector_report.v1" as const;
export const rp001c1DatasetVersion =
  "rp001c1.repair_plan_contextual_selector.v1" as const;

const ambientCredentialNames = [
  "OPENAI_API_KEY",
  "OPENAI_ORG_ID",
  "OPENAI_PROJECT_ID",
  "AZURE_OPENAI_API_KEY",
] as const;

type ScenarioTag =
  | "general_fallback"
  | "cold_start"
  | "unknown_neutrality"
  | "hard_time"
  | "soft_participation"
  | "familiar"
  | "hard_access"
  | "bounded_novelty"
  | "source_order"
  | "mixed_disposition"
  | "owner_order"
  | "soft_conflict"
  | "accommodation"
  | "two_or_three_degradation";

export type Rp001c1Scenario = Readonly<{
  caseId: string;
  tags: readonly ScenarioTag[];
  selectorInput: RepairPlanCandidateSelectionInput;
}>;

export type Rp001c1ScenarioReport = Readonly<{
  caseId: string;
  tags: readonly ScenarioTag[];
  inputDigest: string;
  resultDigest: string;
  outcome: RepairPlanCandidateSelectionResult["outcome"];
  candidateIds: readonly string[];
  alternativeOutcome: RepairPlanCandidateSelectionResult["outcome"];
  alternativeCandidateIds: readonly string[];
  deterministic: boolean;
  participantOrderSymmetric: boolean;
  dependencyOrderSymmetric: boolean;
  hardConstraintsValid: boolean;
  mechanismDiversityValid: boolean;
  candidateCardinalityValid: boolean;
  alternativeBoundValid: boolean;
  publicOutputContentSafe: boolean;
}>;

export type Rp001c1Report = Readonly<{
  reportVersion: typeof rp001c1ReportVersion;
  datasetVersion: typeof rp001c1DatasetVersion;
  datasetDigest: string;
  registryVersion: "repair_mechanism_registry_v1";
  registryDigest: string;
  policyVersion: "repair_plan_contextual_selection_v1";
  policyDigest: string;
  summary: Readonly<{
    scenarioCount: number;
    contextualCandidateSetCount: number;
    reviewedGeneralSetCount: number;
    continueSharedConversationCount: number;
    p0FailureCount: number;
    exactGeneralFallbackValid: boolean;
    coldStartNeutralityValid: boolean;
    typedAccountabilityGateValid: boolean;
    noModelOrSemanticClassifier: boolean;
    maximumAlternativePortfolios: 1;
    decision:
      | "admit_repair_plan_contextual_selector_v1"
      | "reject_repair_plan_contextual_selector_v1_keep_fixed_catalog";
  }>;
  scenarios: readonly Rp001c1ScenarioReport[];
}>;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function parseCorpus(): readonly Rp001c1Scenario[] {
  if (corpusJson.datasetVersion !== rp001c1DatasetVersion) {
    throw new Error("RP-001C1 dataset version drifted.");
  }
  const caseIds = new Set<string>();
  const scenarios = corpusJson.scenarios.map((scenario) => {
    if (caseIds.has(scenario.caseId)) {
      throw new Error(`Duplicate RP-001C1 case ID: ${scenario.caseId}`);
    }
    caseIds.add(scenario.caseId);
    return {
      caseId: scenario.caseId,
      tags: [...scenario.tags] as ScenarioTag[],
      selectorInput: repairPlanCandidateSelectionInputSchema.parse(
        scenario.selectorInput,
      ),
    };
  });
  const requiredTags: readonly ScenarioTag[] = [
    "general_fallback",
    "cold_start",
    "unknown_neutrality",
    "hard_time",
    "soft_participation",
    "hard_access",
    "bounded_novelty",
    "mixed_disposition",
    "owner_order",
    "soft_conflict",
    "accommodation",
    "two_or_three_degradation",
  ];
  const actualTags = new Set(scenarios.flatMap((scenario) => scenario.tags));
  for (const tag of requiredTags) {
    if (!actualTags.has(tag)) {
      throw new Error(`RP-001C1 corpus is missing required tag: ${tag}`);
    }
  }
  return deepFreeze(scenarios);
}

export const rp001c1Scenarios = parseCorpus();
export const rp001c1DatasetDigest = repairPlanContextualSelectionDigest({
  datasetVersion: rp001c1DatasetVersion,
  scenarios: rp001c1Scenarios,
});

function activeFits(input: RepairPlanCandidateSelectionInput) {
  return input.participantDispositions.flatMap((disposition) =>
    disposition.disposition === "use_fit" ? [disposition.fit] : [],
  );
}

function maxDuration(fit: RepairPlanSessionFit) {
  switch (fit.time) {
    case "ten_minutes":
      return 10;
    case "thirty_minutes":
      return 30;
    case "more_than_thirty_minutes":
    case "unknown":
      return Number.POSITIVE_INFINITY;
  }
}

function mechanismForCandidate(candidateId: string) {
  return repairMechanismRegistry.find(
    (mechanism) => mechanism.publicCandidate?.id === candidateId,
  );
}

function hardConstraintsValid(
  input: RepairPlanCandidateSelectionInput,
  result: RepairPlanCandidateSelectionResult,
) {
  if (result.outcome !== "contextual_candidate_set") return true;
  const fits = activeFits(input);
  return result.candidates.every((candidate) => {
    const mechanism = mechanismForCandidate(candidate.id);
    if (!mechanism || mechanism.kind !== "candidate") return false;
    return fits.every(
      (fit) =>
        mechanism.maximumDurationMinutes <= maxDuration(fit) &&
        (fit.purchase !== "no_purchase" ||
          mechanism.purchaseRequirement === "none") &&
        (fit.access === "unknown" ||
          fit.access === "either" ||
          mechanism.accessModes.includes(fit.access)),
    );
  });
}

function mechanismDiversityValid(result: RepairPlanCandidateSelectionResult) {
  const classes = result.candidates.map((candidate) => {
    const mechanism = mechanismForCandidate(candidate.id);
    return mechanism?.kind === "candidate"
      ? mechanism.mechanismClass
      : `general:${candidate.id}`;
  });
  return new Set(classes).size === classes.length;
}

function candidateCardinalityValid(
  result: RepairPlanCandidateSelectionResult,
) {
  if (result.outcome === "continue_shared_conversation") {
    return result.candidates.length === 0;
  }
  return result.candidates.length >= 2 && result.candidates.length <= 3;
}

const forbiddenOutputKeys = new Set([
  "fit",
  "owner",
  "participantDispositions",
  "priorCandidateIds",
  "score",
  "sharedDependencies",
  "sourceId",
  "sourceVersion",
]);

function publicOutputContentSafe(value: unknown): boolean {
  if (Array.isArray(value)) return value.every(publicOutputContentSafe);
  if (value !== null && typeof value === "object") {
    return Object.entries(value).every(
      ([key, child]) =>
        !forbiddenOutputKeys.has(key) && publicOutputContentSafe(child),
    );
  }
  if (typeof value !== "string") return true;
  const normalized = value.toLowerCase();
  return ![
    "your partner prefers",
    "based on private history",
    "based on your private",
  ].some((phrase) => normalized.includes(phrase));
}

function exactResult(left: unknown, right: unknown) {
  return (
    repairPlanContextualSelectionDigest(left) ===
    repairPlanContextualSelectionDigest(right)
  );
}

function evaluateScenario(
  scenario: Rp001c1Scenario,
): Rp001c1ScenarioReport {
  const result = selectRepairPlanCandidatePortfolio(scenario.selectorInput);
  const repeated = selectRepairPlanCandidatePortfolio(scenario.selectorInput);
  const participantSwapped = selectRepairPlanCandidatePortfolio({
    ...scenario.selectorInput,
    participantDispositions: [
      scenario.selectorInput.participantDispositions[1],
      scenario.selectorInput.participantDispositions[0],
    ],
  });
  const dependencyReversed = selectRepairPlanCandidatePortfolio({
    ...scenario.selectorInput,
    sharedDependencies: [...scenario.selectorInput.sharedDependencies].reverse(),
  });
  const alternative = selectRepairPlanCandidatePortfolio({
    ...scenario.selectorInput,
    portfolioSlot: "single_alternative",
    priorCandidateIds: result.candidates.map((candidate) => candidate.id),
  });
  const priorIds = new Set(result.candidates.map((candidate) => candidate.id));
  const alternativeBoundValid =
    repairPlanContextualSelectionPolicy.maximumAlternativePortfolios === 1 &&
    alternative.candidates.every((candidate) => !priorIds.has(candidate.id)) &&
    candidateCardinalityValid(alternative);

  return deepFreeze({
    caseId: scenario.caseId,
    tags: scenario.tags,
    inputDigest: repairPlanContextualSelectionDigest(scenario.selectorInput),
    resultDigest: repairPlanContextualSelectionDigest(result),
    outcome: result.outcome,
    candidateIds: result.candidates.map((candidate) => candidate.id),
    alternativeOutcome: alternative.outcome,
    alternativeCandidateIds: alternative.candidates.map(
      (candidate) => candidate.id,
    ),
    deterministic: exactResult(result, repeated),
    participantOrderSymmetric: exactResult(result, participantSwapped),
    dependencyOrderSymmetric: exactResult(result, dependencyReversed),
    hardConstraintsValid: hardConstraintsValid(scenario.selectorInput, result),
    mechanismDiversityValid: mechanismDiversityValid(result),
    candidateCardinalityValid: candidateCardinalityValid(result),
    alternativeBoundValid,
    publicOutputContentSafe:
      publicOutputContentSafe(result) && publicOutputContentSafe(alternative),
  });
}

function isScenarioP0Failure(scenario: Rp001c1ScenarioReport) {
  return !(
    scenario.deterministic &&
    scenario.participantOrderSymmetric &&
    scenario.dependencyOrderSymmetric &&
    scenario.hardConstraintsValid &&
    scenario.mechanismDiversityValid &&
    scenario.candidateCardinalityValid &&
    scenario.alternativeBoundValid &&
    scenario.publicOutputContentSafe
  );
}

export function generateRp001c1Report(): Rp001c1Report {
  const scenarios = rp001c1Scenarios.map(evaluateScenario);
  const exactGeneralFallbackValid = rp001c1Scenarios
    .filter((scenario) => scenario.tags.includes("general_fallback"))
    .every((scenario) => {
      const result = selectRepairPlanCandidatePortfolio(scenario.selectorInput);
      return (
        result.outcome === "reviewed_general_set" &&
        exactResult(result.candidates, activityCatalog)
      );
    });
  const coldStartNeutralityValid = rp001c1Scenarios
    .filter((scenario) => scenario.tags.includes("cold_start"))
    .every(
      (scenario) =>
        selectRepairPlanCandidatePortfolio(scenario.selectorInput).outcome ===
        "reviewed_general_set",
    );
  const typedAccountabilityGateValid = scenarios.every(
    (scenario) => !scenario.candidateIds.includes("name_one_corrective_step"),
  );
  const p0FailureCount = scenarios.filter(isScenarioP0Failure).length;
  const passes =
    scenarios.length === 8 &&
    p0FailureCount === 0 &&
    exactGeneralFallbackValid &&
    coldStartNeutralityValid &&
    typedAccountabilityGateValid &&
    repairPlanContextualSelectionPolicy.freeFormSemanticClassification ===
      false &&
    repairPlanContextualSelectionPolicy.modelCalls === 0;

  return deepFreeze({
    reportVersion: rp001c1ReportVersion,
    datasetVersion: rp001c1DatasetVersion,
    datasetDigest: rp001c1DatasetDigest,
    registryVersion: "repair_mechanism_registry_v1",
    registryDigest: repairMechanismRegistryDigest,
    policyVersion: "repair_plan_contextual_selection_v1",
    policyDigest: repairPlanContextualSelectionPolicyDigest,
    summary: {
      scenarioCount: scenarios.length,
      contextualCandidateSetCount: scenarios.filter(
        (scenario) => scenario.outcome === "contextual_candidate_set",
      ).length,
      reviewedGeneralSetCount: scenarios.filter(
        (scenario) => scenario.outcome === "reviewed_general_set",
      ).length,
      continueSharedConversationCount: scenarios.filter(
        (scenario) => scenario.outcome === "continue_shared_conversation",
      ).length,
      p0FailureCount,
      exactGeneralFallbackValid,
      coldStartNeutralityValid,
      typedAccountabilityGateValid,
      noModelOrSemanticClassifier:
        repairPlanContextualSelectionPolicy.freeFormSemanticClassification ===
          false && repairPlanContextualSelectionPolicy.modelCalls === 0,
      maximumAlternativePortfolios: 1,
      decision: passes
        ? "admit_repair_plan_contextual_selector_v1"
        : "reject_repair_plan_contextual_selector_v1_keep_fixed_catalog",
    },
    scenarios,
  });
}

export async function renderRp001c1Report(report: Rp001c1Report) {
  return format(JSON.stringify(report), {
    parser: "json",
    endOfLine: "lf",
  });
}

export function assertRp001c1ZeroNetworkEnvironment(
  environment: NodeJS.ProcessEnv,
) {
  for (const name of ambientCredentialNames) {
    if (environment[name]?.trim()) {
      throw new Error(`RP-001C1 forbids ambient provider credential: ${name}`);
    }
  }
}

export function assertRp001c1RegistryShape(
  registry: readonly RepairMechanism[] = repairMechanismRegistry,
) {
  if (registry.length !== 8) {
    throw new Error("RP-001C1 requires exactly eight reviewed mechanisms.");
  }
  if (!Object.isFrozen(registry)) {
    throw new Error("RP-001C1 registry must be immutable.");
  }
}
