import { hashLivingMemoryContent } from "./living-memory-policy";
import {
  livingMemoryPublicRealizerContractVersion,
  livingMemoryPublicRealizerLimits,
  livingMemoryPublicRealizerRequestSchema,
  parseLivingMemoryPublicRealizerOutput,
  type LivingMemoryPublicRealizerPreparation,
  type LivingMemoryPublicRealizerRequest,
  type LivingMemoryPublicResponseCompositionResult,
} from "./living-memory-public-realizer-contract";

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function responseKind(
  intent: LivingMemoryPublicRealizerRequest["responseIntent"],
) {
  if (intent === "acknowledge_and_clarify") return "clarification" as const;
  if (intent === "offer_neutral_wording") return "wording_suggestion" as const;
  return "reflection" as const;
}

function preparationIsValid(
  preparation: LivingMemoryPublicRealizerPreparation,
) {
  const base = {
    request: preparation.request,
    semanticPreparationDigest: preparation.semanticPreparationDigest,
    semanticPlanDigest: preparation.semanticPlanDigest,
    supportPolicyDecisionIdentity: preparation.supportPolicyDecisionIdentity,
    sourceBindings: preparation.sourceBindings,
    requiredAtomBindings: preparation.requiredAtomBindings,
    moveSourceBindings: preparation.moveSourceBindings,
    atomSourceBindings: preparation.atomSourceBindings,
  };
  return (
    livingMemoryPublicRealizerRequestSchema.safeParse(preparation.request)
      .success &&
    preparation.preparationDigest === hashLivingMemoryContent(base)
  );
}

export function composeLivingMemoryPublicResponse(
  preparation: LivingMemoryPublicRealizerPreparation,
  output: unknown,
): LivingMemoryPublicResponseCompositionResult {
  if (!preparationIsValid(preparation)) {
    return Object.freeze({ kind: "invalid", reason: "invalid_output" });
  }
  const parsed = parseLivingMemoryPublicRealizerOutput(
    preparation.request,
    output,
  );
  if (parsed.kind !== "valid") {
    return Object.freeze({ kind: "invalid", reason: "invalid_output" });
  }

  const moveSources = new Map(
    preparation.moveSourceBindings.map((binding) => [
      binding.moveId,
      binding.sourceAliases,
    ]),
  );
  const atomSources = new Map(
    preparation.atomSourceBindings.map((binding) => [
      binding.atomAlias,
      binding.sourceAliases,
    ]),
  );
  const sourceByAlias = new Map(
    preparation.sourceBindings.map((binding) => [binding.sourceAlias, binding]),
  );
  const publicAtomByAlias = new Map(
    preparation.request.publicAtoms.map((atom) => [atom.atomAlias, atom.text]),
  );
  const sourceAliases = new Set<string>();
  const textSegments: string[] = [];
  for (const segment of parsed.output.sequence) {
    if (segment.segmentType === "semantic_move") {
      textSegments.push(segment.text);
      moveSources
        .get(segment.moveId)
        ?.forEach((alias) => sourceAliases.add(alias));
    } else {
      const text = publicAtomByAlias.get(segment.atomAlias);
      if (!text)
        return Object.freeze({ kind: "invalid", reason: "invalid_output" });
      textSegments.push(text);
      atomSources
        .get(segment.atomAlias)
        ?.forEach((alias) => sourceAliases.add(alias));
    }
  }
  const sourceBindings = [...sourceAliases].map((alias) =>
    sourceByAlias.get(alias),
  );
  const replyTarget = sourceByAlias.get(preparation.request.replyTargetAlias);
  if (!replyTarget || sourceBindings.some((binding) => binding === undefined)) {
    return Object.freeze({ kind: "invalid", reason: "invalid_output" });
  }
  const userVisibleText = textSegments.join("\n\n");
  if (
    userVisibleText.length === 0 ||
    userVisibleText.length > livingMemoryPublicRealizerLimits.finalCharacters
  ) {
    return Object.freeze({ kind: "invalid", reason: "invalid_output" });
  }
  return deepFreeze({
    kind: "valid" as const,
    candidate: {
      contractVersion: livingMemoryPublicRealizerContractVersion,
      outputType: "shared_public_response_candidate" as const,
      replyTarget,
      responseKind: responseKind(preparation.request.responseIntent),
      userVisibleText,
      sourceBindings: sourceBindings.filter(
        (binding): binding is NonNullable<typeof binding> =>
          binding !== undefined,
      ),
      semanticPreparationDigest: preparation.semanticPreparationDigest,
      semanticPlanDigest: preparation.semanticPlanDigest,
      supportPolicyDecisionIdentity: preparation.supportPolicyDecisionIdentity,
      realizationPreparationDigest: preparation.preparationDigest,
    },
  });
}
