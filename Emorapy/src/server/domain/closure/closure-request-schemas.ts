import { z } from "zod";

export const closeCaseRequestSchema = z
  .object({
    expectedCaseVersion: z.number().int().positive(),
  })
  .strict();
