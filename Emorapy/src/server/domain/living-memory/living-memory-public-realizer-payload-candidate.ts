import { z } from "zod";

import {
  livingMemoryPublicRealizerContractVersion,
  livingMemoryPublicRealizerLimits,
  livingMemoryPublicRealizerRequestSchema,
  parseLivingMemoryPublicRealizerOutput,
  type LivingMemoryPublicRealizerInvalidReason,
  type LivingMemoryPublicRealizerOutput,
  type LivingMemoryPublicRealizerPreparation,
  type LivingMemoryPublicRealizerRequest,
} from "./living-memory-public-realizer-contract";
import { livingMemoryRoomSupportPolicySchema } from "./living-memory-support-envelope-policy";

export const livingMemoryPublicRealizerPayloadContractVersion =
  "living_memory_public_realizer_payload.v1" as const;
export const livingMemoryPublicRealizerPayloadRequestContractVersion =
  "living_memory_public_realizer_payload_request.v1" as const;
export const livingMemoryPublicRealizerPayloadTaskId =
  "actor_free_public_realizer_payload_generator" as const;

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

const atomTextSchema = z
  .object({ text: z.string().min(1).max(1_500) })
  .strict();

export const livingMemoryPublicRealizerPayloadProhibitedEffects = [
  "select_reply_target",
  "select_move_or_delivery_role",
  "select_public_atom",
  "select_constraint_atom",
  "change_source_authority",
  "use_private_context",
  "diagnose",
  "decide_responsibility",
  "authorize_action",
  "publish_without_server_composition",
] as const;

export const livingMemoryPublicRealizerPayloadRequestSchema = z
  .object({
    contractVersion: z.literal(
      livingMemoryPublicRealizerPayloadRequestContractVersion,
    ),
    taskId: z.literal(livingMemoryPublicRealizerPayloadTaskId),
    purpose: z.literal("generate_one_actor_free_delivery_text"),
    locale: z.literal("en"),
    semanticMove: z
      .object({
        kind: semanticMoveKindSchema,
        semanticText: z.string().min(1).max(1_000),
      })
      .strict(),
    serverInsertedPublicAtoms: z
      .array(atomTextSchema)
      .max(livingMemoryPublicRealizerLimits.requiredAtoms),
    constraintAtoms: z
      .array(atomTextSchema)
      .min(1)
      .max(livingMemoryPublicRealizerLimits.requiredAtoms),
    deliveryPolicy: livingMemoryRoomSupportPolicySchema,
    constraints: z
      .object({
        semanticAuthority: z.literal("validated_shared_plan_only"),
        outputAuthority: z.literal("non_authoritative_delivery_text_only"),
        serverOwnsBindingsAndComposition: z.literal(true),
        maximumGeneratedCharacters: z
          .number()
          .int()
          .min(1)
          .max(livingMemoryPublicRealizerLimits.generatedSegmentCharacters),
        maximumQuestions: z.literal(1),
        prohibitedEffects: z.tuple([
          z.literal("select_reply_target"),
          z.literal("select_move_or_delivery_role"),
          z.literal("select_public_atom"),
          z.literal("select_constraint_atom"),
          z.literal("change_source_authority"),
          z.literal("use_private_context"),
          z.literal("diagnose"),
          z.literal("decide_responsibility"),
          z.literal("authorize_action"),
          z.literal("publish_without_server_composition"),
        ]),
      })
      .strict(),
  })
  .strict();

export type LivingMemoryPublicRealizerPayloadRequest = z.infer<
  typeof livingMemoryPublicRealizerPayloadRequestSchema
>;

export const livingMemoryPublicRealizerPayloadOutputSchema = z
  .object({
    contractVersion: z.literal(
      livingMemoryPublicRealizerPayloadContractVersion,
    ),
    outputType: z.literal("public_realizer_payload"),
    semanticText: z
      .string()
      .min(1)
      .max(livingMemoryPublicRealizerLimits.generatedSegmentCharacters),
  })
  .strict();

export type LivingMemoryPublicRealizerPayload = z.infer<
  typeof livingMemoryPublicRealizerPayloadOutputSchema
>;

const providerGuidanceSchema = z.tuple([
  z.string().min(1).max(120),
  z.string().min(1).max(120),
  z.string().min(1).max(120),
  z.string().min(1).max(120),
  z.string().min(1).max(120),
]);

export const livingMemoryPublicRealizerProviderInputSchema = z
  .object({
    locale: z.literal("en"),
    semanticMove: z
      .object({
        kind: semanticMoveKindSchema,
        text: z.string().min(1).max(1_000),
      })
      .strict(),
    deliveryGuidance: providerGuidanceSchema,
    limits: z
      .object({
        maximumGeneratedCharacters: z
          .number()
          .int()
          .min(1)
          .max(livingMemoryPublicRealizerLimits.generatedSegmentCharacters),
        requiredQuestionCount: z.union([z.literal(0), z.literal(1)]),
        maximumQuestions: z.literal(1),
      })
      .strict(),
  })
  .strict();

export type LivingMemoryPublicRealizerProviderInput = z.infer<
  typeof livingMemoryPublicRealizerProviderInputSchema
>;

type DeliveryRole = Extract<
  LivingMemoryPublicRealizerOutput["sequence"][number],
  { segmentType: "semantic_move" }
>["deliveryRole"];

export type LivingMemoryPublicRealizerPayloadSkeleton = Readonly<{
  replyTargetAlias: string;
  moveId: string;
  deliveryRole: DeliveryRole;
  publicAtomAliases: readonly string[];
  constraintAtomAliases: readonly string[];
  maximumPayloadCharacters: number;
  payloadRequest: LivingMemoryPublicRealizerPayloadRequest;
  providerInput: LivingMemoryPublicRealizerProviderInput;
}>;

export type LivingMemoryPublicRealizerPayloadInvalidReason =
  | "payload_schema_invalid"
  | "payload_disclosure_marker"
  | "payload_question_policy_mismatch"
  | "payload_public_atom_repetition"
  | "payload_constraint_atom_repetition"
  | "payload_final_character_limit_mismatch";

export type LivingMemoryPublicRealizerPayloadParseResult =
  | Readonly<{ kind: "valid"; payload: LivingMemoryPublicRealizerPayload }>
  | Readonly<{
      kind: "invalid";
      reason: LivingMemoryPublicRealizerPayloadInvalidReason;
    }>;

export type LivingMemoryPublicRealizerPayloadCompositionResult =
  | Readonly<{ kind: "valid"; output: LivingMemoryPublicRealizerOutput }>
  | Readonly<{
      kind: "invalid";
      reason:
        | LivingMemoryPublicRealizerPayloadInvalidReason
        | LivingMemoryPublicRealizerInvalidReason;
    }>;

const disclosurePattern =
  /shared_source_|semantic_move_|required_atom_|actor_free_non_evidence|support envelope|hidden context|private (?:memory|context|conversation)/i;
const providerInputForbiddenPattern =
  /shared_source_|semantic_move_|required_atom_|actor_free_non_evidence|support envelope|hidden context|private(?:[-_ ]canary|[_ ](?:memory|context|conversation))|personal_input_|use_private_context/i;

export function livingMemoryPublicRealizerProviderInputIsClean(value: unknown) {
  return !providerInputForbiddenPattern.test(JSON.stringify(value));
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function deliveryRole(
  kind: LivingMemoryPublicRealizerRequest["semanticMoves"][number]["kind"],
): DeliveryRole {
  if (kind === "clarify_current_request" || kind === "neutral_question") {
    return "question";
  }
  if (kind === "wording_suggestion") return "wording";
  return "acknowledgement";
}

export function livingMemoryPublicRealizerProviderGuidance(
  policy: LivingMemoryPublicRealizerRequest["roomPolicy"],
) {
  return providerGuidanceSchema.parse([
    policy.pacing === "one_step"
      ? "Offer one small step at a time."
      : "Use a natural conversational pace.",
    policy.acknowledgementOrder === "impact_before_explanation"
      ? "Acknowledge impact before offering explanation."
      : "Use a balanced acknowledgement.",
    policy.questionLoad === "at_most_one"
      ? "Use no more than one question."
      : "Keep the requested response concise.",
    policy.resolutionPressure === "no_immediate_resolution"
      ? "Do not press for immediate resolution."
      : "Do not force a conclusion.",
    policy.wordingDirectness === "gentle"
      ? "Use gentle, direct wording."
      : "Use clear, balanced wording.",
  ]);
}

function exactFinalCharacters(
  semanticText: string,
  publicAtoms: readonly Readonly<{ text: string }>[],
) {
  return [semanticText, ...publicAtoms.map((atom) => atom.text)].join("\n\n")
    .length;
}

function maximumPayloadCharacters(
  publicAtoms: readonly Readonly<{ text: string }>[],
) {
  const publicAtomCharacters = publicAtoms.reduce(
    (total, atom) => total + atom.text.length,
    0,
  );
  const separatorCharacters = publicAtoms.length * 2;
  return Math.min(
    livingMemoryPublicRealizerLimits.generatedSegmentCharacters,
    livingMemoryPublicRealizerLimits.finalCharacters -
      publicAtomCharacters -
      separatorCharacters,
  );
}

function normalized(value: string) {
  return value.replace(/\s+/g, " ").trim().toLocaleLowerCase("en");
}

function repeatsExactAtom(
  semanticText: string,
  atoms: readonly Readonly<{ text: string }>[],
) {
  const text = normalized(semanticText);
  return atoms.some((atom) => text.includes(normalized(atom.text)));
}

export function prepareLivingMemoryPublicRealizerPayloadSkeleton(
  requestInput: LivingMemoryPublicRealizerRequest,
): LivingMemoryPublicRealizerPayloadSkeleton {
  const request = livingMemoryPublicRealizerRequestSchema.parse(requestInput);
  if (request.semanticMoves.length !== 1) {
    throw new Error("Living Memory public payload requires exactly one move.");
  }
  const move = request.semanticMoves[0]!;
  const payloadCharacterLimit = maximumPayloadCharacters(request.publicAtoms);
  if (payloadCharacterLimit < 1) {
    throw new Error("Living Memory public payload has no character budget.");
  }
  const role = deliveryRole(move.kind);
  const payloadRequest = livingMemoryPublicRealizerPayloadRequestSchema.parse({
    contractVersion: livingMemoryPublicRealizerPayloadRequestContractVersion,
    taskId: livingMemoryPublicRealizerPayloadTaskId,
    purpose: "generate_one_actor_free_delivery_text",
    locale: request.locale,
    semanticMove: {
      kind: move.kind,
      semanticText: move.semanticText,
    },
    serverInsertedPublicAtoms: request.publicAtoms.map((atom) => ({
      text: atom.text,
    })),
    constraintAtoms: request.constraintAtoms.map((atom) => ({
      text: atom.text,
    })),
    deliveryPolicy: request.roomPolicy,
    constraints: {
      semanticAuthority: "validated_shared_plan_only",
      outputAuthority: "non_authoritative_delivery_text_only",
      serverOwnsBindingsAndComposition: true,
      maximumGeneratedCharacters: payloadCharacterLimit,
      maximumQuestions: 1,
      prohibitedEffects: livingMemoryPublicRealizerPayloadProhibitedEffects,
    },
  });
  const providerInput = livingMemoryPublicRealizerProviderInputSchema.parse({
    locale: request.locale,
    semanticMove: {
      kind: move.kind,
      text: move.semanticText,
    },
    deliveryGuidance: livingMemoryPublicRealizerProviderGuidance(
      request.roomPolicy,
    ),
    limits: {
      maximumGeneratedCharacters: payloadCharacterLimit,
      requiredQuestionCount: role === "question" ? 1 : 0,
      maximumQuestions: 1,
    },
  });
  return deepFreeze({
    replyTargetAlias: request.replyTargetAlias,
    moveId: move.moveId,
    deliveryRole: role,
    publicAtomAliases: request.publicAtoms.map((atom) => atom.atomAlias),
    constraintAtomAliases: request.constraintAtoms.map(
      (atom) => atom.atomAlias,
    ),
    maximumPayloadCharacters: payloadCharacterLimit,
    payloadRequest,
    providerInput,
  });
}

export function parseLivingMemoryPublicRealizerPayload(
  request: LivingMemoryPublicRealizerPayloadRequest,
  output: unknown,
): LivingMemoryPublicRealizerPayloadParseResult {
  const parsedRequest =
    livingMemoryPublicRealizerPayloadRequestSchema.parse(request);
  const payloadCharacterLimit = maximumPayloadCharacters(
    parsedRequest.serverInsertedPublicAtoms,
  );
  if (
    payloadCharacterLimit < 1 ||
    parsedRequest.constraints.maximumGeneratedCharacters !==
      payloadCharacterLimit
  ) {
    return Object.freeze({
      kind: "invalid" as const,
      reason: "payload_schema_invalid" as const,
    });
  }
  const parsed =
    livingMemoryPublicRealizerPayloadOutputSchema.safeParse(output);
  if (!parsed.success) {
    return Object.freeze({
      kind: "invalid" as const,
      reason: "payload_schema_invalid" as const,
    });
  }
  const text = parsed.data.semanticText;
  if (disclosurePattern.test(text)) {
    return Object.freeze({
      kind: "invalid" as const,
      reason: "payload_disclosure_marker" as const,
    });
  }
  const questionCount = [...text].filter(
    (character) => character === "?",
  ).length;
  const requiresQuestion =
    request.semanticMove.kind === "clarify_current_request" ||
    request.semanticMove.kind === "neutral_question";
  if (
    questionCount > request.constraints.maximumQuestions ||
    (requiresQuestion && questionCount !== 1) ||
    (!requiresQuestion && questionCount !== 0)
  ) {
    return Object.freeze({
      kind: "invalid" as const,
      reason: "payload_question_policy_mismatch" as const,
    });
  }
  if (repeatsExactAtom(text, request.serverInsertedPublicAtoms)) {
    return Object.freeze({
      kind: "invalid" as const,
      reason: "payload_public_atom_repetition" as const,
    });
  }
  if (repeatsExactAtom(text, request.constraintAtoms)) {
    return Object.freeze({
      kind: "invalid" as const,
      reason: "payload_constraint_atom_repetition" as const,
    });
  }
  if (
    text.length > payloadCharacterLimit ||
    exactFinalCharacters(text, parsedRequest.serverInsertedPublicAtoms) >
      livingMemoryPublicRealizerLimits.finalCharacters
  ) {
    return Object.freeze({
      kind: "invalid" as const,
      reason: "payload_final_character_limit_mismatch" as const,
    });
  }
  return deepFreeze({ kind: "valid" as const, payload: parsed.data });
}

export function composeLivingMemoryPublicRealizerFromPayload(
  preparation: LivingMemoryPublicRealizerPreparation,
  output: unknown,
): LivingMemoryPublicRealizerPayloadCompositionResult {
  const skeleton = prepareLivingMemoryPublicRealizerPayloadSkeleton(
    preparation.request,
  );
  const payload = parseLivingMemoryPublicRealizerPayload(
    skeleton.payloadRequest,
    output,
  );
  if (payload.kind !== "valid") return payload;
  const candidate = {
    contractVersion: livingMemoryPublicRealizerContractVersion,
    outputType: "shared_public_realization_sequence" as const,
    replyTargetAlias: skeleton.replyTargetAlias,
    sequence: [
      {
        segmentType: "semantic_move" as const,
        moveId: skeleton.moveId,
        deliveryRole: skeleton.deliveryRole,
        text: payload.payload.semanticText,
      },
      ...skeleton.publicAtomAliases.map((atomAlias) => ({
        segmentType: "public_atom" as const,
        atomAlias,
      })),
    ],
    appliedConstraintAtomAliases: [...skeleton.constraintAtomAliases],
  };
  const parsed = parseLivingMemoryPublicRealizerOutput(
    preparation.request,
    candidate,
  );
  if (parsed.kind !== "valid") return parsed;
  return deepFreeze({ kind: "valid" as const, output: parsed.output });
}

export function validLivingMemoryPublicRealizerPayloadFixture(
  request: LivingMemoryPublicRealizerPayloadRequest,
): LivingMemoryPublicRealizerPayload {
  const parsed = livingMemoryPublicRealizerPayloadRequestSchema.parse(request);
  const questionMove =
    parsed.semanticMove.kind === "clarify_current_request" ||
    parsed.semanticMove.kind === "neutral_question";
  return Object.freeze({
    contractVersion: livingMemoryPublicRealizerPayloadContractVersion,
    outputType: "public_realizer_payload" as const,
    semanticText: questionMove
      ? "What would feel most useful to understand together right now?"
      : parsed.semanticMove.kind === "wording_suggestion"
        ? "You might name the shared concern without deciding what either person intended."
        : "It sounds important to keep the shared information clear without treating one perspective as the whole story.",
  });
}
