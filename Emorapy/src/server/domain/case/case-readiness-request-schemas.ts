import { z } from "zod";

export const caseReadinessCommandSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("mark_ready"),
      expectedReadinessVersion: z.number().int().nonnegative(),
      expectedPreparationVersion: z.number().int().positive(),
    })
    .strict(),
  z
    .object({
      action: z.literal("return_to_preparation"),
      expectedReadinessVersion: z.number().int().positive(),
    })
    .strict(),
]);
