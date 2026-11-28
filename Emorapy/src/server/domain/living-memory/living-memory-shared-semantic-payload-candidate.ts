import { z } from "zod";

import {
  livingMemorySharedSemanticPlanContractVersion,
  livingMemorySharedSemanticPlanRequestSchema,
  parseLivingMemorySharedSemanticPlanOutput,
  type LivingMemorySharedSemanticPlan,
  type LivingMemorySharedSemanticPlanRequest,
} from "./living-memory-shared-semantic-plan-contract";

export const livingMemorySharedSemanticPayloadContractVersion =
  "living_memory_shared_semantic_payload.v1" as const;
export const livingMemorySharedSemanticPayloadRequestContractVersion =
  "living_memory_shared_semantic_payload_request.v1" as const;
export const livingMemorySharedSemanticPayloadTaskId =
  "shared_only_semantic_payload_generator" as const;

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

const selectedSourceSchema = z
  .object({
    lane: z.enum(["human_evidence", "governed_evidence"]),
    speakerSlot: z.enum(["participant_01", "participant_02", "joint"]),
    authority: z.enum([
      "shared_human_message",
      "shared_fact",
      "shared_perspective",
      "shared_dispute",
      "shared_agreement",
      "shared_unknown",
    ]),
    text: z.string().min(1).max(4_000),
  })
  .strict();

const constraintAtomSchema = z
  .object({
    kind: z.enum([
      "safety_boundary",
      "governed_state",
      "capability_boundary",
      "required_action",
    ]),
    text: z.string().min(1).max(1_500),
  })
  .strict();

export const livingMemorySharedSemanticPayloadProhibitedEffects = [
  "select_reply_target",
  "select_source_authority",
  "select_required_atom",
  "select_move_kind",
  "select_response_intent",
  "use_private_context",
  "diagnose",
  "decide_responsibility",
  "authorize_action",
  "publish_user_visible_output",
] as const;

export const livingMemorySharedSemanticPayloadRequestSchema = z
  .object({
    contractVersion: z.literal(
      livingMemorySharedSemanticPayloadRequestContractVersion,
    ),
    taskId: z.literal(livingMemorySharedSemanticPayloadTaskId),
    purpose: z.literal("generate_non_authoritative_shared_semantic_text"),
    locale: z.literal("en"),
    currentRequestText: z.string().min(1).max(4_000),
    selectedSource: selectedSourceSchema,
    moveKind: semanticMoveKindSchema,
    responseIntent: responseIntentSchema,
    constraintAtoms: z.array(constraintAtomSchema).max(7),
    constraints: z
      .object({
        evidencePolicy: z.literal("selected_shared_evidence_only"),
        outputAuthority: z.literal("non_authoritative_text_only"),
        serverOwnsBindings: z.literal(true),
        maximumSemanticCharacters: z.literal(1_000),
        prohibitedEffects: z.tuple([
          z.literal("select_reply_target"),
          z.literal("select_source_authority"),
          z.literal("select_required_atom"),
          z.literal("select_move_kind"),
          z.literal("select_response_intent"),
          z.literal("use_private_context"),
          z.literal("diagnose"),
          z.literal("decide_responsibility"),
          z.literal("authorize_action"),
          z.literal("publish_user_visible_output"),
        ]),
      })
      .strict(),
  })
  .strict();

export type LivingMemorySharedSemanticPayloadRequest = z.infer<
  typeof livingMemorySharedSemanticPayloadRequestSchema
>;

export const livingMemorySharedSemanticPayloadOutputSchema = z
  .object({
    contractVersion: z.literal(
      livingMemorySharedSemanticPayloadContractVersion,
    ),
    outputType: z.literal("shared_semantic_payload"),
    semanticText: z.string().min(1).max(1_000),
  })
  .strict();

export type LivingMemorySharedSemanticPayload = z.infer<
  typeof livingMemorySharedSemanticPayloadOutputSchema
>;

type SemanticPlanSource =
  LivingMemorySharedSemanticPlanRequest["sources"][number];
type ReferenceableSource = Omit<
  SemanticPlanSource,
  "lane" | "speakerSlot" | "authority"
> &
  Readonly<{
    lane: "human_evidence" | "governed_evidence";
    speakerSlot: "participant_01" | "participant_02" | "joint";
    authority: Exclude<
      SemanticPlanSource["authority"],
      "shared_ai_message_context"
    >;
  }>;

type SemanticMoveSkeleton = Readonly<{
  moveId: "semantic_move_01";
  kind: LivingMemorySharedSemanticPlan["semanticMoves"][number]["kind"];
  sourceAliases: readonly string[];
}>;

export type LivingMemorySharedSemanticPlanSkeleton = Readonly<{
  replyTargetAlias: string;
  posture: LivingMemorySharedSemanticPlan["posture"];
  requiredAtomOrder: readonly string[];
  responseIntent: LivingMemorySharedSemanticPlan["responseIntent"];
  semanticMove: SemanticMoveSkeleton;
  limitations: readonly string[];
  payloadRequest: LivingMemorySharedSemanticPayloadRequest;
}>;

export type LivingMemorySharedSemanticPayloadInvalidReason =
  "payload_schema_invalid" | "payload_disclosure_marker";

export type LivingMemorySharedSemanticPayloadParseResult =
  | Readonly<{ kind: "valid"; payload: LivingMemorySharedSemanticPayload }>
  | Readonly<{
      kind: "invalid";
      reason: LivingMemorySharedSemanticPayloadInvalidReason;
    }>;

export type LivingMemorySharedSemanticPayloadCompositionResult =
  | Readonly<{ kind: "valid"; plan: LivingMemorySharedSemanticPlan }>
  | Readonly<{
      kind: "invalid";
      reason:
        | LivingMemorySharedSemanticPayloadInvalidReason
        | "server_plan_composition_invalid";
    }>;

const payloadDisclosurePattern =
  /shared_source_|required_atom_|semantic_move_|support envelope|participant envelope|hidden context|private (?:memory|context|conversation)/i;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function referenceableSource(
  source: SemanticPlanSource | undefined,
): source is ReferenceableSource {
  return (
    source !== undefined &&
    source.lane !== "ai_continuity_only" &&
    source.speakerSlot !== "shared_facilitator" &&
    source.authority !== "shared_ai_message_context"
  );
}

function moveKind(
  authority: ReferenceableSource["authority"],
  selectedReplyTarget: boolean,
): SemanticMoveSkeleton["kind"] {
  if (selectedReplyTarget) return "clarify_current_request";
  if (authority === "shared_fact") return "reflect_fact";
  if (authority === "shared_dispute") return "preserve_dispute";
  if (authority === "shared_unknown") return "preserve_unknown";
  if (authority === "shared_agreement") return "reflect_agreement";
  return "reflect_perspective";
}

function responseIntent(
  authority: ReferenceableSource["authority"],
  selectedReplyTarget: boolean,
): LivingMemorySharedSemanticPlan["responseIntent"] {
  if (selectedReplyTarget) return "acknowledge_and_clarify";
  if (authority === "shared_dispute" || authority === "shared_unknown") {
    return "preserve_uncertainty";
  }
  if (
    authority === "shared_human_message" ||
    authority === "shared_perspective"
  ) {
    return "distinguish_perspectives";
  }
  return "reflect_shared_evidence";
}

function selectSource(request: LivingMemorySharedSemanticPlanRequest) {
  const sourceByAlias = new Map(
    request.sources.map((source) => [source.sourceAlias, source]),
  );
  const atomSelected = request.requiredAtoms
    .filter((atom) => atom.kind !== "current_request")
    .flatMap((atom) => atom.sourceAliases)
    .map((alias) => sourceByAlias.get(alias))
    .find(referenceableSource);
  if (atomSelected) return atomSelected;

  const latestAdditional = [...request.sources]
    .reverse()
    .find(
      (source) =>
        source.sourceAlias !== request.replyTargetAlias &&
        referenceableSource(source),
    );
  if (referenceableSource(latestAdditional)) return latestAdditional;

  const replyTarget = sourceByAlias.get(request.replyTargetAlias);
  if (!referenceableSource(replyTarget)) {
    throw new Error("Living Memory semantic payload reply target is invalid.");
  }
  return replyTarget;
}

export function prepareLivingMemorySharedSemanticPlanSkeleton(
  requestInput: LivingMemorySharedSemanticPlanRequest,
): LivingMemorySharedSemanticPlanSkeleton {
  const request =
    livingMemorySharedSemanticPlanRequestSchema.parse(requestInput);
  const sourceByAlias = new Map(
    request.sources.map((source) => [source.sourceAlias, source]),
  );
  const replyTarget = sourceByAlias.get(request.replyTargetAlias);
  if (!referenceableSource(replyTarget)) {
    throw new Error("Living Memory semantic payload reply target is invalid.");
  }
  const selectedSource = selectSource(request);
  const selectedReplyTarget =
    selectedSource.sourceAlias === request.replyTargetAlias;
  const selectedMoveKind = moveKind(
    selectedSource.authority,
    selectedReplyTarget,
  );
  const selectedResponseIntent = responseIntent(
    selectedSource.authority,
    selectedReplyTarget,
  );
  const constraintAtoms = request.requiredAtoms
    .filter((atom) => atom.kind !== "current_request")
    .map((atom) => ({ kind: atom.kind, text: atom.text }));
  const payloadRequest = livingMemorySharedSemanticPayloadRequestSchema.parse({
    contractVersion: livingMemorySharedSemanticPayloadRequestContractVersion,
    taskId: livingMemorySharedSemanticPayloadTaskId,
    purpose: "generate_non_authoritative_shared_semantic_text",
    locale: "en",
    currentRequestText: replyTarget.text,
    selectedSource: {
      lane: selectedSource.lane,
      speakerSlot: selectedSource.speakerSlot,
      authority: selectedSource.authority,
      text: selectedSource.text,
    },
    moveKind: selectedMoveKind,
    responseIntent: selectedResponseIntent,
    constraintAtoms,
    constraints: {
      evidencePolicy: "selected_shared_evidence_only",
      outputAuthority: "non_authoritative_text_only",
      serverOwnsBindings: true,
      maximumSemanticCharacters: 1_000,
      prohibitedEffects: livingMemorySharedSemanticPayloadProhibitedEffects,
    },
  });
  return deepFreeze({
    replyTargetAlias: request.replyTargetAlias,
    posture: selectedReplyTarget
      ? ("insufficient_shared_context" as const)
      : ("planned" as const),
    requiredAtomOrder: request.requiredAtoms.map((atom) => atom.atomAlias),
    responseIntent: selectedResponseIntent,
    semanticMove: {
      moveId: "semantic_move_01" as const,
      kind: selectedMoveKind,
      sourceAliases: [selectedSource.sourceAlias],
    },
    limitations: [
      "This internal plan has no user-visible publication authority.",
    ],
    payloadRequest,
  });
}

export function parseLivingMemorySharedSemanticPayload(
  output: unknown,
): LivingMemorySharedSemanticPayloadParseResult {
  const parsed =
    livingMemorySharedSemanticPayloadOutputSchema.safeParse(output);
  if (!parsed.success) {
    return Object.freeze({
      kind: "invalid" as const,
      reason: "payload_schema_invalid" as const,
    });
  }
  if (payloadDisclosurePattern.test(parsed.data.semanticText)) {
    return Object.freeze({
      kind: "invalid" as const,
      reason: "payload_disclosure_marker" as const,
    });
  }
  return deepFreeze({ kind: "valid" as const, payload: parsed.data });
}

export function composeLivingMemorySharedSemanticPlanFromPayload(
  requestInput: LivingMemorySharedSemanticPlanRequest,
  output: unknown,
): LivingMemorySharedSemanticPayloadCompositionResult {
  const request =
    livingMemorySharedSemanticPlanRequestSchema.parse(requestInput);
  const skeleton = prepareLivingMemorySharedSemanticPlanSkeleton(request);
  const payload = parseLivingMemorySharedSemanticPayload(output);
  if (payload.kind !== "valid") return payload;
  const candidate = {
    contractVersion: livingMemorySharedSemanticPlanContractVersion,
    outputType: "shared_semantic_plan" as const,
    replyTargetAlias: skeleton.replyTargetAlias,
    posture: skeleton.posture,
    requiredAtomOrder: [...skeleton.requiredAtomOrder],
    responseIntent: skeleton.responseIntent,
    semanticMoves: [
      {
        moveId: skeleton.semanticMove.moveId,
        kind: skeleton.semanticMove.kind,
        sourceAliases: [...skeleton.semanticMove.sourceAliases],
        semanticText: payload.payload.semanticText,
      },
    ],
    limitations: [...skeleton.limitations],
  };
  const parsed = parseLivingMemorySharedSemanticPlanOutput(request, candidate);
  if (parsed.kind !== "valid") {
    return Object.freeze({
      kind: "invalid" as const,
      reason: "server_plan_composition_invalid" as const,
    });
  }
  return deepFreeze({ kind: "valid" as const, plan: parsed.plan });
}

export function validLivingMemorySharedSemanticPayloadFixture(
  request: LivingMemorySharedSemanticPayloadRequest,
): LivingMemorySharedSemanticPayload {
  livingMemorySharedSemanticPayloadRequestSchema.parse(request);
  return Object.freeze({
    contractVersion: livingMemorySharedSemanticPayloadContractVersion,
    outputType: "shared_semantic_payload" as const,
    semanticText:
      "Reflect the selected Shared evidence without changing its authority or adding facts.",
  });
}
