export const neutralTopicOptions = [
  "A plan that changed",
  "A communication difficulty",
  "A shared responsibility",
  "A boundary or expectation",
  "A decision we need to revisit",
  "Something we want to understand together",
] as const;

export type NeutralTopic = (typeof neutralTopicOptions)[number];

export function isNeutralTopic(value: string): value is NeutralTopic {
  return (neutralTopicOptions as readonly string[]).includes(value);
}
