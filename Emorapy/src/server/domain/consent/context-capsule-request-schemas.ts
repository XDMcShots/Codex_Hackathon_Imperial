import { z } from "zod";

import { capsuleClaimTypes } from "@/shared/contracts/context-capsule";

const sourceItemIds = z
  .array(z.string().uuid())
  .min(1)
  .max(12)
  .refine((items) => new Set(items).size === items.length, {
    message: "Selected source items must be unique.",
  });
const exactText = z.string().trim().min(1).max(1_500);
const claimType = z.enum(capsuleClaimTypes);

export const generateContextCapsuleRequestSchema = z
  .object({
    expectedCaseVersion: z.number().int().positive(),
    sourceItemIds,
  })
  .strict();

export const createHumanContextCapsuleRequestSchema = z
  .object({
    expectedCaseVersion: z.number().int().positive(),
    sourceItemIds,
    exactText,
    claimType,
  })
  .strict();

export const editContextCapsuleRequestSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    exactText,
    claimType,
  })
  .strict();

export const decideContextCapsuleRequestSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    action: z.enum(["approve", "reject", "withdraw"]),
  })
  .strict();
