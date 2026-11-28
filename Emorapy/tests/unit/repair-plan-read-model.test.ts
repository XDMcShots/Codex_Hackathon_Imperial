import { describe, expect, it } from "vitest";

import { deriveRepairPlanSurfaceState } from "@/server/domain/room/repair-plan-read-model";
import type { ActivityRoundReadModel } from "@/shared/contracts/room";

const candidate = {
  id: "small-step",
  version: 1 as const,
  title: "Small step",
  description: "A bounded shared activity.",
  repairPurpose: "Test one practical next step.",
  conversationStructure: "Use one turn each.",
  duration: "10 minutes",
  costBand: "Free",
  locationMode: "Remote",
  accessibility: "Either person may pause.",
  preparation: ["Choose a calm time."],
  cancellationRule: "Either person may cancel without a reason.",
  evidenceLimitation: "Completion is not proof of repair.",
};

function activity(
  status: ActivityRoundReadModel["status"],
  actorPreference: ActivityRoundReadModel["actorPreference"] = null,
): ActivityRoundReadModel {
  return {
    id: "round-id",
    version: 1,
    catalogVersion: "activity_catalog_v1",
    sourceBasis: {
      kind: "active_agreement",
      latestAgreementVersion: 2,
      activeAgreementVersion: 2,
    },
    status,
    candidates: [candidate],
    actorPreference,
    matchedCandidate: status === "awaiting_confirmation" ? candidate : null,
    actorConfirmed: false,
    plan: null,
    neutralResult:
      status === "no_plan" ? "No joint activity was selected." : null,
    availableActions: [],
  };
}

describe("Repair Plan supporting-surface states", () => {
  it("maps every persisted activity state without inventing a second lifecycle", () => {
    expect(deriveRepairPlanSurfaceState(null, "active")).toBe("not_started");
    expect(deriveRepairPlanSurfaceState(activity("open"), "active")).toBe(
      "selecting_privately",
    );
    expect(
      deriveRepairPlanSurfaceState(
        activity("open", {
          preference: "select",
          candidateId: candidate.id,
        }),
        "active",
      ),
    ).toBe("awaiting_private_resolution");
    expect(
      deriveRepairPlanSurfaceState(activity("awaiting_confirmation"), "active"),
    ).toBe("awaiting_confirmation");
    expect(deriveRepairPlanSurfaceState(activity("no_plan"), "active")).toBe(
      "no_plan",
    );
    expect(
      deriveRepairPlanSurfaceState(activity("plan_active"), "active"),
    ).toBe("active");
    expect(deriveRepairPlanSurfaceState(activity("cancelled"), "active")).toBe(
      "cancelled",
    );
  });

  it("reduces every permitted historical state to read-only", () => {
    expect(deriveRepairPlanSurfaceState(null, "read_only")).toBe("read_only");
    expect(
      deriveRepairPlanSurfaceState(activity("plan_active"), "read_only"),
    ).toBe("read_only");
  });
});
