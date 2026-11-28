import { z } from "zod";

import { structuredReflectionItemTypes } from "@/shared/contracts/structured-reflection";

const itemType = z.enum(structuredReflectionItemTypes);
const content = z.string().trim().min(1).max(1_000);
const uncertaintyLabel = z.enum(["direct", "tentative", "unknown"]);

export const generateStructuredReflectionRequestSchema = z
  .object({
    expectedCaseVersion: z.number().int().positive(),
  })
  .strict();

export const addStructuredReflectionItemRequestSchema = z
  .object({
    expectedCaseVersion: z.number().int().positive(),
    itemType,
    content,
    uncertaintyLabel,
  })
  .strict();

export const decideStructuredReflectionItemRequestSchema = z.discriminatedUnion(
  "action",
  [
    z
      .object({
        action: z.literal("confirm"),
        expectedVersion: z.number().int().positive(),
      })
      .strict(),
    z
      .object({
        action: z.literal("reject"),
        expectedVersion: z.number().int().positive(),
      })
      .strict(),
    z
      .object({
        action: z.literal("mark_uncertain"),
        expectedVersion: z.number().int().positive(),
        uncertaintyLabel: z.enum(["tentative", "unknown"]),
      })
      .strict(),
    z
      .object({
        action: z.literal("correct"),
        expectedVersion: z.number().int().positive(),
        itemType,
        content,
        uncertaintyLabel,
        confirmationStatus: z.enum(["confirmed", "uncertain"]),
      })
      .strict(),
  ],
);

export type DecideStructuredReflectionItemInput = z.infer<
  typeof decideStructuredReflectionItemRequestSchema
>;
