import { describe, expect, it } from "vitest";

import {
  buildSelectedMessageGuideCandidate,
  detectGuideTriggerCandidate,
} from "@/server/domain/room/guide-trigger-policy";

const mayaId = "00000000-0000-4000-8000-000000000101";
const danielId = "00000000-0000-4000-8000-000000000102";

function message(
  id: string,
  authorUserId: string,
  text: string,
  roomVersion: number,
) {
  return { id, version: 1, authorUserId, text, roomVersion } as const;
}

describe("Guide trigger policy", () => {
  it("[EMO-AI-INTERVENE-003][004] derives one language-agnostic selected-message request without inspecting trigger grammar", () => {
    const selected = message(
      "00000000-0000-4000-8000-000000000200",
      danielId,
      "I read that silence as meaning you did not want to talk, but I may be wrong.",
      10,
    );
    const candidate = buildSelectedMessageGuideCandidate({
      participantUserIds: [mayaId, danielId],
      message: selected,
      boundaryRoomVersion: 12,
    });

    expect(candidate).toMatchObject({
      triggerId: "clarify_fact_perspective_boundary",
      charterRuleId: "guide_selected_message_v1",
      boundaryMessageId: selected.id,
      boundaryRoomVersion: 12,
      evidenceMessages: [selected],
    });
    expect(candidate?.candidateKey).toMatch(/^[a-f0-9]{64}$/);
  });

  it("[EMO-AI-INTERVENE-003][004] rejects a direct mention, foreign author, or future selected message", () => {
    for (const candidate of [
      {
        message: message(
          "00000000-0000-4000-8000-000000000204",
          mayaId,
          "@Emorapy, help with this message.",
          10,
        ),
        boundaryRoomVersion: 10,
      },
      {
        message: message(
          "00000000-0000-4000-8000-000000000205",
          "00000000-0000-4000-8000-000000000999",
          "Foreign Room message.",
          10,
        ),
        boundaryRoomVersion: 10,
      },
      {
        message: message(
          "00000000-0000-4000-8000-000000000206",
          danielId,
          "A message from a later Room version.",
          11,
        ),
        boundaryRoomVersion: 10,
      },
    ]) {
      expect(
        buildSelectedMessageGuideCandidate({
          participantUserIds: [mayaId, danielId],
          ...candidate,
        }),
      ).toBeNull();
    }
  });

  it("[EMO-AI-INTERVENE-003][004] derives repeated global-fact evidence without caller-selected authority", () => {
    const candidate = detectGuideTriggerCandidate({
      approvedTriggerIds: ["clarify_fact_perspective_boundary"],
      participantUserIds: [mayaId, danielId],
      messages: [
        message(
          "00000000-0000-4000-8000-000000000201",
          mayaId,
          "We both know you did not care about dinner.",
          11,
        ),
        message(
          "00000000-0000-4000-8000-000000000202",
          danielId,
          "I do not agree that my intent is established.",
          12,
        ),
        message(
          "00000000-0000-4000-8000-000000000203",
          mayaId,
          "It is a fact that you did not care about dinner.",
          13,
        ),
      ],
    });

    expect(candidate).toMatchObject({
      triggerId: "clarify_fact_perspective_boundary",
      boundaryMessageId: "00000000-0000-4000-8000-000000000203",
      boundaryRoomVersion: 13,
      evidenceMessages: [
        { id: "00000000-0000-4000-8000-000000000201" },
        { id: "00000000-0000-4000-8000-000000000203" },
      ],
    });
    expect(candidate?.candidateKey).toMatch(/^[a-f0-9]{64}$/);
  });

  it("[EMO-AI-INTERVENE-003][004] derives bilateral structured-exchange opt-in only when both participants complete it", () => {
    const firstOnly = [
      message(
        "00000000-0000-4000-8000-000000000211",
        mayaId,
        "I would like a structured perspective exchange.",
        14,
      ),
    ];
    expect(
      detectGuideTriggerCandidate({
        approvedTriggerIds: ["offer_perspective_exchange"],
        participantUserIds: [mayaId, danielId],
        messages: firstOnly,
      }),
    ).toBeNull();

    expect(
      detectGuideTriggerCandidate({
        approvedTriggerIds: ["offer_perspective_exchange"],
        participantUserIds: [mayaId, danielId],
        messages: [
          ...firstOnly,
          message(
            "00000000-0000-4000-8000-000000000212",
            danielId,
            "I want a structured perspective exchange.",
            15,
          ),
        ],
      }),
    ).toMatchObject({
      triggerId: "offer_perspective_exchange",
      boundaryMessageId: "00000000-0000-4000-8000-000000000212",
      boundaryRoomVersion: 15,
    });
  });

  it("[EMO-AI-INTERVENE-003][004] stays silent for unapproved, incomplete, ordinary, or direct-Mention evidence", () => {
    for (const candidate of [
      {
        approvedTriggerIds: [] as const,
        messages: [
          message(
            "00000000-0000-4000-8000-000000000221",
            mayaId,
            "We both know you did not care about dinner.",
            16,
          ),
          message(
            "00000000-0000-4000-8000-000000000222",
            mayaId,
            "We both know you did not care about dinner.",
            17,
          ),
        ],
      },
      {
        approvedTriggerIds: ["clarify_fact_perspective_boundary" as const],
        messages: [
          message(
            "00000000-0000-4000-8000-000000000223",
            mayaId,
            "I felt dismissed by the short message.",
            18,
          ),
        ],
      },
      {
        approvedTriggerIds: ["clarify_fact_perspective_boundary" as const],
        messages: [
          message(
            "00000000-0000-4000-8000-000000000224",
            mayaId,
            "@Emorapy, we both know you did not care about dinner.",
            19,
          ),
          message(
            "00000000-0000-4000-8000-000000000225",
            mayaId,
            "@Emorapy, we both know you did not care about dinner.",
            20,
          ),
        ],
      },
    ]) {
      expect(
        detectGuideTriggerCandidate({
          approvedTriggerIds: candidate.approvedTriggerIds,
          participantUserIds: [mayaId, danielId],
          messages: candidate.messages,
        }),
      ).toBeNull();
    }
  });
});
