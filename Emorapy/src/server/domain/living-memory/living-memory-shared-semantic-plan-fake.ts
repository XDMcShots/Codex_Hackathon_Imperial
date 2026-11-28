import {
  livingMemorySharedSemanticPlanContractVersion,
  type LivingMemorySharedSemanticPlanRequest,
  type LivingMemorySharedSemanticPlanner,
} from "./living-memory-shared-semantic-plan-contract";

function referenceableSources(request: LivingMemorySharedSemanticPlanRequest) {
  return request.sources.filter(
    (source) => source.lane !== "ai_continuity_only",
  );
}

export function validLivingMemorySharedSemanticPlanFixture(
  request: LivingMemorySharedSemanticPlanRequest,
) {
  const sources = referenceableSources(request);
  const additionalEvidence = sources.filter(
    (source) => source.sourceAlias !== request.replyTargetAlias,
  );
  const insufficient = additionalEvidence.length === 0;
  const chosen = insufficient ? sources[0] : additionalEvidence[0];
  if (!chosen) {
    throw new Error("Shared semantic-plan fake requires referenceable input.");
  }
  const kind = insufficient
    ? ("neutral_question" as const)
    : chosen.authority === "shared_fact"
      ? ("reflect_fact" as const)
      : chosen.authority === "shared_dispute"
        ? ("preserve_dispute" as const)
        : chosen.authority === "shared_unknown"
          ? ("preserve_unknown" as const)
          : chosen.authority === "shared_agreement"
            ? ("reflect_agreement" as const)
            : ("reflect_perspective" as const);

  return Object.freeze({
    contractVersion: livingMemorySharedSemanticPlanContractVersion,
    outputType: "shared_semantic_plan" as const,
    replyTargetAlias: request.replyTargetAlias,
    posture: insufficient
      ? ("insufficient_shared_context" as const)
      : ("planned" as const),
    requiredAtomOrder: request.requiredAtoms.map((atom) => atom.atomAlias),
    responseIntent: insufficient
      ? ("acknowledge_and_clarify" as const)
      : ("reflect_shared_evidence" as const),
    semanticMoves: [
      Object.freeze({
        moveId: "semantic_move_01",
        kind,
        sourceAliases: [chosen.sourceAlias],
        semanticText: insufficient
          ? "Ask one neutral clarification grounded in the current request."
          : "Reflect this exact Shared source without changing its authority.",
      }),
    ],
    limitations: Object.freeze([
      "This internal plan has no user-visible publication authority.",
    ]),
  });
}

export function createLivingMemorySharedSemanticPlanFake(): LivingMemorySharedSemanticPlanner {
  return Object.freeze({
    async plan(request) {
      return validLivingMemorySharedSemanticPlanFixture(request);
    },
  });
}
