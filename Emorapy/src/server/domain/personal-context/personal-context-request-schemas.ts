import { z } from "zod";

export const createPersonalContextItemRequestSchema = z.discriminatedUnion(
  "kind",
  [
    z
      .object({
        kind: z.literal("response_length"),
        value: z.enum(["concise", "balanced", "detailed"]),
      })
      .strict(),
    z
      .object({
        kind: z.literal("directness"),
        value: z.enum(["gentle", "balanced", "direct"]),
      })
      .strict(),
    z
      .object({
        kind: z.literal("pacing"),
        value: z.enum([
          "one_step_at_a_time",
          "standard",
          "space_before_suggestions",
        ]),
      })
      .strict(),
    z
      .object({
        kind: z.literal("question_style"),
        value: z.enum(["exploratory", "practical", "mixed"]),
      })
      .strict(),
    z
      .object({
        kind: z.literal("support_mode"),
        value: z.enum(["listen_first", "clarify_first", "options_first"]),
      })
      .strict(),
  ],
);

const preferenceValueSchema = z.enum([
  "concise",
  "balanced",
  "detailed",
  "gentle",
  "direct",
  "one_step_at_a_time",
  "standard",
  "space_before_suggestions",
  "exploratory",
  "practical",
  "mixed",
  "listen_first",
  "clarify_first",
  "options_first",
]);

export const changePersonalContextItemRequestSchema = z.discriminatedUnion(
  "action",
  [
    z
      .object({
        action: z.literal("correct"),
        expectedVersion: z.number().int().positive(),
        value: preferenceValueSchema,
      })
      .strict(),
    z
      .object({
        action: z.literal("withdraw"),
        expectedVersion: z.number().int().positive(),
      })
      .strict(),
    z
      .object({
        action: z.literal("reactivate"),
        expectedVersion: z.number().int().positive(),
        value: preferenceValueSchema,
      })
      .strict(),
  ],
);
