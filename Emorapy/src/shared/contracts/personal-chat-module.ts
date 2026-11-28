export const personalChatModules = [
  "fun_fact",
  "support_offer",
  "support_area_selection",
  "england_support",
] as const;

export type PersonalChatModule = (typeof personalChatModules)[number];
