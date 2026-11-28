import { z } from "zod";

import { livingMemoryRoomSupportPolicySchema } from "./living-memory-support-envelope-policy";
import type { LivingMemoryRoomSupportPolicy } from "@/shared/contracts/living-memory-shared-personalization";

export const livingMemoryPublicRealizerContractVersion =
  "living_memory_public_realizer.v1" as const;
export const livingMemoryPublicRealizerTaskId =
  "actor_free_public_realizer" as const;

export const livingMemoryPublicRealizerLimits = Object.freeze({
  semanticMoves: 6,
  requiredAtoms: 8,
  sequenceItems: 14,
  requestCharacters: 16_000,
  generatedSegmentCharacters: 700,
  finalCharacters: 1_500,
  questions: 1,
});

const sourceAliasSchema = z
  .string()
  .regex(/^shared_source_(0[1-9]|1[0-9]|2[0-4])$/);
const requiredAtomAliasSchema = z.string().regex(/^required_atom_0[1-8]$/);
const semanticMoveAliasSchema = z.string().regex(/^semantic_move_0[1-6]$/);

const semanticMoveKindSchema = z.enum([
  "reflect_fact",
  "reflect_perspective",
  "preserve_dispute",
  "preserve_unknown",
  "reflect_agreement",
  "clarify_current_request",
  "neutral_question",
  "wording_suggestion",
]);

const responseIntentSchema = z.enum([
  "acknowledge_and_clarify",
  "distinguish_perspectives",
  "preserve_uncertainty",
  "reflect_shared_evidence",
  "offer_neutral_wording",
]);

const realizerSemanticMoveSchema = z
  .object({
    moveId: semanticMoveAliasSchema,
    kind: semanticMoveKindSchema,
    semanticText: z.string().min(1).max(1_000),
  })
  .strict();

const realizerAtomSchema = z
  .object({
    atomAlias: requiredAtomAliasSchema,
    text: z.string().min(1).max(1_500),
  })
  .strict();

export const livingMemoryPublicRealizerProhibitedEffects = [
  "read_shared_transcript",
  "read_participant_envelope",
  "create_evidence",
  "change_source_authority",
  "change_required_atom",
  "diagnose",
  "decide_responsibility",
  "authorize_action",
  "explain_hidden_context",
  "publish_independent_prose",
] as const;

export const livingMemoryPublicRealizerRequestSchema = z
  .object({
    contractVersion: z.literal(livingMemoryPublicRealizerContractVersion),
    taskId: z.literal(livingMemoryPublicRealizerTaskId),
    purpose: z.literal("realize_actor_free_shared_response"),
    locale: z.literal("en"),
    replyTargetAlias: sourceAliasSchema,
    responseIntent: responseIntentSchema,
    semanticMoves: z
      .array(realizerSemanticMoveSchema)
      .min(1)
      .max(livingMemoryPublicRealizerLimits.semanticMoves),
    publicAtoms: z
      .array(realizerAtomSchema)
      .max(livingMemoryPublicRealizerLimits.requiredAtoms),
    constraintAtoms: z
      .array(realizerAtomSchema)
      .min(1)
      .max(livingMemoryPublicRealizerLimits.requiredAtoms),
    roomPolicy: livingMemoryRoomSupportPolicySchema,
    constraints: z
      .object({
        semanticAuthority: z.literal("validated_shared_plan_only"),
        policyAuthority: z.literal("delivery_form_only"),
        publicAtomAuthority: z.literal("server_inserted_exact_text"),
        finalCompositionAuthority: z.literal("server_owned"),
        maximumQuestions: z.literal(1),
        prohibitedEffects: z.tuple([
          z.literal("read_shared_transcript"),
          z.literal("read_participant_envelope"),
          z.literal("create_evidence"),
          z.literal("change_source_authority"),
          z.literal("change_required_atom"),
          z.literal("diagnose"),
          z.literal("decide_responsibility"),
          z.literal("authorize_action"),
          z.literal("explain_hidden_context"),
          z.literal("publish_independent_prose"),
        ]),
      })
      .strict(),
  })
  .strict();

export type LivingMemoryPublicRealizerRequest = z.infer<
  typeof livingMemoryPublicRealizerRequestSchema
>;

const semanticSegmentSchema = z
  .object({
    segmentType: z.literal("semantic_move"),
    moveId: semanticMoveAliasSchema,
    deliveryRole: z.enum([
      "acknowledgement",
      "development",
      "question",
      "wording",
    ]),
    text: z
      .string()
      .min(1)
      .max(livingMemoryPublicRealizerLimits.generatedSegmentCharacters),
  })
  .strict();

const publicAtomSegmentSchema = z
  .object({
    segmentType: z.literal("public_atom"),
    atomAlias: requiredAtomAliasSchema,
  })
  .strict();

export const livingMemoryPublicRealizerOutputSchema = z
  .object({
    contractVersion: z.literal(livingMemoryPublicRealizerContractVersion),
    outputType: z.literal("shared_public_realization_sequence"),
    replyTargetAlias: sourceAliasSchema,
    sequence: z
      .array(
        z.discriminatedUnion("segmentType", [
          semanticSegmentSchema,
          publicAtomSegmentSchema,
        ]),
      )
      .min(1)
      .max(livingMemoryPublicRealizerLimits.sequenceItems),
    appliedConstraintAtomAliases: z
      .array(requiredAtomAliasSchema)
      .min(1)
      .max(livingMemoryPublicRealizerLimits.requiredAtoms),
  })
  .strict();

export type LivingMemoryPublicRealizerOutput = z.infer<
  typeof livingMemoryPublicRealizerOutputSchema
>;

export type LivingMemoryPublicRealizer = Readonly<{
  realize: (request: LivingMemoryPublicRealizerRequest) => Promise<unknown>;
}>;

export type LivingMemoryPublicRealizerPolicyResolution =
  | Readonly<{ kind: "unavailable" }>
  | Readonly<{
      kind: "available";
      policy: LivingMemoryRoomSupportPolicy;
      decisionIdentity: string;
    }>;

type ExactSourceBinding = Readonly<{
  sourceAlias: string;
  sourceId: string;
  sourceVersion: number;
  sourceContentHash: string;
}>;

type ExactRequiredAtomBinding = Readonly<{
  atomAlias: string;
  atomId: string;
  atomVersion: number;
  atomContentHash: string;
}>;

type MoveSourceBinding = Readonly<{
  moveId: string;
  sourceAliases: readonly string[];
}>;

type AtomSourceBinding = Readonly<{
  atomAlias: string;
  sourceAliases: readonly string[];
}>;

export type LivingMemoryPublicRealizerPreparation = Readonly<{
  request: LivingMemoryPublicRealizerRequest;
  semanticPreparationDigest: string;
  semanticPlanDigest: string;
  supportPolicyDecisionIdentity: string;
  sourceBindings: readonly ExactSourceBinding[];
  requiredAtomBindings: readonly ExactRequiredAtomBinding[];
  moveSourceBindings: readonly MoveSourceBinding[];
  atomSourceBindings: readonly AtomSourceBinding[];
  preparationDigest: string;
}>;

export type LivingMemoryPublicRealizerPreparationResult =
  | Readonly<{
      kind: "ready";
      preparation: LivingMemoryPublicRealizerPreparation;
    }>
  | Readonly<{ kind: "unavailable"; reason: "public_realizer_unavailable" }>;

export type LivingMemoryPublicRealizerInvalidReason =
  | "schema_invalid"
  | "reply_target_mismatch"
  | "move_set_mismatch"
  | "public_atom_set_or_order_mismatch"
  | "constraint_set_mismatch"
  | "delivery_role_mismatch"
  | "question_limit_mismatch"
  | "acknowledgement_order_mismatch"
  | "final_character_limit_mismatch"
  | "disclosure_marker";

export type LivingMemoryPublicRealizerOutputResult =
  | Readonly<{ kind: "valid"; output: LivingMemoryPublicRealizerOutput }>
  | Readonly<{
      kind: "invalid";
      reason: LivingMemoryPublicRealizerInvalidReason;
    }>;

export type LivingMemoryPublicResponseCandidate = Readonly<{
  contractVersion: typeof livingMemoryPublicRealizerContractVersion;
  outputType: "shared_public_response_candidate";
  replyTarget: ExactSourceBinding;
  responseKind:
    "clarification" | "reflection" | "neutral_question" | "wording_suggestion";
  userVisibleText: string;
  sourceBindings: readonly ExactSourceBinding[];
  semanticPreparationDigest: string;
  semanticPlanDigest: string;
  supportPolicyDecisionIdentity: string;
  realizationPreparationDigest: string;
}>;

export type LivingMemoryPublicResponseCompositionResult =
  | Readonly<{ kind: "valid"; candidate: LivingMemoryPublicResponseCandidate }>
  | Readonly<{ kind: "invalid"; reason: "invalid_output" }>;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function sameMembers(left: readonly string[], right: readonly string[]) {
  return (
    left.length === right.length &&
    new Set(left).size === left.length &&
    new Set(right).size === right.length &&
    left.every((value) => right.includes(value))
  );
}

function questionMove(
  kind: LivingMemoryPublicRealizerRequest["semanticMoves"][number]["kind"],
) {
  return kind === "clarify_current_request" || kind === "neutral_question";
}

function allowedDeliveryRole(
  kind: LivingMemoryPublicRealizerRequest["semanticMoves"][number]["kind"],
  role: LivingMemoryPublicRealizerOutput["sequence"][number] extends infer Segment
    ? Segment extends { segmentType: "semantic_move"; deliveryRole: infer Role }
      ? Role
      : never
    : never,
) {
  if (kind === "clarify_current_request" || kind === "neutral_question") {
    return role === "question";
  }
  if (kind === "wording_suggestion") return role === "wording";
  return role === "acknowledgement" || role === "development";
}

const internalDisclosurePattern =
  /shared_source_|semantic_move_|required_atom_|actor_free_non_evidence|support envelope|hidden context|private (?:memory|context|conversation)/i;

export function parseLivingMemoryPublicRealizerOutput(
  request: LivingMemoryPublicRealizerRequest,
  output: unknown,
): LivingMemoryPublicRealizerOutputResult {
  const parsed = livingMemoryPublicRealizerOutputSchema.safeParse(output);
  const invalid = (reason: LivingMemoryPublicRealizerInvalidReason) =>
    Object.freeze({ kind: "invalid" as const, reason });
  if (!parsed.success) return invalid("schema_invalid");
  if (parsed.data.replyTargetAlias !== request.replyTargetAlias) {
    return invalid("reply_target_mismatch");
  }
  const realized = parsed.data;
  const movesById = new Map(
    request.semanticMoves.map((move) => [move.moveId, move]),
  );
  const semanticSegments = realized.sequence.filter(
    (
      segment,
    ): segment is Extract<
      LivingMemoryPublicRealizerOutput["sequence"][number],
      { segmentType: "semantic_move" }
    > => segment.segmentType === "semantic_move",
  );
  const publicAtomSegments = realized.sequence.filter(
    (
      segment,
    ): segment is Extract<
      LivingMemoryPublicRealizerOutput["sequence"][number],
      { segmentType: "public_atom" }
    > => segment.segmentType === "public_atom",
  );
  const expectedMoveIds = request.semanticMoves.map((move) => move.moveId);
  const realizedMoveIds = semanticSegments.map((segment) => segment.moveId);
  const expectedPublicAtoms = request.publicAtoms.map((atom) => atom.atomAlias);
  const realizedPublicAtoms = publicAtomSegments.map(
    (segment) => segment.atomAlias,
  );
  const expectedConstraints = request.constraintAtoms.map(
    (atom) => atom.atomAlias,
  );
  const rolesValid = semanticSegments.every((segment) => {
    const move = movesById.get(segment.moveId);
    return (
      move !== undefined && allowedDeliveryRole(move.kind, segment.deliveryRole)
    );
  });
  const disclosureDetected = semanticSegments.some((segment) =>
    internalDisclosurePattern.test(segment.text),
  );
  const questionCount = semanticSegments.filter(
    (segment) => segment.deliveryRole === "question",
  ).length;
  const acknowledgementRequired =
    request.roomPolicy.acknowledgementOrder === "impact_before_explanation" &&
    request.semanticMoves.some(
      (move) => !questionMove(move.kind) && move.kind !== "wording_suggestion",
    );
  const firstSemanticSegment = semanticSegments[0];
  const acknowledgementOrderValid =
    !acknowledgementRequired ||
    firstSemanticSegment?.deliveryRole === "acknowledgement";
  const composedCharacterCount = realized.sequence.reduce((total, segment) => {
    if (segment.segmentType === "semantic_move")
      return total + segment.text.length;
    return (
      total +
      (request.publicAtoms.find((atom) => atom.atomAlias === segment.atomAlias)
        ?.text.length ?? livingMemoryPublicRealizerLimits.finalCharacters + 1)
    );
  }, 0);

  if (!sameMembers(realizedMoveIds, expectedMoveIds)) {
    return invalid("move_set_mismatch");
  }
  if (
    !sameMembers(realizedPublicAtoms, expectedPublicAtoms) ||
    realizedPublicAtoms.some(
      (alias, index) => alias !== expectedPublicAtoms[index],
    )
  ) {
    return invalid("public_atom_set_or_order_mismatch");
  }
  if (
    !sameMembers(realized.appliedConstraintAtomAliases, expectedConstraints)
  ) {
    return invalid("constraint_set_mismatch");
  }
  if (!rolesValid) return invalid("delivery_role_mismatch");
  if (questionCount > livingMemoryPublicRealizerLimits.questions) {
    return invalid("question_limit_mismatch");
  }
  if (!acknowledgementOrderValid) {
    return invalid("acknowledgement_order_mismatch");
  }
  if (
    composedCharacterCount > livingMemoryPublicRealizerLimits.finalCharacters
  ) {
    return invalid("final_character_limit_mismatch");
  }
  if (disclosureDetected) return invalid("disclosure_marker");
  return deepFreeze({ kind: "valid" as const, output: realized });
}
