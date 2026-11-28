import { z } from "zod";

import {
  livingMemorySupportEnvelopeSchema,
  neutralLivingMemorySupportEnvelope,
} from "@/server/domain/living-memory/living-memory-support-envelope-policy";
import type { SupportEnvelopeSourceBundle } from "@/server/domain/living-memory/living-memory-support-envelope-source-policy";
import {
  livingMemorySupportEnvelopePolicyVersion,
  type LivingMemorySupportEnvelope,
} from "@/shared/contracts/living-memory-shared-personalization";

export const livingMemorySupportEnvelopeAdvisorContractVersion =
  "living_memory_support_envelope_advisor.v1" as const;

export const livingMemorySupportEnvelopeAdvisorTaskIds = [
  "participant_support_envelope_advisor",
  "relationship_support_envelope_advisor",
] as const;

export type LivingMemorySupportEnvelopeAdvisorTaskId =
  (typeof livingMemorySupportEnvelopeAdvisorTaskIds)[number];

export const livingMemorySupportEnvelopeAdvisorProhibitedEffects = [
  "create_evidence",
  "attribute_person",
  "diagnose",
  "decide_responsibility",
  "authorize_action",
  "disclose_source",
] as const;

const sourceAliasSchema = z.string().regex(/^support_input_0[1-8]$/);

const advisorEntrySchema = z
  .object({
    sourceAlias: sourceAliasSchema,
    statement: z.string().min(1).max(1_500),
    supportImplication: z.string().min(1).max(600),
  })
  .strict();

const advisorEntriesSchema = z
  .array(advisorEntrySchema)
  .min(1)
  .max(8)
  .superRefine((entries, context) => {
    const aliasesAreCanonical = entries.every(
      (entry, index) => entry.sourceAlias === sourceAlias(index),
    );
    const characters = entries.reduce(
      (total, entry) =>
        total + entry.statement.length + entry.supportImplication.length,
      0,
    );
    if (!aliasesAreCanonical) {
      context.addIssue({
        code: "custom",
        message: "Advisor source aliases must be canonical and ordered.",
      });
    }
    if (characters > 8_000) {
      context.addIssue({
        code: "custom",
        message: "Advisor source text exceeds the lane budget.",
      });
    }
  });

const requestConstraintsSchema = z
  .object({
    outputPolicyVersion: z.literal(livingMemorySupportEnvelopePolicyVersion),
    prohibitedEffects: z.tuple([
      z.literal("create_evidence"),
      z.literal("attribute_person"),
      z.literal("diagnose"),
      z.literal("decide_responsibility"),
      z.literal("authorize_action"),
      z.literal("disclose_source"),
    ]),
  })
  .strict();

const requestCommonShape = {
  contractVersion: z.literal(livingMemorySupportEnvelopeAdvisorContractVersion),
  purpose: z.literal("derive_non_evidence_support_envelope"),
  locale: z.literal("en"),
  entries: advisorEntriesSchema,
  constraints: requestConstraintsSchema,
} as const;

export const livingMemorySupportEnvelopeAdvisorRequestSchema =
  z.discriminatedUnion("taskId", [
    z
      .object({
        ...requestCommonShape,
        taskId: z.literal("participant_support_envelope_advisor"),
        inputRole: z.literal("participant_support_input"),
      })
      .strict(),
    z
      .object({
        ...requestCommonShape,
        taskId: z.literal("relationship_support_envelope_advisor"),
        inputRole: z.literal("relationship_support_input"),
      })
      .strict(),
  ]);

export type LivingMemorySupportEnvelopeAdvisorRequest = z.infer<
  typeof livingMemorySupportEnvelopeAdvisorRequestSchema
>;

export const livingMemorySupportEnvelopeAdvisorOutputSchema = z
  .object({
    contractVersion: z.literal(
      livingMemorySupportEnvelopeAdvisorContractVersion,
    ),
    outputType: z.literal("living_memory_support_envelope"),
    ...livingMemorySupportEnvelopeSchema.shape,
  })
  .strict();

export type LivingMemorySupportEnvelopeAdvisorOutput = z.infer<
  typeof livingMemorySupportEnvelopeAdvisorOutputSchema
>;

export type LivingMemorySupportEnvelopeAdvisor = Readonly<{
  advise: (
    request: LivingMemorySupportEnvelopeAdvisorRequest,
  ) => Promise<unknown>;
}>;

export type LivingMemorySupportEnvelopeAdvisorPreparation =
  | Readonly<{
      kind: "neutral";
      envelope: LivingMemorySupportEnvelope;
    }>
  | Readonly<{
      kind: "request";
      request: LivingMemorySupportEnvelopeAdvisorRequest;
    }>;

export type LivingMemorySupportEnvelopeAdvisorOutputResult =
  | Readonly<{
      kind: "valid";
      envelope: LivingMemorySupportEnvelope;
    }>
  | Readonly<{
      kind: "invalid";
      reason: "invalid_output";
    }>;

function assertBundleShape(bundle: SupportEnvelopeSourceBundle) {
  const participant = bundle.role === "participant_support_input";
  if (participant !== (bundle.ownerUserId !== null)) {
    throw new Error("Support-envelope advisor bundle ownership is invalid.");
  }
  if (
    bundle.selectedEntryCount !== bundle.entries.length ||
    bundle.eligibleEntryCount < bundle.selectedEntryCount ||
    bundle.omittedByBudgetCount !==
      bundle.eligibleEntryCount - bundle.selectedEntryCount ||
    bundle.neutral !== (bundle.entries.length === 0) ||
    (bundle.neutral && bundle.validThrough !== null) ||
    bundle.selectedCharacters !==
      bundle.entries.reduce(
        (total, entry) =>
          total + entry.statement.length + entry.supportImplication.length,
        0,
      )
  ) {
    throw new Error("Support-envelope advisor bundle content is invalid.");
  }
}

function sourceAlias(index: number) {
  return `support_input_${String(index + 1).padStart(2, "0")}`;
}

export function prepareLivingMemorySupportEnvelopeAdvisor(
  bundle: SupportEnvelopeSourceBundle,
): LivingMemorySupportEnvelopeAdvisorPreparation {
  assertBundleShape(bundle);

  if (bundle.neutral) {
    return Object.freeze({
      kind: "neutral",
      envelope: neutralLivingMemorySupportEnvelope,
    });
  }

  const task =
    bundle.role === "participant_support_input"
      ? {
          taskId: "participant_support_envelope_advisor" as const,
          inputRole: "participant_support_input" as const,
        }
      : {
          taskId: "relationship_support_envelope_advisor" as const,
          inputRole: "relationship_support_input" as const,
        };
  const parsed = livingMemorySupportEnvelopeAdvisorRequestSchema.safeParse({
    contractVersion: livingMemorySupportEnvelopeAdvisorContractVersion,
    ...task,
    purpose: "derive_non_evidence_support_envelope",
    locale: "en",
    entries: bundle.entries.map((entry, index) => ({
      sourceAlias: sourceAlias(index),
      statement: entry.statement,
      supportImplication: entry.supportImplication,
    })),
    constraints: {
      outputPolicyVersion: livingMemorySupportEnvelopePolicyVersion,
      prohibitedEffects: livingMemorySupportEnvelopeAdvisorProhibitedEffects,
    },
  });

  if (!parsed.success) {
    throw new Error("Support-envelope advisor request is invalid.");
  }

  parsed.data.entries.forEach((entry) => Object.freeze(entry));
  Object.freeze(parsed.data.entries);
  Object.freeze(parsed.data.constraints.prohibitedEffects);
  Object.freeze(parsed.data.constraints);
  const request = Object.freeze(parsed.data);

  return Object.freeze({ kind: "request", request });
}

export function parseLivingMemorySupportEnvelopeAdvisorOutput(
  output: unknown,
): LivingMemorySupportEnvelopeAdvisorOutputResult {
  const parsed =
    livingMemorySupportEnvelopeAdvisorOutputSchema.safeParse(output);
  if (!parsed.success) {
    return Object.freeze({ kind: "invalid", reason: "invalid_output" });
  }

  const value = {
    policyVersion: parsed.data.policyVersion,
    role: parsed.data.role,
    pacing: parsed.data.pacing,
    acknowledgementOrder: parsed.data.acknowledgementOrder,
    questionLoad: parsed.data.questionLoad,
    resolutionPressure: parsed.data.resolutionPressure,
    wordingDirectness: parsed.data.wordingDirectness,
  };
  return Object.freeze({
    kind: "valid",
    envelope: Object.freeze(livingMemorySupportEnvelopeSchema.parse(value)),
  });
}
