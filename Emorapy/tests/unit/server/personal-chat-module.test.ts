import { describe, expect, it } from "vitest";

import {
  resolvePersonalChatModule,
  resolvePersonalTodoCandidate,
} from "@/server/domain/private/personal-chat-module";
import {
  personalChatPromptParagraphSeparator,
  personalChatPrompts,
} from "@/shared/contracts/personal-chat-module";
import { personalTodoSuggestionRequest } from "@/shared/contracts/personal-chat-todo";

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
    [personalChatPrompts.support, "support_area_selection"],
    [personalChatPrompts.funFact, "fun_fact"],
  ])(
    "routes the exact shortcut as its own final paragraph: %s",
    (prompt, module) => {
      expect(resolvePersonalChatModule(prompt, false)).toBe(module);
      expect(
        resolvePersonalChatModule(
          `Today felt long.${personalChatPromptParagraphSeparator}${prompt}`,
          false,
        ),
      ).toBe(module);
    },
  );

  it("uses the final prompt even when preceding text resembles a direct request", () => {
    expect(
      resolvePersonalChatModule(
        `Show me human support options for\n\n${personalChatPrompts.funFact}`,
        false,
      ),
    ).toBe("fun_fact");
  });

  it.each([
    "I was reading some fun facts about mental health.",
    'Someone asked me, "Tell me some fun facts about mental health".',
    "What are my mental health problems?",
    "Tell me some fun facts about my symptoms.",
    "我唔想聽 fun facts about mental health。",
    "No thanks, I don’t want fun facts about mental health.",
    `I had a long day. ${personalChatPrompts.support}`,
    `I had a long day.\n${personalChatPrompts.funFact}`,
    `I saw a message yesterday.\n\n“${personalChatPrompts.funFact}”`,
    `I had a long day.\n\n${personalChatPrompts.support} What do you think?`,
    "I had a long day.\n\nPlease share a fun fact.",
  ])("leaves ordinary chat and declines alone: %s", (request) => {
    expect(resolvePersonalChatModule(request, false)).toBeNull();
  });

  it("honors a request just to listen even when an offer was proposed", () => {
    expect(resolvePersonalChatModule("Please just listen.", true)).toBeNull();
  });

  it.each([
    ["Please just listen, I need a moment.", personalChatPrompts.funFact],
    ["Not now.\n\nI had a long day.", personalChatPrompts.support],
  ])(
    "honors an explicit decline before an appended shortcut: %s",
    (decline, prompt) => {
      expect(
        resolvePersonalChatModule(
          `${decline}${personalChatPromptParagraphSeparator}${prompt}`,
          true,
        ),
      ).toBeNull();
    },
  );
});

describe("Personal Chat To-do action routing", () => {
  const suggestion = {
    kind: "suggestion",
    title: "Take a short walk",
  } as const;
  const invite = { kind: "invite" } as const;

  it.each([
    personalTodoSuggestionRequest,
    "Could you suggest a small next step to add to my To-do list?",
    "可唔可以建議一個小活動加落我嘅 To-do list？",
  ])("accepts a validated title for this explicit request: %s", (request) => {
    expect(resolvePersonalTodoCandidate(request, suggestion, null)).toEqual(
      suggestion,
    );
    expect(resolvePersonalTodoCandidate(request, invite, null)).toBeNull();
  });

  it.each([
    ["幫我加一個去吃美食的Todo", "去吃美食"],
    ["可唔可以幫我加個去食好嘢嘅 To-do？", "去食好嘢"],
    ["請幫我把買牛奶加到我的待辦清單", "買牛奶"],
    ["Add buy milk to my to-do list", "buy milk"],
    ["Could you add Call my sister to my To-do list?", "Call my sister"],
  ])("preserves the one task named in a direct request: %s", (request, title) => {
    const exact = { kind: "suggestion", title } as const;
    expect(resolvePersonalTodoCandidate(request, exact, null)).toEqual(exact);
    expect(resolvePersonalTodoCandidate(request, suggestion, null)).toBeNull();
    expect(resolvePersonalTodoCandidate(request, invite, null)).toBeNull();
    expect(resolvePersonalTodoCandidate(request, null, null)).toBeNull();
    expect(
      resolvePersonalTodoCandidate(request, exact, "support_offer"),
    ).toBeNull();
  });

  it.each([
    ["What's on my to-do list?", "buy milk"],
    ["What did I add to my to-do list?", "buy milk"],
    ["Add a task to my to-do list", "a task"],
    ["I added buy milk to my to-do list yesterday", "buy milk"],
    ["“Add buy milk to my to-do list”", "buy milk"],
    ["Please don’t add buy milk to my to-do list", "buy milk"],
    ["我之前話幫我加一個去吃美食的Todo", "去吃美食"],
    ["「幫我加一個去吃美食的Todo」", "去吃美食"],
    ["唔好幫我加一個去吃美食的Todo", "去吃美食"],
    ["多久沒看我的Todo？", "去吃美食"],
    ["Could we talk about what a To-do list means?", "talk"],
  ])("does not route ordinary mentions to a save card: %s", (request, title) => {
    expect(
      resolvePersonalTodoCandidate(request, { kind: "suggestion", title }, null),
    ).toBeNull();
  });

  it.each([
    "No, thanks.",
    "Please just listen, I need a moment.",
    "I only want to talk.",
    "唔好建議活動，我淨係想傾下。",
  ])("suppresses both actions after a decline: %s", (request) => {
    expect(resolvePersonalTodoCandidate(request, suggestion, null)).toBeNull();
    expect(resolvePersonalTodoCandidate(request, invite, null)).toBeNull();
  });

  it("uses only the current human request and rejects invalid titles and competing modules", () => {
    expect(
      resolvePersonalTodoCandidate("Could we talk?", suggestion, null),
    ).toBeNull();
    expect(
      resolvePersonalTodoCandidate(
        `They said “${personalTodoSuggestionRequest}”`,
        suggestion,
        null,
      ),
    ).toBeNull();
    expect(
      resolvePersonalTodoCandidate("Today feels long.", invite, null),
    ).toEqual(invite);
    expect(
      resolvePersonalTodoCandidate(
        "Today feels long.",
        invite,
        "support_offer",
      ),
    ).toBeNull();
    for (const title of [" ", "foo\nbar", "x".repeat(161)]) {
      expect(
        resolvePersonalTodoCandidate(
          personalTodoSuggestionRequest,
          { ...suggestion, title },
          null,
        ),
      ).toBeNull();
    }
  });
});
