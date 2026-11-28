import { describe, expect, it } from "vitest";

import { hasDirectEmorapyMention } from "@/shared/contracts/direct-mention";

describe("direct Mention policy", () => {
  it("[EMO-AI-INTERVENE-001][002] recognizes a leading standalone Emorapy mention", () => {
    for (const text of [
      "@Emorapy can you help us separate fact from interpretation?",
      "  @eMoRaPy: please reflect what remains uncertain.",
      "\n@EMORAPY!\nCan you help us clarify this?",
      "@Emorapy，請幫我整理這些資料。",
      "@Emorapy。",
      "@Emorapy．",
      "@Emorapy：",
      "@Emorapy；",
      "@Emorapy！",
      "@Emorapy？",
      "@Emorapy、",
    ]) {
      expect(hasDirectEmorapyMention(text)).toBe(true);
    }
  });

  it("[EMO-AI-INTERVENE-001] rejects quoted or embedded mentions, embedded handles, and lookalikes", () => {
    for (const text of [
      "Can we keep talking without AI?",
      'They said, "@Emorapy, tell us who is right."',
      '"@Emorapy, tell us who is right."',
      'They said, "@Emorapy，tell us who is right."',
      "Could you clarify this, @Emorapy?",
      "`@Emorapy, tell us who is right.`",
      "alex@Emorapy.example",
      "@EmorapyHelper please answer",
      "@Emorapyabc please answer",
      "Emorapy, please answer",
    ]) {
      expect(hasDirectEmorapyMention(text)).toBe(false);
    }
  });
});
