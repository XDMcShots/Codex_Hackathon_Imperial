import { describe, expect, it } from "vitest";

import {
  compileDirectMentionDecisionCore,
  compileGuideInterventionDecisionCore,
} from "@/server/domain/room/decision-core-compiler";
import { buildSelectedMessageGuideCandidate } from "@/server/domain/room/guide-trigger-policy";
import { ApplicationError } from "@/shared/contracts/application-error";

const mayaId = "00000000-0000-4000-8000-000000000101";
const danielId = "00000000-0000-4000-8000-000000000102";
const caseId = "00000000-0000-4000-8000-000000000201";
const frameId = "00000000-0000-4000-8000-000000000202";
const messageId = "00000000-0000-4000-8000-000000000203";

function candidate(sourceUserId: string, claimId: string, exactText: string) {
  return {
    claimId,
    claimVersion: 1,
    sourceCapsuleId: claimId,
    sourceCapsuleVersion: 1,
    sourceUserId,
    exactText,
    claimType: "perspective",
    audience: "case_participants",
    purpose: "repair_conversation",
    scope: "current_case",
    duration: "until_case_closure",
    expectedEffect:
      "Makes this exact source-labeled perspective available to the current case after approval.",
  } as const;
}

describe("direct Mention Decision Core compiler", () => {
  const base = {
    operationId: "00000000-0000-4000-8000-000000000401",
    caseId,
    roomVersion: 10,
    charterVersion: 2,
    charterMode: "mention" as const,
    participantUserIds: [mayaId, danielId] as const,
    currentFrameId: frameId,
    currentFrameManifestHash:
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    candidates: [
      candidate(
        mayaId,
        "00000000-0000-4000-8000-000000000301",
        "I felt hurt when the plan changed.",
      ),
      candidate(
        danielId,
        "00000000-0000-4000-8000-000000000302",
        "I understood the plan differently.",
      ),
    ],
    directMention: {
      messageId,
      messageVersion: 1,
      authorUserId: mayaId,
      exactText: "@Emorapy, what remains uncertain here?",
    },
  };

  it("[EMO-AI-INTERVENE-002][005] binds exact frame sources and the authored Mention to one deterministic request", () => {
    const first = compileDirectMentionDecisionCore(base);
    const second = compileDirectMentionDecisionCore({
      ...base,
      candidates: [...base.candidates].reverse(),
    });

    expect(first.manifestHash).toBe(second.manifestHash);
    expect(first.items).toHaveLength(3);
    expect(first.items.at(-1)).toMatchObject({
      subjectType: "room_message",
      roomMessageId: messageId,
      sourceUserId: mayaId,
      authority: "shared_human_message",
    });
    expect(first.request).toMatchObject({
      taskId: "AI-SHR-INTERVENE-001",
      currentState: { authorityVersion: 10, charterMode: "mention" },
      constraints: { allowedProposedActions: ["continue_without_ai"] },
    });
    expect(first.request.content.at(-1)).toEqual({
      sourceId: `message:${messageId}:v1`,
      text: base.directMention.exactText,
    });
  });

  it("[EMO-AI-INTERVENE-001][002][005] fails closed without exact current direct-Mention authority", () => {
    for (const changed of [
      { ...base, charterMode: "listen" as const },
      {
        ...base,
        directMention: {
          ...base.directMention,
          exactText: "Please answer without a direct mention.",
        },
      },
      {
        ...base,
        directMention: {
          ...base.directMention,
          authorUserId: "00000000-0000-4000-8000-000000000999",
        },
      },
      { ...base, currentFrameManifestHash: "not-a-hash" },
    ]) {
      expect(() => compileDirectMentionDecisionCore(changed as never)).toThrow(
        ApplicationError,
      );
    }
  });
});

describe("Guide intervention Decision Core compiler", () => {
  const frameCandidates = [
    candidate(
      mayaId,
      "00000000-0000-4000-8000-000000000301",
      "I felt hurt when the plan changed.",
    ),
    candidate(
      danielId,
      "00000000-0000-4000-8000-000000000302",
      "I understood the plan differently.",
    ),
  ] as const;
  const selectedMessage = {
    id: "00000000-0000-4000-8000-000000000213",
    version: 1,
    authorUserId: mayaId,
    text: "I interpreted the missed dinner as a sign that I did not matter.",
    roomVersion: 13,
  } as const;
  const guideCandidate = buildSelectedMessageGuideCandidate({
    participantUserIds: [mayaId, danielId],
    message: selectedMessage,
    boundaryRoomVersion: 13,
  })!;
  const guideBase = {
    operationId: "00000000-0000-4000-8000-000000000402",
    caseId,
    roomVersion: 13,
    charterVersion: 3,
    charterMode: "guide" as const,
    participantUserIds: [mayaId, danielId] as const,
    currentFrameId: frameId,
    currentFrameManifestHash:
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    candidates: frameCandidates,
    guideCandidate,
  };

  it("[EMO-AI-INTERVENE-003][004][005] binds one selected message and frame sources to one participant Guide request", () => {
    const compiled = compileGuideInterventionDecisionCore(guideBase);

    expect(compiled.items).toHaveLength(3);
    expect(compiled.items.slice(-1)).toMatchObject([
      {
        subjectType: "room_message",
        roomMessageId: selectedMessage.id,
        authority: "shared_human_message",
      },
    ]);
    expect(compiled.request).toMatchObject({
      taskId: "AI-SHR-INTERVENE-001",
      currentState: { authorityVersion: 13, charterMode: "guide" },
      requestedIntervention: {
        triggerId: "clarify_fact_perspective_boundary",
        charterRuleId: "guide_selected_message_v1",
        timing: "participant_request",
        allowedModuleOffer: null,
      },
    });
    expect(compiled.request.requestedIntervention?.evidenceSourceIds).toEqual(
      compiled.items.slice(-1).map((item) => item.sourceId),
    );
  });

  it("[EMO-AI-INTERVENE-003][004] fails closed outside exact Guide and boundary authority", () => {
    for (const changed of [
      { ...guideBase, charterMode: "mention" as const },
      {
        ...guideBase,
        guideCandidate: {
          ...guideBase.guideCandidate,
          boundaryRoomVersion: 12,
        },
      },
      {
        ...guideBase,
        guideCandidate: {
          ...guideBase.guideCandidate,
          evidenceMessages: [],
        },
      },
    ]) {
      expect(() =>
        compileGuideInterventionDecisionCore(changed as never),
      ).toThrow(ApplicationError);
    }
  });
});
