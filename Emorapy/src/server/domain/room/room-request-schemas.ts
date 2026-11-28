import { z } from "zod";

import { sharedAiSourceTimeCompatibilityRevision } from "@/server/config/shared-ai-source-time-environment";
import {
  charterModes,
  currentCharterTriggerIds,
} from "@/server/domain/room/room-charter-policy";
import { capsuleClaimTypes } from "@/shared/contracts/context-capsule";
import {
  repairPlanFitDispositionSchema,
  repairPlanFitPublicEffectNoticeVersion,
} from "@/shared/contracts/repair-plan-contextual-selection";
import { roomFacilitatorRequestKinds } from "@/shared/contracts/room";

export const roomActivationRequestSchema = z
  .object({
    expectedSelfReadinessVersion: z.number().int().positive(),
  })
  .strict();

export const roomMessageRequestSchema = z
  .object({
    text: z.string().trim().min(1).max(4_000),
    clientMessageId: z.string().uuid(),
    expectedRoomVersion: z.number().int().positive().optional(),
    facilitatorRequested: z.boolean().default(false),
    requestKind: z.enum(roomFacilitatorRequestKinds).nullable().default(null),
    replyTo: z
      .object({
        messageId: z.string().uuid(),
        messageVersion: z.number().int().positive(),
      })
      .strict()
      .nullable()
      .default(null),
  })
  .strict()
  .superRefine((value, context) => {
    if (!value.facilitatorRequested && value.requestKind !== null) {
      context.addIssue({
        code: "custom",
        path: ["requestKind"],
        message: "A facilitator request kind requires facilitatorRequested.",
      });
    }
    if (
      value.requestKind === "selected_message_clarification" &&
      value.replyTo === null
    ) {
      context.addIssue({
        code: "custom",
        path: ["replyTo"],
        message: "Selected-message clarification requires an exact Reply.",
      });
    }
  });

export const roomCharterProposalRequestSchema = z
  .object({
    mode: z.enum(charterModes),
    triggerIds: z
      .array(z.enum(currentCharterTriggerIds))
      .max(currentCharterTriggerIds.length),
    expectedRoomVersion: z.number().int().positive(),
    expectedEffectiveCharterVersion: z.number().int().positive(),
    expectedPendingCharterVersion: z.number().int().positive().nullable(),
  })
  .strict();

export const roomCharterDecisionRequestSchema = z
  .object({
    decision: z.enum(["approve", "reject"]),
    expectedRoomVersion: z.number().int().positive(),
    expectedEffectiveCharterVersion: z.number().int().positive(),
    expectedPendingCharterVersion: z.number().int().positive(),
  })
  .strict();

export const roomSharedFrameRequestSchema = z
  .object({
    expectedRoomVersion: z.number().int().positive(),
    expectedCharterVersion: z.number().int().positive(),
  })
  .strict();

export const roomInterventionRequestSchema = z
  .object({
    directMentionMessageId: z.string().uuid(),
    expectedRoomVersion: z.number().int().positive(),
    expectedCharterVersion: z.number().int().positive(),
  })
  .strict();

export const roomGuideInterventionRequestSchema = z
  .object({
    directMentionMessageId: z.string().uuid(),
    selectedMessageId: z.string().uuid(),
    expectedRoomVersion: z.number().int().positive(),
    expectedCharterVersion: z.number().int().positive(),
  })
  .strict();

const agreementVersionBoundary = {
  expectedRoomVersion: z.number().int().positive(),
  expectedLatestAgreementVersion: z.number().int().nonnegative(),
  expectedPendingAgreementVersion: z.number().int().positive().nullable(),
  expectedActiveAgreementVersion: z.number().int().positive().nullable(),
} as const;

export const roomAgreementProposalRequestSchema = z
  .object({
    ...agreementVersionBoundary,
    exactText: z.string().trim().min(1).max(1_500),
    purpose: z.string().trim().min(1).max(500),
    responsibilityKind: z.enum(["both", "participant"]),
    responsibleUserId: z.string().uuid().nullable(),
    responsibilities: z.array(z.string().trim().min(1).max(500)).min(1).max(8),
    expectedAction: z.string().trim().min(1).max(500),
    trigger: z.string().trim().min(1).max(500),
    exceptions: z.array(z.string().trim().min(1).max(500)).max(8),
    fallback: z.string().trim().min(1).max(500),
    reviewCondition: z.string().trim().min(1).max(500),
    unresolvedItems: z.array(z.string().trim().min(1).max(500)).max(12),
    sourceFrameId: z.string().uuid(),
    sourceFrameVersion: z.number().int().positive(),
    sourceManifestHash: z.string().regex(/^[a-f0-9]{64}$/),
    aiRunId: z.string().uuid().nullable(),
  })
  .strict();

export const roomAgreementDraftRequestSchema = z
  .object({
    ...agreementVersionBoundary,
    expectedCharterVersion: z.number().int().positive(),
  })
  .strict();

export const roomAgreementDecisionRequestSchema = z
  .object({
    decision: z.enum(["accept", "request_revision", "reject"]),
    expectedRoomVersion: z.number().int().positive(),
    expectedAgreementVersion: z.number().int().positive(),
  })
  .strict();

export const roomAgreementActionRequestSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("skip"),
      expectedRoomVersion: z.number().int().positive(),
      expectedLatestAgreementVersion: z.number().int().nonnegative(),
      sourceFrameId: z.string().uuid(),
      sourceFrameVersion: z.number().int().positive(),
      sourceManifestHash: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .strict(),
  z
    .object({
      action: z.literal("retire"),
      expectedRoomVersion: z.number().int().positive(),
      expectedAgreementVersion: z.number().int().positive(),
    })
    .strict(),
]);

export const roomActivityStartRequestSchema = z
  .object({
    expectedRoomVersion: z.number().int().positive(),
    expectedCatalogVersion: z.literal("activity_catalog_v1"),
    expectedLatestAgreementVersion: z.number().int().nonnegative(),
    expectedActiveAgreementVersion: z.number().int().positive().nullable(),
    expectedUnresolvedId: z.string().uuid().nullable(),
  })
  .strict();

export const roomActivityPreferenceRequestSchema = z
  .object({
    expectedRoundVersion: z.number().int().positive(),
    expectedCatalogVersion: z.literal("activity_catalog_v1"),
    preference: z.enum(["select", "decline"]),
    candidateId: z.string().min(1).max(80).nullable(),
  })
  .strict();

export const roomActivityConfirmationRequestSchema = z
  .object({
    expectedRoundVersion: z.number().int().positive(),
    expectedCatalogVersion: z.literal("activity_catalog_v1"),
    candidateId: z.string().min(1).max(80),
  })
  .strict();

export const roomRepairPlanCancellationRequestSchema = z
  .object({
    expectedRoundVersion: z.number().int().positive().nullable().default(null),
    expectedDesignSessionId: z.string().uuid().nullable().default(null),
    expectedDesignDraftVersion: z
      .number()
      .int()
      .positive()
      .nullable()
      .default(null),
    expectedPlanVersion: z.number().int().positive(),
  })
  .strict()
  .superRefine((value, context) => {
    const legacy = value.expectedRoundVersion !== null;
    const coDesign =
      value.expectedDesignSessionId !== null &&
      value.expectedDesignDraftVersion !== null;
    if (legacy === coDesign) {
      context.addIssue({
        code: "custom",
        path: ["expectedRoundVersion"],
        message: "Exactly one Repair Plan origin boundary is required.",
      });
    }
    if (
      (value.expectedDesignSessionId === null) !==
      (value.expectedDesignDraftVersion === null)
    ) {
      context.addIssue({
        code: "custom",
        path: ["expectedDesignSessionId"],
        message:
          "Co-design session and draft versions must be supplied together.",
      });
    }
  });

export const roomRepairPlanDesignStartRequestSchema = z
  .object({
    expectedRoomVersion: z.number().int().positive(),
    expectedCatalogVersion: z.literal("activity_catalog_v1"),
    expectedLatestAgreementVersion: z.number().int().nonnegative(),
    expectedActiveAgreementVersion: z.number().int().positive().nullable(),
    expectedUnresolvedId: z.string().uuid().nullable(),
    expectedReplacedPlanId: z.string().uuid().nullable().default(null),
    expectedReplacedPlanVersion: z
      .number()
      .int()
      .positive()
      .nullable()
      .default(null),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      (value.expectedReplacedPlanId === null) !==
      (value.expectedReplacedPlanVersion === null)
    ) {
      context.addIssue({
        code: "custom",
        path: ["expectedReplacedPlanId"],
        message: "Replacement Plan ID and version must be supplied together.",
      });
    }
  });

export const roomRepairPlanDesignBallotRequestSchema = z
  .object({
    expectedSessionVersion: z.number().int().positive(),
    expectedCandidateSetVersion: z.number().int().positive(),
    expectedBallotVersion: z.number().int().nonnegative(),
    preferredCandidateId: z.string().min(1).max(80),
    openToCandidateId: z.string().min(1).max(80).nullable(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.openToCandidateId === value.preferredCandidateId) {
      context.addIssue({
        code: "custom",
        path: ["openToCandidateId"],
        message: "The optional open-to candidate must differ from preferred.",
      });
    }
  });

const repairPlanFitVersionBoundary = {
  expectedSessionVersion: z.number().int().positive(),
  expectedFitVersion: z.number().int().nonnegative(),
} as const;

export const roomRepairPlanDesignFitRequestSchema = z
  .discriminatedUnion("action", [
    z
      .object({
        ...repairPlanFitVersionBoundary,
        action: z.literal("set"),
        expectedPublicEffectNoticeVersion: z.literal(
          repairPlanFitPublicEffectNoticeVersion,
        ),
        fitDisposition: repairPlanFitDispositionSchema,
      })
      .strict(),
    z
      .object({
        ...repairPlanFitVersionBoundary,
        action: z.literal("withdraw"),
      })
      .strict(),
  ])
  .superRefine((value, context) => {
    if (value.action === "withdraw" && value.expectedFitVersion === 0) {
      context.addIssue({
        code: "custom",
        path: ["expectedFitVersion"],
        message: "Fit withdrawal requires a current fit version.",
      });
    }
  });

export const roomRepairPlanCandidateSetRequestSchema = z
  .object({
    expectedSessionVersion: z.number().int().positive(),
    expectedCandidateSetVersion: z.number().int().positive().nullable(),
  })
  .strict();

export const roomRepairPlanRefinementRequestSchema = z
  .object({
    expectedSessionVersion: z.number().int().positive(),
    expectedCandidateSetVersion: z.number().int().positive(),
    expectedRefinementVersion: z.number().int().nonnegative(),
  })
  .strict();

export const roomRepairPlanDesignContinueRequestSchema = z
  .object({
    expectedSessionVersion: z.number().int().positive(),
  })
  .strict();

const repairPlanDraftText = z.string().trim().min(1).max(500);

export const roomRepairPlanDesignDraftRequestSchema = z
  .object({
    expectedSessionVersion: z.number().int().positive(),
    expectedCandidateSetVersion: z.number().int().positive(),
    expectedDraftVersion: z.number().int().nonnegative(),
    selectedCandidateId: z.string().min(1).max(80),
    objective: z.string().trim().min(1).max(1_500),
    actionSequence: z.array(repairPlanDraftText).min(1).max(8),
    voluntaryRoles: z
      .array(
        z
          .object({
            participantUserId: z.string().uuid(),
            action: repairPlanDraftText,
          })
          .strict(),
      )
      .length(2),
    timeBand: repairPlanDraftText,
    locationMode: repairPlanDraftText,
    stopCondition: repairPlanDraftText,
    fallback: repairPlanDraftText,
    reviewCondition: repairPlanDraftText,
    evidenceLimitation: z.string().trim().min(1).max(1_000),
  })
  .strict();

export const roomRepairPlanDesignConfirmationRequestSchema = z
  .object({
    expectedSessionVersion: z.number().int().positive(),
    expectedDraftVersion: z.number().int().positive(),
  })
  .strict();

const sharedSourceChangeVersionBoundary = {
  expectedClaimVersion: z.number().int().positive(),
  expectedSourceCapsuleVersion: z.number().int().positive(),
  expectedRoomVersion: z.number().int().positive(),
} as const;

export const roomSharedSourceChangeRequestSchema = z.discriminatedUnion(
  "action",
  [
    z
      .object({
        ...sharedSourceChangeVersionBoundary,
        action: z.literal("correct"),
        exactText: z.string().trim().min(1).max(1_500),
        claimType: z.enum(capsuleClaimTypes),
      })
      .strict(),
    z
      .object({
        ...sharedSourceChangeVersionBoundary,
        action: z.literal("withdraw"),
      })
      .strict(),
  ],
);

export const roomMessageFutureAiUseWithdrawalRequestSchema = z
  .object({
    expectedMessageVersion: z.number().int().positive(),
    expectedFutureUseVersion: z.number().int().positive(),
    expectedFutureUseState: z.literal("eligible"),
    expectedCompatibilityRevision: z.literal(
      sharedAiSourceTimeCompatibilityRevision,
    ),
  })
  .strict();

export const roomSnapshotQuerySchema = z
  .object({ cursor: z.string().min(16).max(1_024).optional() })
  .strict();

export const roomEventQuerySchema = z
  .object({ cursor: z.string().min(16).max(1_024) })
  .strict();
