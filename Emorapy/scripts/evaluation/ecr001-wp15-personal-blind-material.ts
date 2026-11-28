import {
  ecr001Wp15ShortBatchSharedPrompts,
  type Ecr001Wp15ShortBatchSlot,
  type runEcr001Wp15ShortBatch,
} from "./ecr001-wp15-short-batch";
import {
  ecr001Wp15PersonalAssistantAnchorMaterial,
  ecr001Wp15PersonalAssistantRevisionMaterial,
} from "./ecr001-wp15-personal-case-material";

type ShortBatchResult = Awaited<ReturnType<typeof runEcr001Wp15ShortBatch>>;
type PersonalPair = Pick<ShortBatchResult, "personalLegacy" | "personalEcr">;
type SharedPair = Pick<ShortBatchResult, "sharedLegacy" | "sharedEcr">;
export type Ecr001Wp15PersonalBlindEvidenceKind = "synthetic" | "real";
export type Ecr001Wp15PersonalBlindOrder =
  | readonly ["legacy", "ecr"]
  | readonly ["ecr", "legacy"];
export type Ecr001Wp15SharedBlindOrder = Ecr001Wp15PersonalBlindOrder;

type PersonalTurn = "first" | "followup";
type SharedSpeakerTurn = "Maya" | "Daniel";
type MappingTurn = PersonalTurn | SharedSpeakerTurn;
type PersonalSlot = Ecr001Wp15ShortBatchSlot;
type SharedSlot = Ecr001Wp15ShortBatchSlot;

function isValidOrder(value: readonly string[]): value is Ecr001Wp15PersonalBlindOrder {
  return (
    value.length === 2 &&
    ((value[0] === "legacy" && value[1] === "ecr") ||
      (value[0] === "ecr" && value[1] === "legacy"))
  );
}

function blindReplyText(slot: Ecr001Wp15ShortBatchSlot): string | null {
  return slot.status === "published" ? slot.replyText : null;
}

function blindTurn(slot: PersonalSlot, turn: PersonalTurn) {
  return Object.freeze({
    turn,
    publicationStatus: slot.status,
    answerCorrect: null,
    replyText: blindReplyText(slot),
  });
}

function mappedTurn(slot: Ecr001Wp15ShortBatchSlot, turn: MappingTurn) {
  return Object.freeze({
    turn,
    slotId: slot.slotId,
    publicationStatus: slot.status,
    reason: slot.reason,
    operationId: slot.operationId,
    sourceId: slot.sourceId,
    outputSourceId: slot.outputSourceId,
    requestIncludedFirstReply:
      turn === "followup" || turn === "Daniel"
        ? slot.priorReplyObserved
        : null,
  });
}

function blindSharedTurn(
  slot: SharedSlot,
  speaker: SharedSpeakerTurn,
  prompt: string,
) {
  return Object.freeze({
    speaker,
    prompt,
    publicationStatus: slot.status,
    answerCorrect: null,
    replyText: blindReplyText(slot),
  });
}

export function createEcr001Wp15PersonalBlindMaterial(input: Readonly<{
  batchId: string;
  pair: PersonalPair;
  order: Ecr001Wp15PersonalBlindOrder;
  evidenceKind: Ecr001Wp15PersonalBlindEvidenceKind;
  caseId?: "personal_assistant_anchor" | "personal_assistant_revision";
}>) {
  if (!isValidOrder(input.order)) {
    throw new Error("ecr001_wp15_personal_blind_order_invalid");
  }
  const caseId = input.caseId ?? "personal_assistant_anchor";
  const material =
    caseId === "personal_assistant_revision"
      ? ecr001Wp15PersonalAssistantRevisionMaterial
      : ecr001Wp15PersonalAssistantAnchorMaterial;

  const variants = [];
  const assignments = [];
  for (const [index, lane] of input.order.entries()) {
    const label = index === 0 ? "A" : "B";
    const pair = lane === "legacy" ? input.pair.personalLegacy : input.pair.personalEcr;
    variants.push(Object.freeze({
      label,
      turns: Object.freeze([
        blindTurn(pair.first, "first"),
        blindTurn(pair.second, "followup"),
      ]),
    }));
    assignments.push(Object.freeze({
      label,
      lane,
      turns: Object.freeze([
        mappedTurn(pair.first, "first"),
        mappedTurn(pair.second, "followup"),
      ]),
    }));
  }

  return Object.freeze({
    blindMaterial: Object.freeze({
      schemaVersion: "ecr001_wp15_personal_blind_material/1",
      caseId,
      evidenceKind: input.evidenceKind,
      prompts: Object.freeze({
        first: material.first,
        followup: material.followup,
      }),
      variants: Object.freeze(variants),
    }),
    mapping: Object.freeze({
      schemaVersion: "ecr001_wp15_personal_blind_mapping/1",
      caseId,
      batchId: input.batchId,
      assignments: Object.freeze(assignments),
    }),
  });
}

export function createEcr001Wp15SharedBlindMaterial(input: Readonly<{
  batchId: string;
  pair: SharedPair;
  order: Ecr001Wp15SharedBlindOrder;
  evidenceKind: Ecr001Wp15PersonalBlindEvidenceKind;
}>) {
  if (!isValidOrder(input.order)) {
    throw new Error("ecr001_wp15_shared_blind_order_invalid");
  }

  const variants = [];
  const assignments = [];
  for (const [index, lane] of input.order.entries()) {
    const label = index === 0 ? "A" : "B";
    const pair = lane === "legacy" ? input.pair.sharedLegacy : input.pair.sharedEcr;
    variants.push(Object.freeze({
      label,
      turns: Object.freeze([
        blindSharedTurn(
          pair.first,
          "Maya",
          ecr001Wp15ShortBatchSharedPrompts.mentionMaya,
        ),
        blindSharedTurn(
          pair.second,
          "Daniel",
          ecr001Wp15ShortBatchSharedPrompts.mentionDaniel,
        ),
      ]),
    }));
    assignments.push(Object.freeze({
      label,
      lane,
      turns: Object.freeze([
        mappedTurn(pair.first, "Maya"),
        mappedTurn(pair.second, "Daniel"),
      ]),
    }));
  }

  return Object.freeze({
    blindMaterial: Object.freeze({
      schemaVersion: "ecr001_wp15_shared_blind_material/1",
      caseId: "shared_speaker_handoff",
      evidenceKind: input.evidenceKind,
      ordinaryMessages: Object.freeze([
        Object.freeze({
          author: "Maya",
          text: ecr001Wp15ShortBatchSharedPrompts.ordinaryMaya,
        }),
        Object.freeze({
          author: "Daniel",
          text: ecr001Wp15ShortBatchSharedPrompts.ordinaryDaniel,
        }),
      ]),
      variants: Object.freeze(variants),
    }),
    mapping: Object.freeze({
      schemaVersion: "ecr001_wp15_shared_blind_mapping/1",
      caseId: "shared_speaker_handoff",
      batchId: input.batchId,
      assignments: Object.freeze(assignments),
    }),
  });
}
