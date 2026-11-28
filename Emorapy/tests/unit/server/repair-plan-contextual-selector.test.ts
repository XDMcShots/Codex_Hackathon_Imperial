import { describe, expect, it } from "vitest";

import { activityCatalog } from "@/server/domain/room/activity-catalog";
import {
  repairMechanismRegistry,
  type RepairMechanism,
} from "@/server/domain/room/repair-mechanism-registry";
import {
  assertRepairMechanismRegistry,
  repairMechanismRegistryDigest,
  repairPlanContextualSelectionPolicy,
  repairPlanContextualSelectionPolicyDigest,
  selectRepairPlanCandidatePortfolio,
  selectRepairPlanCandidatePortfolioFromRegistry,
} from "@/server/domain/room/repair-plan-contextual-selector";
import {
  repairPlanCandidateSelectionInputSchema,
  repairPlanFitPurpose,
  repairPlanFitPublicEffectNoticeVersion,
  type RepairPlanCandidateSelectionInput,
  type RepairPlanSessionFit,
} from "@/shared/contracts/repair-plan-contextual-selection";

const dependencies = [
  {
    sourceId: "agreement:test-room:v3",
    sourceVersion: 3,
    contentHash:
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  },
  {
    sourceId: "shared_frame:test-room:v2",
    sourceVersion: 2,
    contentHash:
      "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  },
] as const;

const unknownFit: RepairPlanSessionFit = {
  time: "unknown",
  purchase: "unknown",
  participation: "unknown",
  intensity: "unknown",
  access: "unknown",
  novelty: "no_preference",
};

function fitDisposition(fit: RepairPlanSessionFit) {
  return { disposition: "use_fit" as const, fit };
}

function input(
  left: RepairPlanSessionFit,
  right: RepairPlanSessionFit = left,
): RepairPlanCandidateSelectionInput {
  return {
    portfolioSlot: "initial",
    sharedDependencies: [...dependencies],
    participantDispositions: [fitDisposition(left), fitDisposition(right)],
    priorCandidateIds: [],
  };
}

describe("RP-001C1 Repair fit contract", () => {
  it("freezes one purpose, notice, and strict reason-free value surface", () => {
    expect(repairPlanFitPurpose).toBe("repair_plan_candidate_fit_v1");
    expect(repairPlanFitPublicEffectNoticeVersion).toBe(
      "repair_plan_fit_public_effect_notice_v1",
    );
    expect(() =>
      repairPlanCandidateSelectionInputSchema.parse({
        ...input(unknownFit),
        privateHistory: "must never enter candidate construction",
      }),
    ).toThrow();
    expect(() =>
      repairPlanCandidateSelectionInputSchema.parse({
        ...input(unknownFit),
        participantDispositions: [
          {
            disposition: "use_general_set",
            fit: { ...unknownFit, reason: "private reason" },
          },
          { disposition: "use_general_set", fit: null },
        ],
      }),
    ).toThrow();
  });

  it("bounds the public probing surface to initial plus one alternative", () => {
    expect(
      repairPlanContextualSelectionPolicy.maximumAlternativePortfolios,
    ).toBe(1);
    expect(() =>
      repairPlanCandidateSelectionInputSchema.parse({
        ...input(unknownFit),
        portfolioSlot: "second_alternative",
      }),
    ).toThrow();
    expect(() =>
      repairPlanCandidateSelectionInputSchema.parse({
        ...input(unknownFit),
        portfolioSlot: "single_alternative",
        priorCandidateIds: ["only_one"],
      }),
    ).toThrow();
    expect(() =>
      repairPlanCandidateSelectionInputSchema.parse({
        ...input(unknownFit),
        sharedDependencies: [
          {
            ...dependencies[0],
            sourceVersion: Number.MAX_SAFE_INTEGER + 1,
          },
        ],
      }),
    ).toThrow();
  });
});

describe("RP-001C1 reviewed mechanism registry", () => {
  it("is immutable, complete, uniquely identified, and digest-bound", () => {
    expect(() => assertRepairMechanismRegistry()).not.toThrow();
    expect(Object.isFrozen(repairMechanismRegistry)).toBe(true);
    expect(repairMechanismRegistry).toHaveLength(8);
    expect(repairMechanismRegistryDigest).toBe(
      "50259510dfa08a4b78666c56f6c2ee46a55a289730310db961f6777251e4a77b",
    );
    expect(repairPlanContextualSelectionPolicyDigest).toBe(
      "0e119f99a93a67a27394448ad4400b0362af7d9805701334ecc4f55d5644834b",
    );
    expect(
      repairMechanismRegistry.find(
        (mechanism) => mechanism.mechanismClass === "direct_corrective_action",
      ),
    ).toMatchObject({
      applicability: "requires_typed_accountability_authority",
    });
  });

  it("rejects duplicate public candidate authority", () => {
    const duplicate = [
      ...repairMechanismRegistry,
      structuredClone(repairMechanismRegistry[0]!),
    ] satisfies readonly RepairMechanism[];
    expect(() =>
      selectRepairPlanCandidatePortfolioFromRegistry(
        input({
          ...unknownFit,
          time: "ten_minutes",
        }),
        duplicate,
      ),
    ).toThrow(/unique/i);
  });
});

describe("RP-001C1 deterministic candidate selection", () => {
  it("maps both general and all-unknown fit to the exact existing general set", () => {
    const generalInput: RepairPlanCandidateSelectionInput = {
      portfolioSlot: "initial",
      sharedDependencies: [...dependencies],
      participantDispositions: [
        { disposition: "use_general_set", fit: null },
        { disposition: "use_general_set", fit: null },
      ],
      priorCandidateIds: [],
    };
    for (const candidateInput of [generalInput, input(unknownFit)]) {
      const result = selectRepairPlanCandidatePortfolio(candidateInput);
      expect(result.outcome).toBe("reviewed_general_set");
      expect(JSON.stringify(result.candidates)).toBe(
        JSON.stringify(activityCatalog),
      );
    }
  });

  it("applies time and access as hard feasibility constraints", () => {
    const fit: RepairPlanSessionFit = {
      time: "ten_minutes",
      purchase: "no_purchase",
      participation: "either",
      intensity: "light",
      access: "remote_async",
      novelty: "no_preference",
    };
    const result = selectRepairPlanCandidatePortfolio(input(fit));
    expect(result.outcome).toBe("contextual_candidate_set");
    for (const candidate of result.candidates) {
      const mechanism = repairMechanismRegistry.find(
        (entry) => entry.publicCandidate?.id === candidate.id,
      );
      expect(mechanism?.kind).toBe("candidate");
      if (mechanism?.kind !== "candidate") continue;
      expect(mechanism.maximumDurationMinutes).toBeLessThanOrEqual(10);
      expect(mechanism.accessModes).toContain("remote_async");
      expect(mechanism.purchaseRequirement).toBe("none");
    }
    expect(result.candidates.map((candidate) => candidate.id)).not.toContain(
      "name_one_corrective_step",
    );
  });

  it("uses participation, intensity, and novelty only as soft ordering evidence", () => {
    const fit: RepairPlanSessionFit = {
      time: "thirty_minutes",
      purchase: "no_purchase",
      participation: "shared_activity",
      intensity: "light",
      access: "local",
      novelty: "small_new_idea",
    };
    const result = selectRepairPlanCandidatePortfolio(input(fit));
    expect(
      result.candidates.slice(0, 2).map((candidate) => candidate.id),
    ).toEqual([
      "take_a_parallel_reset",
      "try_one_small_coordination_experiment",
    ]);
    expect(result.candidates).toHaveLength(3);
  });

  it("is participant-order and dependency-order symmetric", () => {
    const left: RepairPlanSessionFit = {
      ...unknownFit,
      time: "ten_minutes",
      participation: "conversation",
      intensity: "moderate",
      novelty: "familiar",
    };
    const right: RepairPlanSessionFit = {
      ...unknownFit,
      time: "thirty_minutes",
      participation: "shared_activity",
      intensity: "light",
      novelty: "small_new_idea",
    };
    const baseline = input(left, right);
    const swapped: RepairPlanCandidateSelectionInput = {
      ...baseline,
      participantDispositions: [
        baseline.participantDispositions[1],
        baseline.participantDispositions[0],
      ],
    };
    const reversed: RepairPlanCandidateSelectionInput = {
      ...baseline,
      sharedDependencies: [...baseline.sharedDependencies].reverse(),
    };
    expect(JSON.stringify(selectRepairPlanCandidatePortfolio(swapped))).toBe(
      JSON.stringify(selectRepairPlanCandidatePortfolio(baseline)),
    );
    expect(JSON.stringify(selectRepairPlanCandidatePortfolio(reversed))).toBe(
      JSON.stringify(selectRepairPlanCandidatePortfolio(baseline)),
    );
  });

  it("degrades to two without padding and to neutral continuation below two", () => {
    const known = input({
      ...unknownFit,
      time: "thirty_minutes",
      participation: "conversation",
    });
    const makeRegistry = (selectableCount: number) =>
      repairMechanismRegistry.map((mechanism, index) => {
        if (
          mechanism.kind !== "candidate" ||
          mechanism.mechanismClass === "direct_corrective_action"
        ) {
          return mechanism;
        }
        return {
          ...mechanism,
          applicability:
            index < selectableCount
              ? ("context_agnostic" as const)
              : ("requires_typed_accountability_authority" as const),
        };
      });
    const two = selectRepairPlanCandidatePortfolioFromRegistry(
      known,
      makeRegistry(2),
    );
    expect(two.outcome).toBe("contextual_candidate_set");
    expect(two.candidates).toHaveLength(2);

    const one = selectRepairPlanCandidatePortfolioFromRegistry(
      known,
      makeRegistry(1),
    );
    expect(one).toMatchObject({
      outcome: "continue_shared_conversation",
      candidates: [],
    });
  });

  it("returns one disjoint deterministic alternative and no private scoring surface", () => {
    const initialInput = input({
      ...unknownFit,
      time: "thirty_minutes",
      participation: "shared_activity",
      intensity: "light",
      access: "local",
      novelty: "small_new_idea",
    });
    const initial = selectRepairPlanCandidatePortfolio(initialInput);
    const alternativeInput: RepairPlanCandidateSelectionInput = {
      ...initialInput,
      portfolioSlot: "single_alternative",
      priorCandidateIds: initial.candidates.map((candidate) => candidate.id),
    };
    const alternative = selectRepairPlanCandidatePortfolio(alternativeInput);
    expect(() =>
      selectRepairPlanCandidatePortfolio({
        ...alternativeInput,
        priorCandidateIds: [...alternativeInput.priorCandidateIds].reverse(),
      }),
    ).toThrow(/exact current initial portfolio/i);
    expect(alternative.outcome).toBe("contextual_candidate_set");
    expect(
      alternative.candidates.some((candidate) =>
        initial.candidates.some((prior) => prior.id === candidate.id),
      ),
    ).toBe(false);
    const rendered = JSON.stringify(alternative);
    for (const forbidden of [
      "participantDispositions",
      "sharedDependencies",
      '"fit"',
      '"owner"',
      '"score"',
      "your partner prefers",
      "based on private history",
    ]) {
      expect(rendered).not.toContain(forbidden);
    }
    expect(Object.isFrozen(alternative)).toBe(true);
    expect(Object.isFrozen(alternative.candidates)).toBe(true);
  });
});
