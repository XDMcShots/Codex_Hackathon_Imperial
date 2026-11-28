import type { RoomCharterMode } from "@/shared/contracts/room";

// User-facing AI names adopted by the Product Owner (EMO-TASK-UX-009). The
// canonical internal roles remain "Private Companion" and "Shared Facilitator"
// in contracts, prompts and records; only rendered copy uses these names.
export const companionLabel = "Your companion";
export const companionNoun = "your companion";
export const roomAiName = "Emorapy";

const roomModeLabels: Record<RoomCharterMode, string> = {
  listen: "Just the two of you",
  mention: "Emorapy on request",
  guide: "Emorapy can help guide",
};

export function roomModeLabel(mode: RoomCharterMode) {
  return roomModeLabels[mode];
}
