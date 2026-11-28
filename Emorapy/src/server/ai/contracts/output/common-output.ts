import { z } from "zod";

import { proposedActionIds } from "@/server/ai/contracts/task-registry";

export const outputSourceIdSchema = z
  .string()
  .min(1)
  .max(96)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);

export const commonOutputShape = {
  schemaVersion: z.literal("1"),
  userVisibleText: z.string().min(1).max(8_000),
  sourceIds: z.array(outputSourceIdSchema).max(32),
  uncertainties: z.array(z.string().min(1).max(500)).max(12),
  proposedActions: z.array(z.enum(proposedActionIds)).max(8).optional(),
  safetyCheckRequested: z.boolean(),
};

export const claimTypeSchema = z.enum([
  "observation",
  "interpretation",
  "feeling",
  "need",
  "goal",
  "unknown",
]);

export const effectFieldsShape = {
  audience: z.enum(["self", "case_participants"]),
  purpose: z.string().min(1).max(96),
  scope: z.string().min(1).max(96),
  duration: z.string().min(1).max(96),
  expectedEffect: z.string().min(1).max(300),
};
