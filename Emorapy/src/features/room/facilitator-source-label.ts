import type { FacilitatorSourceReadModel } from "@/shared/contracts/room";

// The server label already names the source's role (for example "Direct
// mention by Maya"); this kind label describes only the source's authority.
const sourceKindLabels: Record<
  FacilitatorSourceReadModel["authority"],
  string
> = {
  shared_human_message: "Room message",
  shared_ai_message_context: "Earlier Emorapy reply, used as context only",
  shared_perspective: "Perspective its author chose to share",
  shared_fact: "Confirmed by both of you",
  shared_agreement: "Shared agreement",
  shared_dispute: "Recorded disagreement",
  shared_unknown: "Open question",
};

export function facilitatorSourceKindLabel(
  authority: FacilitatorSourceReadModel["authority"],
) {
  return sourceKindLabels[authority];
}
