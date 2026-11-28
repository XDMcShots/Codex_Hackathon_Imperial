import { describe, expect, it } from "vitest";

import { compileRoomTrustLedger } from "@/server/domain/room/room-trust-ledger";

const listenCharter = {
  version: 1,
  policyVersion: 1,
  mode: "listen",
  triggers: [],
  status: "effective",
  resolutionKind: "default",
  proposerUserId: "00000000-0000-4000-8000-000000000001",
  proposerDisplayName: "Maya",
  decisions: [],
  ordinaryAiOutputEnabled: false,
  outputAvailability: "unavailable_until_shared_ai",
  boundary:
    "Listen mode records human conversation only. Shared Facilitator output is unavailable until both people authorize a later mode.",
  createdAt: "2026-07-20T00:00:00.000Z",
} as const;

const mentionCharter = {
  ...listenCharter,
  mode: "mention",
  resolutionKind: "bilateral_approval",
  outputAvailability: "shared_frame_and_direct_mention",
  boundary:
    "A direct @Emorapy request may use bounded recent Room conversation when permitted.",
} as const;

const guideCharter = {
  ...listenCharter,
  mode: "guide",
  resolutionKind: "bilateral_approval",
  outputAvailability: "shared_frame_direct_mention_and_guide",
  boundary:
    "A direct @Emorapy request or separately requested selected-message clarification may be available.",
} as const;

const sharedFrame = {
  id: "00000000-0000-4000-8000-000000000010",
  version: 1,
  status: "current",
  generatedAt: "2026-07-20T00:00:00.000Z",
  manifestHash: "frame-manifest-hash",
  sources: [],
  memorySources: [],
  frame: {
    summary: "A current shared summary.",
    facts: [],
    perspectives: [],
    disputes: [],
    unknowns: [],
    synthesis: null,
    representationQuestions: [],
  },
} as const;

describe("room Trust Ledger compiler", () => {
  it("[EMO-ROOM-LEDGER-001..003][005] compiles one inspect-only default-Listen authority view", () => {
    const ledger = compileRoomTrustLedger({
      sharedFrame: null,
      charter: listenCharter,
    });

    expect(ledger).toEqual({
      schemaVersion: 1,
      aiAuthority: {
        mode: "listen",
        status: "effective",
        sourceLabel: "Room setting chosen when the Room opened",
        ordinaryAiOutputEnabled: false,
        boundary:
          "Listen mode records human conversation only. Shared Facilitator output is unavailable until both people authorize a later mode.",
      },
      context: {
        status: "not_assembled",
        eligibleSharedSources: [
          {
            key: "shared_human_conversation",
            label: "This Room's messages",
            ownership:
              "Each message shows who wrote it; Emorapy's earlier replies are context only",
            scope: "This Room only",
            currentUse:
              "In this setting Emorapy cannot be asked to reply. This does not describe anything that happened earlier.",
          },
          {
            key: "effective_room_charter",
            label: "Rules for this Room",
            ownership: "Shared by both of you",
            scope: "This Room only",
            currentUse:
              "Sets what Emorapy may do here. Each request is still checked before Emorapy replies.",
          },
        ],
      },
      privateBoundary: {
        categories: [
          "Each person's private conversations with their companion",
          "Private notes and drafts",
          "Words not approved for sharing",
          "Private follow-ups and safety details",
        ],
        explanation:
          "These are kinds of private information, not a report that either person has any.",
      },
      decisionCore: {
        status: "not_assembled",
        explanation:
          "No shared summary has been prepared. This does not describe separate requests to Emorapy.",
      },
      consent: {
        scope: "case_limited",
        privateSourceStatus: "no_private_source_in_use",
        explanation: "No private words are currently shared with Emorapy.",
      },
    });
    expect(JSON.stringify(ledger)).not.toMatch(
      /PRIVATE_CANARY|itemCount|messageCount|capsuleId|prompt|safetyState/i,
    );
  });

  it("does not infer Shared Frame or private-source absence from a failed optional read", () => {
    const ledger = compileRoomTrustLedger({
      charter: listenCharter,
      sharedFrame: null,
      sharedFrameUnavailable: true,
    });

    expect(ledger.context.status).toBe("unavailable");
    expect(ledger.decisionCore).toMatchObject({
      status: "unavailable",
    });
    expect(ledger.consent).toMatchObject({
      privateSourceStatus: "unavailable",
    });
    expect(JSON.stringify(ledger)).not.toContain(
      "No private words are currently shared with Emorapy.",
    );
    expect(JSON.stringify(ledger)).not.toContain(
      "No Decision Core or shared AI source manifest is assembled",
    );
  });

  it("discloses explicit Mention and Guide conversation use independently of Shared Frame state", () => {
    for (const charter of [mentionCharter, guideCharter]) {
      const noFrame = compileRoomTrustLedger({
        charter,
        sharedFrame: null,
      });
      const conversation = noFrame.context.eligibleSharedSources.find(
        (source) => source.key === "shared_human_conversation",
      );
      expect(conversation).toMatchObject({
        label: "This Room's messages",
        ownership:
          "Each message shows who wrote it; Emorapy's earlier replies are context only",
      });
      expect(conversation?.currentUse).toMatch(
        /one of you writes @Emorapy .* it may read the Room's recent messages/i,
      );
      expect(conversation?.currentUse).toMatch(
        /its own earlier replies are context, not evidence/i,
      );
      expect(conversation?.currentUse).toMatch(
        /ordinary messages never trigger Emorapy/i,
      );
      if (charter.mode === "guide") {
        expect(conversation?.currentUse).toMatch(
          /clarifying a selected message needs its own request, the guide setting and a current shared summary/i,
        );
        expect(conversation?.currentUse).toMatch(
          /selected message and the perspectives in that summary that their authors chose to share/i,
        );
      }
      expect(noFrame.decisionCore.explanation).not.toMatch(
        /no Decision Core or shared AI source manifest is assembled/i,
      );
      expect(noFrame.privateBoundary.explanation).toMatch(
        /kinds of private information, not a report that either person has any/i,
      );

      const withFrame = compileRoomTrustLedger({ charter, sharedFrame });
      expect(
        withFrame.context.eligibleSharedSources.find(
          (source) => source.key === "source_approved_context_capsules",
        )?.currentUse,
      ).toMatch(
        /when separately requested and allowed, to clarify a selected message/i,
      );
      expect(
        withFrame.context.eligibleSharedSources.find(
          (source) => source.key === "shared_human_conversation",
        )?.currentUse,
      ).toBe(conversation?.currentUse);

      const frameReadFailed = compileRoomTrustLedger({
        charter,
        sharedFrame: null,
        sharedFrameUnavailable: true,
      });
      const unavailableConversation =
        frameReadFailed.context.eligibleSharedSources.find(
          (source) => source.key === "shared_human_conversation",
        );
      expect(frameReadFailed.context.status).toBe("unavailable");
      expect(frameReadFailed.decisionCore.status).toBe("unavailable");
      expect(unavailableConversation?.currentUse).toMatch(
        /one of you writes @Emorapy .* it may read the Room's recent messages/i,
      );
      expect(frameReadFailed.decisionCore.explanation).toMatch(
        /could not be checked right now\. This does not mean they are missing/i,
      );
      expect(frameReadFailed.consent).toMatchObject({
        privateSourceStatus: "unavailable",
      });
      expect(frameReadFailed.consent.explanation).toMatch(
        /could not be checked right now\. This does not mean they are or are not in use/i,
      );

      const nativeHistory = compileRoomTrustLedger({
        charter,
        sharedFrame: null,
        continuousRoomHistory: true,
      });
      expect(nativeHistory.context.continuousRoomHistory).toBe(true);
      const nativeConversation =
        nativeHistory.context.eligibleSharedSources.find(
          (source) => source.key === "shared_human_conversation",
        );
      expect(nativeConversation?.currentUse).toMatch(
        /use @Emorapy to request a reply when available\. Emorapy can use eligible messages and earlier replies from this Room to follow the conversation/i,
      );
      if (charter.mode === "guide") {
        expect(nativeConversation?.currentUse).toMatch(
          /clarifying a selected message needs its own request, the guide setting and a current shared summary/i,
        );
        expect(nativeConversation?.currentUse).toMatch(
          /selected message and the perspectives in that summary that their authors chose to share/i,
        );
      }
      const nativeWithFrame = compileRoomTrustLedger({
        charter,
        sharedFrame,
        continuousRoomHistory: true,
      });
      expect(nativeWithFrame.decisionCore.explanation).not.toMatch(
        /use the Room's recent messages/i,
      );
      expect(nativeWithFrame.decisionCore.explanation).toMatch(
        /current settings and eligible sources/i,
      );
    }
  });

  it("describes the two-of-you setting as blocking a new request without making a claim about earlier processing", () => {
    const ledger = compileRoomTrustLedger({
      sharedFrame: null,
      charter: listenCharter,
      continuousRoomHistory: true,
    });
    const conversation = ledger.context.eligibleSharedSources.find(
      (source) => source.key === "shared_human_conversation",
    );

    expect(conversation?.currentUse).toMatch(
      /Emorapy cannot be asked to reply/i,
    );
    expect(conversation?.currentUse).toMatch(
      /does not describe anything that happened earlier/i,
    );
    expect(ledger.context.continuousRoomHistory).toBe(true);
  });

  it("[EMO-ROOM-LEDGER-005] fails closed for an unsupported charter shape", () => {
    expect(() =>
      compileRoomTrustLedger({
        sharedFrame: null,
        charter: {
          version: 2,
          policyVersion: 2,
          mode: "mention",
          ordinaryAiOutputEnabled: true,
          boundary: "Unsupported future authority",
        } as never,
      }),
    ).toThrowError(expect.objectContaining({ code: "internal_failure" }));
  });
});
