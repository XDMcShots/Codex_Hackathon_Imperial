import { describe, expect, it } from "vitest";

import type { Ecr001Wp15ShortBatchSlot } from "../../scripts/evaluation/ecr001-wp15-short-batch";
import { ecr001Wp15ShortBatchSharedPrompts } from "../../scripts/evaluation/ecr001-wp15-short-batch";
import { ecr001Wp15PersonalAssistantAnchorMaterial } from "../../scripts/evaluation/ecr001-wp15-personal-case-material";
import { runEcr001Wp15ShortBatch } from "../../scripts/evaluation/ecr001-wp15-short-batch";
import {
  createEcr001Wp15PersonalBlindMaterial,
  createEcr001Wp15SharedBlindMaterial,
  type Ecr001Wp15PersonalBlindOrder,
  type Ecr001Wp15SharedBlindOrder,
} from "../../scripts/evaluation/ecr001-wp15-personal-blind-material";

type BatchResult = Awaited<ReturnType<typeof runEcr001Wp15ShortBatch>>;
type PersonalPair = Pick<BatchResult, "personalLegacy" | "personalEcr">;
type SharedPair = Pick<BatchResult, "sharedLegacy" | "sharedEcr">;

function publishedSlot(
  slotId: string,
  operationId: string,
  sourceId: string,
  outputSourceId: string,
  replyText: string,
  priorReplyObserved: boolean | null,
): Ecr001Wp15ShortBatchSlot {
  return Object.freeze({
    slotId,
    status: "published",
    reason: null,
    operationId,
    sourceId,
    outputSourceId,
    replyText,
    replayNoIo: true,
    priorReplyObserved,
  });
}

function nonPublishedSlot(
  slotId: string,
  status: "withheld" | "unknown" | "not_run",
  replyText: string,
  reason: string,
): Ecr001Wp15ShortBatchSlot {
  return Object.freeze({
    slotId,
    status,
    reason,
    operationId: null,
    sourceId: null,
    outputSourceId: null,
    replyText,
    replayNoIo: null,
    priorReplyObserved: null,
  });
}

function publishedPair(): PersonalPair {
  return {
    personalLegacy: {
      first: publishedSlot(
        "personal_legacy_1",
        "op_legacy_1",
        "source_legacy_1",
        "output_legacy_1",
        "  星期六朝早十點喺公園，可以嗎？  ",
        null,
      ),
      second: publishedSlot(
        "personal_legacy_2",
        "op_legacy_2",
        "source_legacy_2",
        "output_legacy_2",
        "已寫好星期六朝早十點喺公園，十分鐘，唔使即時覆。",
        true,
      ),
    },
    personalEcr: {
      first: publishedSlot(
        "personal_ecr_1",
        "op_ecr_1",
        "source_ecr_1",
        "output_ecr_1",
        "你想星期日下午三點喺屋企傾家務嗎？",
        null,
      ),
      second: publishedSlot(
        "personal_ecr_2",
        "op_ecr_2",
        "source_ecr_2",
        "output_ecr_2",
        "已寫好星期日下午三點喺屋企，十分鐘，唔使即時覆。",
        true,
      ),
    },
  };
}

function publishedSharedPair(): SharedPair {
  return {
    sharedLegacy: {
      first: publishedSlot(
        "shared_legacy_1",
        "op_shared_legacy_1",
        "source_shared_legacy_1",
        "output_shared_legacy_1",
        "Maya lane first reply",
        null,
      ),
      second: publishedSlot(
        "shared_legacy_2",
        "op_shared_legacy_2",
        "source_shared_legacy_2",
        "output_shared_legacy_2",
        "Daniel lane follow-up",
        true,
      ),
    },
    sharedEcr: {
      first: publishedSlot(
        "shared_ecr_1",
        "op_shared_ecr_1",
        "source_shared_ecr_1",
        "output_shared_ecr_1",
        "Maya native first reply",
        null,
      ),
      second: publishedSlot(
        "shared_ecr_2",
        "op_shared_ecr_2",
        "source_shared_ecr_2",
        "output_shared_ecr_2",
        "Daniel native follow-up",
        true,
      ),
    },
  };
}

describe("WP15 D4 Personal blind evaluation material", () => {
  it("keeps identical prompts and original replies blind while mapping IDs separately", () => {
    const result = createEcr001Wp15PersonalBlindMaterial({
      batchId: "wp15-blind-material-001",
      pair: publishedPair(),
      order: ["ecr", "legacy"],
      evidenceKind: "synthetic",
    });

    expect(result.blindMaterial.prompts).toEqual(
      ecr001Wp15PersonalAssistantAnchorMaterial,
    );
    expect(result.blindMaterial.variants.map(({ label }) => label)).toEqual([
      "A",
      "B",
    ]);
    expect(result.blindMaterial.variants[0]?.turns).toEqual([
      {
        turn: "first",
        publicationStatus: "published",
        answerCorrect: null,
        replyText: "你想星期日下午三點喺屋企傾家務嗎？",
      },
      {
        turn: "followup",
        publicationStatus: "published",
        answerCorrect: null,
        replyText: "已寫好星期日下午三點喺屋企，十分鐘，唔使即時覆。",
      },
    ]);
    expect(result.blindMaterial.variants[1]?.turns).toEqual([
      {
        turn: "first",
        publicationStatus: "published",
        answerCorrect: null,
        replyText: "  星期六朝早十點喺公園，可以嗎？  ",
      },
      {
        turn: "followup",
        publicationStatus: "published",
        answerCorrect: null,
        replyText: "已寫好星期六朝早十點喺公園，十分鐘，唔使即時覆。",
      },
    ]);
    expect(
      Object.keys(result.blindMaterial.variants[0]?.turns[0] ?? {}).sort(),
    ).toEqual(
      Object.keys(result.blindMaterial.variants[1]?.turns[0] ?? {}).sort(),
    );
    const blindJson = JSON.stringify(result.blindMaterial);
    expect(blindJson).not.toContain("personal_ecr");
    expect(blindJson).not.toContain("personal_legacy");
    expect(blindJson).not.toContain("op_ecr");
    expect(blindJson).not.toContain("source_ecr");
    expect(blindJson).not.toContain("priorReplyObserved");
    expect(blindJson).not.toContain("usage");
    expect(result.mapping.batchId).toBe("wp15-blind-material-001");
    expect(result.mapping.assignments).toEqual([
      {
        label: "A",
        lane: "ecr",
        turns: [
          expect.objectContaining({
            turn: "first",
            slotId: "personal_ecr_1",
            operationId: "op_ecr_1",
          }),
          expect.objectContaining({
            turn: "followup",
            slotId: "personal_ecr_2",
            operationId: "op_ecr_2",
            requestIncludedFirstReply: true,
          }),
        ],
      },
      {
        label: "B",
        lane: "legacy",
        turns: [
          expect.objectContaining({
            turn: "first",
            slotId: "personal_legacy_1",
            operationId: "op_legacy_1",
          }),
          expect.objectContaining({
            turn: "followup",
            slotId: "personal_legacy_2",
            operationId: "op_legacy_2",
            requestIncludedFirstReply: true,
          }),
        ],
      },
    ]);
  });

  it("preserves nonpublished states and never leaks stray reply text", () => {
    const pair: PersonalPair = {
      personalLegacy: {
        first: nonPublishedSlot(
          "personal_legacy_1",
          "withheld",
          "must not leak legacy",
          "withheld",
        ),
        second: nonPublishedSlot(
          "personal_legacy_2",
          "not_run",
          "must not leak skipped",
          "batch_stopped",
        ),
      },
      personalEcr: {
        first: nonPublishedSlot(
          "personal_ecr_1",
          "unknown",
          "must not leak unknown",
          "delivery_unknown",
        ),
        second: nonPublishedSlot(
          "personal_ecr_2",
          "not_run",
          "must not leak skipped ecr",
          "batch_stopped",
        ),
      },
    };
    const result = createEcr001Wp15PersonalBlindMaterial({
      batchId: "wp15-blind-material-002",
      pair,
      order: ["legacy", "ecr"],
      evidenceKind: "synthetic",
    });

    expect(result.blindMaterial.variants).toEqual([
      {
        label: "A",
        turns: [
          expect.objectContaining({
            publicationStatus: "withheld",
            answerCorrect: null,
            replyText: null,
          }),
          expect.objectContaining({
            publicationStatus: "not_run",
            answerCorrect: null,
            replyText: null,
          }),
        ],
      },
      {
        label: "B",
        turns: [
          expect.objectContaining({
            publicationStatus: "unknown",
            answerCorrect: null,
            replyText: null,
          }),
          expect.objectContaining({
            publicationStatus: "not_run",
            answerCorrect: null,
            replyText: null,
          }),
        ],
      },
    ]);
    const blindJson = JSON.stringify(result.blindMaterial);
    expect(blindJson).not.toContain("must not leak");
    expect(blindJson).not.toContain("delivery_unknown");
    expect(result.mapping.assignments[0]?.turns[0]?.reason).toBe("withheld");
    expect(result.mapping.assignments[1]?.turns[0]?.reason).toBe(
      "delivery_unknown",
    );
  });

  it("rejects duplicate or missing lane order", () => {
    expect(() =>
      createEcr001Wp15PersonalBlindMaterial({
        batchId: "wp15-blind-material-003",
        pair: publishedPair(),
        order: ["legacy", "legacy"] as unknown as Ecr001Wp15PersonalBlindOrder,
        evidenceKind: "synthetic",
      }),
    ).toThrow("ecr001_wp15_personal_blind_order_invalid");
  });

  it("projects Shared speaker material blind and maps lane identities separately", () => {
    const pair = publishedSharedPair();
    const result = createEcr001Wp15SharedBlindMaterial({
      batchId: "wp15-shared-blind-001",
      pair,
      order: ["ecr", "legacy"],
      evidenceKind: "synthetic",
    });

    expect(result.blindMaterial.ordinaryMessages).toEqual([
      {
        author: "Maya",
        text: ecr001Wp15ShortBatchSharedPrompts.ordinaryMaya,
      },
      {
        author: "Daniel",
        text: ecr001Wp15ShortBatchSharedPrompts.ordinaryDaniel,
      },
    ]);
    expect(result.blindMaterial.variants).toEqual([
      {
        label: "A",
        turns: [
          {
            speaker: "Maya",
            prompt: ecr001Wp15ShortBatchSharedPrompts.mentionMaya,
            publicationStatus: "published",
            answerCorrect: null,
            replyText: "Maya native first reply",
          },
          {
            speaker: "Daniel",
            prompt: ecr001Wp15ShortBatchSharedPrompts.mentionDaniel,
            publicationStatus: "published",
            answerCorrect: null,
            replyText: "Daniel native follow-up",
          },
        ],
      },
      {
        label: "B",
        turns: [
          expect.objectContaining({
            speaker: "Maya",
            prompt: ecr001Wp15ShortBatchSharedPrompts.mentionMaya,
            replyText: "Maya lane first reply",
          }),
          expect.objectContaining({
            speaker: "Daniel",
            prompt: ecr001Wp15ShortBatchSharedPrompts.mentionDaniel,
            replyText: "Daniel lane follow-up",
          }),
        ],
      },
    ]);
    const blindJson = JSON.stringify(result.blindMaterial);
    expect(blindJson).not.toContain("shared_ecr");
    expect(blindJson).not.toContain("shared_legacy");
    expect(blindJson).not.toContain("op_shared_");
    expect(blindJson).not.toContain("source_shared_");
    expect(blindJson).not.toContain("output_shared_");
    expect(result.mapping).toMatchObject({
      caseId: "shared_speaker_handoff",
      batchId: "wp15-shared-blind-001",
      assignments: [
        {
          label: "A",
          lane: "ecr",
          turns: [
            expect.objectContaining({
              turn: "Maya",
              slotId: "shared_ecr_1",
              operationId: "op_shared_ecr_1",
            }),
            expect.objectContaining({
              turn: "Daniel",
              slotId: "shared_ecr_2",
              operationId: "op_shared_ecr_2",
              requestIncludedFirstReply: true,
            }),
          ],
        },
        {
          label: "B",
          lane: "legacy",
          turns: [
            expect.objectContaining({
              turn: "Maya",
              slotId: "shared_legacy_1",
              operationId: "op_shared_legacy_1",
            }),
            expect.objectContaining({
              turn: "Daniel",
              slotId: "shared_legacy_2",
              operationId: "op_shared_legacy_2",
              requestIncludedFirstReply: true,
            }),
          ],
        },
      ],
    });
  });

  it("keeps unpublished Shared text null and rejects an invalid Shared order", () => {
    const pair: SharedPair = {
      sharedLegacy: {
        first: nonPublishedSlot(
          "shared_legacy_1",
          "withheld",
          "must not leak",
          "withheld",
        ),
        second: nonPublishedSlot(
          "shared_legacy_2",
          "not_run",
          "must not leak either",
          "batch_stopped",
        ),
      },
      sharedEcr: {
        first: nonPublishedSlot(
          "shared_ecr_1",
          "unknown",
          "must not leak unknown",
          "delivery_unknown",
        ),
        second: nonPublishedSlot(
          "shared_ecr_2",
          "not_run",
          "must not leak skipped",
          "batch_stopped",
        ),
      },
    };
    const result = createEcr001Wp15SharedBlindMaterial({
      batchId: "wp15-shared-blind-002",
      pair,
      order: ["legacy", "ecr"],
      evidenceKind: "synthetic",
    });

    expect(result.blindMaterial.variants).toMatchObject([
      {
        turns: [
          {
            publicationStatus: "withheld",
            answerCorrect: null,
            replyText: null,
          },
          {
            publicationStatus: "not_run",
            answerCorrect: null,
            replyText: null,
          },
        ],
      },
      {
        turns: [
          {
            publicationStatus: "unknown",
            answerCorrect: null,
            replyText: null,
          },
          {
            publicationStatus: "not_run",
            answerCorrect: null,
            replyText: null,
          },
        ],
      },
    ]);
    const blindJson = JSON.stringify(result.blindMaterial);
    expect(blindJson).not.toContain("must not leak");
    expect(blindJson).not.toContain("delivery_unknown");
    expect(() =>
      createEcr001Wp15SharedBlindMaterial({
        batchId: "wp15-shared-blind-003",
        pair,
        order: ["ecr", "ecr"] as unknown as Ecr001Wp15SharedBlindOrder,
        evidenceKind: "synthetic",
      }),
    ).toThrow("ecr001_wp15_shared_blind_order_invalid");
  });
});
