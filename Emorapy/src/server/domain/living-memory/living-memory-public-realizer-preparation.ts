import { z } from "zod";

import { hashLivingMemoryContent } from "./living-memory-policy";
import {
  livingMemoryPublicRealizerContractVersion,
  livingMemoryPublicRealizerLimits,
  livingMemoryPublicRealizerProhibitedEffects,
  livingMemoryPublicRealizerRequestSchema,
  livingMemoryPublicRealizerTaskId,
  type LivingMemoryPublicRealizerPreparation,
  type LivingMemoryPublicRealizerPreparationResult,
  type LivingMemoryPublicRealizerPolicyResolution,
  type LivingMemoryPublicRealizerRequest,
} from "./living-memory-public-realizer-contract";
import {
  livingMemorySharedSemanticPlanRequestSchema,
  parseLivingMemorySharedSemanticPlanOutput,
  type LivingMemorySharedSemanticPlan,
  type LivingMemorySharedSemanticPlanPreparation,
} from "./living-memory-shared-semantic-plan-contract";
import { livingMemoryRoomSupportPolicySchema } from "./living-memory-support-envelope-policy";

const contentHashSchema = z.string().regex(/^[a-f0-9]{64}$/);

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function semanticPreparationIsValid(
  preparation: LivingMemorySharedSemanticPlanPreparation,
) {
  const request = livingMemorySharedSemanticPlanRequestSchema.safeParse(
    preparation.request,
  );
  if (!request.success) return false;
  const sourceAliases = request.data.sources.map(
    (source) => source.sourceAlias,
  );
  const atomAliases = request.data.requiredAtoms.map((atom) => atom.atomAlias);
  return (
    preparation.preparationDigest ===
      hashLivingMemoryContent({
        request: preparation.request,
        sourceBindings: preparation.sourceBindings,
        requiredAtomBindings: preparation.requiredAtomBindings,
      }) &&
    preparation.sourceBindings.length === sourceAliases.length &&
    preparation.requiredAtomBindings.length === atomAliases.length &&
    preparation.sourceBindings.every(
      (binding, index) =>
        binding.sourceAlias === sourceAliases[index] &&
        contentHashSchema.safeParse(binding.sourceContentHash).success,
    ) &&
    preparation.requiredAtomBindings.every(
      (binding, index) =>
        binding.atomAlias === atomAliases[index] &&
        contentHashSchema.safeParse(binding.atomContentHash).success,
    )
  );
}

export function livingMemoryRequiredAtomDisposition(
  kind: LivingMemorySharedSemanticPlanPreparation["request"]["requiredAtoms"][number]["kind"],
) {
  return kind === "current_request" || kind === "capability_boundary"
    ? ("constraint_only" as const)
    : ("public_exact" as const);
}

function questionMove(
  kind: LivingMemorySharedSemanticPlan["semanticMoves"][number]["kind"],
) {
  return kind === "clarify_current_request" || kind === "neutral_question";
}

function requestCharacterCount(request: LivingMemoryPublicRealizerRequest) {
  return (
    request.semanticMoves.reduce(
      (total, move) => total + move.semanticText.length,
      0,
    ) +
    request.publicAtoms.reduce((total, atom) => total + atom.text.length, 0) +
    request.constraintAtoms.reduce((total, atom) => total + atom.text.length, 0)
  );
}

function unavailable(): LivingMemoryPublicRealizerPreparationResult {
  return Object.freeze({
    kind: "unavailable" as const,
    reason: "public_realizer_unavailable" as const,
  });
}

export function prepareLivingMemoryPublicRealizer(input: {
  semanticPreparation: LivingMemorySharedSemanticPlanPreparation;
  semanticPlanOutput: unknown;
  policyResolution: LivingMemoryPublicRealizerPolicyResolution;
}): LivingMemoryPublicRealizerPreparationResult {
  if (
    input.policyResolution.kind !== "available" ||
    !contentHashSchema.safeParse(input.policyResolution.decisionIdentity)
      .success ||
    !semanticPreparationIsValid(input.semanticPreparation)
  ) {
    return unavailable();
  }
  const policy = livingMemoryRoomSupportPolicySchema.safeParse(
    input.policyResolution.policy,
  );
  const semantic = parseLivingMemorySharedSemanticPlanOutput(
    input.semanticPreparation.request,
    input.semanticPlanOutput,
  );
  if (!policy.success || semantic.kind !== "valid") return unavailable();
  if (
    semantic.plan.semanticMoves.filter((move) => questionMove(move.kind))
      .length > livingMemoryPublicRealizerLimits.questions
  ) {
    return unavailable();
  }

  const atomsByAlias = new Map(
    input.semanticPreparation.request.requiredAtoms.map((atom) => [
      atom.atomAlias,
      atom,
    ]),
  );
  const orderedAtoms = semantic.plan.requiredAtomOrder.map((alias) =>
    atomsByAlias.get(alias),
  );
  if (orderedAtoms.some((atom) => atom === undefined)) return unavailable();
  const publicAtoms = orderedAtoms.filter(
    (atom) =>
      atom !== undefined &&
      livingMemoryRequiredAtomDisposition(atom.kind) === "public_exact",
  );
  const constraintAtoms = orderedAtoms.filter(
    (atom) =>
      atom !== undefined &&
      livingMemoryRequiredAtomDisposition(atom.kind) === "constraint_only",
  );
  if (constraintAtoms.length === 0) return unavailable();

  const request = livingMemoryPublicRealizerRequestSchema.safeParse({
    contractVersion: livingMemoryPublicRealizerContractVersion,
    taskId: livingMemoryPublicRealizerTaskId,
    purpose: "realize_actor_free_shared_response",
    locale: "en",
    replyTargetAlias: semantic.plan.replyTargetAlias,
    responseIntent: semantic.plan.responseIntent,
    semanticMoves: semantic.plan.semanticMoves.map((move) => ({
      moveId: move.moveId,
      kind: move.kind,
      semanticText: move.semanticText,
    })),
    publicAtoms: publicAtoms.map((atom) => ({
      atomAlias: atom!.atomAlias,
      text: atom!.text,
    })),
    constraintAtoms: constraintAtoms.map((atom) => ({
      atomAlias: atom!.atomAlias,
      text: atom!.text,
    })),
    roomPolicy: policy.data,
    constraints: {
      semanticAuthority: "validated_shared_plan_only",
      policyAuthority: "delivery_form_only",
      publicAtomAuthority: "server_inserted_exact_text",
      finalCompositionAuthority: "server_owned",
      maximumQuestions: 1,
      prohibitedEffects: livingMemoryPublicRealizerProhibitedEffects,
    },
  });
  if (
    !request.success ||
    requestCharacterCount(request.data) >
      livingMemoryPublicRealizerLimits.requestCharacters
  ) {
    return unavailable();
  }

  const preparation = {
    request: request.data,
    semanticPreparationDigest: input.semanticPreparation.preparationDigest,
    semanticPlanDigest: hashLivingMemoryContent(semantic.plan),
    supportPolicyDecisionIdentity: input.policyResolution.decisionIdentity,
    sourceBindings: input.semanticPreparation.sourceBindings,
    requiredAtomBindings: input.semanticPreparation.requiredAtomBindings,
    moveSourceBindings: semantic.plan.semanticMoves.map((move) => ({
      moveId: move.moveId,
      sourceAliases: [...move.sourceAliases],
    })),
    atomSourceBindings: orderedAtoms.map((atom) => ({
      atomAlias: atom!.atomAlias,
      sourceAliases: [...atom!.sourceAliases],
    })),
  };
  return deepFreeze({
    kind: "ready" as const,
    preparation: {
      ...preparation,
      preparationDigest: hashLivingMemoryContent(preparation),
    } satisfies LivingMemoryPublicRealizerPreparation,
  });
}
