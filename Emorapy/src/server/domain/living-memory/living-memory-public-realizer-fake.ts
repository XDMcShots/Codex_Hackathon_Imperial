import {
  livingMemoryPublicRealizerContractVersion,
  livingMemoryPublicRealizerOutputSchema,
  type LivingMemoryPublicRealizer,
  type LivingMemoryPublicRealizerOutput,
  type LivingMemoryPublicRealizerRequest,
} from "./living-memory-public-realizer-contract";

function deliveryRole(
  move: LivingMemoryPublicRealizerRequest["semanticMoves"][number],
) {
  if (
    move.kind === "clarify_current_request" ||
    move.kind === "neutral_question"
  ) {
    return "question" as const;
  }
  if (move.kind === "wording_suggestion") return "wording" as const;
  return "acknowledgement" as const;
}

export function validLivingMemoryPublicRealizerFixture(
  request: LivingMemoryPublicRealizerRequest,
): LivingMemoryPublicRealizerOutput {
  const semanticSegments = request.semanticMoves.map((move) =>
    Object.freeze({
      segmentType: "semantic_move" as const,
      moveId: move.moveId,
      deliveryRole: deliveryRole(move),
      text:
        move.kind === "neutral_question" ||
        move.kind === "clarify_current_request"
          ? "What would feel most useful to understand together right now?"
          : move.kind === "wording_suggestion"
            ? "You might name the shared concern without deciding what either person intended."
            : "It sounds important to keep the shared information clear without treating one perspective as the whole story.",
    }),
  );
  const orderedSemanticSegments =
    request.roomPolicy.acknowledgementOrder === "impact_before_explanation"
      ? [...semanticSegments].sort(
          (left, right) =>
            Number(left.deliveryRole !== "acknowledgement") -
            Number(right.deliveryRole !== "acknowledgement"),
        )
      : semanticSegments;
  const publicAtomSegments = request.publicAtoms.map((atom) =>
    Object.freeze({
      segmentType: "public_atom" as const,
      atomAlias: atom.atomAlias,
    }),
  );
  return livingMemoryPublicRealizerOutputSchema.parse({
    contractVersion: livingMemoryPublicRealizerContractVersion,
    outputType: "shared_public_realization_sequence",
    replyTargetAlias: request.replyTargetAlias,
    sequence: [...orderedSemanticSegments, ...publicAtomSegments],
    appliedConstraintAtomAliases: request.constraintAtoms.map(
      (atom) => atom.atomAlias,
    ),
  });
}

export function createLivingMemoryPublicRealizerFake(): LivingMemoryPublicRealizer {
  return Object.freeze({
    async realize(request) {
      return validLivingMemoryPublicRealizerFixture(request);
    },
  });
}
