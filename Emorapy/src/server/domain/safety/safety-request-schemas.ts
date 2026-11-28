import { z } from "zod";

const versionSchema = z.number().int().positive();

export const openSafetyCheckRequestSchema = z
  .object({ expectedCaseVersion: versionSchema })
  .strict();

export const safetyCheckActionRequestSchema = z
  .object({
    expectedCheckVersion: versionSchema,
    expectedCaseVersion: versionSchema,
    action: z.enum(["activate_hold", "dismiss"]),
  })
  .strict();
