import { describe, expect, it } from "vitest";

import { resolvePersonalChatModule } from "@/server/domain/private/personal-chat-module";

describe("Personal Chat module routing", () => {
  it.each([
    "Could you share a fun fact?",
    "Tell me some fun facts about mental health",
    "What are some fun facts about mental health?",
    "I’d like to learn some fun facts about mental health.",
    "Tell me some fun facts about mental health or mental problems.",
    "我想了解下有乜嘢 fun facts about mental health 或者 mental problems",
    "我想知有咩 fun facts about mental health？",
  ])("shows the sourced fact for a direct request: %s", (request) => {
    expect(resolvePersonalChatModule(request, false)).toBe("fun_fact");
  });

  it.each([
    "I was reading some fun facts about mental health.",
    'Someone asked me, "Tell me some fun facts about mental health".',
    "What are my mental health problems?",
    "Tell me some fun facts about my symptoms.",
    "我唔想聽 fun facts about mental health。",
    "No thanks, I don’t want fun facts about mental health.",
  ])("leaves ordinary chat and declines alone: %s", (request) => {
    expect(resolvePersonalChatModule(request, false)).toBeNull();
  });

  it("honors a request just to listen even when an offer was proposed", () => {
    expect(resolvePersonalChatModule("Please just listen.", true)).toBeNull();
  });
});
