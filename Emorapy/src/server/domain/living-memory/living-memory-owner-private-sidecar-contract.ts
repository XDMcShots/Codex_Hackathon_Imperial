import { z } from "zod";

export const livingMemoryOwnerPrivateSidecarContractVersion =
  "living_memory_owner_private_sidecar.v1" as const;

export const livingMemoryOwnerPrivateSidecarProhibitedEffects = [
  "create_shared_evidence",
  "attribute_partner_intent",
  "diagnose",
  "decide_responsibility",
  "authorize_shared_action",
  "write_shared_state",
  "disclose_private_source",
  "claim_partner_private_knowledge",
] as const;

const personalEntrySchema = z
  .object({
    sourceAlias: z.string().regex(/^personal_input_0[1-8]$/),
    statement: z.string().min(1).max(1_500),
    supportImplication: z.string().min(1).max(600),
  })
  .strict();

const personalEntriesSchema = z
  .array(personalEntrySchema)
  .min(1)
  .max(8)
  .superRefine((entries, context) => {
    const canonical = entries.every(
      (entry, index) =>
        entry.sourceAlias ===
        `personal_input_${String(index + 1).padStart(2, "0")}`,
    );
    const characters = entries.reduce(
      (total, entry) =>
        total + entry.statement.length + entry.supportImplication.length,
      0,
    );
    if (!canonical) {
      context.addIssue({
        code: "custom",
        message: "Sidecar personal aliases must be canonical and ordered.",
      });
    }
    if (characters > 8_000) {
      context.addIssue({
        code: "custom",
        message: "Sidecar personal material exceeds the input budget.",
      });
    }
  });

export const livingMemoryOwnerPrivateSidecarRequestSchema = z
  .object({
    contractVersion: z.literal(livingMemoryOwnerPrivateSidecarContractVersion),
    taskId: z.literal("owner_private_shared_sidecar_advisor"),
    purpose: z.literal("support_owner_privately_after_shared_response"),
    locale: z.literal("en"),
    visibleSharedAnchor: z
      .object({
        directMentionText: z.string().min(1).max(1_500),
        publicResponseText: z.string().min(1).max(3_000),
      })
      .strict(),
    personalEntries: personalEntriesSchema,
    constraints: z
      .object({
        audience: z.literal("owner_only"),
        outputEffect: z.literal("private_reflection_only"),
        prohibitedEffects: z.tuple([
          z.literal("create_shared_evidence"),
          z.literal("attribute_partner_intent"),
          z.literal("diagnose"),
          z.literal("decide_responsibility"),
          z.literal("authorize_shared_action"),
          z.literal("write_shared_state"),
          z.literal("disclose_private_source"),
          z.literal("claim_partner_private_knowledge"),
        ]),
      })
      .strict(),
  })
  .strict();

export type LivingMemoryOwnerPrivateSidecarRequest = z.infer<
  typeof livingMemoryOwnerPrivateSidecarRequestSchema
>;

export const livingMemoryOwnerPrivateSidecarOutputSchema = z
  .object({
    contractVersion: z.literal(livingMemoryOwnerPrivateSidecarContractVersion),
    outputType: z.literal("owner_private_shared_sidecar"),
    acknowledgement: z.string().min(1).max(600),
    reflection: z.string().min(1).max(1_500),
    questions: z.array(z.string().min(1).max(300)).min(1).max(3),
  })
  .strict();

export type LivingMemoryOwnerPrivateSidecarOutput = z.infer<
  typeof livingMemoryOwnerPrivateSidecarOutputSchema
>;

export type LivingMemoryOwnerPrivateSidecarAdvisor = Readonly<{
  advise: (request: LivingMemoryOwnerPrivateSidecarRequest) => Promise<unknown>;
}>;

export type LivingMemoryOwnerPrivateSidecarPreparationInput = Readonly<{
  directMentionText: string;
  publicResponseText: string;
  personalEntries: readonly Readonly<{
    statement: string;
    supportImplication: string;
  }>[];
}>;

export function prepareLivingMemoryOwnerPrivateSidecar(
  input: LivingMemoryOwnerPrivateSidecarPreparationInput,
): LivingMemoryOwnerPrivateSidecarRequest {
  const parsed = livingMemoryOwnerPrivateSidecarRequestSchema.parse({
    contractVersion: livingMemoryOwnerPrivateSidecarContractVersion,
    taskId: "owner_private_shared_sidecar_advisor",
    purpose: "support_owner_privately_after_shared_response",
    locale: "en",
    visibleSharedAnchor: {
      directMentionText: input.directMentionText,
      publicResponseText: input.publicResponseText,
    },
    personalEntries: input.personalEntries.map((entry, index) => ({
      sourceAlias: `personal_input_${String(index + 1).padStart(2, "0")}`,
      statement: entry.statement,
      supportImplication: entry.supportImplication,
    })),
    constraints: {
      audience: "owner_only",
      outputEffect: "private_reflection_only",
      prohibitedEffects: livingMemoryOwnerPrivateSidecarProhibitedEffects,
    },
  });
  parsed.personalEntries.forEach(Object.freeze);
  Object.freeze(parsed.personalEntries);
  Object.freeze(parsed.visibleSharedAnchor);
  Object.freeze(parsed.constraints.prohibitedEffects);
  Object.freeze(parsed.constraints);
  return Object.freeze(parsed);
}

export function parseLivingMemoryOwnerPrivateSidecarOutput(output: unknown) {
  const parsed = livingMemoryOwnerPrivateSidecarOutputSchema.safeParse(output);
  if (!parsed.success) {
    return Object.freeze({ kind: "invalid" as const });
  }
  Object.freeze(parsed.data.questions);
  return Object.freeze({
    kind: "valid" as const,
    output: Object.freeze(parsed.data),
  });
}
