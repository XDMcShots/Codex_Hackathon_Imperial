import { z } from "zod";

import {
  canonicalDigest,
  sha256Schema,
} from "@/server/ai/contracts/model-input-vnext-primitives";
import {
  sharedAiSourceTimeCompatibilityRevision,
  sharedAiSourceTimeSelectorRevision,
} from "@/server/config/shared-ai-source-time-environment";

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    if (!Object.isFrozen(value)) Object.freeze(value);
  }
  return value;
}

const identitySchema = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const instantSchema = z.string().datetime({ offset: true });

export const sharedExactLongHistoryAuthorityVersion =
  "shared_exact_long_history_authority.v1" as const;
export const sharedExactLongHistoryParticipantSlots = [
  "participant_slot_1",
  "participant_slot_2",
] as const;
export const sharedExactLongHistoryParticipantSlotSchema = z.enum(
  sharedExactLongHistoryParticipantSlots,
);

export type SharedExactLongHistoryParticipantSlot = z.infer<
  typeof sharedExactLongHistoryParticipantSlotSchema
>;

const retrospectiveRangeSchema = z
  .object({
    fromSequence: z.number().int().positive(),
    throughSequence: z.number().int().positive(),
  })
  .strict();

const unsignedAuthorityBaseSchema = z
  .object({
    caseScopeDigest: sha256Schema,
    roomAuthorityVersion: z.number().int().positive(),
    participantSetVersion: z.number().int().positive(),
    participantSetDigest: sha256Schema,
    participantSlotAssignmentDigest: sha256Schema,
    sourceTimeCompatibilityRevision: z.literal(
      sharedAiSourceTimeCompatibilityRevision,
    ),
    sourceTimeSelectorRevision: z.literal(sharedAiSourceTimeSelectorRevision),
    charterId: identitySchema,
    charterVersion: z.number().int().positive(),
    proposalHash: sha256Schema,
    bilateralDecisionDigest: sha256Schema,
    purpose: z.literal("shared_conversation"),
    taskId: z.literal("AI-SHR-CONVERSE-001"),
    prospectiveStartSequence: z.number().int().positive(),
    retrospectiveRange: retrospectiveRangeSchema.nullable(),
    eligibleSourceSetDigest: sha256Schema,
    eligibleSourceCount: z.number().int().positive(),
    capabilityRevision: z.number().int().positive(),
    effectiveAt: instantSchema,
    expiresAt: instantSchema.nullable(),
    state: z.literal("effective"),
  })
  .strict();

const unsignedAuthoritySchema = unsignedAuthorityBaseSchema.superRefine(
  (authority, context) => {
    if (
      authority.retrospectiveRange &&
      (authority.retrospectiveRange.fromSequence >
        authority.retrospectiveRange.throughSequence ||
        authority.retrospectiveRange.throughSequence >=
          authority.prospectiveStartSequence)
    ) {
      context.addIssue({
        code: "custom",
        path: ["retrospectiveRange"],
        message:
          "Retrospective authority must be ordered and precede prospective authority.",
      });
    }
    if (
      authority.expiresAt !== null &&
      Date.parse(authority.expiresAt) <= Date.parse(authority.effectiveAt)
    ) {
      context.addIssue({
        code: "custom",
        path: ["expiresAt"],
        message:
          "Long-history authority expiry must follow its effective time.",
      });
    }
  },
);

export type SharedExactLongHistoryAuthorityInput = z.input<
  typeof unsignedAuthoritySchema
>;

const authorityEnvelopeBaseSchema = unsignedAuthorityBaseSchema.extend({
  authorityVersion: z.literal(sharedExactLongHistoryAuthorityVersion),
  authorityDigest: sha256Schema,
});

function authorityDigestFields(
  authority: z.output<typeof unsignedAuthoritySchema>,
) {
  return {
    authorityVersion: sharedExactLongHistoryAuthorityVersion,
    ...authority,
  };
}

export const sharedExactLongHistoryAuthorityEnvelopeSchema =
  authorityEnvelopeBaseSchema.superRefine((authority, context) => {
    const {
      authorityVersion: _version,
      authorityDigest,
      ...unsigned
    } = authority;
    void _version;
    const parsed = unsignedAuthoritySchema.safeParse(unsigned);
    if (
      !parsed.success ||
      authorityDigest !== canonicalDigest(authorityDigestFields(parsed.data))
    ) {
      context.addIssue({
        code: "custom",
        path: ["authorityDigest"],
        message: "Long-history authority digest does not match its envelope.",
      });
    }
  });

export type SharedExactLongHistoryAuthorityEnvelope = z.infer<
  typeof sharedExactLongHistoryAuthorityEnvelopeSchema
>;

export function buildSharedExactLongHistoryAuthorityEnvelope(
  rawAuthority: SharedExactLongHistoryAuthorityInput,
): SharedExactLongHistoryAuthorityEnvelope {
  const authority = unsignedAuthoritySchema.parse(rawAuthority);
  return deepFreeze(
    sharedExactLongHistoryAuthorityEnvelopeSchema.parse({
      authorityVersion: sharedExactLongHistoryAuthorityVersion,
      ...authority,
      authorityDigest: canonicalDigest(authorityDigestFields(authority)),
    }),
  );
}
