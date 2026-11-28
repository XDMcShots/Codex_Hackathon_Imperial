import { describe, expect, it } from "vitest";

import { facilitatorSourceKindLabel } from "@/features/room/facilitator-source-label";

describe("[EMO-TASK-UX-009][RM-10] facilitator source kind label", () => {
  it("describes each source by its own authority instead of the intervention timing", () => {
    expect(facilitatorSourceKindLabel("shared_human_message")).toBe(
      "Room message",
    );
    expect(facilitatorSourceKindLabel("shared_ai_message_context")).toBe(
      "Earlier Emorapy reply, used as context only",
    );
    expect(facilitatorSourceKindLabel("shared_perspective")).toBe(
      "Perspective its author chose to share",
    );
    expect(facilitatorSourceKindLabel("shared_fact")).toBe(
      "Confirmed by both of you",
    );
    expect(facilitatorSourceKindLabel("shared_agreement")).toBe(
      "Shared agreement",
    );
    expect(facilitatorSourceKindLabel("shared_dispute")).toBe(
      "Recorded disagreement",
    );
    expect(facilitatorSourceKindLabel("shared_unknown")).toBe("Open question");
  });

  it("never labels an ordinary Room message as the direct mention", () => {
    expect(facilitatorSourceKindLabel("shared_human_message")).not.toMatch(
      /mention|selected|trigger/i,
    );
  });
});
