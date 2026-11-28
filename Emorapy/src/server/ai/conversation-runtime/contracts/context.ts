import { z } from "zod";

import {
  isWellFormedUnicode,
  sha256Schema,
  sha256Utf8,
} from "@/server/ai/contracts/model-input-vnext-primitives";
import { caseBriefSchema } from "@/server/ai/conversation-runtime/contracts/case";
import { personalInterviewOutputFormatName } from "@/shared/contracts/personal-interview";
import { sourceRefSchema } from "@/server/ai/conversation-runtime/contracts/turn";
import { livingMemoryRoomSupportPolicySchema } from "@/server/domain/living-memory/living-memory-support-envelope-policy";
import {
  privateMemoryClaimTypes,
  sharedMemoryContextLimit,
} from "@/shared/contracts/memory";
import { sharedFixedPreferencesPolicySchema } from "@/shared/contracts/shared-fixed-preferences";
import { personalProfileNoteSchema } from "@/shared/contracts/profile-chat";
import { personalWorkspaceExcerptSchema } from "@/shared/contracts/workspace-chat";

const idSchema = z.string().min(1);
const decimalStringSchema = z.string().regex(/^(0|[1-9][0-9]*)$/);
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const relationshipSupportPolicySchema = z.discriminatedUnion("policyVersion", [
  livingMemoryRoomSupportPolicySchema,
  sharedFixedPreferencesPolicySchema,
]);
const positiveSafeIntegerSchema = z
  .number()
  .int()
  .positive()
  .refine(Number.isSafeInteger);
const profileRevisionSchema = z.union([
  decimalStringSchema,
  z.string().regex(/^sha256:[a-f0-9]{64}$/),
]);
const safeNonnegativeIntegerSchema = z
  .number()
  .int()
  .nonnegative()
  .refine(Number.isSafeInteger);

function hasAtMostUnicodeCodePoints(value: string, maximum: number): boolean {
  let count = 0;
  const iterator = value[Symbol.iterator]();
  for (let next = iterator.next(); !next.done; next = iterator.next()) {
    count += 1;
    if (count > maximum) return false;
  }
  return true;
}

const profileEntrySchema = z
  .object({
    entryId: idSchema,
    revision: decimalStringSchema,
    kind: z.enum(["fact", "preference"]),
    value: z.string(),
    evidenceRefs: z.array(sourceRefSchema),
    status: z.enum(["user_stated", "user_confirmed", "disputed"]),
    sharingPolicyRef: idSchema,
  })
  .strict();

const profileProjectionSchema = z
  .object({
    ownerId: idSchema,
    profileRevision: profileRevisionSchema,
    policyRevision: decimalStringSchema,
    entries: z.array(profileEntrySchema),
  })
  .strict();

const profilePolicyRevisionSchema = z
  .object({ ownerId: idSchema, revision: decimalStringSchema })
  .strict();

const scopeAuthorityRevisionsSchema = z
  .object({
    membership: decimalStringSchema,
    eligibility: decimalStringSchema,
    profilePolicies: z.array(profilePolicyRevisionSchema),
  })
  .strict()
  .superRefine((authority, context) => {
    const owners = authority.profilePolicies.map(({ ownerId }) => ownerId);
    if (new Set(owners).size !== owners.length) {
      context.addIssue({
        code: "custom",
        path: ["profilePolicies"],
        message: "Profile policy owners must be unique.",
      });
    }
  });

export const privateMemoryProjectionSchema = z
  .object({
    schemaVersion: z.literal("private_memory/1"),
    id: idSchema,
    version: positiveSafeIntegerSchema,
    ownerId: idSchema,
    purpose: z.literal("future_private_support"),
    claimType: z.enum(privateMemoryClaimTypes),
    exactText: z.string().min(1).refine(isWellFormedUnicode),
    contentHash: sha256Schema,
    sharingPolicyRef: z.literal("private_memory_owner_only_v1"),
    status: z.literal("owner_approved"),
  })
  .strict();

export type PrivateMemoryProjection = z.infer<
  typeof privateMemoryProjectionSchema
>;

export const sharedCaseMemoryProjectionSchema = z
  .object({
    schemaVersion: z.literal("shared_case_memory/1"),
    itemId: idSchema,
    itemVersion: positiveSafeIntegerSchema,
    approvalReceiptId: idSchema,
    caseId: idSchema,
    relationshipId: idSchema,
    authorUserId: idSchema,
    expiresAt: z.string().datetime({ offset: false }),
    exactText: z.string().min(1).refine(isWellFormedUnicode),
    contentHash: sha256Schema,
    purpose: z.literal("repair_conversation"),
  })
  .strict()
  .superRefine((projection, context) => {
    if (!hasAtMostUnicodeCodePoints(projection.exactText, 1_500)) {
      context.addIssue({
        code: "custom",
        path: ["exactText"],
        message: "Shared Case Memory text exceeds its persisted length limit.",
      });
    }
    if (sha256Utf8(projection.exactText) !== projection.contentHash) {
      context.addIssue({
        code: "custom",
        path: ["contentHash"],
        message: "Shared Case Memory content hash does not match its text.",
      });
    }
  });

export type SharedCaseMemoryProjection = z.infer<
  typeof sharedCaseMemoryProjectionSchema
>;

const sharedCaseMemoryProjectionsSchema = z
  .array(sharedCaseMemoryProjectionSchema)
  .max(sharedMemoryContextLimit)
  .superRefine((projections, context) => {
    for (let index = 1; index < projections.length; index += 1) {
      const previous = projections[index - 1]?.itemId;
      const current = projections[index]?.itemId;
      if (
        previous === undefined ||
        current === undefined ||
        previous >= current
      ) {
        context.addIssue({
          code: "custom",
          path: [index, "itemId"],
          message: "Shared Case Memory items must be unique and sorted by id.",
        });
      }
    }
  });

const privateMemoryProjectionsSchema = z
  .array(privateMemoryProjectionSchema)
  .superRefine((memories, context) => {
    const ids = memories.map(({ id }) => id);
    if (new Set(ids).size !== ids.length) {
      context.addIssue({
        code: "custom",
        path: [],
        message: "Memory projection ids must be unique.",
      });
    }
  });

export const scopeProjectionSchema = z
  .object({
    schemaVersion: z.literal("scope/1"),
    scopeId: idSchema,
    threadId: idSchema,
    epoch: decimalStringSchema,
    audience: z.array(idSchema),
    relationshipId: idSchema.nullable(),
    purpose: z.enum([
      "conversation",
      "compaction",
      "case_maintenance",
      "retrieval",
    ]),
    authorityRevisions: scopeAuthorityRevisionsSchema,
    profileProjections: z.array(profileProjectionSchema),
    memoryProjections: privateMemoryProjectionsSchema.optional(),
    personalProfileNote: personalProfileNoteSchema.optional(),
    personalWorkspaceExcerpt: personalWorkspaceExcerptSchema.optional(),
    personalTodoRead: z.literal(true).optional(),
    sharedCaseMemory: sharedCaseMemoryProjectionsSchema.optional(),
    relationshipSupportPolicyDigest: digestSchema.optional(),
    relationshipSupportPolicy: relationshipSupportPolicySchema.optional(),
    result: z.enum(["allowed", "denied", "unavailable"]),
    reason: z.string().min(1).optional(),
    dependencyRefs: z.array(sourceRefSchema),
    scopeDigest: digestSchema,
  })
  .strict()
  .superRefine((scope, context) => {
    for (let index = 1; index < scope.audience.length; index += 1) {
      const previous = scope.audience[index - 1];
      const current = scope.audience[index];
      if (
        previous === undefined ||
        current === undefined ||
        previous >= current
      ) {
        context.addIssue({
          code: "custom",
          path: ["audience", index],
          message: "Audience must be unique and sorted.",
        });
      }
    }

    const profileOwners = scope.profileProjections.map(
      ({ ownerId }) => ownerId,
    );
    if (new Set(profileOwners).size !== profileOwners.length) {
      context.addIssue({
        code: "custom",
        path: ["profileProjections"],
        message: "Profile projection owners must be unique.",
      });
    }

    for (const key of [
      "personalProfileNote",
      "personalWorkspaceExcerpt",
    ] as const) {
      const source = scope[key];
      if (
        source &&
        (scope.result !== "allowed" ||
          scope.purpose !== "conversation" ||
          scope.relationshipId !== null ||
          scope.audience.length !== 1 ||
          scope.audience[0] !== source.ownerId)
      ) {
        context.addIssue({
          code: "custom",
          path: [key],
          message:
            "An approved excerpt requires its owner's Personal conversation scope.",
        });
      }
    }

    if (
      scope.personalTodoRead &&
      (scope.result !== "allowed" ||
        scope.purpose !== "conversation" ||
        scope.relationshipId !== null ||
        scope.audience.length !== 1)
    ) {
      context.addIssue({
        code: "custom",
        path: ["personalTodoRead"],
        message: "To-do requires a single-owner Personal conversation scope.",
      });
    }

    const sharedCaseMemory = scope.sharedCaseMemory ?? [];
    if (
      sharedCaseMemory.length > 0 &&
      (scope.result !== "allowed" ||
        scope.purpose !== "conversation" ||
        scope.relationshipId === null ||
        scope.audience.length !== 2 ||
        sharedCaseMemory.some(
          (memory) =>
            memory.relationshipId !== scope.relationshipId ||
            !scope.audience.includes(memory.authorUserId),
        ))
    ) {
      context.addIssue({
        code: "custom",
        path: ["sharedCaseMemory"],
        message:
          "Shared Case Memory must match an allowed two-person Room scope.",
      });
    }

    if (
      scope.relationshipSupportPolicy !== undefined &&
      scope.relationshipSupportPolicyDigest === undefined
    ) {
      context.addIssue({
        code: "custom",
        path: ["relationshipSupportPolicy"],
        message: "A support policy requires a captured decision identity.",
      });
    }

    if (
      scope.relationshipSupportPolicyDigest !== undefined &&
      (scope.result !== "allowed" ||
        scope.purpose !== "conversation" ||
        scope.relationshipId === null ||
        scope.audience.length !== 2)
    ) {
      context.addIssue({
        code: "custom",
        path: ["relationshipSupportPolicyDigest"],
        message:
          "Relationship support requires an allowed two-person Room scope.",
      });
    }

    if (scope.result === "allowed" && scope.reason !== undefined) {
      context.addIssue({
        code: "custom",
        path: ["reason"],
        message: "Allowed scope results cannot carry a reason.",
      });
    }
    if (scope.result !== "allowed" && scope.reason === undefined) {
      context.addIssue({
        code: "custom",
        path: ["reason"],
        message: "Denied and unavailable scope results require a reason.",
      });
    }
  });

export type ScopeProjection = z.infer<typeof scopeProjectionSchema>;

const gapSchema = z
  .object({
    kind: z.enum([
      "missing_source",
      "withdrawn",
      "summary_refused",
      "oversized",
      "unavailable",
      "legacy_ineligible",
    ]),
    sourceIds: z.array(idSchema),
    disposition: z.enum(["omitted", "rebuild_required", "stop"]),
  })
  .strict();

const checkpointSchema = z
  .object({
    id: idSchema,
    revision: decimalStringSchema,
    throughSeq: decimalStringSchema,
    summary: z.string(),
    sourceRefs: z.array(sourceRefSchema),
    quality: z.enum(["complete", "degraded"]),
    gaps: z.array(gapSchema),
  })
  .strict();

export const toolCallNameSchema = z.enum([
  "search_history",
  "read_source",
  "read_todo",
]);

export const toolCallSchema = z
  .object({
    callId: idSchema,
    operationId: idSchema,
    attemptId: idSchema,
    name: toolCallNameSchema,
    arguments: z.record(z.string(), z.json()),
    scopeDigest: digestSchema,
  })
  .strict();

const contextMessageSchema = z
  .object({
    id: idSchema,
    role: z.enum(["user", "assistant", "tool"]),
    sourceRef: sourceRefSchema.nullable(),
    speakerId: idSchema.nullable(),
    content: z.string(),
    toolCalls: z.array(toolCallSchema),
    toolCallId: idSchema.nullable(),
  })
  .strict();

const budgetSegmentSchema = z
  .object({ name: idSchema, tokens: safeNonnegativeIntegerSchema })
  .strict();

const budgetSchema = z
  .object({
    modelProfileRevision: idSchema,
    inputEstimate: safeNonnegativeIntegerSchema,
    outputReserve: safeNonnegativeIntegerSchema,
    safetyMargin: safeNonnegativeIntegerSchema,
    window: safeNonnegativeIntegerSchema.refine((value) => value > 0),
    estimateMethod: idSchema,
    segments: z.array(budgetSegmentSchema),
  })
  .strict()
  .superRefine((budget, context) => {
    const segmentNames = budget.segments.map(({ name }) => name);
    if (new Set(segmentNames).size !== segmentNames.length) {
      context.addIssue({
        code: "custom",
        path: ["segments"],
        message: "Budget segment names must be unique.",
      });
    }
    const segmentTotal = budget.segments.reduce(
      (total, segment) => total + BigInt(segment.tokens),
      0n,
    );
    if (segmentTotal > BigInt(budget.inputEstimate)) {
      context.addIssue({
        code: "custom",
        path: ["segments"],
        message: "Budget segments cannot exceed the input estimate.",
      });
    }
  });

export const contextSnapshotSchema = z
  .object({
    schemaVersion: z.literal("context/1"),
    snapshotId: idSchema,
    operationId: idSchema,
    threadId: idSchema,
    epoch: decimalStringSchema,
    scopeDigest: digestSchema,
    readThroughSeq: decimalStringSchema,
    policy: z
      .object({
        revision: idSchema,
        mode: idSchema,
        instructionsRef: idSchema,
      })
      .strict(),
    checkpoint: checkpointSchema.nullable(),
    messages: z.array(contextMessageSchema),
    currentTriggerId: idSchema,
    blocks: z
      .object({
        profiles: z.array(profileProjectionSchema),
        caseBrief: caseBriefSchema.nullable(),
        memories: privateMemoryProjectionsSchema,
        personalProfileNote: personalProfileNoteSchema.optional(),
        personalWorkspaceExcerpt: personalWorkspaceExcerptSchema.optional(),
        sharedCaseMemory: sharedCaseMemoryProjectionsSchema.optional(),
        relationshipSupportPolicy: relationshipSupportPolicySchema.optional(),
      })
      .strict(),
    budget: budgetSchema,
    availability: z.enum(["complete", "degraded", "blocked"]),
    gaps: z.array(gapSchema),
    dependencies: z.array(sourceRefSchema),
    manifestDigest: digestSchema,
  })
  .strict();

export type ContextSnapshot = z.infer<typeof contextSnapshotSchema>;

export const conversationPolicySchema = z
  .object({
    revision: idSchema,
    mode: idSchema,
    instructionsRef: idSchema,
    instructions: z.string(),
    personalTodoRead: z.literal("owner_todo_v1").optional(),
    sharedSpeakerProjection: z.literal("room_participant_v1").optional(),
    sharedCaseMemoryProjection: z
      .literal("case_approved_perspectives_v1")
      .optional(),
    sharedCaseBriefProjection: z
      .literal("case_brief_room_participants_v1")
      .optional(),
    sharedRelationshipSupportProjection: z
      .enum(["approved_style_v1", "fixed_preferences_v1"])
      .optional(),
  })
  .strict();

export type ConversationPolicy = z.infer<typeof conversationPolicySchema>;

export const sharedCaseBriefMaintenanceResponseFormatName =
  "emorapy_shared_case_maintenance_v1" as const;

export const conversationModelProfileSchema = z
  .object({
    revision: idSchema,
    requestedModel: z.string().min(1),
    maxOutputTokens: safeNonnegativeIntegerSchema.refine((value) => value > 0),
    reasoningEffort: z.enum([
      "none",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
    ]),
    serviceTier: z.enum(["auto", "default", "flex", "priority"]),
    verbosity: z.enum(["low", "medium", "high"]),
    responseFormat: z
      .enum([
        "plain_text",
        "emorapy_private_result_v1",
        "emorapy_private_result_v2",
        "emorapy_private_result_v3",
        "emorapy_shared_result_v1",
        sharedCaseBriefMaintenanceResponseFormatName,
        personalInterviewOutputFormatName,
      ])
      .optional(),
  })
  .strict();

export type ConversationModelProfile = z.infer<
  typeof conversationModelProfileSchema
>;
