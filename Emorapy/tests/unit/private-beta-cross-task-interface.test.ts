import { describe, expect, it } from "vitest";

import {
  evaluatePrivateBetaCrossTaskInterface,
  privateBetaAuthorityDimensions,
  privateBetaCrossTaskInterface,
  privateBetaReductionStates,
} from "@/shared/contracts/private-beta-cross-task-interface";

function mutableCandidate() {
  return structuredClone(privateBetaCrossTaskInterface) as unknown as {
    runtimeAuthority: string;
    authorityDimensions: string[];
    transitions: {
      id: string;
      establishes: string[];
      preserves: string[];
    }[];
    reentryRules: { dimension: string; rule: string }[];
    betaEligibility: { unknownState: string };
    userVisibleNotification: { forbiddenFacts: string[] };
    auditReceipt: { forbiddenClasses: string[] };
    unresolvedSelections: { id: string; state: string }[];
  };
}

describe("Private Beta cross-task interface", () => {
  it("[EMO-PB-IF-001] admits only the exact runtime-inert interface", () => {
    expect(
      evaluatePrivateBetaCrossTaskInterface(privateBetaCrossTaskInterface),
    ).toEqual({ admitted: true, reason: "exact_runtime_inert_interface" });

    const candidate = mutableCandidate();
    candidate.runtimeAuthority = "enabled";

    expect(evaluatePrivateBetaCrossTaskInterface(candidate)).toEqual({
      admitted: false,
      reason: "interface_drift",
    });
  });

  it("[EMO-PB-IF-002] keeps authority dimensions independent and downward-only", () => {
    expect(privateBetaAuthorityDimensions).toHaveLength(5);
    expect(new Set(privateBetaAuthorityDimensions).size).toBe(5);

    for (const transition of privateBetaCrossTaskInterface.transitions) {
      expect(transition.preserves).toEqual(privateBetaReductionStates);
    }

    const candidate = mutableCandidate();
    const recovery = candidate.transitions.find(
      (transition) => transition.id === "identity_recovery_completed",
    );
    expect(recovery).toBeDefined();
    recovery?.preserves.splice(
      recovery.preserves.indexOf("relationship_authority_denied"),
      1,
    );

    expect(evaluatePrivateBetaCrossTaskInterface(candidate).admitted).toBe(
      false,
    );

    const reentryCandidate = mutableCandidate();
    const relationshipReentry = reentryCandidate.reentryRules.find(
      (entry) => entry.dimension === "relationship_authority",
    );
    expect(relationshipReentry).toBeDefined();
    if (relationshipReentry) relationshipReentry.rule = "recover_old_authority";
    expect(
      evaluatePrivateBetaCrossTaskInterface(reentryCandidate).admitted,
    ).toBe(false);
  });

  it("[EMO-PB-IF-003] denies unknown adult eligibility", () => {
    const candidate = mutableCandidate();
    candidate.betaEligibility.unknownState = "allow_beta_access";

    expect(evaluatePrivateBetaCrossTaskInterface(candidate).admitted).toBe(
      false,
    );
  });

  it("[EMO-PB-IF-004] preserves neutral notification and content-free audit boundaries", () => {
    const notificationCandidate = mutableCandidate();
    notificationCandidate.userVisibleNotification.forbiddenFacts.splice(
      notificationCandidate.userVisibleNotification.forbiddenFacts.indexOf(
        "reducing_actor_identity",
      ),
      1,
    );
    expect(
      evaluatePrivateBetaCrossTaskInterface(notificationCandidate).admitted,
    ).toBe(false);

    const auditCandidate = mutableCandidate();
    auditCandidate.auditReceipt.forbiddenClasses.splice(
      auditCandidate.auditReceipt.forbiddenClasses.indexOf("raw_content"),
      1,
    );
    expect(evaluatePrivateBetaCrossTaskInterface(auditCandidate).admitted).toBe(
      false,
    );
  });

  it("[EMO-PB-IF-005] keeps named-human selections unresolved", () => {
    const candidate = mutableCandidate();
    const retention = candidate.unresolvedSelections.find(
      (selection) =>
        selection.id === "per_data_class_retention_deletion_and_backup",
    );
    expect(retention).toBeDefined();
    if (retention) retention.state = "selected_by_implementation_agent";

    expect(evaluatePrivateBetaCrossTaskInterface(candidate).admitted).toBe(
      false,
    );
  });

  it("[EMO-PB-IF-006] freezes all required task owners without a runtime consumer", () => {
    expect(
      new Set(
        privateBetaCrossTaskInterface.unresolvedSelections.map(
          (selection) => selection.owner,
        ),
      ),
    ).toEqual(new Set(["PB-001", "PB-002", "PB-003", "REL-001"]));
    expect(privateBetaCrossTaskInterface.runtimeAuthority).toBe("none");
  });
});
