import { describe, expect, it } from "vitest";

import {
  companionLabel,
  companionNoun,
  roomAiName,
  roomModeLabel,
} from "@/features/ai-naming/ai-names";

describe("[EMO-TASK-UX-009][X2-01][X2-02] user-facing AI names", () => {
  it("names the owner-private AI as the user's own companion", () => {
    expect(companionLabel).toBe("Your companion");
    expect(companionNoun).toBe("your companion");
  });

  it("reserves the brand name for the jointly visible Room AI", () => {
    expect(roomAiName).toBe("Emorapy");
    expect(companionLabel).not.toContain(roomAiName);
  });

  it("labels every stored Room mode in plain words", () => {
    expect(roomModeLabel("listen")).toBe("Just the two of you");
    expect(roomModeLabel("mention")).toBe("Emorapy on request");
    expect(roomModeLabel("guide")).toBe("Emorapy can help guide");
  });

  it("never shows a stored mode value as its label", () => {
    for (const mode of ["listen", "mention", "guide"] as const) {
      expect(roomModeLabel(mode).toLowerCase()).not.toBe(mode);
    }
  });
});
