import { z } from "zod";

export const repairPlanFitPurpose = "repair_plan_candidate_fit_v1" as const;
export const repairPlanFitPublicEffectNoticeVersion =
  "repair_plan_fit_public_effect_notice_v1" as const;

export const repairPlanFitTimeValues = [
  "ten_minutes",
  "thirty_minutes",
  "more_than_thirty_minutes",
  "unknown",
] as const;
export const repairPlanFitPurchaseValues = [
  "no_purchase",
  "purchase_optional",
  "unknown",
] as const;
export const repairPlanFitParticipationValues = [
  "conversation",
  "shared_activity",
  "either",
  "unknown",
] as const;
export const repairPlanFitIntensityValues = [
  "light",
  "moderate",
  "unknown",
] as const;
export const repairPlanFitAccessValues = [
  "home",
  "local",
  "remote_async",
  "either",
  "unknown",
] as const;
export const repairPlanFitNoveltyValues = [
  "familiar",
  "small_new_idea",
  "no_preference",
] as const;

export const repairPlanSessionFitSchema = z
  .object({
    time: z.enum(repairPlanFitTimeValues),
    purchase: z.enum(repairPlanFitPurchaseValues),
    participation: z.enum(repairPlanFitParticipationValues),
    intensity: z.enum(repairPlanFitIntensityValues),
    access: z.enum(repairPlanFitAccessValues),
    novelty: z.enum(repairPlanFitNoveltyValues),
  })
  .strict();

export type RepairPlanSessionFit = z.infer<typeof repairPlanSessionFitSchema>;

export const repairPlanFitDispositionSchema = z.discriminatedUnion(
  "disposition",
  [
    z
      .object({
        disposition: z.literal("use_general_set"),
        fit: z.null(),
      })
      .strict(),
    z
      .object({
        disposition: z.literal("use_fit"),
        fit: repairPlanSessionFitSchema,
      })
      .strict(),
  ],
);

export type RepairPlanFitDisposition = z.infer<
  typeof repairPlanFitDispositionSchema
>;

const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

export const repairPlanSharedDependencySchema = z
  .object({
    sourceId: z
      .string()
      .min(1)
      .max(96)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/),
    sourceVersion: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    contentHash: sha256Schema,
  })
  .strict();

export type RepairPlanSharedDependency = z.infer<
  typeof repairPlanSharedDependencySchema
>;

export const repairPlanCandidateSelectionInputSchema = z
  .object({
    portfolioSlot: z.enum(["initial", "single_alternative"]),
    sharedDependencies: z
      .array(repairPlanSharedDependencySchema)
      .min(1)
      .max(32),
    participantDispositions: z.tuple([
      repairPlanFitDispositionSchema,
      repairPlanFitDispositionSchema,
    ]),
    priorCandidateIds: z.array(z.string().min(1).max(96)).max(3),
  })
  .strict()
  .superRefine((input, context) => {
    if (
      input.portfolioSlot === "initial" &&
      input.priorCandidateIds.length !== 0
    ) {
      context.addIssue({
        code: "custom",
        message: "Initial selection cannot receive prior candidate IDs.",
        path: ["priorCandidateIds"],
      });
    }
    if (
      input.portfolioSlot === "single_alternative" &&
      input.priorCandidateIds.length < 2
    ) {
      context.addIssue({
        code: "custom",
        message:
          "The single alternative requires the exact prior public portfolio.",
        path: ["priorCandidateIds"],
      });
    }
    if (
      new Set(input.priorCandidateIds).size !== input.priorCandidateIds.length
    ) {
      context.addIssue({
        code: "custom",
        message: "Prior candidate IDs must be unique.",
        path: ["priorCandidateIds"],
      });
    }
    const dependencyIdentities = input.sharedDependencies.map(
      (dependency) => `${dependency.sourceId}:v${dependency.sourceVersion}`,
    );
    if (new Set(dependencyIdentities).size !== dependencyIdentities.length) {
      context.addIssue({
        code: "custom",
        message: "Shared dependency identities must be unique.",
        path: ["sharedDependencies"],
      });
    }
  });

export type RepairPlanCandidateSelectionInput = z.infer<
  typeof repairPlanCandidateSelectionInputSchema
>;
