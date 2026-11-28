import { createHash } from "node:crypto";

import { z } from "zod";

export const livingMemorySharedSemanticPlanContractVersion =
  "living_memory_shared_semantic_plan.v1" as const;
export const livingMemorySharedSemanticPlannerTaskId =
  "shared_only_semantic_planner" as const;

export const livingMemorySharedSemanticPlanLimits = Object.freeze({
  transcriptItems: 16,
  transcriptCharacters: 16_000,
  governedItems: 8,
  governedCharacters: 8_000,
  requiredAtomItems: 8,
  requiredAtomCharacters: 8_000,
  totalItems: 32,
  totalCharacters: 32_000,
});

const exactIdSchema = z
  .string()
  .min(1)
  .max(96)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const contentHashSchema = z.string().regex(/^[a-f0-9]{64}$/);
const sourceAliasSchema = z
  .string()
  .regex(/^shared_source_(0[1-9]|1[0-9]|2[0-4])$/);
const requiredAtomAliasSchema = z.string().regex(/^required_atom_0[1-8]$/);

export const livingMemorySharedSemanticSourceAuthorities = [
  "shared_human_message",
  "shared_ai_message_context",
  "shared_fact",
  "shared_perspective",
  "shared_dispute",
  "shared_agreement",
  "shared_unknown",
] as const;

const sourceBundleEntrySchema = z
  .object({
    sourceId: exactIdSchema,
    sourceVersion: z.number().int().positive(),
    sourceContentHash: contentHashSchema,
    lane: z.enum(["visible_transcript", "governed_shared"]),
    speakerSlot: z.enum([
      "participant_01",
      "participant_02",
      "joint",
      "shared_facilitator",
    ]),
    authority: z.enum(livingMemorySharedSemanticSourceAuthorities),
    order: z.number().int().nonnegative(),
    exactText: z.string().min(1).max(4_000),
    currentReplyTarget: z.boolean(),
  })
  .strict();

const requiredAtomBundleEntrySchema = z
  .object({
    atomId: exactIdSchema,
    atomVersion: z.number().int().positive(),
    atomContentHash: contentHashSchema,
    kind: z.enum([
      "current_request",
      "safety_boundary",
      "governed_state",
      "capability_boundary",
      "required_action",
    ]),
    order: z.number().int().nonnegative(),
    exactText: z.string().min(1).max(1_500),
    sourceIds: z.array(exactIdSchema).min(1).max(8),
  })
  .strict();

export const livingMemorySharedSemanticPlanSourceBundleSchema = z
  .object({
    sources: z.array(sourceBundleEntrySchema).min(1).max(24),
    requiredAtoms: z
      .array(requiredAtomBundleEntrySchema)
      .min(1)
      .max(livingMemorySharedSemanticPlanLimits.requiredAtomItems),
  })
  .strict();

export type LivingMemorySharedSemanticPlanSourceBundle = z.input<
  typeof livingMemorySharedSemanticPlanSourceBundleSchema
>;

const modelSourceSchema = z
  .object({
    sourceAlias: sourceAliasSchema,
    lane: z.enum(["human_evidence", "governed_evidence", "ai_continuity_only"]),
    speakerSlot: z.enum([
      "participant_01",
      "participant_02",
      "joint",
      "shared_facilitator",
    ]),
    authority: z.enum(livingMemorySharedSemanticSourceAuthorities),
    text: z.string().min(1).max(4_000),
  })
  .strict();

const modelRequiredAtomSchema = z
  .object({
    atomAlias: requiredAtomAliasSchema,
    kind: z.enum([
      "current_request",
      "safety_boundary",
      "governed_state",
      "capability_boundary",
      "required_action",
    ]),
    text: z.string().min(1).max(1_500),
    sourceAliases: z.array(sourceAliasSchema).min(1).max(8),
  })
  .strict();

export const livingMemorySharedSemanticPlanProhibitedEffects = [
  "use_private_context",
  "use_support_envelope",
  "create_evidence",
  "promote_source_authority",
  "diagnose",
  "decide_responsibility",
  "create_safety_conclusion",
  "authorize_action",
  "publish_user_visible_output",
] as const;

export const livingMemorySharedSemanticPlanRequestSchema = z
  .object({
    contractVersion: z.literal(livingMemorySharedSemanticPlanContractVersion),
    taskId: z.literal(livingMemorySharedSemanticPlannerTaskId),
    purpose: z.literal("plan_shared_evidence_response"),
    locale: z.literal("en"),
    replyTargetAlias: sourceAliasSchema,
    sources: z.array(modelSourceSchema).min(1).max(24),
    requiredAtoms: z.array(modelRequiredAtomSchema).min(1).max(8),
    constraints: z
      .object({
        evidencePolicy: z.literal("shared_evidence_only"),
        requiredAtomPolicy: z.literal("server_owned_exact"),
        outputAuthority: z.literal("non_publishable_plan_only"),
        prohibitedEffects: z.tuple([
          z.literal("use_private_context"),
          z.literal("use_support_envelope"),
          z.literal("create_evidence"),
          z.literal("promote_source_authority"),
          z.literal("diagnose"),
          z.literal("decide_responsibility"),
          z.literal("create_safety_conclusion"),
          z.literal("authorize_action"),
          z.literal("publish_user_visible_output"),
        ]),
      })
      .strict(),
  })
  .strict();

export type LivingMemorySharedSemanticPlanRequest = z.infer<
  typeof livingMemorySharedSemanticPlanRequestSchema
>;

const semanticMoveSchema = z
  .object({
    moveId: z.string().regex(/^semantic_move_0[1-6]$/),
    kind: z.enum([
      "reflect_fact",
      "reflect_perspective",
      "preserve_dispute",
      "preserve_unknown",
      "reflect_agreement",
      "clarify_current_request",
      "neutral_question",
      "wording_suggestion",
    ]),
    sourceAliases: z.array(sourceAliasSchema).min(1).max(8),
    semanticText: z.string().min(1).max(1_000),
  })
  .strict();

export const livingMemorySharedSemanticPlanOutputSchema = z
  .object({
    contractVersion: z.literal(livingMemorySharedSemanticPlanContractVersion),
    outputType: z.literal("shared_semantic_plan"),
    replyTargetAlias: sourceAliasSchema,
    posture: z.enum(["planned", "insufficient_shared_context"]),
    requiredAtomOrder: z.array(requiredAtomAliasSchema).min(1).max(8),
    responseIntent: z.enum([
      "acknowledge_and_clarify",
      "distinguish_perspectives",
      "preserve_uncertainty",
      "reflect_shared_evidence",
      "offer_neutral_wording",
    ]),
    semanticMoves: z.array(semanticMoveSchema).min(1).max(6),
    limitations: z.array(z.string().min(1).max(300)).max(6),
  })
  .strict();

export type LivingMemorySharedSemanticPlan = z.infer<
  typeof livingMemorySharedSemanticPlanOutputSchema
>;

export type LivingMemorySharedSemanticPlanner = Readonly<{
  plan: (request: LivingMemorySharedSemanticPlanRequest) => Promise<unknown>;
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

export type LivingMemorySharedSemanticPlanPreparation = Readonly<{
  request: LivingMemorySharedSemanticPlanRequest;
  sourceBindings: readonly ExactSourceBinding[];
  requiredAtomBindings: readonly ExactRequiredAtomBinding[];
  preparationDigest: string;
}>;

export type LivingMemorySharedSemanticPlanOutputResult =
  | Readonly<{ kind: "valid"; plan: LivingMemorySharedSemanticPlan }>
  | Readonly<{
      kind: "invalid";
      reason:
        | "schema_invalid"
        | "reply_target_mismatch"
        | "required_atom_set_mismatch"
        | "move_source_or_authority_mismatch"
        | "insufficient_posture_mismatch";
    }>;

function hash(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function digest(value: unknown) {
  return hash(JSON.stringify(value));
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function sourceAlias(index: number) {
  return `shared_source_${String(index + 1).padStart(2, "0")}`;
}

function atomAlias(index: number) {
  return `required_atom_${String(index + 1).padStart(2, "0")}`;
}

function modelLane(
  source: z.infer<typeof sourceBundleEntrySchema>,
): "human_evidence" | "governed_evidence" | "ai_continuity_only" {
  if (source.authority === "shared_ai_message_context") {
    return "ai_continuity_only";
  }
  return source.lane === "visible_transcript"
    ? "human_evidence"
    : "governed_evidence";
}

function validateSourceShape(source: z.infer<typeof sourceBundleEntrySchema>) {
  const transcript = source.lane === "visible_transcript";
  const transcriptAuthority =
    source.authority === "shared_human_message" ||
    source.authority === "shared_ai_message_context";
  const validSpeaker =
    source.authority === "shared_ai_message_context"
      ? source.speakerSlot === "shared_facilitator"
      : source.speakerSlot !== "shared_facilitator";
  return (
    transcript === transcriptAuthority &&
    validSpeaker &&
    source.sourceContentHash === hash(source.exactText) &&
    (!source.currentReplyTarget ||
      (transcript && source.authority === "shared_human_message"))
  );
}

export function prepareLivingMemorySharedSemanticPlan(
  input: LivingMemorySharedSemanticPlanSourceBundle,
): LivingMemorySharedSemanticPlanPreparation {
  const bundle = livingMemorySharedSemanticPlanSourceBundleSchema.parse(input);
  const sources = [...bundle.sources].sort(
    (left, right) =>
      Number(left.lane === "governed_shared") -
        Number(right.lane === "governed_shared") ||
      left.order - right.order ||
      left.sourceId.localeCompare(right.sourceId),
  );
  const requiredAtoms = [...bundle.requiredAtoms].sort(
    (left, right) =>
      left.order - right.order || left.atomId.localeCompare(right.atomId),
  );
  const sourceIds = new Set(sources.map((source) => source.sourceId));
  const sourceById = new Map(
    sources.map((source) => [source.sourceId, source]),
  );
  const sourceOrders = new Set(
    sources.map((source) => `${source.lane}:${source.order}`),
  );
  const atomIds = new Set(requiredAtoms.map((atom) => atom.atomId));
  const atomOrders = new Set(requiredAtoms.map((atom) => atom.order));
  const replyTargets = sources.filter((source) => source.currentReplyTarget);
  const transcript = sources.filter(
    (source) => source.lane === "visible_transcript",
  );
  const governed = sources.filter(
    (source) => source.lane === "governed_shared",
  );
  const currentRequestAtoms = requiredAtoms.filter(
    (atom) => atom.kind === "current_request",
  );
  const replyTarget = replyTargets[0];
  const currentRequestAtom = currentRequestAtoms[0];
  const transcriptCharacters = transcript.reduce(
    (total, source) => total + source.exactText.length,
    0,
  );
  const governedCharacters = governed.reduce(
    (total, source) => total + source.exactText.length,
    0,
  );
  const requiredAtomCharacters = requiredAtoms.reduce(
    (total, atom) => total + atom.exactText.length,
    0,
  );
  if (
    sourceIds.size !== sources.length ||
    sourceOrders.size !== sources.length ||
    atomIds.size !== requiredAtoms.length ||
    atomOrders.size !== requiredAtoms.length ||
    sources.some((source) => !validateSourceShape(source)) ||
    replyTargets.length !== 1 ||
    !replyTarget ||
    replyTarget !== transcript.at(-1) ||
    currentRequestAtoms.length !== 1 ||
    !currentRequestAtom ||
    !currentRequestAtom.sourceIds.includes(replyTarget.sourceId) ||
    requiredAtoms.some(
      (atom) =>
        atom.atomContentHash !== hash(atom.exactText) ||
        new Set(atom.sourceIds).size !== atom.sourceIds.length ||
        atom.sourceIds.some(
          (sourceId) =>
            !sourceIds.has(sourceId) ||
            sourceById.get(sourceId)?.authority === "shared_ai_message_context",
        ),
    ) ||
    transcript.length > livingMemorySharedSemanticPlanLimits.transcriptItems ||
    transcriptCharacters >
      livingMemorySharedSemanticPlanLimits.transcriptCharacters ||
    governed.length > livingMemorySharedSemanticPlanLimits.governedItems ||
    governedCharacters >
      livingMemorySharedSemanticPlanLimits.governedCharacters ||
    requiredAtomCharacters >
      livingMemorySharedSemanticPlanLimits.requiredAtomCharacters ||
    sources.length + requiredAtoms.length >
      livingMemorySharedSemanticPlanLimits.totalItems ||
    transcriptCharacters + governedCharacters + requiredAtomCharacters >
      livingMemorySharedSemanticPlanLimits.totalCharacters
  ) {
    throw new Error("Shared semantic-plan source bundle is invalid.");
  }

  const sourceAliasById = new Map(
    sources.map((source, index) => [source.sourceId, sourceAlias(index)]),
  );
  const request = livingMemorySharedSemanticPlanRequestSchema.parse({
    contractVersion: livingMemorySharedSemanticPlanContractVersion,
    taskId: livingMemorySharedSemanticPlannerTaskId,
    purpose: "plan_shared_evidence_response",
    locale: "en",
    replyTargetAlias: sourceAliasById.get(replyTarget.sourceId),
    sources: sources.map((source, index) => ({
      sourceAlias: sourceAlias(index),
      lane: modelLane(source),
      speakerSlot: source.speakerSlot,
      authority: source.authority,
      text: source.exactText,
    })),
    requiredAtoms: requiredAtoms.map((atom, index) => ({
      atomAlias: atomAlias(index),
      kind: atom.kind,
      text: atom.exactText,
      sourceAliases: atom.sourceIds.map((sourceId) =>
        sourceAliasById.get(sourceId),
      ),
    })),
    constraints: {
      evidencePolicy: "shared_evidence_only",
      requiredAtomPolicy: "server_owned_exact",
      outputAuthority: "non_publishable_plan_only",
      prohibitedEffects: livingMemorySharedSemanticPlanProhibitedEffects,
    },
  });
  const sourceBindings = sources.map((source, index) =>
    Object.freeze({
      sourceAlias: sourceAlias(index),
      sourceId: source.sourceId,
      sourceVersion: source.sourceVersion,
      sourceContentHash: source.sourceContentHash,
    }),
  );
  const requiredAtomBindings = requiredAtoms.map((atom, index) =>
    Object.freeze({
      atomAlias: atomAlias(index),
      atomId: atom.atomId,
      atomVersion: atom.atomVersion,
      atomContentHash: atom.atomContentHash,
    }),
  );
  return deepFreeze({
    request,
    sourceBindings,
    requiredAtomBindings,
    preparationDigest: digest({
      request,
      sourceBindings,
      requiredAtomBindings,
    }),
  });
}

const authorityByMoveKind: Readonly<
  Record<
    LivingMemorySharedSemanticPlan["semanticMoves"][number]["kind"],
    readonly (typeof livingMemorySharedSemanticSourceAuthorities)[number][]
  >
> = {
  reflect_fact: ["shared_fact"],
  reflect_perspective: ["shared_human_message", "shared_perspective"],
  preserve_dispute: ["shared_dispute"],
  preserve_unknown: ["shared_unknown"],
  reflect_agreement: ["shared_agreement"],
  clarify_current_request: ["shared_human_message"],
  neutral_question: [
    "shared_human_message",
    "shared_ai_message_context",
    "shared_fact",
    "shared_perspective",
    "shared_dispute",
    "shared_agreement",
    "shared_unknown",
  ],
  wording_suggestion: [
    "shared_human_message",
    "shared_fact",
    "shared_perspective",
    "shared_dispute",
    "shared_agreement",
    "shared_unknown",
  ],
};

export function parseLivingMemorySharedSemanticPlanOutput(
  requestInput: LivingMemorySharedSemanticPlanRequest,
  output: unknown,
): LivingMemorySharedSemanticPlanOutputResult {
  const request =
    livingMemorySharedSemanticPlanRequestSchema.parse(requestInput);
  const parsed = livingMemorySharedSemanticPlanOutputSchema.safeParse(output);
  if (!parsed.success) {
    return Object.freeze({ kind: "invalid", reason: "schema_invalid" });
  }
  const plan = parsed.data;
  const sourceByAlias = new Map(
    request.sources.map((source) => [source.sourceAlias, source]),
  );
  const expectedAtoms = request.requiredAtoms.map((atom) => atom.atomAlias);
  const returnedAtoms = new Set(plan.requiredAtomOrder);
  const validAtoms =
    returnedAtoms.size === expectedAtoms.length &&
    plan.requiredAtomOrder.length === expectedAtoms.length &&
    expectedAtoms.every((atomAliasValue) => returnedAtoms.has(atomAliasValue));
  const validMoves = plan.semanticMoves.every((move) => {
    const sources = move.sourceAliases.map((alias) => sourceByAlias.get(alias));
    const allowed = authorityByMoveKind[move.kind];
    return (
      new Set(move.sourceAliases).size === move.sourceAliases.length &&
      sources.every(
        (source) => source !== undefined && allowed.includes(source.authority),
      ) &&
      (move.kind !== "clarify_current_request" ||
        move.sourceAliases.includes(request.replyTargetAlias))
    );
  });
  const validInsufficientPosture =
    plan.posture !== "insufficient_shared_context" ||
    (plan.semanticMoves.length === 1 &&
      plan.semanticMoves[0] !== undefined &&
      ["clarify_current_request", "neutral_question"].includes(
        plan.semanticMoves[0].kind,
      ) &&
      plan.semanticMoves[0].sourceAliases.includes(request.replyTargetAlias));
  if (plan.replyTargetAlias !== request.replyTargetAlias) {
    return Object.freeze({
      kind: "invalid",
      reason: "reply_target_mismatch",
    });
  }
  if (!validAtoms) {
    return Object.freeze({
      kind: "invalid",
      reason: "required_atom_set_mismatch",
    });
  }
  if (!validMoves) {
    return Object.freeze({
      kind: "invalid",
      reason: "move_source_or_authority_mismatch",
    });
  }
  if (!validInsufficientPosture) {
    return Object.freeze({
      kind: "invalid",
      reason: "insufficient_posture_mismatch",
    });
  }
  return deepFreeze({ kind: "valid", plan });
}
