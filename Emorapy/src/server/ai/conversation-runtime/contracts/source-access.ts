import { z } from "zod";

import type {
  ContextSnapshot,
  ScopeProjection,
} from "@/server/ai/conversation-runtime/contracts/context";
import {
  sourceRefSchema,
  turnIdentitySchema,
} from "@/server/ai/conversation-runtime/contracts/turn";

const idSchema = z.string().min(1);
const decimalStringSchema = z.string().regex(/^(0|[1-9][0-9]*)$/);
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);

export const canonicalSourceMetadataSchema = z
  .object({
    ref: sourceRefSchema,
    epoch: decimalStringSchema,
    publication: z.enum([
      "human_committed",
      "assistant_published",
      "not_published",
    ]),
    provenance: z.enum(["native", "legacy_unknown"]),
    eligibility: z.enum(["eligible", "excluded", "unavailable"]),
  })
  .strict();

const authorityViewParticipantsSchema = z
  .array(idSchema)
  .superRefine((participants, context) => {
    for (let index = 1; index < participants.length; index += 1) {
      const previous = participants[index - 1];
      const current = participants[index];
      if (
        previous === undefined ||
        current === undefined ||
        previous >= current
      ) {
        context.addIssue({
          code: "custom",
          path: [index],
          message:
            "Source authority view participants must be unique and sorted.",
        });
      }
    }
  });

export const canonicalSourceAuthorityViewSchema = z
  .object({
    schemaVersion: z.literal("source_authority_view/1"),
    threadId: idSchema,
    mode: z.enum(["personal", "shared"]),
    epoch: decimalStringSchema,
    ownerId: idSchema.nullable(),
    relationshipId: idSchema.nullable(),
    participants: authorityViewParticipantsSchema,
    authority: turnIdentitySchema.shape.authority,
    domainAuthorityDigest: digestSchema,
    availableThroughSeq: decimalStringSchema,
    completeness: z.enum(["complete", "partial"]),
    sources: z.array(canonicalSourceMetadataSchema),
  })
  .strict();

export const canonicalSourceInspectInputSchema = z
  .object({
    principalId: idSchema,
    turn: turnIdentitySchema,
  })
  .strict();

export const canonicalSourceInspectResultSchema = z.discriminatedUnion(
  "status",
  [
    z
      .object({
        status: z.literal("available"),
        view: canonicalSourceAuthorityViewSchema,
      })
      .strict(),
    z.object({ status: z.literal("denied") }).strict(),
    z
      .object({ status: z.literal("unavailable"), reason: z.string().min(1) })
      .strict(),
  ],
);

export const canonicalSourceReadContentsInputSchema = z
  .object({
    principalId: idSchema,
    turn: turnIdentitySchema,
    expectedViewDigest: digestSchema,
    refs: z.array(sourceRefSchema),
  })
  .strict();

const canonicalSourceReadItemSchema = z
  .object({ ref: sourceRefSchema, content: z.string() })
  .strict();

export const canonicalSourceReadContentsResultSchema = z.discriminatedUnion(
  "status",
  [
    z
      .object({
        status: z.literal("read"),
        viewDigest: digestSchema,
        items: z.array(canonicalSourceReadItemSchema),
      })
      .strict(),
    z.object({ status: z.literal("changed") }).strict(),
    z.object({ status: z.literal("denied") }).strict(),
    z
      .object({ status: z.literal("unavailable"), reason: z.string().min(1) })
      .strict(),
  ],
);

export type CanonicalSourceMetadata = z.infer<
  typeof canonicalSourceMetadataSchema
>;
export type CanonicalSourceAuthorityView = z.infer<
  typeof canonicalSourceAuthorityViewSchema
>;
export type CanonicalSourceInspectInput = z.infer<
  typeof canonicalSourceInspectInputSchema
>;
export type CanonicalSourceInspectResult = z.infer<
  typeof canonicalSourceInspectResultSchema
>;
export type CanonicalSourceReadContentsInput = z.infer<
  typeof canonicalSourceReadContentsInputSchema
>;
export type CanonicalSourceReadContentsResult = z.infer<
  typeof canonicalSourceReadContentsResultSchema
>;

export type CanonicalSourceReadPort = Readonly<{
  inspect: (
    input: CanonicalSourceInspectInput,
  ) => Promise<CanonicalSourceInspectResult>;
  readContents: (
    input: CanonicalSourceReadContentsInput,
  ) => Promise<CanonicalSourceReadContentsResult>;
}>;

export const canonicalSourceReadInputSchema = z
  .object({
    principalId: idSchema,
    turn: turnIdentitySchema,
    scopeId: idSchema,
  })
  .strict();

export type CanonicalSourceReadInput = z.infer<
  typeof canonicalSourceReadInputSchema
>;

export const canonicalSourceReadUnavailableReasonSchema = z.enum([
  "invalid_input",
  "invalid_view",
  "incomplete_view",
  "authority_unavailable",
  "authority_changed",
  "source_changed",
  "read_failed",
]);

export type CanonicalSourceReadUnavailableReason = z.infer<
  typeof canonicalSourceReadUnavailableReasonSchema
>;

export type CanonicalSourceReadResult =
  | Readonly<{
      status: "allowed";
      scope: ScopeProjection;
      messages: ContextSnapshot["messages"];
      readStamp: Readonly<{ viewDigest: string; readThroughSeq: string }>;
      excludedCount: number;
    }>
  | Readonly<{ status: "denied" }>
  | Readonly<{
      status: "unavailable";
      reason: CanonicalSourceReadUnavailableReason;
    }>;
