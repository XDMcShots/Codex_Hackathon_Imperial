import { createHash } from "node:crypto";

import { activityCatalog } from "@/server/domain/room/activity-catalog";
import {
  repairMechanismClasses,
  repairMechanismRegistry,
  repairMechanismRegistryVersion,
  type RepairMechanism,
} from "@/server/domain/room/repair-mechanism-registry";
import {
  repairPlanCandidateSelectionInputSchema,
  type RepairPlanCandidateSelectionInput,
  type RepairPlanFitDisposition,
  type RepairPlanSessionFit,
} from "@/shared/contracts/repair-plan-contextual-selection";
import type { ActivityCandidateReadModel } from "@/shared/contracts/room";

export const repairPlanContextualSelectionPolicyVersion =
  "repair_plan_contextual_selection_v1" as const;

export const repairPlanContextualSelectionPolicy = Object.freeze({
  version: repairPlanContextualSelectionPolicyVersion,
  maximumPublicCandidates: 3,
  minimumPublicCandidates: 2,
  maximumAlternativePortfolios: 1,
  hardFitDimensions: ["time", "purchase", "access"] as const,
  softFitDimensions: ["participation", "intensity", "novelty"] as const,
  freeFormSemanticClassification: false,
  modelCalls: 0,
});

function compareCodeUnitStrings(left: string, right: string) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => compareCodeUnitStrings(left, right))
        .map(([key, child]) => [key, canonicalize(child)]),
    );
  }
  return value;
}

export function repairPlanContextualSelectionDigest(value: unknown) {
  return createHash("sha256")
    .update(JSON.stringify(canonicalize(value)), "utf8")
    .digest("hex");
}

export const repairMechanismRegistryDigest =
  repairPlanContextualSelectionDigest(repairMechanismRegistry);
export const repairPlanContextualSelectionPolicyDigest =
  repairPlanContextualSelectionDigest(repairPlanContextualSelectionPolicy);

export type RepairPlanCandidateSelectionResult = Readonly<{
  selectionVersion: typeof repairPlanContextualSelectionPolicyVersion;
  registryVersion: typeof repairMechanismRegistryVersion;
  portfolioSlot: "initial" | "single_alternative";
  outcome:
    | "contextual_candidate_set"
    | "reviewed_general_set"
    | "continue_shared_conversation";
  candidates: readonly ActivityCandidateReadModel[];
  registryDigest: string;
  policyDigest: string;
  dependencyManifestDigest: string;
}>;

type CandidateMechanism = Extract<RepairMechanism, { kind: "candidate" }>;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function assertRegistry(registry: readonly RepairMechanism[]) {
  const mechanismIds = registry.map((mechanism) => mechanism.mechanismId);
  if (new Set(mechanismIds).size !== mechanismIds.length) {
    throw new Error("Repair mechanism IDs must be unique.");
  }
  const publicCandidateIds = registry.flatMap((mechanism) =>
    mechanism.publicCandidate ? [mechanism.publicCandidate.id] : [],
  );
  if (new Set(publicCandidateIds).size !== publicCandidateIds.length) {
    throw new Error("Repair mechanism public candidate IDs must be unique.");
  }
  const continuations = registry.filter(
    (mechanism) => mechanism.kind === "continuation",
  );
  if (continuations.length !== 1) {
    throw new Error("The registry requires exactly one neutral continuation.");
  }
  const registeredClasses = new Set(
    registry.map((mechanism) => mechanism.mechanismClass),
  );
  if (registeredClasses.size !== registry.length) {
    throw new Error("Repair mechanism classes must be unique.");
  }
  for (const mechanismClass of repairMechanismClasses) {
    if (!registeredClasses.has(mechanismClass)) {
      throw new Error(`Missing repair mechanism class: ${mechanismClass}`);
    }
  }
  const accountability = registry.find(
    (mechanism) => mechanism.mechanismClass === "direct_corrective_action",
  );
  if (
    accountability?.kind !== "candidate" ||
    accountability.applicability !== "requires_typed_accountability_authority"
  ) {
    throw new Error(
      "Direct corrective action must remain gated by typed accountability authority.",
    );
  }
  const priorities = registry.flatMap((mechanism) =>
    mechanism.kind === "candidate" ? [mechanism.selectionPriority] : [],
  );
  if (new Set(priorities).size !== priorities.length) {
    throw new Error("Repair mechanism selection priorities must be unique.");
  }
  for (const mechanism of registry) {
    if (mechanism.kind === "continuation") continue;
    if (mechanism.publicCandidate.id !== mechanism.mechanismId) {
      throw new Error(
        "Repair mechanism identity must match its public candidate identity.",
      );
    }
    if (
      mechanism.accessModes.length === 0 ||
      new Set(mechanism.accessModes).size !== mechanism.accessModes.length
    ) {
      throw new Error(
        "Repair mechanism access modes must be unique and non-empty.",
      );
    }
    if (
      mechanism.publicCandidate.preparation.length === 0 ||
      !mechanism.publicCandidate.cancellationRule.trim() ||
      !mechanism.publicCandidate.evidenceLimitation.trim()
    ) {
      throw new Error("Repair mechanism public safety copy is incomplete.");
    }
  }
  const publicText = JSON.stringify(
    registry.flatMap((mechanism) =>
      mechanism.publicCandidate ? [mechanism.publicCandidate] : [],
    ),
  ).toLowerCase();
  for (const forbidden of [
    "your partner prefers",
    "based on private history",
    "based on your private",
    "diagnosis",
  ]) {
    if (publicText.includes(forbidden)) {
      throw new Error(
        `Registry public copy contains forbidden text: ${forbidden}`,
      );
    }
  }
}

export function assertRepairMechanismRegistry() {
  assertRegistry(repairMechanismRegistry);
}

function maximumDurationForFit(fit: RepairPlanSessionFit) {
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

function isHardEligible(
  mechanism: CandidateMechanism,
  fits: readonly RepairPlanSessionFit[],
) {
  if (mechanism.applicability !== "context_agnostic") return false;
  return fits.every((fit) => {
    if (mechanism.maximumDurationMinutes > maximumDurationForFit(fit)) {
      return false;
    }
    if (
      fit.purchase === "no_purchase" &&
      mechanism.purchaseRequirement !== "none"
    ) {
      return false;
    }
    if (
      fit.access !== "unknown" &&
      fit.access !== "either" &&
      !mechanism.accessModes.includes(fit.access)
    ) {
      return false;
    }
    return true;
  });
}

function softFitScore(
  mechanism: CandidateMechanism,
  fits: readonly RepairPlanSessionFit[],
) {
  return fits.reduce((score, fit) => {
    const participation =
      fit.participation === "unknown" || fit.participation === "either"
        ? 0
        : fit.participation === mechanism.participationMode
          ? 30
          : 0;
    const intensity =
      fit.intensity === "unknown"
        ? 0
        : fit.intensity === mechanism.intensity
          ? 20
          : 0;
    const novelty =
      fit.novelty === "no_preference"
        ? 0
        : fit.novelty === mechanism.novelty
          ? 15
          : 0;
    return score + participation + intensity + novelty;
  }, 0);
}

function hasEffectiveFit(fit: RepairPlanSessionFit) {
  return !(
    fit.time === "unknown" &&
    fit.purchase === "unknown" &&
    fit.participation === "unknown" &&
    fit.intensity === "unknown" &&
    fit.access === "unknown" &&
    fit.novelty === "no_preference"
  );
}

function normalizedDependencies(input: RepairPlanCandidateSelectionInput) {
  return [...input.sharedDependencies].sort((left, right) => {
    const identityOrder = compareCodeUnitStrings(left.sourceId, right.sourceId);
    return identityOrder === 0
      ? left.sourceVersion - right.sourceVersion
      : identityOrder;
  });
}

function commonResult(
  input: RepairPlanCandidateSelectionInput,
  outcome: RepairPlanCandidateSelectionResult["outcome"],
  candidates: readonly ActivityCandidateReadModel[],
  registryDigest: string,
): RepairPlanCandidateSelectionResult {
  return deepFreeze({
    selectionVersion: repairPlanContextualSelectionPolicyVersion,
    registryVersion: repairMechanismRegistryVersion,
    portfolioSlot: input.portfolioSlot,
    outcome,
    candidates: candidates.map((candidate) => structuredClone(candidate)),
    registryDigest,
    policyDigest: repairPlanContextualSelectionPolicyDigest,
    dependencyManifestDigest: repairPlanContextualSelectionDigest(
      normalizedDependencies(input),
    ),
  });
}

function selectedFits(dispositions: readonly RepairPlanFitDisposition[]) {
  return dispositions.flatMap((disposition) =>
    disposition.disposition === "use_fit" ? [disposition.fit] : [],
  );
}

function assertExactPriorPortfolio(
  input: RepairPlanCandidateSelectionInput,
  registry: readonly RepairMechanism[],
) {
  if (input.portfolioSlot !== "single_alternative") return;
  const initial = selectRepairPlanCandidatePortfolioFromRegistry(
    {
      ...input,
      portfolioSlot: "initial",
      priorCandidateIds: [],
    },
    registry,
  );
  const expectedIds = initial.candidates.map((candidate) => candidate.id);
  if (
    expectedIds.length !== input.priorCandidateIds.length ||
    expectedIds.some(
      (candidateId, index) => candidateId !== input.priorCandidateIds[index],
    )
  ) {
    throw new Error(
      "The single alternative requires the exact current initial portfolio.",
    );
  }
}

export function selectRepairPlanCandidatePortfolioFromRegistry(
  rawInput: RepairPlanCandidateSelectionInput,
  registry: readonly RepairMechanism[],
): RepairPlanCandidateSelectionResult {
  const input = repairPlanCandidateSelectionInputSchema.parse(rawInput);
  assertRegistry(registry);
  assertExactPriorPortfolio(input, registry);
  const registryDigest = repairPlanContextualSelectionDigest(registry);
  const fits = selectedFits(input.participantDispositions);
  const priorCandidateIds = new Set(input.priorCandidateIds);

  if (fits.length === 0 || !fits.some(hasEffectiveFit)) {
    if (input.portfolioSlot === "single_alternative") {
      return commonResult(
        input,
        "continue_shared_conversation",
        [],
        registryDigest,
      );
    }
    return commonResult(
      input,
      "reviewed_general_set",
      activityCatalog,
      registryDigest,
    );
  }

  const ranked = registry
    .filter(
      (mechanism): mechanism is CandidateMechanism =>
        mechanism.kind === "candidate" &&
        !priorCandidateIds.has(mechanism.publicCandidate.id) &&
        isHardEligible(mechanism, fits),
    )
    .map((mechanism) => ({
      mechanism,
      score: softFitScore(mechanism, fits),
    }))
    .sort(
      (left, right) =>
        right.score - left.score ||
        left.mechanism.selectionPriority - right.mechanism.selectionPriority ||
        compareCodeUnitStrings(
          left.mechanism.mechanismId,
          right.mechanism.mechanismId,
        ),
    );

  const selected: CandidateMechanism[] = [];
  const selectedClasses = new Set<string>();
  for (const entry of ranked) {
    if (selectedClasses.has(entry.mechanism.mechanismClass)) continue;
    selected.push(entry.mechanism);
    selectedClasses.add(entry.mechanism.mechanismClass);
    if (
      selected.length ===
      repairPlanContextualSelectionPolicy.maximumPublicCandidates
    ) {
      break;
    }
  }

  if (
    selected.length <
    repairPlanContextualSelectionPolicy.minimumPublicCandidates
  ) {
    return commonResult(
      input,
      "continue_shared_conversation",
      [],
      registryDigest,
    );
  }
  return commonResult(
    input,
    "contextual_candidate_set",
    selected.map((mechanism) => mechanism.publicCandidate),
    registryDigest,
  );
}

export function selectRepairPlanCandidatePortfolio(
  input: RepairPlanCandidateSelectionInput,
) {
  return selectRepairPlanCandidatePortfolioFromRegistry(
    input,
    repairMechanismRegistry,
  );
}
