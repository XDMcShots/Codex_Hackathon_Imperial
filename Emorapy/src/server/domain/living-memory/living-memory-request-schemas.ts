import { z } from "zod";

import {
  directOwnerPrivateMemoryClasses,
  livingMemoryAssertionAuthorities,
  livingMemoryClasses,
  livingMemoryConsumers,
  livingMemoryDependencyRoles,
  livingMemoryPurposes,
  livingMemorySensitivities,
  livingMemorySourceKinds,
  livingMemoryStates,
  livingMemoryTimeHorizons,
  livingMemoryVersionOriginKinds,
} from "@/shared/contracts/living-memory";

const id = z.uuid();
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const instant = z.iso.datetime({ offset: true });

export const livingMemoryDependencySchema = z
  .object({
    sourceKind: z.enum(livingMemorySourceKinds),
    sourceId: id,
    sourceVersion: z.number().int().positive(),
    sourceContentHash: hash,
    sourceOwnerUserId: id.nullable(),
    relationshipId: id.nullable(),
    role: z.enum(livingMemoryDependencyRoles),
  })
  .strict();

export const livingMemoryAtomSchema = z
  .object({
    statement: z.string().trim().min(1).max(1500),
    supportImplication: z.string().trim().min(1).max(600),
    memoryClass: z.enum(livingMemoryClasses),
    sensitivity: z.enum(livingMemorySensitivities),
    assertionAuthority: z.enum(livingMemoryAssertionAuthorities),
    timeHorizon: z.enum(livingMemoryTimeHorizons),
    confidencePermille: z.number().int().min(0).max(1000),
    sourceDiversity: z.number().int().min(1).max(100),
    purposes: z
      .array(z.enum(livingMemoryPurposes))
      .min(1)
      .max(livingMemoryPurposes.length),
    consumers: z
      .array(z.enum(livingMemoryConsumers))
      .min(1)
      .max(livingMemoryConsumers.length),
    providerExposure: z.enum(["eligible", "withheld"]),
    reviewAt: instant.nullable(),
    expiresAt: instant.nullable(),
  })
  .strict();

const targetSchema = z.discriminatedUnion("scope", [
  z
    .object({
      scope: z.literal("owner_private"),
      ownerUserId: id,
      subjectUserId: id,
      relationshipId: z.null(),
    })
    .strict()
    .refine((target) => target.ownerUserId === target.subjectUserId),
  z
    .object({
      scope: z.literal("relationship"),
      ownerUserId: z.null(),
      subjectUserId: id.nullable(),
      relationshipId: id,
    })
    .strict(),
]);

const versionOriginSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal(livingMemoryVersionOriginKinds[0]),
      privateModelRunId: z.null(),
    })
    .strict(),
  z
    .object({
      kind: z.literal(livingMemoryVersionOriginKinds[1]),
      privateModelRunId: id,
    })
    .strict(),
  z
    .object({
      kind: z.literal(livingMemoryVersionOriginKinds[2]),
      privateModelRunId: z.null(),
      sharedModelRunId: id,
    })
    .strict(),
]);

export const createLivingMemoryItemRequestSchema = z
  .object({
    target: targetSchema,
    state: z.enum(["provisional", "active"]),
    versionOrigin: versionOriginSchema,
    atom: livingMemoryAtomSchema,
    dependencies: z.array(livingMemoryDependencySchema).min(1).max(16),
  })
  .strict();

export const changeLivingMemoryItemRequestSchema = z
  .object({
    action: z.enum([
      "correct",
      "promote",
      "reject",
      "withdraw",
      "invalidate",
      "expire",
    ]),
    expectedVersion: z.number().int().positive(),
    atom: livingMemoryAtomSchema.optional(),
    dependencies: z
      .array(livingMemoryDependencySchema)
      .min(1)
      .max(16)
      .optional(),
  })
  .strict()
  .superRefine((value, context) => {
    const valid =
      (value.action === "correct" &&
        value.atom !== undefined &&
        value.dependencies !== undefined) ||
      (value.action !== "correct" &&
        value.atom === undefined &&
        value.dependencies === undefined);
    if (!valid) {
      context.addIssue({
        code: "custom",
        message:
          "Correction requires atom and dependencies; lifecycle transitions reject replacements.",
      });
    }
  });

export const memoryProcessingAuthorityRequestSchema = z
  .object({
    decision: z.enum(["grant", "withdraw", "regrant"]),
    contractVersion: z.literal("living_memory_service_consent.v1"),
    expectedVersion: z.number().int().positive().optional(),
  })
  .strict();

export const sharedPersonalizationAuthorityRequestSchema = z
  .object({
    decision: z.enum(["grant", "withdraw", "regrant"]),
    contractVersion: z.literal("shared_personalization.v1"),
    expectedVersion: z.number().int().positive().optional(),
  })
  .strict();

export const livingMemoryRelationshipDecisionRequestSchema = z
  .object({
    contractVersion: z.literal("living_memory_relationship_decision.v1"),
    decision: z.enum(["accept", "decline"]),
    expectedItemVersion: z.number().int().positive(),
    expectedRelationshipVersion: z.number().int().positive(),
  })
  .strict();

export const livingMemorySourceMutationSchema = z
  .object({
    sourceKind: z.enum(livingMemorySourceKinds),
    sourceId: id,
    previousVersion: z.number().int().positive(),
    previousContentHash: hash,
    mutation: z.enum(["corrected", "withdrawn", "deleted", "ineligible"]),
  })
  .strict();

export const savePrivateMessageToLivingMemoryRequestSchema = z
  .object({
    expectedThreadId: id,
    expectedMessageVersion: z.number().int().positive(),
    expectedFutureModelUseVersion: z.number().int().positive(),
    expectedEligibilityEpoch: z.number().int().positive(),
    memoryClass: z.enum(directOwnerPrivateMemoryClasses),
    sensitivity: z.enum(livingMemorySensitivities),
    timeHorizon: z.enum(livingMemoryTimeHorizons),
    reviewAt: instant.nullable(),
    expiresAt: instant.nullable(),
  })
  .strict()
  .superRefine((value, context) => {
    const horizonValid =
      (value.timeHorizon === "semantic" && value.expiresAt === null) ||
      (value.timeHorizon === "episodic" && value.expiresAt !== null);
    if (!horizonValid) {
      context.addIssue({
        code: "custom",
        message:
          "Episodic direct memory requires expiry; semantic memory rejects it.",
      });
    }
    if (
      value.reviewAt !== null &&
      value.expiresAt !== null &&
      Date.parse(value.reviewAt) >= Date.parse(value.expiresAt)
    ) {
      context.addIssue({
        code: "custom",
        message: "Review must precede expiry.",
      });
    }
  });

export const extractPrivateLivingMemoryCheckpointRequestSchema = z
  .object({
    checkpointContractVersion: z.literal("private_conversation_checkpoint.v1"),
    threadId: id,
    checkpointMessageId: id,
    sourceMessageIds: z.array(id).min(1).max(8),
    expectedAuthorityVersion: z.number().int().positive(),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      new Set(value.sourceMessageIds).size !== value.sourceMessageIds.length
    ) {
      context.addIssue({
        code: "custom",
        message: "Checkpoint source message IDs must be unique.",
        path: ["sourceMessageIds"],
      });
    }
    if (!value.sourceMessageIds.includes(value.checkpointMessageId)) {
      context.addIssue({
        code: "custom",
        message: "The current checkpoint message must be an exact source.",
        path: ["checkpointMessageId"],
      });
    }
  });

export const extractSharedLivingMemoryCheckpointRequestSchema = z
  .object({
    relationshipId: id,
    caseId: id,
    roomId: id,
    checkpointMessageId: id,
    expectedCheckpointMessageVersion: z.number().int().positive(),
    expectedCheckpointFutureUseVersion: z.number().int().positive(),
    expectedRelationshipVersion: z.number().int().positive(),
    sourceMessageIds: z.array(id).min(2).max(8),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      new Set(value.sourceMessageIds).size !== value.sourceMessageIds.length
    ) {
      context.addIssue({
        code: "custom",
        message: "Shared checkpoint source message IDs must be unique.",
        path: ["sourceMessageIds"],
      });
    }
    if (!value.sourceMessageIds.includes(value.checkpointMessageId)) {
      context.addIssue({
        code: "custom",
        message: "The mandatory checkpoint must be one selected source.",
        path: ["checkpointMessageId"],
      });
    }
  });

const livingMemoryOwnerReviewCorrectionSchema = z
  .object({
    itemId: id,
    expectedVersion: z.number().int().positive(),
    decision: z.literal("correct"),
    statement: z.string().trim().min(1).max(1500),
    supportImplication: z.string().trim().min(1).max(600),
    memoryClass: z.enum(directOwnerPrivateMemoryClasses),
    timeHorizon: z.enum(livingMemoryTimeHorizons),
    reviewAt: instant.nullable(),
    expiresAt: instant.nullable(),
  })
  .strict()
  .superRefine((value, context) => {
    const horizonValid =
      (value.timeHorizon === "semantic" && value.expiresAt === null) ||
      (value.timeHorizon === "episodic" && value.expiresAt !== null);
    if (!horizonValid) {
      context.addIssue({
        code: "custom",
        message:
          "Episodic correction requires expiry; semantic correction rejects it.",
      });
    }
    if (
      value.reviewAt !== null &&
      value.expiresAt !== null &&
      Date.parse(value.reviewAt) >= Date.parse(value.expiresAt)
    ) {
      context.addIssue({
        code: "custom",
        message: "Review must precede expiry.",
      });
    }
  });

const livingMemoryOwnerReviewDecisionSchema = z.discriminatedUnion("decision", [
  z
    .object({
      itemId: id,
      expectedVersion: z.number().int().positive(),
      decision: z.literal("confirm"),
    })
    .strict(),
  livingMemoryOwnerReviewCorrectionSchema,
  z
    .object({
      itemId: id,
      expectedVersion: z.number().int().positive(),
      decision: z.literal("reject"),
    })
    .strict(),
]);

export const livingMemoryOwnerReviewBatchRequestSchema = z
  .object({
    contractVersion: z.literal("living_memory_owner_review.v1"),
    decisions: z.array(livingMemoryOwnerReviewDecisionSchema).min(1).max(20),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      new Set(value.decisions.map((decision) => decision.itemId)).size !==
      value.decisions.length
    ) {
      context.addIssue({
        code: "custom",
        message: "Owner review item IDs must be unique.",
        path: ["decisions"],
      });
    }
  });

export const livingMemoryProjectionRequestSchema = z
  .object({
    kind: z.enum(["personal_model", "relationship_model"]),
    ownerUserId: id.nullable(),
    relationshipId: id.nullable(),
  })
  .strict()
  .superRefine((value, context) => {
    const valid =
      (value.kind === "personal_model" &&
        value.ownerUserId !== null &&
        value.relationshipId === null) ||
      (value.kind === "relationship_model" &&
        value.ownerUserId === null &&
        value.relationshipId !== null);
    if (!valid) {
      context.addIssue({
        code: "custom",
        message: "Invalid projection target.",
      });
    }
  });

export const livingMemoryActiveStateSchema = z.enum(livingMemoryStates);
