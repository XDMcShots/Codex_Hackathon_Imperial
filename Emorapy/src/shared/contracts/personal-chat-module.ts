export const personalChatModules = [
  "fun_fact",
  "support_offer",
  "support_area_selection",
  "england_support",
] as const;

export type PersonalChatModule = (typeof personalChatModules)[number];

export const personalChatPrompts = {
  support: "Show me human support options.",
  funFact: "Could you share a fun fact?",
} as const;

export const personalChatPromptParagraphSeparator = "\n\n";
