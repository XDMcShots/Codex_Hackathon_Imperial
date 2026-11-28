import { z } from "zod";

import type { ActivityCatalogCandidate } from "@/server/domain/room/activity-catalog";
import { ApplicationError } from "@/shared/contracts/application-error";
import type { RepairPlanDraftContent } from "@/shared/contracts/repair-plan-design";

export const repairPlanActivityCandidateSchema = z
  .object({
    id: z.string().min(1).max(80),
    version: z.literal(1),
    title: z.string().min(1),
    description: z.string().min(1),
    repairPurpose: z.string().min(1),
    conversationStructure: z.string().min(1),
    duration: z.string().min(1),
    costBand: z.string().min(1),
    locationMode: z.string().min(1),
    accessibility: z.string().min(1),
    preparation: z.array(z.string().min(1)),
    cancellationRule: z.string().min(1),
    evidenceLimitation: z.string().min(1),
  })
  .strict();

export const repairPlanDraftContentSchema = z
  .object({
    objective: z.string().min(1),
    actionSequence: z.array(z.string().min(1)).min(1).max(8),
    voluntaryRoles: z
      .array(
        z
          .object({
            participantUserId: z.string().uuid(),
            action: z.string().min(1),
          })
          .strict(),
      )
      .length(2),
    timeBand: z.string().min(1),
    locationMode: z.string().min(1),
    stopCondition: z.string().min(1),
    fallback: z.string().min(1),
    reviewCondition: z.string().min(1),
    evidenceLimitation: z.string().min(1),
  })
  .strict();

export function parseRepairPlanCandidates(
  value: unknown,
): readonly ActivityCatalogCandidate[] {
  const parsed = z
    .array(repairPlanActivityCandidateSchema)
    .min(2)
    .max(3)
    .safeParse(value);
  if (!parsed.success) throw new ApplicationError("internal_failure");
  const ids = new Set(parsed.data.map((candidate) => candidate.id));
  if (ids.size !== parsed.data.length) {
    throw new ApplicationError("internal_failure");
  }
  return parsed.data;
}

export function parseRepairPlanDraftContent(
  value: unknown,
): RepairPlanDraftContent {
  const parsed = repairPlanDraftContentSchema.safeParse(value);
  if (!parsed.success) throw new ApplicationError("internal_failure");
  return parsed.data;
}
