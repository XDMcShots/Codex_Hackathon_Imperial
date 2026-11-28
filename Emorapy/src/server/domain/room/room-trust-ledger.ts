import type {
  RoomReadModel,
  RoomTrustLedgerReadModel,
} from "@/shared/contracts/room";
import { ApplicationError } from "@/shared/contracts/application-error";

type Input = Readonly<{
  charter: RoomReadModel["charter"];
  sharedFrame: RoomReadModel["sharedFrame"];
  sharedFrameUnavailable?: boolean;
  continuousRoomHistory?: boolean;
}>;

export function compileRoomTrustLedger(input: Input): RoomTrustLedgerReadModel {
  if (
    input.charter.policyVersion !== 1 ||
    input.charter.ordinaryAiOutputEnabled !== false
  ) {
    throw new ApplicationError("internal_failure");
  }

  const hasSharedFrame = input.sharedFrame !== null;
  const sharedFrameUnavailable = input.sharedFrameUnavailable === true;
  const continuousRoomHistory = input.continuousRoomHistory === true;
  return {
    schemaVersion: 1,
    aiAuthority: {
      mode: input.charter.mode,
      status: "effective",
      sourceLabel:
        input.charter.resolutionKind === "default"
          ? "Room setting chosen when the Room opened"
          : "Room setting both of you agreed",
      ordinaryAiOutputEnabled: false,
      boundary: input.charter.boundary,
    },
    context: {
      status: sharedFrameUnavailable
        ? "unavailable"
        : hasSharedFrame
          ? "assembled_for_shared_frame"
          : "not_assembled",
      ...(continuousRoomHistory
        ? { continuousRoomHistory: true as const }
        : {}),
      eligibleSharedSources: [
        {
          key: "shared_human_conversation",
          label: "This Room's messages",
          ownership:
            "Each message shows who wrote it; Emorapy's earlier replies are context only",
          scope: "This Room only",
          currentUse:
            input.charter.mode === "listen"
              ? "In this setting Emorapy cannot be asked to reply. This does not describe anything that happened earlier."
              : continuousRoomHistory
                ? "Use @Emorapy to request a reply when available. Emorapy can use eligible messages and earlier replies from this Room to follow the conversation." +
                  (input.charter.mode === "guide"
                    ? " Clarifying a selected message needs its own request, the guide setting and a current shared summary. It uses the selected message and the perspectives in that summary that their authors chose to share."
                    : "")
                : "When one of you writes @Emorapy and Emorapy is available, it may read the Room's recent messages. Its own earlier replies are context, not evidence. Ordinary messages never trigger Emorapy." +
                  (input.charter.mode === "guide"
                    ? " Clarifying a selected message needs its own request, the guide setting and a current shared summary. It uses the selected message and the perspectives in that summary that their authors chose to share."
                    : ""),
        },
        {
          key: "effective_room_charter",
          label: "Rules for this Room",
          ownership: "Shared by both of you",
          scope: "This Room only",
          currentUse:
            "Sets what Emorapy may do here. Each request is still checked before Emorapy replies.",
        },
        ...(hasSharedFrame
          ? [
              {
                key: "source_approved_context_capsules" as const,
                label: "Words each person chose to share",
                ownership: "Each person's own perspective",
                scope: "This Room only" as const,
                currentUse:
                  "Used in the current shared summary and, when separately requested and allowed, to clarify a selected message",
              },
            ]
          : []),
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
      status: sharedFrameUnavailable
        ? "unavailable"
        : hasSharedFrame
          ? "assembled"
          : "not_assembled",
      explanation: sharedFrameUnavailable
        ? "The current shared summary and its sources could not be checked right now. This does not mean they are missing."
        : hasSharedFrame
          ? continuousRoomHistory
            ? "These sources made the current shared summary. Requests to Emorapy are checked against the Room's current settings and eligible sources each time."
            : "These sources made the current shared summary. Requests to Emorapy use the Room's recent messages and are checked again each time."
          : "No shared summary has been prepared. This does not describe separate requests to Emorapy.",
      ...(input.sharedFrame
        ? {
            manifestHash: input.sharedFrame.manifestHash,
            sourceCount:
              input.sharedFrame.sources.length +
              input.sharedFrame.memorySources.length,
          }
        : {}),
    },
    consent: {
      scope: "case_limited",
      privateSourceStatus: sharedFrameUnavailable
        ? "unavailable"
        : hasSharedFrame
          ? "exact_source_approved_capsules_in_use"
          : "no_private_source_in_use",
      explanation: sharedFrameUnavailable
        ? "Whether any private words are in use could not be checked right now. This does not mean they are or are not in use."
        : hasSharedFrame
          ? "Only the exact words shown here, approved by their authors, were used. Sharing keeps each person's name on their words and does not make them agreed facts."
          : "No private words are currently shared with Emorapy.",
    },
  };
}
