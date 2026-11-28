import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { and, asc, eq, isNotNull, lt, or, sql } from "drizzle-orm";
import { z } from "zod";

import {
  frozenConversationRuntimeProviderProfileSchema,
  type FrozenConversationRuntimeProviderProfile,
} from "@/server/ai/conversation-runtime/provider-request-binding";
import {
  buildCaseBriefMaintenanceInputCountProjection,
  type ProviderRequestPreview,
} from "@/server/ai/conversation-runtime/conversation-request-preflight";
import { buildSharedCaseBriefMaintenanceResponseRequest } from "@/server/ai/conversation-runtime/shared-case-brief-maintenance-wire";
import {
  createSharedCaseBriefMaintenanceIssueGroupItem,
  excludeCompletedSharedCaseBriefMaintenanceIssueGroupItems,
  createSharedCaseBriefMaintenanceProposal,
  selectSharedCaseBriefMaintenanceIssueGroupItems,
} from "@/server/ai/conversation-runtime/shared-case-brief-maintenance-proposal";
import {
  caseIssueGroupItemSchema as issueGroupItemSchema,
  caseIssueGroupItemsSchema as issueGroupItemsSchema,
  type CaseIssueGroupItem,
} from "@/server/ai/conversation-runtime/contracts/case";
import {
  sourceRefSchema,
  type SourceRef,
} from "@/server/ai/conversation-runtime/contracts/turn";
import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  sharedRuntimeCaseBriefMaintenanceReceipts,
  sharedRuntimeCaseBriefMaintenanceWork,
  sharedRuntimePublications,
} from "@/server/data/schema/shared-runtime";
import { createSharedRuntimeCaseBriefStore } from "@/server/domain/room/shared-runtime-case-brief-store";
import {
  readPublishedSharedCaseBriefAuthorityUsing,
  readPublishedSharedCaseBriefIntakeAuthorityUsing,
  readPublishedSharedCaseBriefRebuildIntakeAuthorityUsing,
  readPublishedSharedCaseBriefRebuildAuthorityUsing,
  type PublishedSharedCaseBriefAuthorityResult,
  type PublishedSharedCaseBriefIntakeAuthorityResult,
  type PublishedSharedCaseBriefRebuildAuthorityResult,
} from "@/server/domain/room/shared-runtime-case-brief-maintenance-authority";
import {
  readSharedRuntimePublishedIntakeUsing,
  type SharedRuntimePublishedIntakeMetadata,
} from "@/server/domain/room/shared-runtime-publication-store";
import {
  hasConversationRuntimePhysicalAttemptUsing,
  readConversationRuntimeAttemptUsing,
} from "@/server/runtime/conversation-runtime-attempt-service";
import { loadRegistrationUsing } from "@/server/runtime/conversation-runtime-operation-service";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type WorkRow = typeof sharedRuntimeCaseBriefMaintenanceWork.$inferSelect;
type AvailableIntakeAuthority = Extract<
  PublishedSharedCaseBriefIntakeAuthorityResult,
  { status: "available" }
>;
type IntakeProgress = Readonly<{
  evaluatedSourceIds: ReadonlySet<string>;
  continuationSourceIds: ReadonlySet<string>;
  unresolvedSourceIds: ReadonlySet<string>;
  completedIssueGroups: readonly Readonly<{
    sourceId: string;
    issueItems: readonly CaseIssueGroupItem[];
  }>[];
  continuationProofDigest?: string;
  capacityDeferredSourceId?: string;
}>;
type AutomaticIntakeCapacity = Readonly<{
  profile: FrozenConversationRuntimeProviderProfile;
  maxInputTokens: number;
}>;
type IntakeCapacityProjection = Readonly<{
  projection: "full" | "issue_index";
  indexFocus?: Readonly<{ issueId: string; proofDigest: string }>;
  issueGroup?: CaseIssueGroupItem;
  projectionDigest: string;
}>;

const maximumPostgresBigint = 9_223_372_036_854_775_807n;
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/u);
const revisionSchema = z.string().regex(/^(?:0|[1-9][0-9]*)$/u);
const fullCandidatePreparationVersion =
  "ecr_case_maintenance_full_candidate_v1" as const;
const issueIndexPreparationVersion =
  "ecr_case_maintenance_issue_index_v2" as const;
const issueGroupPreparationVersion =
  "ecr_case_maintenance_issue_group_v3" as const;
const nonblankSchema = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0);
const groupEffectEvidenceSchema = z
  .object({
    schemaVersion: z.literal("ecr_case_maintenance_group_effect_v1"),
    issueId: nonblankSchema,
    beforeContentDigest: digestSchema,
    afterContentDigest: digestSchema,
  })
  .strict();
const indexFocusSchema = z
  .object({ issueId: z.string().min(1), proofDigest: digestSchema })
  .strict();
const preparationVersionSchema = z.enum([
  fullCandidatePreparationVersion,
  issueIndexPreparationVersion,
  issueGroupPreparationVersion,
]);
const countProjectionSchema = z.enum(["full", "issue_index"]);
const pendingFullPreparedCountPlanSchema = z
  .object({
    schemaVersion: z.literal(fullCandidatePreparationVersion),
    state: z.literal("pending"),
    workRequestDigest: digestSchema,
    selectedSourceIds: z.array(z.uuid()).min(1),
  })
  .strict();
const countedFullPreparedCountPlanSchema = z
  .object({
    schemaVersion: z.literal(fullCandidatePreparationVersion),
    state: z.literal("counted"),
    workRequestDigest: digestSchema,
    selectedSourceIds: z.array(z.uuid()).min(1),
    bindingDigest: digestSchema,
    preparedRequestDigest: digestSchema,
    preparedProjectionDigest: digestSchema,
    inputTokens: z.number().int().nonnegative().refine(Number.isSafeInteger),
    method: z.literal("provider_input_tokens"),
  })
  .strict();
const pendingIssueIndexPreparedCountPlanSchema = z
  .object({
    schemaVersion: z.literal(issueIndexPreparationVersion),
    state: z.literal("pending"),
    workRequestDigest: digestSchema,
    selectedSourceIds: z.array(z.uuid()).min(1),
  })
  .strict();
const pendingIssueGroupPreparedCountPlanSchema = z
  .object({
    schemaVersion: z.literal(issueGroupPreparationVersion),
    state: z.literal("pending"),
    workRequestDigest: digestSchema,
    selectedSourceIds: z.array(z.uuid()).min(1),
  })
  .strict();
const countedIssueIndexPreparedCountPlanSchema = z
  .object({
    schemaVersion: z.literal(issueIndexPreparationVersion),
    state: z.literal("counted"),
    workRequestDigest: digestSchema,
    selectedSourceIds: z.array(z.uuid()).min(1),
    projection: z.enum(["full", "issue_index"]),
    bindingDigest: digestSchema,
    preparedRequestDigest: digestSchema,
    preparedProjectionDigest: digestSchema,
    inputTokens: z.number().int().nonnegative().refine(Number.isSafeInteger),
    method: z.literal("provider_input_tokens"),
    indexFocus: indexFocusSchema.optional(),
  })
  .strict()
  .superRefine((plan, context) => {
    if (
      plan.indexFocus &&
      (plan.projection !== "issue_index" || plan.selectedSourceIds.length !== 1)
    ) {
      context.addIssue({
        code: "custom",
        path: ["indexFocus"],
        message:
          "A focused issue-index plan contains exactly one source and uses the issue-index projection.",
      });
    }
  });
const countedIssueGroupPreparedCountPlanSchema = z
  .object({
    schemaVersion: z.literal(issueGroupPreparationVersion),
    state: z.literal("counted"),
    workRequestDigest: digestSchema,
    selectedSourceIds: z.array(z.uuid()).min(1),
    projection: countProjectionSchema,
    bindingDigest: digestSchema,
    preparedRequestDigest: digestSchema,
    preparedProjectionDigest: digestSchema,
    inputTokens: z.number().int().nonnegative().refine(Number.isSafeInteger),
    method: z.literal("provider_input_tokens"),
    indexFocus: indexFocusSchema.optional(),
    issueItems: issueGroupItemsSchema.optional(),
  })
  .strict()
  .superRefine((plan, context) => {
    if (plan.indexFocus && plan.issueItems) {
      context.addIssue({
        code: "custom",
        path: ["issueItems"],
        message: "Reply focus and issue grouping are distinct projections.",
      });
    }
    if (
      (plan.indexFocus || plan.issueItems) &&
      (plan.projection !== "issue_index" || plan.selectedSourceIds.length !== 1)
    ) {
      context.addIssue({
        code: "custom",
        path: plan.issueItems ? ["issueItems"] : ["indexFocus"],
        message:
          "A focused or grouped issue-index plan contains exactly one source.",
      });
    }
  });
const preparedCountPlanSchema = z.union([
  pendingFullPreparedCountPlanSchema,
  countedFullPreparedCountPlanSchema,
  pendingIssueIndexPreparedCountPlanSchema,
  countedIssueIndexPreparedCountPlanSchema,
  pendingIssueGroupPreparedCountPlanSchema,
  countedIssueGroupPreparedCountPlanSchema,
]);
const capacityEvidenceSchema = z
  .object({
    schemaVersion: z.literal("ecr_case_maintenance_single_source_capacity_v1"),
    workRequestDigest: digestSchema,
    selectedSourceRef: sourceRefSchema,
    sourceContentHash: digestSchema,
    projection: countProjectionSchema,
    indexFocus: indexFocusSchema.optional(),
    issueGroup: issueGroupItemSchema.optional(),
    preparedRequestDigest: digestSchema,
    preparedProjectionDigest: digestSchema,
    profileDigest: digestSchema,
    inputTokens: z.number().int().nonnegative().refine(Number.isSafeInteger),
    maxInputTokens: z.number().int().positive().refine(Number.isSafeInteger),
    method: z.literal("provider_input_tokens"),
  })
  .strict()
  .superRefine((evidence, context) => {
    if (evidence.inputTokens <= evidence.maxInputTokens) {
      context.addIssue({
        code: "custom",
        path: ["inputTokens"],
        message: "Capacity evidence must record a count above its limit.",
      });
    }
    if (evidence.indexFocus && evidence.projection !== "issue_index") {
      context.addIssue({
        code: "custom",
        path: ["indexFocus"],
        message:
          "Focused capacity evidence must use the issue-index projection.",
      });
    }
    if (evidence.indexFocus && evidence.issueGroup) {
      context.addIssue({
        code: "custom",
        path: ["issueGroup"],
        message: "Reply focus and issue-group capacity proofs are distinct.",
      });
    }
    if (evidence.issueGroup && evidence.projection !== "issue_index") {
      context.addIssue({
        code: "custom",
        path: ["issueGroup"],
        message: "Issue-group capacity proof requires issue-index projection.",
      });
    }
  });
export type SharedRuntimeCaseBriefMaintenanceCapacityEvidence = z.infer<
  typeof capacityEvidenceSchema
>;
export type SharedRuntimeCaseBriefMaintenanceWaterlineAuthorization =
  | Readonly<{
      status: "authorized";
      sourceIds: readonly string[];
      proofDigest: string;
      completedIssueGroups: readonly Readonly<{
        sourceId: string;
        issueItems: readonly CaseIssueGroupItem[];
      }>[];
    }>
  | Readonly<{
      status:
        | "not_applicable"
        | "stale"
        | "authority_changed"
        | "invalid_input"
        | "unavailable";
    }>;
type CapacityEvidence = SharedRuntimeCaseBriefMaintenanceCapacityEvidence;
const countedPreparedCountPlanSchema = z.union([
  countedFullPreparedCountPlanSchema,
  countedIssueIndexPreparedCountPlanSchema,
  countedIssueGroupPreparedCountPlanSchema,
]);
type PreparedCountPlan = z.infer<typeof preparedCountPlanSchema>;
const originSchema = z
  .object({
    principalId: z.uuid(),
    threadId: z.uuid(),
    operationId: z.uuid(),
    publicationReceiptId: z.uuid(),
    attemptId: z.uuid(),
    runtimeRevision: nonblankSchema,
    policyRevision: nonblankSchema,
    expectedBriefRevision: revisionSchema,
  })
  .strict();
const enqueueInputSchema = z
  .object({
    origin: originSchema,
    mode: z.enum(["ordinary", "rebuild"]),
    sourceIds: z.array(z.uuid()).min(1),
  })
  .strict();
const intakeEnqueueInputSchema = z
  .object({
    fixtureNamespace: nonblankSchema,
    roomId: z.uuid(),
    caseId: z.uuid(),
    epoch: z.string().regex(/^[1-9][0-9]*$/u),
    receiptId: z.uuid(),
    operationId: z.uuid(),
    actorId: z.uuid(),
    attemptId: z.uuid(),
    runtimeRevision: nonblankSchema,
    policyRevision: nonblankSchema,
    outputMessageId: z.uuid(),
    outputSequence: z.string().regex(/^[1-9][0-9]*$/u),
  })
  .strict();
const claimInputSchema = z
  .object({ publicationOperationId: z.uuid(), workerId: nonblankSchema })
  .strict();
const expireInputSchema = z
  .object({ publicationOperationId: z.uuid() })
  .strict();
const capacityTransitionInputSchema = z
  .object({
    publicationOperationId: z.uuid(),
    maintenanceOperationId: z.uuid(),
    workerId: nonblankSchema,
    fence: revisionSchema,
    workRequestDigest: digestSchema,
    scopeDigest: digestSchema,
    preparedRequestDigest: digestSchema,
    preparedProjectionDigest: digestSchema,
    maxInputTokens: z.number().int().positive().refine(Number.isSafeInteger),
    countEvidence: z
      .object({
        requestDigest: digestSchema,
        projectionDigest: digestSchema,
        inputTokens: z
          .number()
          .int()
          .nonnegative()
          .refine(Number.isSafeInteger),
        method: z.literal("provider_input_tokens"),
      })
      .strict(),
    capacityEvidence: capacityEvidenceSchema.optional(),
  })
  .strict();
const authorizeInputSchema = z
  .object({
    publicationOperationId: z.uuid(),
    maintenanceOperationId: z.uuid(),
    workerId: nonblankSchema,
    fence: revisionSchema,
    expectedPreparedCountPlan: countedPreparedCountPlanSchema.optional(),
  })
  .strict();
const intakeContinuationInputSchema = z
  .object({
    publicationOperationId: z.uuid(),
    maintenanceOperationId: z.uuid(),
    workerId: nonblankSchema,
    fence: revisionSchema,
    selectedSourceIds: z.array(z.uuid()).min(1),
  })
  .strict()
  .superRefine((input, context) => {
    if (
      new Set(input.selectedSourceIds).size !== input.selectedSourceIds.length
    ) {
      context.addIssue({
        code: "custom",
        path: ["selectedSourceIds"],
        message: "Continuation plan source IDs must be unique.",
      });
    }
  });
const preparedCountPlanInputSchema = z
  .object({
    publicationOperationId: z.uuid(),
    maintenanceOperationId: z.uuid(),
    workerId: nonblankSchema,
    fence: revisionSchema,
    workRequestDigest: digestSchema,
    scopeDigest: digestSchema,
    selectedSourceIds: z.array(z.uuid()).min(1),
    bindingDigest: digestSchema,
    preparedRequestDigest: digestSchema,
    preparedProjectionDigest: digestSchema,
    maxInputTokens: z.number().int().positive().refine(Number.isSafeInteger),
    inputTokens: z.number().int().nonnegative().refine(Number.isSafeInteger),
    method: z.literal("provider_input_tokens"),
    projection: countProjectionSchema.optional(),
    indexFocus: indexFocusSchema.optional(),
    issueItems: issueGroupItemsSchema.optional(),
  })
  .strict();

type WorkMode = "ordinary" | "rebuild";
type EnqueueInput = z.infer<typeof enqueueInputSchema>;
type IntakeEnqueueInput = z.infer<typeof intakeEnqueueInputSchema>;
type AvailableEnqueueAuthority =
  | Extract<PublishedSharedCaseBriefAuthorityResult, { status: "available" }>
  | Extract<
      PublishedSharedCaseBriefRebuildAuthorityResult,
      { status: "available" }
    >;
export type SharedRuntimeCaseBriefMaintenanceOutcomeKind =
  | "case_maintenance_proposal"
  | "case_maintenance_no_change"
  | "failed_known"
  | "outcome_unknown"
  | "not_sent"
  | "recovery_without_result";
export type SharedRuntimeCaseBriefMaintenanceEffectStatus =
  | "applied"
  | "noop"
  | "replayed"
  | "conflict"
  | "stale"
  | "authority_changed"
  | "invalid_input"
  | "not_required";

const maintenanceOutcomeKindSchema = z.enum([
  "case_maintenance_proposal",
  "case_maintenance_no_change",
  "failed_known",
  "outcome_unknown",
  "not_sent",
  "recovery_without_result",
]);
const maintenanceEffectStatusSchema = z.enum([
  "applied",
  "noop",
  "replayed",
  "conflict",
  "stale",
  "authority_changed",
  "invalid_input",
  "not_required",
]);
const durableOutcomeIdentitySchema = z
  .object({
    publicationOperationId: z.uuid(),
    maintenanceOperationId: z.uuid(),
    attemptId: z.uuid(),
    resultDigest: digestSchema,
    outcomeKind: maintenanceOutcomeKindSchema,
    effectStatus: maintenanceEffectStatusSchema.nullable().optional(),
  })
  .strict()
  .superRefine((input, context) => {
    if (
      input.outcomeKind !== "case_maintenance_proposal" &&
      input.effectStatus !== undefined &&
      input.effectStatus !== null
    ) {
      context.addIssue({
        code: "custom",
        path: ["effectStatus"],
        message: "Only proposal outcomes may carry effect status.",
      });
    }
  });
const recordProposalEffectInputSchema = durableOutcomeIdentitySchema
  .safeExtend({
    outcomeKind: z.literal("case_maintenance_proposal"),
    effectStatus: maintenanceEffectStatusSchema,
  })
  .strict();
const finalizeOutcomeInputSchema = durableOutcomeIdentitySchema
  .safeExtend({
    workerId: nonblankSchema,
    fence: revisionSchema,
  })
  .strict();

type WorkDigestInput = Readonly<{
  fixtureNamespace: string;
  publicationOperationId: string;
  publicationReceiptId: string;
  attemptId: string;
  principalId: string;
  roomId: string;
  caseId: string;
  relationshipId: string;
  epoch: string;
  runtimeRevision: string;
  policyRevision: string;
  mode: WorkMode;
  expectedBriefRevision: string;
  selectedSourceRefs: readonly SourceRef[];
  scopeDigest: string;
  preparationVersion?: z.infer<typeof preparationVersionSchema>;
}>;

export type SharedRuntimeCaseBriefMaintenanceWork = Readonly<
  WorkDigestInput & {
    maintenanceOperationId: string;
    requestDigest: string;
    state:
      | "queued"
      | "claimed"
      | "expired_before_dispatch"
      | "capacity_exceeded_before_dispatch"
      | "terminal"
      | "needs_reconciliation";
    outcomeAttemptId: string | null;
    outcomeResultDigest: string | null;
    outcomeKind: SharedRuntimeCaseBriefMaintenanceOutcomeKind | null;
    effectStatus: SharedRuntimeCaseBriefMaintenanceEffectStatus | null;
    preparedCountPlan?: PreparedCountPlan;
    capacityEvidence?: CapacityEvidence;
    leaseOwner: string | null;
    leaseExpiresAt: string | null;
    dispatchDeadlineAt: string | null;
    claimFence: string;
    createdAt: string;
    updatedAt: string;
  }
>;

type WorkFailure =
  | "invalid_input"
  | "not_ready"
  | "not_required"
  | "authority_changed"
  | "stale"
  | "unavailable";

export type EnqueuePublishedWorkResult =
  | Readonly<{
      status: "created" | "replayed";
      work: SharedRuntimeCaseBriefMaintenanceWork;
    }>
  | Readonly<{ status: "conflict" }>
  | Readonly<{ status: "deferred_by_earlier_work" }>
  | Readonly<{ status: WorkFailure }>;

export type ClaimPublishedWorkResult =
  | Readonly<{
      status: "claimed" | "reclaimed";
      work: SharedRuntimeCaseBriefMaintenanceWork;
      workerId: string;
      fence: string;
      leaseExpiresAt: string;
    }>
  | Readonly<{
      status:
        | "terminal"
        | "needs_reconciliation"
        | "expired_before_dispatch"
        | "capacity_exceeded_before_dispatch";
      work: SharedRuntimeCaseBriefMaintenanceWork;
    }>
  | Readonly<{
      status: "busy" | "not_found" | "invalid_input" | "unavailable";
    }>;

export type ExpirePublishedWorkResult =
  | Readonly<{
      status:
        | "expired_before_dispatch"
        | "preserved_attempt"
        | "preserved_outcome"
        | "not_due"
        | "already_terminal";
      work: SharedRuntimeCaseBriefMaintenanceWork;
    }>
  | Readonly<{ status: "not_found" | "invalid_input" | "unavailable" }>;

type LockedPublishedWorkLookup =
  | Readonly<{
      status: "found";
      work: SharedRuntimeCaseBriefMaintenanceWork;
    }>
  | Readonly<{ status: "not_found" | "unavailable" }>;

type WorkOutcomeWriteResult = Readonly<{
  status:
    | "recorded"
    | "replayed"
    | "terminal"
    | "needs_reconciliation"
    | "conflict"
    | "stale"
    | "invalid_input"
    | "unavailable";
  work?: SharedRuntimeCaseBriefMaintenanceWork;
}>;

type CapacityTransitionResult = Readonly<{
  status:
    | "capacity_exceeded_before_dispatch"
    | "stale"
    | "invalid_input"
    | "unavailable";
  work?: SharedRuntimeCaseBriefMaintenanceWork;
}>;
type PreparedCountPlanTransitionResult =
  | Readonly<{
      status: "frozen" | "replayed";
      work: SharedRuntimeCaseBriefMaintenanceWork;
    }>
  | Readonly<{ status: "stale" | "invalid_input" | "unavailable" }>;

function parseInput<T>(schema: z.ZodType<T>, value: unknown): T | null {
  try {
    const parsed = schema.safeParse(structuredClone(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function validRevisionWithinBigint(value: string): boolean {
  try {
    return BigInt(value) <= maximumPostgresBigint;
  } catch {
    return false;
  }
}

function workRequestDigest(input: WorkDigestInput): string {
  return contentFreeCanonicalDigest(
    "emorapy.ecr_shared_case_brief_maintenance_work.v1",
    input,
  );
}

function sourceIdsMatchRefs(
  sourceIds: readonly string[],
  refs: readonly SourceRef[],
): boolean {
  return (
    sourceIds.length === refs.length &&
    sourceIds.every((sourceId, index) => sourceId === refs[index]?.sourceId)
  );
}

function sourceIdsMatchOrderedPrefix(
  sourceIds: readonly string[],
  refs: readonly SourceRef[],
): boolean {
  return (
    sourceIds.length > 0 &&
    sourceIds.length <= refs.length &&
    sourceIds.every((sourceId, index) => sourceId === refs[index]?.sourceId)
  );
}

function parseDate(value: unknown): Date | null {
  const parsed =
    value instanceof Date ? new Date(value) : new Date(String(value));
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

function parseWorkRow(
  row: WorkRow,
): SharedRuntimeCaseBriefMaintenanceWork | null {
  const refs = z
    .array(sourceRefSchema)
    .min(1)
    .safeParse(row.selectedSourceRefs);
  if (
    !refs.success ||
    !z.uuid().safeParse(row.publicationOperationId).success ||
    !z.uuid().safeParse(row.publicationReceiptId).success ||
    !z.uuid().safeParse(row.attemptId).success ||
    !z.uuid().safeParse(row.maintenanceOperationId).success ||
    !z.uuid().safeParse(row.principalId).success ||
    !z.uuid().safeParse(row.roomId).success ||
    !z.uuid().safeParse(row.caseId).success ||
    !z.uuid().safeParse(row.relationshipId).success ||
    (row.mode !== "ordinary" && row.mode !== "rebuild") ||
    (row.state !== "queued" &&
      row.state !== "claimed" &&
      row.state !== "expired_before_dispatch" &&
      row.state !== "capacity_exceeded_before_dispatch" &&
      row.state !== "terminal" &&
      row.state !== "needs_reconciliation") ||
    !digestSchema.safeParse(row.scopeDigest).success ||
    !digestSchema.safeParse(row.requestDigest).success ||
    !validRevisionWithinBigint(row.epoch.toString()) ||
    !validRevisionWithinBigint(row.expectedBriefRevision.toString()) ||
    !validRevisionWithinBigint(row.claimFence.toString())
  ) {
    return null;
  }

  const leaseExpiresAt = row.leaseExpiresAt?.toISOString() ?? null;
  const parsedDispatchDeadline = row.dispatchDeadlineAt
    ? parseDate(row.dispatchDeadlineAt)
    : null;
  if (row.dispatchDeadlineAt && !parsedDispatchDeadline) return null;
  const dispatchDeadlineAt = parsedDispatchDeadline?.toISOString() ?? null;
  const outcomeAttemptId = row.terminalAttemptId;
  const outcomeResultDigest = row.terminalResultDigest;
  const outcomeKind = row.terminalOutcomeKind;
  const effectStatus = row.terminalEffectStatus;
  const noOutcome =
    outcomeAttemptId === null &&
    outcomeResultDigest === null &&
    outcomeKind === null &&
    effectStatus === null;
  const validOutcomeIdentity =
    outcomeAttemptId !== null &&
    z.uuid().safeParse(outcomeAttemptId).success &&
    outcomeResultDigest !== null &&
    digestSchema.safeParse(outcomeResultDigest).success &&
    outcomeKind !== null &&
    maintenanceOutcomeKindSchema.safeParse(outcomeKind).success;
  const validEffectStatus =
    effectStatus === null ||
    maintenanceEffectStatusSchema.safeParse(effectStatus).success;
  const terminalOutcomeMatchesState =
    row.state === "terminal"
      ? validOutcomeIdentity &&
        validEffectStatus &&
        (outcomeKind === "case_maintenance_proposal"
          ? effectStatus !== null
          : effectStatus === null)
      : row.state === "needs_reconciliation"
        ? validOutcomeIdentity &&
          outcomeKind === "case_maintenance_proposal" &&
          effectStatus === null
        : true;
  const claimOutcomeIsValid =
    row.state === "claimed" && !noOutcome
      ? validOutcomeIdentity &&
        validEffectStatus &&
        outcomeKind === "case_maintenance_proposal" &&
        effectStatus !== null
      : true;
  if (
    (row.state === "queued" &&
      (row.leaseOwner !== null ||
        leaseExpiresAt !== null ||
        row.claimFence !== 0n ||
        !noOutcome)) ||
    (row.state === "claimed" &&
      (typeof row.leaseOwner !== "string" ||
        row.leaseOwner.trim().length === 0 ||
        leaseExpiresAt === null ||
        row.claimFence === 0n ||
        !claimOutcomeIsValid)) ||
    ((row.state === "terminal" || row.state === "needs_reconciliation") &&
      (row.leaseOwner !== null ||
        leaseExpiresAt !== null ||
        row.claimFence === 0n ||
        !terminalOutcomeMatchesState)) ||
    (row.state === "capacity_exceeded_before_dispatch" &&
      (row.leaseOwner !== null ||
        leaseExpiresAt !== null ||
        row.claimFence === 0n ||
        !noOutcome))
  ) {
    return null;
  }

  const preparedCountPlan =
    row.preparedCountPlan === null
      ? null
      : parseInput(preparedCountPlanSchema, row.preparedCountPlan);
  if (
    row.preparedCountPlan !== null &&
    (!preparedCountPlan ||
      row.mode !== "ordinary" ||
      preparedCountPlan.workRequestDigest !== row.requestDigest ||
      !(preparedCountPlan.state === "pending"
        ? sourceIdsMatchRefs(preparedCountPlan.selectedSourceIds, refs.data)
        : sourceIdsMatchOrderedPrefix(
            preparedCountPlan.selectedSourceIds,
            refs.data,
          )) ||
      new Set(preparedCountPlan.selectedSourceIds).size !==
        preparedCountPlan.selectedSourceIds.length)
  ) {
    return null;
  }
  const capacityEvidence =
    row.capacityEvidence === null
      ? null
      : parseInput(capacityEvidenceSchema, row.capacityEvidence);
  if (
    row.capacityEvidence !== null &&
    (!capacityEvidence ||
      row.state !== "capacity_exceeded_before_dispatch" ||
      row.mode !== "ordinary" ||
      preparedCountPlan?.state !== "pending" ||
      (preparedCountPlan.schemaVersion !== issueIndexPreparationVersion &&
        preparedCountPlan.schemaVersion !== issueGroupPreparationVersion) ||
      preparedCountPlan.workRequestDigest !== row.requestDigest ||
      preparedCountPlan.selectedSourceIds[0] !==
        capacityEvidence.selectedSourceRef.sourceId ||
      !refs.data.some((ref) =>
        isDeepStrictEqual(ref, capacityEvidence.selectedSourceRef),
      ) ||
      capacityEvidence.workRequestDigest !== row.requestDigest ||
      (capacityEvidence.issueGroup !== undefined &&
        (preparedCountPlan.schemaVersion !== issueGroupPreparationVersion ||
          capacityEvidence.projection !== "issue_index")))
  ) {
    return null;
  }

  const digestInput: WorkDigestInput = {
    fixtureNamespace: row.fixtureNamespace,
    publicationOperationId: row.publicationOperationId,
    publicationReceiptId: row.publicationReceiptId,
    attemptId: row.attemptId,
    principalId: row.principalId,
    roomId: row.roomId,
    caseId: row.caseId,
    relationshipId: row.relationshipId,
    epoch: row.epoch.toString(),
    runtimeRevision: row.runtimeRevision,
    policyRevision: row.policyRevision,
    mode: row.mode,
    expectedBriefRevision: row.expectedBriefRevision.toString(),
    selectedSourceRefs: refs.data,
    scopeDigest: row.scopeDigest,
    ...(preparedCountPlan === null
      ? {}
      : { preparationVersion: preparedCountPlan.schemaVersion }),
  };
  if (workRequestDigest(digestInput) !== row.requestDigest) return null;

  const createdAt = parseDate(row.createdAt);
  const updatedAt = parseDate(row.updatedAt);
  if (!createdAt || !updatedAt) return null;
  const dispatchDeadline = parsedDispatchDeadline;
  if (
    dispatchDeadline !== null &&
    dispatchDeadline.getTime() <= createdAt.getTime()
  ) {
    return null;
  }
  const noLease = row.leaseOwner === null && leaseExpiresAt === null;
  const noOutcomeFields = noOutcome;
  if (
    row.state === "expired_before_dispatch" &&
    (!dispatchDeadline ||
      updatedAt.getTime() < dispatchDeadline.getTime() ||
      !noLease ||
      !noOutcomeFields)
  ) {
    return null;
  }

  return {
    ...digestInput,
    ...(preparedCountPlan === null ? {} : { preparedCountPlan }),
    ...(capacityEvidence === null ? {} : { capacityEvidence }),
    maintenanceOperationId: row.maintenanceOperationId,
    requestDigest: row.requestDigest,
    state: row.state,
    outcomeAttemptId,
    outcomeResultDigest,
    outcomeKind,
    effectStatus,
    leaseOwner: row.leaseOwner,
    leaseExpiresAt,
    dispatchDeadlineAt,
    claimFence: row.claimFence.toString(),
    createdAt: createdAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
  };
}

function mapAuthorityFailure(status: string): WorkFailure {
  if (status === "not_ready") return "not_ready";
  if (status === "not_required") return "not_required";
  if (status === "stale") return "stale";
  if (status === "authority_changed") return "authority_changed";
  if (status === "invalid_input") return "invalid_input";
  return "unavailable";
}

function matchesEnqueueRequest(
  work: SharedRuntimeCaseBriefMaintenanceWork,
  input: EnqueueInput,
  fixtureNamespace: string,
): boolean {
  return (
    work.fixtureNamespace === fixtureNamespace &&
    work.publicationOperationId === input.origin.operationId &&
    work.publicationReceiptId === input.origin.publicationReceiptId &&
    work.attemptId === input.origin.attemptId &&
    work.principalId === input.origin.principalId &&
    work.roomId === input.origin.threadId &&
    work.runtimeRevision === input.origin.runtimeRevision &&
    work.policyRevision === input.origin.policyRevision &&
    work.expectedBriefRevision === input.origin.expectedBriefRevision &&
    work.mode === input.mode &&
    work.selectedSourceRefs.length === input.sourceIds.length &&
    work.selectedSourceRefs.every(
      (ref, index) => ref.sourceId === input.sourceIds[index],
    )
  );
}

function intakeInputMatchesMetadata(
  input: IntakeEnqueueInput,
  metadata: SharedRuntimePublishedIntakeMetadata,
): boolean {
  return (
    input.receiptId === metadata.receiptId &&
    input.operationId === metadata.operationId &&
    input.actorId === metadata.actorId &&
    input.attemptId === metadata.attemptId &&
    input.runtimeRevision === metadata.runtimeRevision &&
    input.policyRevision === metadata.policyRevision &&
    input.outputMessageId === metadata.outputMessageId &&
    input.outputSequence === metadata.outputSequence
  );
}

function matchesIntakeCandidateWork(
  work: SharedRuntimeCaseBriefMaintenanceWork,
  input: IntakeEnqueueInput,
  fixtureNamespace: string,
): boolean {
  return (
    work.fixtureNamespace === fixtureNamespace &&
    work.publicationOperationId === input.operationId &&
    work.publicationReceiptId === input.receiptId &&
    work.attemptId === input.attemptId &&
    work.principalId === input.actorId &&
    work.roomId === input.roomId &&
    work.caseId === input.caseId &&
    work.epoch === input.epoch &&
    work.runtimeRevision === input.runtimeRevision &&
    work.policyRevision === input.policyRevision
  );
}

function compareSourceRefsBySequence(
  left: SourceRef,
  right: SourceRef,
): number {
  const leftSequence = BigInt(left.seq);
  const rightSequence = BigInt(right.seq);
  if (leftSequence < rightSequence) return -1;
  if (leftSequence > rightSequence) return 1;
  return left.sourceId < right.sourceId
    ? -1
    : left.sourceId > right.sourceId
      ? 1
      : 0;
}

async function hasEarlierQueuedIntakeWorkUsing(
  transaction: Transaction,
  input: Readonly<{
    fixtureNamespace: string;
    roomId: string;
    authority: AvailableIntakeAuthority;
  }>,
): Promise<boolean> {
  const earlierWork = await transaction.execute<
    Readonly<{ publication_operation_id: string }>
  >(sql`
    select earlier_work.publication_operation_id::text
      from shared_runtime_publications as earlier_publication
      inner join shared_runtime_case_brief_maintenance_work as earlier_work
        on earlier_work.fixture_namespace = earlier_publication.fixture_namespace
       and earlier_work.publication_operation_id = earlier_publication.operation_id
     where earlier_publication.fixture_namespace = ${input.fixtureNamespace}
       and earlier_publication.room_id = ${input.roomId}::uuid
       and earlier_publication.case_id = ${input.authority.caseId}::uuid
       and earlier_publication.epoch = ${input.authority.epoch}::bigint
       and earlier_publication.output_sequence < ${input.authority.outputSequence}::bigint
       and earlier_work.room_id = ${input.roomId}::uuid
       and earlier_work.case_id = ${input.authority.caseId}::uuid
       and earlier_work.epoch = ${input.authority.epoch}::bigint
       and earlier_work.mode = 'ordinary'
       and earlier_work.prepared_count_plan is not null
       and earlier_work.state in ('queued', 'claimed')
     order by earlier_publication.output_sequence
     limit 1
  `);
  return earlierWork.rows.length > 0;
}

async function hasEarlierUnresolvedRebuildIntakeWorkUsing(
  transaction: Transaction,
  input: Readonly<{
    fixtureNamespace: string;
    roomId: string;
    operationId: string;
    authority: Readonly<{
      caseId: string;
      epoch: string;
      briefRevision: string;
      outputSequence: string;
    }>;
  }>,
): Promise<boolean> {
  const earlierWork = await transaction.execute<
    Readonly<{ publication_operation_id: string }>
  >(sql`
    select earlier_work.publication_operation_id::text
      from shared_runtime_publications as earlier_publication
      inner join shared_runtime_case_brief_maintenance_work as earlier_work
        on earlier_work.fixture_namespace = earlier_publication.fixture_namespace
       and earlier_work.publication_operation_id = earlier_publication.operation_id
     where earlier_publication.fixture_namespace = ${input.fixtureNamespace}
       and earlier_publication.room_id = ${input.roomId}::uuid
       and earlier_publication.case_id = ${input.authority.caseId}::uuid
       and earlier_publication.epoch = ${input.authority.epoch}::bigint
       and earlier_publication.output_sequence < ${input.authority.outputSequence}::bigint
       and earlier_publication.operation_id <> ${input.operationId}::uuid
       and earlier_work.room_id = ${input.roomId}::uuid
       and earlier_work.case_id = ${input.authority.caseId}::uuid
       and earlier_work.epoch = ${input.authority.epoch}::bigint
       and earlier_work.mode = 'rebuild'
       and earlier_work.expected_brief_revision = ${input.authority.briefRevision}::bigint
       and (
         earlier_work.state in ('queued', 'claimed', 'needs_reconciliation')
         or (
           earlier_work.state = 'terminal'
           and earlier_work.terminal_outcome_kind in ('outcome_unknown', 'recovery_without_result')
         )
       )
     order by earlier_publication.output_sequence
     limit 1
  `);
  return earlierWork.rows.length > 0;
}

async function readPreviouslyEvaluatedIntakeSourceIdsUsing(
  transaction: Transaction,
  input: Readonly<{
    fixtureNamespace: string;
    roomId: string;
    authority: AvailableIntakeAuthority;
    candidateSourceRefs: readonly SourceRef[];
    waterlineSourceRefs?: readonly SourceRef[];
    intakePreparationVersion?: z.infer<typeof preparationVersionSchema>;
    completedGroupSourceId?: string;
    classifyCompletedGroupCandidates?: boolean;
    capacity?: AutomaticIntakeCapacity;
    capacityPreparationVersion?:
      typeof issueIndexPreparationVersion | typeof issueGroupPreparationVersion;
    maintenanceStore?: ReturnType<typeof createSharedRuntimeCaseBriefStore>;
  }>,
): Promise<IntakeProgress | null> {
  const relevantSourceIds = [
    ...new Set(
      [...input.candidateSourceRefs, ...(input.waterlineSourceRefs ?? [])].map(
        ({ sourceId }) => sourceId,
      ),
    ),
  ];
  if (relevantSourceIds.length === 0) {
    return {
      evaluatedSourceIds: new Set(),
      continuationSourceIds: new Set(),
      unresolvedSourceIds: new Set(),
      completedIssueGroups: [],
    };
  }
  const relevantSourceIdSql = sql.join(
    relevantSourceIds.map((sourceId) => sql`${sourceId}`),
    sql`, `,
  );
  const priorRows = await transaction
    .select({
      work: sharedRuntimeCaseBriefMaintenanceWork,
      publicationDependencies: sharedRuntimePublications.dependencies,
      publicationDependencyContentHashes:
        sharedRuntimePublications.dependencyContentHashes,
      maintenanceReceiptBaseRevision:
        sharedRuntimeCaseBriefMaintenanceReceipts.baseRevision,
      maintenanceReceiptResultingRevision:
        sharedRuntimeCaseBriefMaintenanceReceipts.resultingRevision,
      maintenanceReceiptOutcome:
        sharedRuntimeCaseBriefMaintenanceReceipts.outcome,
      maintenanceReceiptGroupEffectEvidence:
        sharedRuntimeCaseBriefMaintenanceReceipts.groupEffectEvidence,
      publicationOutputSequence: sharedRuntimePublications.outputSequence,
    })
    .from(sharedRuntimeCaseBriefMaintenanceWork)
    .innerJoin(
      sharedRuntimePublications,
      and(
        eq(
          sharedRuntimePublications.fixtureNamespace,
          sharedRuntimeCaseBriefMaintenanceWork.fixtureNamespace,
        ),
        eq(
          sharedRuntimePublications.operationId,
          sharedRuntimeCaseBriefMaintenanceWork.publicationOperationId,
        ),
        eq(
          sharedRuntimePublications.receiptId,
          sharedRuntimeCaseBriefMaintenanceWork.publicationReceiptId,
        ),
        eq(
          sharedRuntimePublications.attemptId,
          sharedRuntimeCaseBriefMaintenanceWork.attemptId,
        ),
        eq(
          sharedRuntimePublications.actorUserId,
          sharedRuntimeCaseBriefMaintenanceWork.principalId,
        ),
        eq(
          sharedRuntimePublications.roomId,
          sharedRuntimeCaseBriefMaintenanceWork.roomId,
        ),
        eq(
          sharedRuntimePublications.caseId,
          sharedRuntimeCaseBriefMaintenanceWork.caseId,
        ),
        eq(
          sharedRuntimePublications.relationshipId,
          sharedRuntimeCaseBriefMaintenanceWork.relationshipId,
        ),
        eq(
          sharedRuntimePublications.epoch,
          sharedRuntimeCaseBriefMaintenanceWork.epoch,
        ),
        eq(
          sharedRuntimePublications.runtimeRevision,
          sharedRuntimeCaseBriefMaintenanceWork.runtimeRevision,
        ),
        eq(
          sharedRuntimePublications.policyRevision,
          sharedRuntimeCaseBriefMaintenanceWork.policyRevision,
        ),
      ),
    )
    .leftJoin(
      sharedRuntimeCaseBriefMaintenanceReceipts,
      and(
        eq(
          sharedRuntimeCaseBriefMaintenanceReceipts.fixtureNamespace,
          sharedRuntimeCaseBriefMaintenanceWork.fixtureNamespace,
        ),
        eq(
          sharedRuntimeCaseBriefMaintenanceReceipts.operationId,
          sharedRuntimeCaseBriefMaintenanceWork.publicationOperationId,
        ),
      ),
    )
    .where(
      and(
        eq(
          sharedRuntimeCaseBriefMaintenanceWork.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(sharedRuntimeCaseBriefMaintenanceWork.roomId, input.roomId),
        eq(
          sharedRuntimeCaseBriefMaintenanceWork.caseId,
          input.authority.caseId,
        ),
        eq(
          sharedRuntimeCaseBriefMaintenanceWork.epoch,
          BigInt(input.authority.epoch),
        ),
        eq(
          sharedRuntimeCaseBriefMaintenanceWork.runtimeRevision,
          input.authority.runtimeRevision,
        ),
        eq(
          sharedRuntimeCaseBriefMaintenanceWork.policyRevision,
          input.authority.policyRevision,
        ),
        eq(sharedRuntimeCaseBriefMaintenanceWork.mode, "ordinary"),
        or(
          eq(sharedRuntimeCaseBriefMaintenanceWork.state, "terminal"),
          eq(
            sharedRuntimeCaseBriefMaintenanceWork.state,
            "capacity_exceeded_before_dispatch",
          ),
          eq(
            sharedRuntimeCaseBriefMaintenanceWork.state,
            "needs_reconciliation",
          ),
          eq(sharedRuntimeCaseBriefMaintenanceWork.state, "queued"),
          eq(sharedRuntimeCaseBriefMaintenanceWork.state, "claimed"),
        ),
        isNotNull(sharedRuntimeCaseBriefMaintenanceWork.preparedCountPlan),
        lt(
          sharedRuntimePublications.outputSequence,
          BigInt(input.authority.outputSequence),
        ),
        sql`exists (
          select 1
            from jsonb_array_elements(${sharedRuntimeCaseBriefMaintenanceWork.selectedSourceRefs}) as prior_ref
           where prior_ref->>'sourceId' in (${relevantSourceIdSql})
        )`,
      ),
    )
    .orderBy(asc(sharedRuntimePublications.outputSequence));

  if (priorRows.length === 0) {
    return {
      evaluatedSourceIds: new Set(),
      continuationSourceIds: new Set(),
      unresolvedSourceIds: new Set(),
      completedIssueGroups: [],
    };
  }

  const currentRefsById = new Map(
    input.authority.sourceRefs.map((ref) => [ref.sourceId, ref]),
  );
  if (
    currentRefsById.size !== input.authority.sourceRefs.length ||
    Object.keys(input.authority.sourceContentHashes).length !==
      input.authority.sourceRefs.length ||
    input.authority.sourceRefs.some(
      ({ sourceId }) =>
        !digestSchema.safeParse(input.authority.sourceContentHashes[sourceId])
          .success,
    )
  ) {
    return null;
  }
  const candidateSourceIds = new Set(
    input.candidateSourceRefs.map(({ sourceId }) => sourceId),
  );
  const unresolvedSourceIds = new Set<string>();
  const evaluatedSourceIds = new Set<string>();
  const completedIssueItemsBySourceId = new Map<
    string,
    Map<string, CaseIssueGroupItem>
  >();
  const completedGroupHistoryBySourceId = new Map<string, unknown[]>();

  for (const row of priorRows) {
    const work = parseWorkRow(row.work);
    if (!work) continue;
    if (work.state === "capacity_exceeded_before_dispatch") continue;
    const plan = work.preparedCountPlan;
    if (!plan || plan.state !== "counted") continue;
    if (
      (plan.schemaVersion === issueIndexPreparationVersion ||
        plan.schemaVersion === issueGroupPreparationVersion) &&
      plan.projection === "issue_index"
    ) {
      continue;
    }

    const publicationDependencies = z
      .array(sourceRefSchema)
      .min(1)
      .safeParse(row.publicationDependencies);
    const publicationHashes = z
      .record(z.string().min(1), digestSchema)
      .safeParse(row.publicationDependencyContentHashes);
    if (
      !publicationDependencies.success ||
      !publicationHashes.success ||
      new Set(publicationDependencies.data.map(({ sourceId }) => sourceId))
        .size !== publicationDependencies.data.length ||
      Object.keys(publicationHashes.data).length !==
        publicationDependencies.data.length ||
      publicationDependencies.data.some(
        ({ sourceId }) => !(sourceId in publicationHashes.data),
      )
    ) {
      continue;
    }

    const priorRefsById = new Map(
      publicationDependencies.data.map((ref) => [ref.sourceId, ref]),
    );
    const workRefsById = new Map(
      work.selectedSourceRefs.map((ref) => [ref.sourceId, ref]),
    );
    let planMatchesCurrentAuthority = true;
    for (const sourceId of plan.selectedSourceIds) {
      const workRef = workRefsById.get(sourceId);
      const publicationRef = priorRefsById.get(sourceId);
      const currentRef = currentRefsById.get(sourceId);
      const capturedHash = publicationHashes.data[sourceId];
      if (
        !workRef ||
        !publicationRef ||
        !currentRef ||
        !isDeepStrictEqual(workRef, publicationRef) ||
        !isDeepStrictEqual(workRef, currentRef) ||
        !capturedHash ||
        input.authority.sourceContentHashes[sourceId] !== capturedHash
      ) {
        planMatchesCurrentAuthority = false;
        break;
      }
    }
    if (!planMatchesCurrentAuthority) continue;

    let validSuccessfulOutcome = false;
    if (work.outcomeKind === "case_maintenance_no_change") {
      validSuccessfulOutcome =
        work.effectStatus === null &&
        row.maintenanceReceiptBaseRevision === null &&
        row.maintenanceReceiptResultingRevision === null &&
        row.maintenanceReceiptOutcome === null &&
        work.expectedBriefRevision === input.authority.briefRevision;
    } else if (
      work.outcomeKind === "case_maintenance_proposal" &&
      (work.effectStatus === "applied" ||
        work.effectStatus === "noop" ||
        work.effectStatus === "replayed")
    ) {
      const receiptBase =
        row.maintenanceReceiptBaseRevision?.toString() ?? null;
      const receiptResult =
        row.maintenanceReceiptResultingRevision?.toString() ?? null;
      const baseIsValid =
        receiptBase !== null && revisionSchema.safeParse(receiptBase).success;
      const resultIsValid =
        receiptResult !== null &&
        revisionSchema.safeParse(receiptResult).success;
      const receiptOutcomeMatches =
        (row.maintenanceReceiptOutcome === "applied" &&
          (work.effectStatus === "applied" ||
            work.effectStatus === "replayed")) ||
        (row.maintenanceReceiptOutcome === "noop" &&
          (work.effectStatus === "noop" || work.effectStatus === "replayed"));
      validSuccessfulOutcome =
        baseIsValid &&
        resultIsValid &&
        receiptOutcomeMatches &&
        receiptBase === work.expectedBriefRevision &&
        receiptResult === input.authority.briefRevision;
    }
    if (!validSuccessfulOutcome) continue;

    for (const sourceId of plan.selectedSourceIds) {
      if (candidateSourceIds.has(sourceId)) evaluatedSourceIds.add(sourceId);
    }
  }

  const waterlineSourceIds = new Set(
    (input.waterlineSourceRefs ?? []).map(({ sourceId }) => sourceId),
  );
  const sourceHasExactCurrentAuthority = (
    sourceId: string,
    workRefsById: ReadonlyMap<string, SourceRef>,
    priorRefsById: ReadonlyMap<string, SourceRef>,
    priorHashes: Readonly<Record<string, string>>,
  ): boolean => {
    const workRef = workRefsById.get(sourceId);
    const priorRef = priorRefsById.get(sourceId);
    const currentRef = currentRefsById.get(sourceId);
    const priorHash = priorHashes[sourceId];
    return (
      workRef !== undefined &&
      priorRef !== undefined &&
      currentRef !== undefined &&
      isDeepStrictEqual(workRef, priorRef) &&
      isDeepStrictEqual(workRef, currentRef) &&
      priorHash !== undefined &&
      input.authority.sourceContentHashes[sourceId] === priorHash
    );
  };
  const continuationState = new Map<
    string,
    "pending" | "evaluated" | "unresolved"
  >();
  const continuationHistoryBySourceId = new Map<string, unknown[]>();
  const recordContinuationState = (
    sourceId: string,
    state: "pending" | "evaluated" | "unresolved",
    evidence: unknown,
  ) => {
    if (!waterlineSourceIds.has(sourceId)) return;
    if (
      continuationState.get(sourceId) === "unresolved" &&
      state !== "unresolved"
    ) {
      return;
    }
    continuationState.set(sourceId, state);
    const history = continuationHistoryBySourceId.get(sourceId) ?? [];
    history.push(evidence);
    continuationHistoryBySourceId.set(sourceId, history);
  };
  for (const row of priorRows) {
    const work = parseWorkRow(row.work);
    const plan = work?.preparedCountPlan;
    if (!work || !plan) continue;

    const publicationDependencies = z
      .array(sourceRefSchema)
      .min(1)
      .safeParse(row.publicationDependencies);
    const publicationHashes = z
      .record(z.string().min(1), digestSchema)
      .safeParse(row.publicationDependencyContentHashes);
    if (
      !publicationDependencies.success ||
      !publicationHashes.success ||
      new Set(publicationDependencies.data.map(({ sourceId }) => sourceId))
        .size !== publicationDependencies.data.length ||
      Object.keys(publicationHashes.data).length !==
        publicationDependencies.data.length ||
      publicationDependencies.data.some(
        ({ sourceId }) => !(sourceId in publicationHashes.data),
      )
    ) {
      continue;
    }

    const priorRefsById = new Map(
      publicationDependencies.data.map((ref) => [ref.sourceId, ref]),
    );
    const workRefsById = new Map(
      work.selectedSourceRefs.map((ref) => [ref.sourceId, ref]),
    );
    let completeHistoricalEvidenceMatches = true;
    for (const ref of work.selectedSourceRefs) {
      const priorRef = priorRefsById.get(ref.sourceId);
      const priorHash = publicationHashes.data[ref.sourceId];
      if (
        !priorRef ||
        !isDeepStrictEqual(ref, priorRef) ||
        !priorHash ||
        !digestSchema.safeParse(priorHash).success
      ) {
        completeHistoricalEvidenceMatches = false;
        break;
      }
    }
    if (!completeHistoricalEvidenceMatches) continue;

    const selectedPrefixMatches =
      plan.selectedSourceIds.length <= work.selectedSourceRefs.length &&
      plan.selectedSourceIds.every(
        (sourceId, index) =>
          work.selectedSourceRefs[index]?.sourceId === sourceId,
      );
    if (!selectedPrefixMatches) continue;

    const capacityEvidence = work.capacityEvidence;
    const isV2CapacityOutcome =
      plan.schemaVersion === issueIndexPreparationVersion &&
      work.preparationVersion === issueIndexPreparationVersion;
    const isV3CapacityOutcome =
      plan.schemaVersion === issueGroupPreparationVersion &&
      work.preparationVersion === issueGroupPreparationVersion &&
      capacityEvidence !== undefined &&
      ((capacityEvidence.projection === "full" &&
        work.expectedBriefRevision === "0" &&
        capacityEvidence.indexFocus === undefined &&
        capacityEvidence.issueGroup === undefined) ||
        (capacityEvidence.projection === "issue_index" &&
          ((capacityEvidence.indexFocus !== undefined &&
            capacityEvidence.issueGroup === undefined) ||
            (capacityEvidence.indexFocus === undefined &&
              capacityEvidence.issueGroup !== undefined))));
    const validCapacityOutcome =
      work.state === "capacity_exceeded_before_dispatch" &&
      work.mode === "ordinary" &&
      plan.state === "pending" &&
      (isV2CapacityOutcome || isV3CapacityOutcome) &&
      capacityEvidence !== undefined &&
      capacityEvidence.workRequestDigest === work.requestDigest &&
      capacityEvidence.selectedSourceRef.sourceId ===
        plan.selectedSourceIds[0] &&
      isDeepStrictEqual(
        work.selectedSourceRefs[0],
        capacityEvidence.selectedSourceRef,
      ) &&
      publicationHashes.data[capacityEvidence.selectedSourceRef.sourceId] ===
        capacityEvidence.sourceContentHash;

    let validCompletedOutcome = false;
    if (
      work.state === "terminal" &&
      work.outcomeKind === "case_maintenance_no_change"
    ) {
      validCompletedOutcome =
        plan.state === "counted" &&
        work.effectStatus === null &&
        row.maintenanceReceiptBaseRevision === null &&
        row.maintenanceReceiptResultingRevision === null &&
        row.maintenanceReceiptOutcome === null;
    } else if (
      work.state === "terminal" &&
      work.outcomeKind === "case_maintenance_proposal" &&
      (work.effectStatus === "applied" ||
        work.effectStatus === "noop" ||
        work.effectStatus === "replayed")
    ) {
      const receiptBase =
        row.maintenanceReceiptBaseRevision?.toString() ?? null;
      const receiptResult =
        row.maintenanceReceiptResultingRevision?.toString() ?? null;
      const receiptOutcomeMatches =
        (row.maintenanceReceiptOutcome === "applied" &&
          (work.effectStatus === "applied" ||
            work.effectStatus === "replayed")) ||
        (row.maintenanceReceiptOutcome === "noop" &&
          (work.effectStatus === "noop" || work.effectStatus === "replayed"));
      validCompletedOutcome =
        plan.state === "counted" &&
        receiptBase !== null &&
        receiptResult !== null &&
        revisionSchema.safeParse(receiptBase).success &&
        revisionSchema.safeParse(receiptResult).success &&
        receiptBase === work.expectedBriefRevision &&
        BigInt(receiptResult) ===
          BigInt(receiptBase) +
            (row.maintenanceReceiptOutcome === "applied" ? 1n : 0n) &&
        receiptOutcomeMatches;
    }

    const historyEvidence = {
      publicationOperationId: work.publicationOperationId,
      publicationReceiptId: work.publicationReceiptId,
      maintenanceOperationId: work.maintenanceOperationId,
      attemptId: work.attemptId,
      outputSequence: row.publicationOutputSequence.toString(),
      requestDigest: work.requestDigest,
      scopeDigest: work.scopeDigest,
      state: work.state,
      expectedBriefRevision: work.expectedBriefRevision,
      selectedSourceRefs: work.selectedSourceRefs,
      preparedCountPlan: plan,
      capacityEvidence: work.capacityEvidence ?? null,
      outcomeAttemptId: work.outcomeAttemptId,
      outcomeResultDigest: work.outcomeResultDigest,
      outcomeKind: work.outcomeKind,
      effectStatus: work.effectStatus,
      maintenanceReceiptBaseRevision:
        row.maintenanceReceiptBaseRevision?.toString() ?? null,
      maintenanceReceiptResultingRevision:
        row.maintenanceReceiptResultingRevision?.toString() ?? null,
      maintenanceReceiptOutcome: row.maintenanceReceiptOutcome,
      publicationDependencies: publicationDependencies.data,
      publicationDependencyContentHashes: publicationHashes.data,
    };

    if (validCapacityOutcome) {
      for (const ref of work.selectedSourceRefs) {
        if (
          sourceHasExactCurrentAuthority(
            ref.sourceId,
            workRefsById,
            priorRefsById,
            publicationHashes.data,
          )
        ) {
          recordContinuationState(ref.sourceId, "pending", historyEvidence);
        }
      }
    } else if (validCompletedOutcome) {
      const selectedIds = new Set(plan.selectedSourceIds);
      for (const ref of work.selectedSourceRefs) {
        if (
          !sourceHasExactCurrentAuthority(
            ref.sourceId,
            workRefsById,
            priorRefsById,
            publicationHashes.data,
          )
        ) {
          continue;
        }
        const isIndexNoChange =
          plan.state === "counted" &&
          (plan.schemaVersion === issueIndexPreparationVersion ||
            plan.schemaVersion === issueGroupPreparationVersion) &&
          plan.projection === "issue_index" &&
          work.outcomeKind === "case_maintenance_no_change";
        const isGroupedOutcome =
          plan.state === "counted" &&
          plan.schemaVersion === issueGroupPreparationVersion &&
          plan.issueItems !== undefined;
        recordContinuationState(
          ref.sourceId,
          !selectedIds.has(ref.sourceId) || isIndexNoChange || isGroupedOutcome
            ? "pending"
            : "evaluated",
          historyEvidence,
        );
      }
    } else if (
      input.intakePreparationVersion === issueGroupPreparationVersion &&
      plan.state === "counted" &&
      work.state === "terminal" &&
      (work.outcomeKind === "outcome_unknown" ||
        work.outcomeKind === "recovery_without_result")
    ) {
      for (const sourceId of plan.selectedSourceIds) {
        if (
          sourceHasExactCurrentAuthority(
            sourceId,
            workRefsById,
            priorRefsById,
            publicationHashes.data,
          )
        ) {
          unresolvedSourceIds.add(sourceId);
          recordContinuationState(sourceId, "unresolved", historyEvidence);
        }
      }
    } else if (
      work.state === "needs_reconciliation" ||
      work.state === "claimed" ||
      work.state === "queued" ||
      (work.state === "terminal" &&
        work.outcomeKind === "outcome_unknown" &&
        input.intakePreparationVersion !== issueGroupPreparationVersion)
    ) {
      for (const sourceId of plan.selectedSourceIds) {
        if (
          sourceHasExactCurrentAuthority(
            sourceId,
            workRefsById,
            priorRefsById,
            publicationHashes.data,
          )
        ) {
          recordContinuationState(sourceId, "unresolved", historyEvidence);
        }
      }
    } else {
      continue;
    }
  }

  const pendingGroupSourceRefs = [
    ...(input.waterlineSourceRefs ?? []).filter(
      ({ sourceId }) => continuationState.get(sourceId) === "pending",
    ),
    ...input.candidateSourceRefs.filter(
      ({ sourceId }) =>
        !evaluatedSourceIds.has(sourceId) && !unresolvedSourceIds.has(sourceId),
    ),
  ].sort(compareSourceRefsBySequence);
  const completedGroupSourceIds =
    input.completedGroupSourceId !== undefined
      ? [input.completedGroupSourceId]
      : input.classifyCompletedGroupCandidates
        ? pendingGroupSourceRefs.map(({ sourceId }) => sourceId)
        : pendingGroupSourceRefs[0]
          ? [pendingGroupSourceRefs[0].sourceId]
          : [];
  for (const completedGroupSourceId of completedGroupSourceIds) {
    if (
      input.intakePreparationVersion === issueGroupPreparationVersion &&
      currentRefsById.has(completedGroupSourceId) &&
      input.maintenanceStore !== undefined
    ) {
      const hasPotentialCompletedGroup = priorRows.some((row) => {
        const work = parseWorkRow(row.work);
        const plan = work?.preparedCountPlan;
        return (
          work?.mode === "ordinary" &&
          work.state === "terminal" &&
          (work.outcomeKind === "case_maintenance_no_change" ||
            (work.outcomeKind === "case_maintenance_proposal" &&
              (work.effectStatus === "applied" ||
                work.effectStatus === "noop" ||
                work.effectStatus === "replayed"))) &&
          work.preparationVersion === issueGroupPreparationVersion &&
          plan?.schemaVersion === issueGroupPreparationVersion &&
          plan.state === "counted" &&
          plan.projection === "issue_index" &&
          plan.issueItems !== undefined &&
          plan.selectedSourceIds[0] === completedGroupSourceId
        );
      });
      if (hasPotentialCompletedGroup) {
        const currentSourceRef = currentRefsById.get(completedGroupSourceId);
        const groupInputs =
          await input.maintenanceStore.readPublishedMaintenanceInputsWithin(
            transaction as Parameters<
              ReturnType<
                typeof createSharedRuntimeCaseBriefStore
              >["readPublishedMaintenanceInputsWithin"]
            >[0],
            {
              principalId: input.authority.principalId,
              threadId: input.authority.threadId,
              operationId: input.authority.operationId,
              publicationReceiptId: input.authority.publicationReceiptId,
              attemptId: input.authority.attemptId,
              runtimeRevision: input.authority.runtimeRevision,
              policyRevision: input.authority.policyRevision,
              expectedBriefRevision: input.authority.briefRevision,
              mode: "ordinary",
              sourceIds: [completedGroupSourceId],
              replyFocus: true,
            },
          );
        if (
          groupInputs.status === "available" &&
          groupInputs.scopeDigest === input.authority.scope.scopeDigest &&
          groupInputs.briefRevision === input.authority.briefRevision &&
          groupInputs.caseBrief !== null &&
          groupInputs.sources.length === 1 &&
          (groupInputs.sources[0]?.replyTarget === null ||
            groupInputs.sources[0]?.replyTarget === undefined) &&
          isDeepStrictEqual(groupInputs.sources[0]?.ref, currentSourceRef)
        ) {
          const currentBrief = groupInputs.caseBrief;
          const completedItems = new Map<string, CaseIssueGroupItem>();
          const completedHistory: unknown[] = [];
          for (const row of priorRows) {
            const work = parseWorkRow(row.work);
            const plan = work?.preparedCountPlan;
            if (
              !work ||
              !plan ||
              work.state !== "terminal" ||
              work.mode !== "ordinary" ||
              work.preparationVersion !== issueGroupPreparationVersion ||
              plan.schemaVersion !== issueGroupPreparationVersion ||
              plan.state !== "counted" ||
              plan.projection !== "issue_index" ||
              !plan.issueItems ||
              plan.selectedSourceIds[0] !== completedGroupSourceId ||
              work.selectedSourceRefs[0]?.sourceId !== completedGroupSourceId
            ) {
              continue;
            }

            const publicationDependencies = z
              .array(sourceRefSchema)
              .min(1)
              .safeParse(row.publicationDependencies);
            const publicationHashes = z
              .record(z.string().min(1), digestSchema)
              .safeParse(row.publicationDependencyContentHashes);
            if (
              !publicationDependencies.success ||
              !publicationHashes.success ||
              new Set(
                publicationDependencies.data.map(({ sourceId }) => sourceId),
              ).size !== publicationDependencies.data.length ||
              Object.keys(publicationHashes.data).length !==
                publicationDependencies.data.length ||
              publicationDependencies.data.some(
                ({ sourceId }) => !(sourceId in publicationHashes.data),
              )
            ) {
              continue;
            }
            const priorRefsById = new Map(
              publicationDependencies.data.map((ref) => [ref.sourceId, ref]),
            );
            const workRefsById = new Map(
              work.selectedSourceRefs.map((ref) => [ref.sourceId, ref]),
            );
            const completeHistoricalEvidenceMatches =
              work.selectedSourceRefs.every((ref) => {
                const priorRef = priorRefsById.get(ref.sourceId);
                return (
                  priorRef !== undefined && isDeepStrictEqual(ref, priorRef)
                );
              });
            if (
              !completeHistoricalEvidenceMatches ||
              !sourceHasExactCurrentAuthority(
                completedGroupSourceId,
                workRefsById,
                priorRefsById,
                publicationHashes.data,
              )
            ) {
              continue;
            }

            let completedForThisWork: readonly CaseIssueGroupItem[] = [];
            if (
              work.outcomeKind === "case_maintenance_no_change" &&
              work.effectStatus === null &&
              row.maintenanceReceiptBaseRevision === null &&
              row.maintenanceReceiptResultingRevision === null &&
              row.maintenanceReceiptOutcome === null &&
              row.maintenanceReceiptGroupEffectEvidence === null
            ) {
              const unchangedItems = plan.issueItems.flatMap((item) => {
                const currentItem =
                  createSharedCaseBriefMaintenanceIssueGroupItem(
                    currentBrief,
                    item.issueId,
                  );
                return currentItem && isDeepStrictEqual(currentItem, item)
                  ? [currentItem]
                  : [];
              });
              if (unchangedItems.length === plan.issueItems.length) {
                completedForThisWork = unchangedItems;
              }
            } else if (
              work.outcomeKind === "case_maintenance_proposal" &&
              (work.effectStatus === "applied" ||
                work.effectStatus === "noop" ||
                work.effectStatus === "replayed")
            ) {
              const receiptEvidence = groupEffectEvidenceSchema.safeParse(
                row.maintenanceReceiptGroupEffectEvidence,
              );
              const receiptBase =
                row.maintenanceReceiptBaseRevision?.toString() ?? null;
              const receiptResult =
                row.maintenanceReceiptResultingRevision?.toString() ?? null;
              const receiptOutcomeMatches =
                (row.maintenanceReceiptOutcome === "applied" &&
                  (work.effectStatus === "applied" ||
                    work.effectStatus === "replayed")) ||
                (row.maintenanceReceiptOutcome === "noop" &&
                  (work.effectStatus === "noop" ||
                    work.effectStatus === "replayed"));
              const receiptRevisionMatches =
                receiptBase !== null &&
                receiptResult !== null &&
                revisionSchema.safeParse(receiptBase).success &&
                revisionSchema.safeParse(receiptResult).success &&
                receiptBase === work.expectedBriefRevision &&
                BigInt(receiptResult) ===
                  BigInt(receiptBase) +
                    (row.maintenanceReceiptOutcome === "applied" ? 1n : 0n);
              const effectEvidence = receiptEvidence.success
                ? receiptEvidence.data
                : null;
              const beforeItem = effectEvidence
                ? plan.issueItems.find(
                    ({ issueId }) => issueId === effectEvidence.issueId,
                  )
                : undefined;
              const afterItem = effectEvidence
                ? createSharedCaseBriefMaintenanceIssueGroupItem(
                    currentBrief,
                    effectEvidence.issueId,
                  )
                : null;
              if (
                effectEvidence &&
                beforeItem?.contentDigest ===
                  effectEvidence.beforeContentDigest &&
                afterItem?.contentDigest ===
                  effectEvidence.afterContentDigest &&
                (row.maintenanceReceiptOutcome !== "noop" ||
                  effectEvidence.beforeContentDigest ===
                    effectEvidence.afterContentDigest) &&
                receiptRevisionMatches &&
                receiptOutcomeMatches
              ) {
                completedForThisWork = [afterItem];
              }
            }

            if (completedForThisWork.length === 0) continue;
            const sourceHash = publicationHashes.data[completedGroupSourceId];
            if (!sourceHash) continue;
            for (const item of completedForThisWork) {
              const currentItem =
                createSharedCaseBriefMaintenanceIssueGroupItem(
                  currentBrief,
                  item.issueId,
                );
              if (currentItem && isDeepStrictEqual(currentItem, item)) {
                completedItems.set(item.issueId, item);
              }
            }
            completedHistory.push({
              publicationOperationId: work.publicationOperationId,
              publicationReceiptId: work.publicationReceiptId,
              maintenanceOperationId: work.maintenanceOperationId,
              attemptId: work.attemptId,
              outputSequence: row.publicationOutputSequence.toString(),
              requestDigest: work.requestDigest,
              scopeDigest: work.scopeDigest,
              expectedBriefRevision: work.expectedBriefRevision,
              selectedSourceRef: work.selectedSourceRefs[0],
              selectedSourceHash: sourceHash,
              preparedCountPlan: plan,
              outcomeKind: work.outcomeKind,
              effectStatus: work.effectStatus,
              receiptBaseRevision:
                row.maintenanceReceiptBaseRevision?.toString() ?? null,
              receiptResultingRevision:
                row.maintenanceReceiptResultingRevision?.toString() ?? null,
              receiptOutcome: row.maintenanceReceiptOutcome,
              groupEffectEvidence: row.maintenanceReceiptGroupEffectEvidence,
              completedItems: completedForThisWork,
            });
          }
          if (completedItems.size > 0) {
            completedIssueItemsBySourceId.set(
              completedGroupSourceId,
              completedItems,
            );
            completedGroupHistoryBySourceId.set(
              completedGroupSourceId,
              completedHistory,
            );
            if (input.classifyCompletedGroupCandidates) {
              const eligibleIssueItems =
                selectSharedCaseBriefMaintenanceIssueGroupItems({
                  maintenanceInputs: groupInputs,
                  newIssueId: input.authority.operationId,
                  ...(waterlineSourceIds.has(completedGroupSourceId)
                    ? { continuationSourceIds: [completedGroupSourceId] }
                    : {}),
                });
              const fullyCovered =
                eligibleIssueItems.length > 0 &&
                eligibleIssueItems.every((item) =>
                  isDeepStrictEqual(completedItems.get(item.issueId), item),
                );
              if (fullyCovered) {
                evaluatedSourceIds.add(completedGroupSourceId);
                recordContinuationState(completedGroupSourceId, "evaluated", {
                  completedGroupHistory: completedHistory,
                  eligibleIssueItems,
                });
              }
            }
          }
        }
      }
    }
  }

  const continuationSourceIds = new Set(
    (input.waterlineSourceRefs ?? [])
      .filter(({ sourceId }) => continuationState.get(sourceId) === "pending")
      .map(({ sourceId }) => sourceId),
  );
  const completedIssueGroups = [...completedIssueItemsBySourceId.entries()].map(
    ([sourceId, items]) => ({
      sourceId,
      issueItems: [...items.values()],
    }),
  );
  let continuationProofDigest: string | undefined;
  const proofSourceIds = [...continuationSourceIds];
  for (const group of completedIssueGroups) {
    if (!proofSourceIds.includes(group.sourceId)) {
      proofSourceIds.push(group.sourceId);
    }
  }
  if (proofSourceIds.length > 0) {
    try {
      continuationProofDigest = contentFreeCanonicalDigest(
        "shared_case_brief_waterline_continuation/1",
        {
          publication: {
            principalId: input.authority.principalId,
            threadId: input.authority.threadId,
            operationId: input.authority.operationId,
            publicationReceiptId: input.authority.publicationReceiptId,
            attemptId: input.authority.attemptId,
            runtimeRevision: input.authority.runtimeRevision,
            policyRevision: input.authority.policyRevision,
            outputSequence: input.authority.outputSequence,
          },
          caseId: input.authority.caseId,
          epoch: input.authority.epoch,
          scopeDigest: input.authority.scope.scopeDigest,
          briefRevision: input.authority.briefRevision,
          briefThroughSeq: input.authority.briefThroughSeq,
          selectedSources: proofSourceIds.map((sourceId) => {
            const completedGroupHistory =
              completedGroupHistoryBySourceId.get(sourceId);
            return {
              ref: currentRefsById.get(sourceId),
              contentHash: input.authority.sourceContentHashes[sourceId],
              history: continuationHistoryBySourceId.get(sourceId) ?? [],
              ...(completedGroupHistory === undefined
                ? {}
                : { completedGroupHistory }),
            };
          }),
          ...(completedIssueGroups.length === 0
            ? {}
            : { completedIssueGroups }),
        },
      );
    } catch {
      return null;
    }
  }
  const currentProgress = (
    capacityDeferredSourceId?: string,
  ): IntakeProgress => ({
    evaluatedSourceIds,
    continuationSourceIds,
    unresolvedSourceIds,
    completedIssueGroups,
    ...(continuationProofDigest === undefined
      ? {}
      : { continuationProofDigest }),
    ...(capacityDeferredSourceId === undefined
      ? {}
      : { capacityDeferredSourceId }),
  });

  const capacity = input.capacity;
  const capacityPreparationVersion = input.capacityPreparationVersion;
  const maintenanceStore = input.maintenanceStore;
  const capacityCandidateRefsById = new Map<string, SourceRef>();
  if (capacityPreparationVersion === issueGroupPreparationVersion) {
    for (const ref of input.waterlineSourceRefs ?? []) {
      if (
        continuationSourceIds.has(ref.sourceId) &&
        !unresolvedSourceIds.has(ref.sourceId)
      ) {
        capacityCandidateRefsById.set(ref.sourceId, ref);
      }
    }
  }
  for (const ref of input.candidateSourceRefs) {
    if (
      !evaluatedSourceIds.has(ref.sourceId) &&
      !unresolvedSourceIds.has(ref.sourceId)
    ) {
      capacityCandidateRefsById.set(ref.sourceId, ref);
    }
  }
  const firstCandidate = [...capacityCandidateRefsById.values()].sort(
    compareSourceRefsBySequence,
  )[0];
  if (
    !firstCandidate ||
    !capacity ||
    !capacityPreparationVersion ||
    !maintenanceStore
  ) {
    return currentProgress();
  }

  const currentRef = currentRefsById.get(firstCandidate.sourceId);
  const currentHash =
    input.authority.sourceContentHashes[firstCandidate.sourceId];
  if (!currentRef || !currentHash) return currentProgress();

  const eligibleEvidence = priorRows.flatMap((row) => {
    const work = parseWorkRow(row.work);
    const evidence = work?.capacityEvidence;
    const plan = work?.preparedCountPlan;
    const mayReuseV3IssueGroupAcrossRevision =
      capacityPreparationVersion === issueGroupPreparationVersion &&
      work?.preparationVersion === issueGroupPreparationVersion &&
      plan?.schemaVersion === issueGroupPreparationVersion &&
      evidence?.issueGroup !== undefined;
    if (
      !work ||
      work.state !== "capacity_exceeded_before_dispatch" ||
      work.mode !== "ordinary" ||
      (work.expectedBriefRevision !== input.authority.briefRevision &&
        (!mayReuseV3IssueGroupAcrossRevision ||
          BigInt(work.expectedBriefRevision) >
            BigInt(input.authority.briefRevision))) ||
      work.runtimeRevision !== input.authority.runtimeRevision ||
      work.policyRevision !== input.authority.policyRevision ||
      work.roomId !== input.roomId ||
      work.caseId !== input.authority.caseId ||
      work.epoch !== input.authority.epoch
    ) {
      return [];
    }
    const isV2CapacityEvidence =
      capacityPreparationVersion === issueIndexPreparationVersion &&
      work.preparationVersion === issueIndexPreparationVersion &&
      plan?.schemaVersion === issueIndexPreparationVersion;
    const isV3InitialFullCapacityEvidence =
      capacityPreparationVersion === issueGroupPreparationVersion &&
      plan?.schemaVersion === issueGroupPreparationVersion &&
      work.preparationVersion === issueGroupPreparationVersion &&
      work.expectedBriefRevision === "0" &&
      input.authority.briefRevision === "0" &&
      evidence !== undefined &&
      evidence.projection === "full" &&
      evidence.indexFocus === undefined &&
      evidence.issueGroup === undefined;
    const isV3ReplyFocusCapacityEvidence =
      capacityPreparationVersion === issueGroupPreparationVersion &&
      plan?.schemaVersion === issueGroupPreparationVersion &&
      work.preparationVersion === issueGroupPreparationVersion &&
      evidence !== undefined &&
      evidence.projection === "issue_index" &&
      evidence.indexFocus !== undefined &&
      evidence.issueGroup === undefined;
    const isV3IssueGroupCapacityEvidence =
      capacityPreparationVersion === issueGroupPreparationVersion &&
      plan?.schemaVersion === issueGroupPreparationVersion &&
      work.preparationVersion === issueGroupPreparationVersion &&
      evidence !== undefined &&
      evidence.projection === "issue_index" &&
      evidence.indexFocus === undefined &&
      evidence.issueGroup !== undefined;
    if (
      !evidence ||
      !plan ||
      plan.state !== "pending" ||
      (!isV2CapacityEvidence &&
        !isV3InitialFullCapacityEvidence &&
        !isV3ReplyFocusCapacityEvidence &&
        !isV3IssueGroupCapacityEvidence) ||
      plan.workRequestDigest !== work.requestDigest ||
      plan.selectedSourceIds[0] !== firstCandidate.sourceId ||
      evidence.selectedSourceRef.sourceId !== firstCandidate.sourceId ||
      work.selectedSourceRefs[0]?.sourceId !== firstCandidate.sourceId ||
      !isDeepStrictEqual(
        work.selectedSourceRefs[0],
        evidence.selectedSourceRef,
      ) ||
      evidence.workRequestDigest !== work.requestDigest ||
      evidence.sourceContentHash !== currentHash ||
      evidence.profileDigest !== capacity.profile.digest ||
      evidence.maxInputTokens !== capacity.maxInputTokens ||
      evidence.inputTokens <= capacity.maxInputTokens ||
      !digestSchema.safeParse(evidence.preparedRequestDigest).success ||
      !digestSchema.safeParse(evidence.preparedProjectionDigest).success
    ) {
      return [];
    }

    const publicationDependencies = z
      .array(sourceRefSchema)
      .min(1)
      .safeParse(row.publicationDependencies);
    const publicationHashes = z
      .record(z.string().min(1), digestSchema)
      .safeParse(row.publicationDependencyContentHashes);
    if (
      !publicationDependencies.success ||
      !publicationHashes.success ||
      new Set(publicationDependencies.data.map(({ sourceId }) => sourceId))
        .size !== publicationDependencies.data.length ||
      Object.keys(publicationHashes.data).length !==
        publicationDependencies.data.length ||
      publicationDependencies.data.some(
        ({ sourceId }) => !(sourceId in publicationHashes.data),
      )
    ) {
      return [];
    }
    const originalRef = publicationDependencies.data.find(
      ({ sourceId }) => sourceId === firstCandidate.sourceId,
    );
    const originalHash = publicationHashes.data[firstCandidate.sourceId];
    if (
      !originalRef ||
      !isDeepStrictEqual(originalRef, evidence.selectedSourceRef) ||
      originalHash !== evidence.sourceContentHash ||
      !isDeepStrictEqual(currentRef, evidence.selectedSourceRef)
    ) {
      return [];
    }
    return [{ work, evidence }];
  });
  if (eligibleEvidence.length === 0) return currentProgress();

  const maintenanceInputs =
    await maintenanceStore.readPublishedMaintenanceInputsWithin(
      transaction as Parameters<
        ReturnType<
          typeof createSharedRuntimeCaseBriefStore
        >["readPublishedMaintenanceInputsWithin"]
      >[0],
      {
        principalId: input.authority.principalId,
        threadId: input.authority.threadId,
        operationId: input.authority.operationId,
        publicationReceiptId: input.authority.publicationReceiptId,
        attemptId: input.authority.attemptId,
        runtimeRevision: input.authority.runtimeRevision,
        policyRevision: input.authority.policyRevision,
        expectedBriefRevision: input.authority.briefRevision,
        mode: "ordinary",
        sourceIds: [firstCandidate.sourceId],
        replyFocus: true,
      },
    );
  if (
    maintenanceInputs.status !== "available" ||
    maintenanceInputs.briefRevision !== input.authority.briefRevision ||
    maintenanceInputs.scopeDigest !== input.authority.scope.scopeDigest ||
    maintenanceInputs.sources.length !== 1 ||
    !isDeepStrictEqual(maintenanceInputs.sources[0]?.ref, currentRef)
  ) {
    return currentProgress();
  }

  const firstSource = maintenanceInputs.sources[0];
  const sourceActorId =
    firstSource?.ref.author.kind === "human"
      ? firstSource.ref.author.actorId
      : null;
  const issueIndexAvailable =
    sourceActorId !== null &&
    maintenanceInputs.caseBrief?.issues.some(
      (issue) =>
        issue.status !== "resolved" &&
        issue.perspectives.some(
          (perspective) => perspective.actorId === sourceActorId,
        ),
    ) === true;

  const buildProjection = (
    projection: "full" | "issue_index",
    prepareMode?: "reply_issue",
    issueItems?: readonly CaseIssueGroupItem[],
  ): IntakeCapacityProjection | null => {
    const proposal = createSharedCaseBriefMaintenanceProposal({
      mode: "ordinary",
      maintenanceInputs,
      newIssueId: randomUUID(),
      projection,
      ...(prepareMode === undefined ? {} : { prepareMode }),
      ...(issueItems === undefined ? {} : { issueItems }),
    });
    if (proposal.status !== "ready") return null;
    try {
      const request = buildSharedCaseBriefMaintenanceResponseRequest(
        proposal,
        capacity.profile.profile.modelProfile,
        "ecr_published_intake_capacity_projection",
      );
      const preview: ProviderRequestPreview = {
        schemaVersion: "provider_request_preview/1",
        serializedRequest: JSON.stringify(request),
        priorObservations: [],
      };
      const countProjection =
        buildCaseBriefMaintenanceInputCountProjection(preview);
      return {
        projection,
        ...(proposal.indexFocus === undefined
          ? {}
          : { indexFocus: proposal.indexFocus }),
        ...(proposal.issueItems?.length === 1
          ? { issueGroup: proposal.issueItems[0] }
          : {}),
        projectionDigest: countProjection.projectionDigest,
      } as const;
    } catch {
      return null;
    }
  };

  let currentProjection: IntakeCapacityProjection | null = null;
  let currentIssueGroupProjection: IntakeCapacityProjection | null = null;
  const hasReplyTarget =
    firstSource?.replyTarget !== undefined && firstSource.replyTarget !== null;
  const hasIssueGroupEvidence = eligibleEvidence.some(
    ({ evidence }) => evidence.issueGroup !== undefined,
  );
  const hasOtherCapacityEvidence = eligibleEvidence.some(
    ({ evidence }) => evidence.issueGroup === undefined,
  );
  if (
    hasIssueGroupEvidence &&
    capacityPreparationVersion === issueGroupPreparationVersion &&
    !hasReplyTarget &&
    maintenanceInputs.caseBrief !== null
  ) {
    const remainingIssueItems =
      excludeCompletedSharedCaseBriefMaintenanceIssueGroupItems(
        selectSharedCaseBriefMaintenanceIssueGroupItems({
          maintenanceInputs,
          newIssueId: input.authority.operationId,
          continuationSourceIds: [...continuationSourceIds],
        }),
        completedIssueGroups.find(
          ({ sourceId }) => sourceId === firstCandidate.sourceId,
        )?.issueItems ?? [],
      );
    const minimumIssueItem = remainingIssueItems[0];
    if (minimumIssueItem) {
      currentIssueGroupProjection = buildProjection("issue_index", undefined, [
        minimumIssueItem,
      ]);
    }
  }
  if (hasOtherCapacityEvidence) {
    if (issueIndexAvailable) {
      const ordinaryIndex = buildProjection("issue_index");
      if (ordinaryIndex) {
        const focusedIndex = buildProjection("issue_index", "reply_issue");
        currentProjection = focusedIndex ?? ordinaryIndex;
      }
    } else {
      currentProjection = buildProjection("full");
    }
  }

  for (const { work, evidence } of eligibleEvidence) {
    if (evidence.issueGroup !== undefined) {
      const plan = work.preparedCountPlan;
      const groupProjection = currentIssueGroupProjection;
      if (
        work.preparationVersion === issueGroupPreparationVersion &&
        plan?.schemaVersion === issueGroupPreparationVersion &&
        groupProjection?.issueGroup !== undefined &&
        isDeepStrictEqual(evidence.issueGroup, groupProjection.issueGroup) &&
        evidence.projection === groupProjection.projection &&
        evidence.preparedProjectionDigest === groupProjection.projectionDigest
      ) {
        return currentProgress(firstCandidate.sourceId);
      }
      continue;
    }
    if (!currentProjection) continue;
    if (
      work.preparationVersion === issueGroupPreparationVersion &&
      evidence.indexFocus === undefined &&
      (maintenanceInputs.briefRevision !== "0" ||
        maintenanceInputs.caseBrief !== null)
    ) {
      continue;
    }
    if (
      work.preparationVersion === issueGroupPreparationVersion &&
      evidence.indexFocus !== undefined &&
      currentProjection.indexFocus?.issueId !== evidence.indexFocus.issueId
    ) {
      continue;
    }
    if (
      evidence.projection === currentProjection.projection &&
      evidence.preparedProjectionDigest ===
        currentProjection.projectionDigest &&
      (evidence.indexFocus !== undefined) ===
        (currentProjection.indexFocus !== undefined)
    ) {
      return currentProgress(firstCandidate.sourceId);
    }
  }

  return currentProgress();
}

function readDatabaseClock(transaction: Transaction): Promise<{
  now: Date;
} | null> {
  return transaction
    .execute<{ now: Date | string }>(
      sql`select date_trunc('milliseconds', clock_timestamp()) as now`,
    )
    .then((result) => {
      const value = result.rows[0]?.now;
      if (value === undefined) return null;
      const now = parseDate(value);
      return now ? { now } : null;
    });
}

type ExpiryTransition = ExpirePublishedWorkResult;

async function transitionExpiredWorkWithin(
  transaction: Transaction,
  fixtureNamespace: string,
  work: SharedRuntimeCaseBriefMaintenanceWork,
  now: Date,
): Promise<ExpiryTransition> {
  if (work.state === "expired_before_dispatch") {
    return { status: "expired_before_dispatch", work };
  }
  if (
    work.state === "terminal" ||
    work.state === "needs_reconciliation" ||
    work.state === "capacity_exceeded_before_dispatch"
  ) {
    return { status: "already_terminal", work };
  }
  if (
    work.dispatchDeadlineAt === null ||
    new Date(work.dispatchDeadlineAt).getTime() > now.getTime()
  ) {
    return { status: "not_due", work };
  }

  if (
    work.outcomeAttemptId !== null ||
    work.outcomeResultDigest !== null ||
    work.outcomeKind !== null ||
    work.effectStatus !== null
  ) {
    return { status: "preserved_outcome", work };
  }

  const hasPhysicalAttempt = await hasConversationRuntimePhysicalAttemptUsing(
    transaction,
    {
      fixtureNamespace,
      operationId: work.maintenanceOperationId,
    },
  );
  if (hasPhysicalAttempt) return { status: "preserved_attempt", work };

  const [expired] = await transaction
    .update(sharedRuntimeCaseBriefMaintenanceWork)
    .set({
      state: "expired_before_dispatch",
      leaseOwner: null,
      leaseExpiresAt: null,
      updatedAt: sql<Date>`greatest(
        clock_timestamp(),
        ${sharedRuntimeCaseBriefMaintenanceWork.dispatchDeadlineAt}
      )`,
    })
    .where(
      and(
        eq(
          sharedRuntimeCaseBriefMaintenanceWork.fixtureNamespace,
          fixtureNamespace,
        ),
        eq(
          sharedRuntimeCaseBriefMaintenanceWork.publicationOperationId,
          work.publicationOperationId,
        ),
        eq(sharedRuntimeCaseBriefMaintenanceWork.roomId, work.roomId),
        eq(sharedRuntimeCaseBriefMaintenanceWork.state, work.state),
        eq(
          sharedRuntimeCaseBriefMaintenanceWork.claimFence,
          BigInt(work.claimFence),
        ),
        sql`${sharedRuntimeCaseBriefMaintenanceWork.dispatchDeadlineAt} <= clock_timestamp()`,
        sql`${sharedRuntimeCaseBriefMaintenanceWork.terminalAttemptId} is null`,
        sql`${sharedRuntimeCaseBriefMaintenanceWork.terminalResultDigest} is null`,
        sql`${sharedRuntimeCaseBriefMaintenanceWork.terminalOutcomeKind} is null`,
        sql`${sharedRuntimeCaseBriefMaintenanceWork.terminalEffectStatus} is null`,
      ),
    )
    .returning();
  if (!expired) return { status: "unavailable" };
  const parsed = parseWorkRow(expired);
  return parsed
    ? { status: "expired_before_dispatch", work: parsed }
    : { status: "unavailable" };
}

export function createSharedRuntimeCaseBriefMaintenanceWorkStore(
  options: Readonly<{
    database: EmorapyDatabase;
    fixtureNamespace: string;
    roomId: string;
    leaseDurationMs: number;
    dispatchDurationMs?: number;
    automaticIntakePreparationVersion?:
      typeof issueIndexPreparationVersion | typeof issueGroupPreparationVersion;
    automaticIntakeCapacity?: AutomaticIntakeCapacity;
  }>,
) {
  const {
    database,
    fixtureNamespace,
    roomId,
    leaseDurationMs,
    dispatchDurationMs,
    automaticIntakePreparationVersion,
    automaticIntakeCapacity,
  } = options;
  const intakePreparationVersion =
    automaticIntakePreparationVersion ?? fullCandidatePreparationVersion;
  const capacityPreparationVersion =
    intakePreparationVersion === issueIndexPreparationVersion ||
    intakePreparationVersion === issueGroupPreparationVersion
      ? intakePreparationVersion
      : undefined;
  const parsedIntakeCapacity =
    automaticIntakeCapacity === undefined
      ? null
      : frozenConversationRuntimeProviderProfileSchema.safeParse(
          automaticIntakeCapacity.profile,
        );
  const validOptions =
    typeof fixtureNamespace === "string" &&
    fixtureNamespace.trim().length > 0 &&
    fixtureNamespace.length <= 200 &&
    z.uuid().safeParse(roomId).success &&
    Number.isSafeInteger(leaseDurationMs) &&
    leaseDurationMs >= 1_000 &&
    leaseDurationMs <= 300_000 &&
    (dispatchDurationMs === undefined ||
      (Number.isSafeInteger(dispatchDurationMs) && dispatchDurationMs > 0)) &&
    preparationVersionSchema.safeParse(intakePreparationVersion).success &&
    (automaticIntakeCapacity === undefined ||
      ((intakePreparationVersion === issueIndexPreparationVersion ||
        intakePreparationVersion === issueGroupPreparationVersion) &&
        Number.isSafeInteger(automaticIntakeCapacity.maxInputTokens) &&
        automaticIntakeCapacity.maxInputTokens > 0 &&
        parsedIntakeCapacity?.success === true &&
        parsedIntakeCapacity.data.digest ===
          automaticIntakeCapacity.profile.digest));
  const maintenanceInputsStore =
    automaticIntakeCapacity === undefined &&
    intakePreparationVersion !== issueGroupPreparationVersion
      ? undefined
      : createSharedRuntimeCaseBriefStore({ database, fixtureNamespace });

  async function lockPublishedWorkUsing(
    transaction: Transaction,
    publicationOperationId: string,
  ): Promise<LockedPublishedWorkLookup> {
    const rows = await transaction
      .select()
      .from(sharedRuntimeCaseBriefMaintenanceWork)
      .where(
        and(
          eq(
            sharedRuntimeCaseBriefMaintenanceWork.fixtureNamespace,
            fixtureNamespace,
          ),
          eq(sharedRuntimeCaseBriefMaintenanceWork.roomId, roomId),
          eq(
            sharedRuntimeCaseBriefMaintenanceWork.publicationOperationId,
            publicationOperationId,
          ),
          sql`exists (
            select 1 from shared_runtime_publications as publication
            where publication.fixture_namespace = ${sharedRuntimeCaseBriefMaintenanceWork.fixtureNamespace}
              and publication.operation_id = ${sharedRuntimeCaseBriefMaintenanceWork.publicationOperationId}
              and publication.receipt_id = ${sharedRuntimeCaseBriefMaintenanceWork.publicationReceiptId}
              and publication.attempt_id = ${sharedRuntimeCaseBriefMaintenanceWork.attemptId}
              and publication.room_id = ${roomId}::uuid
          )`,
        ),
      )
      .for("update")
      .limit(2);
    if (rows.length === 0) return { status: "not_found" };
    if (rows.length !== 1 || !rows[0]) return { status: "unavailable" };
    const work = parseWorkRow(rows[0]);
    return work ? { status: "found", work } : { status: "unavailable" };
  }

  async function insertEnqueuedWorkWithin(
    transaction: Transaction,
    input: EnqueueInput,
    verified: AvailableEnqueueAuthority,
    selectedSourceRefs: SourceRef[],
    replayMatches?: (work: SharedRuntimeCaseBriefMaintenanceWork) => boolean,
    preparationVersion?: z.infer<typeof preparationVersionSchema>,
  ): Promise<EnqueuePublishedWorkResult> {
    const digestInput: WorkDigestInput = {
      fixtureNamespace,
      publicationOperationId: verified.operationId,
      publicationReceiptId: verified.publicationReceiptId,
      attemptId: verified.attemptId,
      principalId: verified.principalId,
      roomId: verified.threadId,
      caseId: verified.caseId,
      relationshipId: verified.relationshipId,
      epoch: verified.epoch,
      runtimeRevision: verified.runtimeRevision,
      policyRevision: verified.policyRevision,
      mode: input.mode,
      expectedBriefRevision: input.origin.expectedBriefRevision,
      selectedSourceRefs,
      scopeDigest: verified.scope.scopeDigest,
      ...(preparationVersion === undefined ? {} : { preparationVersion }),
    };
    const requestDigest = workRequestDigest(digestInput);
    const preparedCountPlan =
      preparationVersion === undefined
        ? undefined
        : {
            schemaVersion: preparationVersion,
            state: "pending" as const,
            workRequestDigest: requestDigest,
            selectedSourceIds: selectedSourceRefs.map(
              ({ sourceId }) => sourceId,
            ),
          };
    let dispatchCreatedAt: Date | undefined;
    let dispatchDeadlineAt: Date | undefined;
    if (dispatchDurationMs !== undefined) {
      const creationClock = await readDatabaseClock(transaction);
      if (!creationClock) return { status: "unavailable" };
      dispatchCreatedAt = creationClock.now;
      dispatchDeadlineAt = new Date(
        creationClock.now.getTime() + dispatchDurationMs,
      );
      if (!Number.isFinite(dispatchDeadlineAt.getTime())) {
        return { status: "invalid_input" };
      }
    }
    const [inserted] = await transaction
      .insert(sharedRuntimeCaseBriefMaintenanceWork)
      .values({
        fixtureNamespace,
        publicationOperationId: verified.operationId,
        publicationReceiptId: verified.publicationReceiptId,
        attemptId: verified.attemptId,
        maintenanceOperationId: randomUUID(),
        principalId: verified.principalId,
        roomId: verified.threadId,
        caseId: verified.caseId,
        relationshipId: verified.relationshipId,
        epoch: BigInt(verified.epoch),
        runtimeRevision: verified.runtimeRevision,
        policyRevision: verified.policyRevision,
        mode: input.mode,
        expectedBriefRevision: BigInt(input.origin.expectedBriefRevision),
        selectedSourceRefs,
        ...(preparedCountPlan === undefined ? {} : { preparedCountPlan }),
        scopeDigest: verified.scope.scopeDigest,
        requestDigest,
        state: "queued",
        claimFence: 0n,
        ...(dispatchCreatedAt === undefined || dispatchDeadlineAt === undefined
          ? {}
          : {
              createdAt: dispatchCreatedAt,
              dispatchDeadlineAt,
              updatedAt: dispatchCreatedAt,
            }),
      })
      .onConflictDoNothing({
        target: [
          sharedRuntimeCaseBriefMaintenanceWork.fixtureNamespace,
          sharedRuntimeCaseBriefMaintenanceWork.publicationOperationId,
        ],
      })
      .returning();
    if (inserted) {
      const work = parseWorkRow(inserted);
      return work ? { status: "created", work } : { status: "unavailable" };
    }

    const existingRows = await transaction
      .select()
      .from(sharedRuntimeCaseBriefMaintenanceWork)
      .where(
        and(
          eq(
            sharedRuntimeCaseBriefMaintenanceWork.fixtureNamespace,
            fixtureNamespace,
          ),
          eq(
            sharedRuntimeCaseBriefMaintenanceWork.publicationOperationId,
            verified.operationId,
          ),
          eq(sharedRuntimeCaseBriefMaintenanceWork.roomId, roomId),
        ),
      )
      .for("update")
      .limit(2);
    if (existingRows.length !== 1 || !existingRows[0]) {
      return { status: "unavailable" };
    }
    const existing = parseWorkRow(existingRows[0]);
    if (!existing) return { status: "unavailable" };
    const matches = replayMatches
      ? replayMatches(existing)
      : matchesEnqueueRequest(existing, input, fixtureNamespace);
    return matches
      ? { status: "replayed", work: existing }
      : { status: "conflict" };
  }

  async function replayPublishedIntakeWorkWithin(
    transaction: Transaction,
    input: IntakeEnqueueInput,
    expectedMode?: WorkMode,
  ): Promise<EnqueuePublishedWorkResult | null> {
    const priorWorkQuery = transaction
      .select()
      .from(sharedRuntimeCaseBriefMaintenanceWork)
      .where(
        and(
          eq(
            sharedRuntimeCaseBriefMaintenanceWork.fixtureNamespace,
            fixtureNamespace,
          ),
          eq(
            sharedRuntimeCaseBriefMaintenanceWork.publicationOperationId,
            input.operationId,
          ),
          eq(sharedRuntimeCaseBriefMaintenanceWork.roomId, roomId),
        ),
      );
    const priorRows =
      expectedMode === "rebuild"
        ? await priorWorkQuery.limit(2)
        : await priorWorkQuery.for("update").limit(2);
    if (priorRows.length > 1) return { status: "unavailable" };
    const priorRow = priorRows[0];
    if (!priorRow) return null;

    const sequence = BigInt(input.outputSequence);
    const page = await readSharedRuntimePublishedIntakeUsing(transaction, {
      fixtureNamespace,
      roomId,
      caseId: input.caseId,
      epoch: input.epoch,
      afterOutputSeq: (sequence - 1n).toString(),
      throughOutputSeq: input.outputSequence,
      pageSize: 1,
    });
    if (page.status === "empty") return { status: "not_ready" };
    if (page.status !== "available") {
      return { status: mapAuthorityFailure(page.status) };
    }
    if (
      page.publications.length !== 1 ||
      !page.publications[0] ||
      !intakeInputMatchesMetadata(input, page.publications[0])
    ) {
      return { status: "authority_changed" };
    }
    const priorWork = parseWorkRow(priorRow);
    if (!priorWork) return { status: "unavailable" };
    return (expectedMode === undefined || priorWork.mode === expectedMode) &&
      matchesIntakeCandidateWork(priorWork, input, fixtureNamespace)
      ? { status: "replayed", work: priorWork }
      : { status: "conflict" };
  }

  async function enqueuePublishedWork(
    rawInput: unknown,
  ): Promise<EnqueuePublishedWorkResult> {
    if (!validOptions) return { status: "invalid_input" };
    const input = parseInput(enqueueInputSchema, rawInput);
    if (
      !input ||
      !validRevisionWithinBigint(input.origin.expectedBriefRevision)
    ) {
      return { status: "invalid_input" };
    }
    if (new Set(input.sourceIds).size !== input.sourceIds.length) {
      return { status: "invalid_input" };
    }
    if (input.origin.threadId !== roomId) {
      return { status: "authority_changed" };
    }

    try {
      return await database.transaction(async (transaction) => {
        const priorRows = await transaction
          .select()
          .from(sharedRuntimeCaseBriefMaintenanceWork)
          .where(
            and(
              eq(
                sharedRuntimeCaseBriefMaintenanceWork.fixtureNamespace,
                fixtureNamespace,
              ),
              eq(
                sharedRuntimeCaseBriefMaintenanceWork.publicationOperationId,
                input.origin.operationId,
              ),
              eq(sharedRuntimeCaseBriefMaintenanceWork.roomId, roomId),
            ),
          )
          .for("update")
          .limit(2);
        if (priorRows.length > 1) return { status: "unavailable" };
        const priorRow = priorRows[0];
        if (priorRow) {
          const priorWork = parseWorkRow(priorRow);
          if (!priorWork) return { status: "unavailable" };
          return matchesEnqueueRequest(priorWork, input, fixtureNamespace)
            ? { status: "replayed", work: priorWork }
            : { status: "conflict" };
        }

        const verified =
          input.mode === "ordinary"
            ? await readPublishedSharedCaseBriefAuthorityUsing(transaction, {
                fixtureNamespace,
                ...input.origin,
              })
            : await readPublishedSharedCaseBriefRebuildAuthorityUsing(
                transaction,
                {
                  fixtureNamespace,
                  ...input.origin,
                },
              );
        if (verified.status !== "available") {
          return { status: mapAuthorityFailure(verified.status) };
        }
        if (
          verified.threadId !== roomId ||
          verified.operationId !== input.origin.operationId ||
          verified.publicationReceiptId !== input.origin.publicationReceiptId ||
          verified.attemptId !== input.origin.attemptId ||
          verified.principalId !== input.origin.principalId ||
          verified.briefRevision !== input.origin.expectedBriefRevision
        ) {
          return { status: "authority_changed" };
        }

        const refsById = new Map(
          verified.sourceRefs.map((ref) => [ref.sourceId, ref]),
        );
        const selectedSourceRefs: SourceRef[] = [];
        for (const sourceId of input.sourceIds) {
          const ref = refsById.get(sourceId);
          if (!ref || ref.threadId !== roomId || ref.author.kind !== "human") {
            return { status: "invalid_input" };
          }
          selectedSourceRefs.push(ref);
        }

        return insertEnqueuedWorkWithin(
          transaction,
          input,
          verified,
          selectedSourceRefs,
        );
      });
    } catch {
      return { status: "unavailable" };
    }
  }

  async function enqueuePublishedIntakeWork(
    rawInput: unknown,
  ): Promise<EnqueuePublishedWorkResult> {
    if (!validOptions) return { status: "invalid_input" };
    const input = parseInput(intakeEnqueueInputSchema, rawInput);
    if (
      !input ||
      !validRevisionWithinBigint(input.epoch) ||
      !validRevisionWithinBigint(input.outputSequence)
    ) {
      return { status: "invalid_input" };
    }
    if (
      input.fixtureNamespace !== fixtureNamespace ||
      input.roomId !== roomId
    ) {
      return { status: "authority_changed" };
    }

    try {
      return await database.transaction(async (transaction) => {
        const replay = await replayPublishedIntakeWorkWithin(
          transaction,
          input,
        );
        if (replay !== null) return replay;

        const verified = await readPublishedSharedCaseBriefIntakeAuthorityUsing(
          transaction,
          input,
        );
        if (verified.status !== "available") {
          return { status: mapAuthorityFailure(verified.status) };
        }

        const currentHumanSourceRefs = verified.sourceRefs.filter(
          (ref) => ref.threadId === roomId && ref.author.kind === "human",
        );
        const candidateSourceRefs = currentHumanSourceRefs
          .filter((ref) => BigInt(ref.seq) > BigInt(verified.briefThroughSeq))
          .sort(compareSourceRefsBySequence);
        const waterlineSourceRefs = currentHumanSourceRefs
          .filter((ref) => BigInt(ref.seq) <= BigInt(verified.briefThroughSeq))
          .sort(compareSourceRefsBySequence);
        if (
          intakePreparationVersion === issueGroupPreparationVersion &&
          candidateSourceRefs.length + waterlineSourceRefs.length > 0 &&
          (await hasEarlierQueuedIntakeWorkUsing(transaction, {
            fixtureNamespace,
            roomId,
            authority: verified,
          }))
        ) {
          return { status: "deferred_by_earlier_work" };
        }
        const intakeProgress =
          await readPreviouslyEvaluatedIntakeSourceIdsUsing(transaction, {
            fixtureNamespace,
            roomId,
            authority: verified,
            candidateSourceRefs,
            waterlineSourceRefs,
            intakePreparationVersion,
            ...(intakePreparationVersion === issueGroupPreparationVersion
              ? { classifyCompletedGroupCandidates: true }
              : {}),
            ...(maintenanceInputsStore === undefined
              ? {}
              : {
                  maintenanceStore: maintenanceInputsStore,
                  ...(automaticIntakeCapacity === undefined ||
                  capacityPreparationVersion === undefined
                    ? {}
                    : {
                        capacity: automaticIntakeCapacity,
                        capacityPreparationVersion,
                      }),
                }),
          });
        if (intakeProgress === null) {
          return { status: "unavailable" };
        }
        const selectedSourceRefs = [
          ...waterlineSourceRefs.filter(
            ({ sourceId }) =>
              intakeProgress.continuationSourceIds.has(sourceId) &&
              !intakeProgress.unresolvedSourceIds.has(sourceId) &&
              sourceId !== intakeProgress.capacityDeferredSourceId,
          ),
          ...candidateSourceRefs.filter(
            ({ sourceId }) =>
              !intakeProgress.evaluatedSourceIds.has(sourceId) &&
              !intakeProgress.unresolvedSourceIds.has(sourceId) &&
              sourceId !== intakeProgress.capacityDeferredSourceId,
          ),
        ].sort(compareSourceRefsBySequence);
        if (selectedSourceRefs.length === 0) {
          const existingRows = await transaction
            .select()
            .from(sharedRuntimeCaseBriefMaintenanceWork)
            .where(
              and(
                eq(
                  sharedRuntimeCaseBriefMaintenanceWork.fixtureNamespace,
                  fixtureNamespace,
                ),
                eq(
                  sharedRuntimeCaseBriefMaintenanceWork.publicationOperationId,
                  input.operationId,
                ),
                eq(sharedRuntimeCaseBriefMaintenanceWork.roomId, roomId),
              ),
            )
            .limit(2);
          if (existingRows.length > 1) return { status: "unavailable" };
          const existingRow = existingRows[0];
          if (existingRow) {
            const existing = parseWorkRow(existingRow);
            if (!existing) return { status: "unavailable" };
            return matchesIntakeCandidateWork(existing, input, fixtureNamespace)
              ? { status: "replayed", work: existing }
              : { status: "conflict" };
          }
          return { status: "not_required" };
        }

        if (dispatchDurationMs === undefined) {
          return { status: "invalid_input" };
        }

        if (
          intakePreparationVersion !== issueGroupPreparationVersion &&
          (await hasEarlierQueuedIntakeWorkUsing(transaction, {
            fixtureNamespace,
            roomId,
            authority: verified,
          }))
        ) {
          return { status: "deferred_by_earlier_work" };
        }

        const enqueueInput: EnqueueInput = {
          origin: {
            principalId: verified.principalId,
            threadId: verified.threadId,
            operationId: verified.operationId,
            publicationReceiptId: verified.publicationReceiptId,
            attemptId: verified.attemptId,
            runtimeRevision: verified.runtimeRevision,
            policyRevision: verified.policyRevision,
            expectedBriefRevision: verified.briefRevision,
          },
          mode: "ordinary",
          sourceIds: selectedSourceRefs.map(({ sourceId }) => sourceId),
        };
        return insertEnqueuedWorkWithin(
          transaction,
          enqueueInput,
          verified,
          [...selectedSourceRefs],
          (work) => matchesIntakeCandidateWork(work, input, fixtureNamespace),
          intakePreparationVersion,
        );
      });
    } catch {
      return { status: "unavailable" };
    }
  }

  async function enqueuePublishedRebuildIntakeWork(
    rawInput: unknown,
  ): Promise<EnqueuePublishedWorkResult> {
    if (!validOptions) return { status: "invalid_input" };
    const input = parseInput(intakeEnqueueInputSchema, rawInput);
    if (
      !input ||
      !validRevisionWithinBigint(input.epoch) ||
      !validRevisionWithinBigint(input.outputSequence)
    ) {
      return { status: "invalid_input" };
    }
    if (
      input.fixtureNamespace !== fixtureNamespace ||
      input.roomId !== roomId
    ) {
      return { status: "authority_changed" };
    }

    try {
      return await database.transaction(async (transaction) => {
        const priorWork = await replayPublishedIntakeWorkWithin(
          transaction,
          input,
          "rebuild",
        );
        if (priorWork !== null) return priorWork;
        if (dispatchDurationMs === undefined) {
          return { status: "invalid_input" };
        }

        const verified =
          await readPublishedSharedCaseBriefRebuildIntakeAuthorityUsing(
            transaction,
            input,
          );
        const concurrentPriorWork = await replayPublishedIntakeWorkWithin(
          transaction,
          input,
          "rebuild",
        );
        if (concurrentPriorWork !== null) return concurrentPriorWork;
        if (verified.status !== "available") {
          return { status: mapAuthorityFailure(verified.status) };
        }
        if (
          verified.threadId !== roomId ||
          verified.operationId !== input.operationId ||
          verified.publicationReceiptId !== input.receiptId ||
          verified.attemptId !== input.attemptId ||
          verified.principalId !== input.actorId ||
          verified.caseId !== input.caseId ||
          verified.epoch !== input.epoch ||
          verified.runtimeRevision !== input.runtimeRevision ||
          verified.policyRevision !== input.policyRevision ||
          verified.outputSequence !== input.outputSequence
        ) {
          return { status: "authority_changed" };
        }

        if (
          verified.newSourceRefs.length === 0 ||
          !verified.retainedBriefSourceRefs.every((retainedRef) =>
            verified.sourceRefs.some((sourceRef) =>
              isDeepStrictEqual(sourceRef, retainedRef),
            ),
          )
        ) {
          return { status: "not_required" };
        }

        if (
          await hasEarlierUnresolvedRebuildIntakeWorkUsing(transaction, {
            fixtureNamespace,
            roomId,
            operationId: input.operationId,
            authority: verified,
          })
        ) {
          return { status: "deferred_by_earlier_work" };
        }

        const selectedSourceRefs = [...verified.sourceRefs].sort(
          compareSourceRefsBySequence,
        );
        if (
          selectedSourceRefs.length === 0 ||
          new Set(selectedSourceRefs.map(({ sourceId }) => sourceId)).size !==
            selectedSourceRefs.length ||
          selectedSourceRefs.some(
            (ref) => ref.threadId !== roomId || ref.author.kind !== "human",
          )
        ) {
          return { status: "unavailable" };
        }

        const enqueueInput: EnqueueInput = {
          origin: {
            principalId: verified.principalId,
            threadId: verified.threadId,
            operationId: verified.operationId,
            publicationReceiptId: verified.publicationReceiptId,
            attemptId: verified.attemptId,
            runtimeRevision: verified.runtimeRevision,
            policyRevision: verified.policyRevision,
            expectedBriefRevision: verified.briefRevision,
          },
          mode: "rebuild",
          sourceIds: selectedSourceRefs.map(({ sourceId }) => sourceId),
        };
        return insertEnqueuedWorkWithin(
          transaction,
          enqueueInput,
          verified,
          selectedSourceRefs,
          (work) =>
            work.mode === "rebuild" &&
            matchesIntakeCandidateWork(work, input, fixtureNamespace),
        );
      });
    } catch {
      return { status: "unavailable" };
    }
  }

  async function claimPublishedWork(
    rawInput: unknown,
  ): Promise<ClaimPublishedWorkResult> {
    if (!validOptions) return { status: "invalid_input" };
    const input = parseInput(claimInputSchema, rawInput);
    if (!input) return { status: "invalid_input" };

    try {
      return await database.transaction(async (transaction) => {
        await transaction.execute(
          sql`SET TRANSACTION ISOLATION LEVEL READ COMMITTED`,
        );
        const lookup = await lockPublishedWorkUsing(
          transaction,
          input.publicationOperationId,
        );
        if (lookup.status !== "found") return { status: lookup.status };
        const current = lookup.work;

        if (
          current.state === "terminal" ||
          current.state === "needs_reconciliation" ||
          current.state === "capacity_exceeded_before_dispatch"
        ) {
          return { status: current.state, work: current };
        }
        if (current.state === "expired_before_dispatch") {
          return { status: "expired_before_dispatch", work: current };
        }

        const clock = await readDatabaseClock(transaction);
        if (!clock) return { status: "unavailable" };
        const expiry = await transitionExpiredWorkWithin(
          transaction,
          fixtureNamespace,
          current,
          clock.now,
        );
        if (expiry.status === "expired_before_dispatch") {
          return { status: "expired_before_dispatch", work: expiry.work };
        }
        if (expiry.status === "unavailable") return expiry;
        if (
          current.state === "claimed" &&
          current.leaseExpiresAt !== null &&
          new Date(current.leaseExpiresAt).getTime() > clock.now.getTime()
        ) {
          return { status: "busy" };
        }
        const currentFence = BigInt(current.claimFence);
        if (currentFence >= maximumPostgresBigint) {
          return { status: "unavailable" };
        }
        const nextFence = (currentFence + 1n).toString();
        const [updated] = await transaction
          .update(sharedRuntimeCaseBriefMaintenanceWork)
          .set({
            state: "claimed",
            leaseOwner: input.workerId,
            leaseExpiresAt: sql<Date>`clock_timestamp() + (${leaseDurationMs} * interval '1 millisecond')`,
            claimFence: BigInt(nextFence),
            updatedAt: sql<Date>`clock_timestamp()`,
          })
          .where(
            and(
              eq(
                sharedRuntimeCaseBriefMaintenanceWork.fixtureNamespace,
                fixtureNamespace,
              ),
              eq(
                sharedRuntimeCaseBriefMaintenanceWork.publicationOperationId,
                input.publicationOperationId,
              ),
              eq(sharedRuntimeCaseBriefMaintenanceWork.roomId, roomId),
              eq(
                sharedRuntimeCaseBriefMaintenanceWork.claimFence,
                currentFence,
              ),
            ),
          )
          .returning();
        if (!updated) return { status: "unavailable" };
        const work = parseWorkRow(updated);
        if (!work || !work.leaseExpiresAt) return { status: "unavailable" };
        return {
          status: current.state === "queued" ? "claimed" : "reclaimed",
          work,
          workerId: input.workerId,
          fence: nextFence,
          leaseExpiresAt: work.leaseExpiresAt,
        };
      });
    } catch {
      return { status: "unavailable" };
    }
  }

  async function expireBeforeDispatch(
    rawInput: unknown,
  ): Promise<ExpirePublishedWorkResult> {
    if (!validOptions) return { status: "invalid_input" };
    const input = parseInput(expireInputSchema, rawInput);
    if (!input) return { status: "invalid_input" };

    try {
      return await database.transaction(async (transaction) => {
        await transaction.execute(
          sql`SET TRANSACTION ISOLATION LEVEL READ COMMITTED`,
        );
        const lookup = await lockPublishedWorkUsing(
          transaction,
          input.publicationOperationId,
        );
        if (lookup.status !== "found") return { status: lookup.status };
        const work = lookup.work;
        if (work.state === "expired_before_dispatch") {
          return { status: "expired_before_dispatch", work };
        }
        if (
          work.state === "terminal" ||
          work.state === "needs_reconciliation" ||
          work.state === "capacity_exceeded_before_dispatch"
        ) {
          return { status: "already_terminal", work };
        }
        const clock = await readDatabaseClock(transaction);
        if (!clock) return { status: "unavailable" };
        return transitionExpiredWorkWithin(
          transaction,
          fixtureNamespace,
          work,
          clock.now,
        );
      });
    } catch {
      return { status: "unavailable" };
    }
  }

  async function recordProposalEffectWithin(
    transaction: Transaction,
    rawInput: unknown,
  ): Promise<WorkOutcomeWriteResult> {
    const input = parseInput(recordProposalEffectInputSchema, rawInput);
    if (!validOptions || !input) {
      return { status: "invalid_input" };
    }

    try {
      const rows = await transaction
        .select()
        .from(sharedRuntimeCaseBriefMaintenanceWork)
        .where(
          and(
            eq(
              sharedRuntimeCaseBriefMaintenanceWork.fixtureNamespace,
              fixtureNamespace,
            ),
            eq(sharedRuntimeCaseBriefMaintenanceWork.roomId, roomId),
            eq(
              sharedRuntimeCaseBriefMaintenanceWork.publicationOperationId,
              input.publicationOperationId,
            ),
            eq(
              sharedRuntimeCaseBriefMaintenanceWork.maintenanceOperationId,
              input.maintenanceOperationId,
            ),
          ),
        )
        .for("update")
        .limit(2);
      if (rows.length === 0) return { status: "stale" };
      if (rows.length !== 1 || !rows[0]) return { status: "unavailable" };
      const work = parseWorkRow(rows[0]);
      if (!work) return { status: "unavailable" };

      const exactOutcome =
        work.outcomeAttemptId === input.attemptId &&
        work.outcomeResultDigest === input.resultDigest &&
        work.outcomeKind === input.outcomeKind &&
        work.effectStatus === input.effectStatus;
      if (work.state !== "claimed") {
        return exactOutcome
          ? { status: "replayed", work }
          : { status: "conflict" };
      }
      if (work.outcomeAttemptId !== null) {
        return exactOutcome
          ? { status: "replayed", work }
          : { status: "conflict" };
      }

      const [updated] = await transaction
        .update(sharedRuntimeCaseBriefMaintenanceWork)
        .set({
          terminalAttemptId: input.attemptId,
          terminalResultDigest: input.resultDigest,
          terminalOutcomeKind: input.outcomeKind,
          terminalEffectStatus: input.effectStatus,
          updatedAt: sql<Date>`clock_timestamp()`,
        })
        .where(
          and(
            eq(
              sharedRuntimeCaseBriefMaintenanceWork.fixtureNamespace,
              fixtureNamespace,
            ),
            eq(
              sharedRuntimeCaseBriefMaintenanceWork.publicationOperationId,
              input.publicationOperationId,
            ),
            eq(
              sharedRuntimeCaseBriefMaintenanceWork.maintenanceOperationId,
              input.maintenanceOperationId,
            ),
            eq(sharedRuntimeCaseBriefMaintenanceWork.state, "claimed"),
            sql`${sharedRuntimeCaseBriefMaintenanceWork.terminalAttemptId} is null`,
          ),
        )
        .returning();
      if (!updated) return { status: "conflict" };
      const parsedWork = parseWorkRow(updated);
      return parsedWork
        ? { status: "recorded", work: parsedWork }
        : { status: "unavailable" };
    } catch {
      return { status: "unavailable" };
    }
  }

  async function finalizeAttemptWithin(
    transaction: Transaction,
    rawInput: unknown,
  ): Promise<WorkOutcomeWriteResult> {
    const input = parseInput(finalizeOutcomeInputSchema, rawInput);
    if (!validOptions || !input || !validRevisionWithinBigint(input.fence)) {
      return { status: "invalid_input" };
    }

    try {
      const registration = await loadRegistrationUsing(
        transaction,
        fixtureNamespace,
        input.maintenanceOperationId,
      );
      if (
        registration.status !== "found" ||
        registration.receipt.firstNode.purpose !== "case_maintenance" ||
        registration.receipt.firstNode.ordinal !== 1
      ) {
        return { status: "unavailable" };
      }
      const attempt = await readConversationRuntimeAttemptUsing(transaction, {
        fixtureNamespace,
        operationId: input.maintenanceOperationId,
        nodeId: registration.receipt.firstNode.nodeId,
      });
      if (attempt.status !== "found") return { status: "unavailable" };
      const firstTerminal = attempt.receipt.firstTerminal;
      if (
        attempt.receipt.operationId !== input.maintenanceOperationId ||
        attempt.receipt.nodeId !== registration.receipt.firstNode.nodeId ||
        attempt.receipt.attemptId !== input.attemptId ||
        firstTerminal === null
      ) {
        return { status: "conflict" };
      }
      const terminalPayload = firstTerminal.payload;
      const terminalOutcomeKind =
        terminalPayload.source === "recovery"
          ? "recovery_without_result"
          : terminalPayload.outcomeKind;
      if (
        terminalPayload.resultDigest !== input.resultDigest ||
        terminalOutcomeKind !== input.outcomeKind
      ) {
        return { status: "conflict" };
      }

      const rows = await transaction
        .select()
        .from(sharedRuntimeCaseBriefMaintenanceWork)
        .where(
          and(
            eq(
              sharedRuntimeCaseBriefMaintenanceWork.fixtureNamespace,
              fixtureNamespace,
            ),
            eq(sharedRuntimeCaseBriefMaintenanceWork.roomId, roomId),
            eq(
              sharedRuntimeCaseBriefMaintenanceWork.publicationOperationId,
              input.publicationOperationId,
            ),
            eq(
              sharedRuntimeCaseBriefMaintenanceWork.maintenanceOperationId,
              input.maintenanceOperationId,
            ),
          ),
        )
        .for("update")
        .limit(2);
      if (rows.length === 0) return { status: "stale" };
      if (rows.length !== 1 || !rows[0]) return { status: "unavailable" };
      const work = parseWorkRow(rows[0]);
      if (!work) return { status: "unavailable" };

      const exactIdentity =
        work.outcomeAttemptId === input.attemptId &&
        work.outcomeResultDigest === input.resultDigest &&
        work.outcomeKind === input.outcomeKind;
      const requestedEffectStatus = input.effectStatus ?? null;
      const effectStatusMatches =
        input.effectStatus === undefined ||
        work.effectStatus === requestedEffectStatus;
      if (work.state === "terminal" || work.state === "needs_reconciliation") {
        return { status: "stale" };
      }
      if (
        work.state !== "claimed" ||
        work.leaseOwner !== input.workerId ||
        work.claimFence !== input.fence ||
        work.leaseExpiresAt === null
      ) {
        return { status: "stale" };
      }
      const clock = await readDatabaseClock(transaction);
      if (!clock) return { status: "unavailable" };
      if (new Date(work.leaseExpiresAt).getTime() <= clock.now.getTime()) {
        return { status: "stale" };
      }
      if (work.outcomeAttemptId !== null && !exactIdentity) {
        return { status: "conflict" };
      }
      if (!effectStatusMatches) return { status: "conflict" };

      const effectStatus = work.effectStatus ?? requestedEffectStatus;
      if (
        input.outcomeKind === "case_maintenance_proposal" &&
        effectStatus !== null &&
        !maintenanceEffectStatusSchema.safeParse(effectStatus).success
      ) {
        return { status: "invalid_input" };
      }
      const state =
        input.outcomeKind === "case_maintenance_proposal" &&
        effectStatus === null
          ? "needs_reconciliation"
          : "terminal";
      const [updated] = await transaction
        .update(sharedRuntimeCaseBriefMaintenanceWork)
        .set({
          state,
          leaseOwner: null,
          leaseExpiresAt: null,
          terminalAttemptId: input.attemptId,
          terminalResultDigest: input.resultDigest,
          terminalOutcomeKind: input.outcomeKind,
          terminalEffectStatus: effectStatus,
          updatedAt: sql<Date>`clock_timestamp()`,
        })
        .where(
          and(
            eq(
              sharedRuntimeCaseBriefMaintenanceWork.fixtureNamespace,
              fixtureNamespace,
            ),
            eq(
              sharedRuntimeCaseBriefMaintenanceWork.publicationOperationId,
              input.publicationOperationId,
            ),
            eq(
              sharedRuntimeCaseBriefMaintenanceWork.maintenanceOperationId,
              input.maintenanceOperationId,
            ),
            eq(sharedRuntimeCaseBriefMaintenanceWork.state, "claimed"),
            eq(
              sharedRuntimeCaseBriefMaintenanceWork.leaseOwner,
              input.workerId,
            ),
            eq(
              sharedRuntimeCaseBriefMaintenanceWork.claimFence,
              BigInt(input.fence),
            ),
          ),
        )
        .returning();
      if (!updated) return { status: "stale" };
      const parsedWork = parseWorkRow(updated);
      if (!parsedWork) return { status: "unavailable" };
      if (
        parsedWork.state !== "terminal" &&
        parsedWork.state !== "needs_reconciliation"
      ) {
        return { status: "unavailable" };
      }
      return { status: parsedWork.state, work: parsedWork };
    } catch {
      return { status: "unavailable" };
    }
  }

  async function recordCapacityExceededBeforeDispatchWithin(
    transaction: Transaction,
    rawInput: unknown,
  ): Promise<CapacityTransitionResult> {
    const input = parseInput(capacityTransitionInputSchema, rawInput);
    if (!validOptions || !input || !validRevisionWithinBigint(input.fence)) {
      return { status: "invalid_input" };
    }
    if (
      input.countEvidence.requestDigest !== input.preparedRequestDigest ||
      input.countEvidence.projectionDigest !== input.preparedProjectionDigest ||
      input.countEvidence.inputTokens <= input.maxInputTokens
    ) {
      return { status: "invalid_input" };
    }
    if (
      input.capacityEvidence &&
      (input.capacityEvidence.workRequestDigest !== input.workRequestDigest ||
        input.capacityEvidence.preparedRequestDigest !==
          input.preparedRequestDigest ||
        input.capacityEvidence.preparedProjectionDigest !==
          input.preparedProjectionDigest ||
        input.capacityEvidence.inputTokens !==
          input.countEvidence.inputTokens ||
        input.capacityEvidence.maxInputTokens !== input.maxInputTokens ||
        input.capacityEvidence.method !== input.countEvidence.method)
    ) {
      return { status: "invalid_input" };
    }

    try {
      const lookup = await lockPublishedWorkUsing(
        transaction,
        input.publicationOperationId,
      );
      if (lookup.status === "not_found") return { status: "stale" };
      if (lookup.status !== "found") return { status: "unavailable" };
      const work = lookup.work;
      if (
        work.maintenanceOperationId !== input.maintenanceOperationId ||
        work.requestDigest !== input.workRequestDigest ||
        work.scopeDigest !== input.scopeDigest ||
        work.claimFence !== input.fence
      ) {
        return { status: "stale" };
      }
      if (work.state === "capacity_exceeded_before_dispatch") {
        return input.capacityEvidence === undefined ||
          (work.capacityEvidence !== undefined &&
            isDeepStrictEqual(work.capacityEvidence, input.capacityEvidence))
          ? { status: "capacity_exceeded_before_dispatch", work }
          : { status: "stale" };
      }
      if (
        work.state !== "claimed" ||
        work.leaseOwner !== input.workerId ||
        work.leaseExpiresAt === null ||
        work.outcomeAttemptId !== null ||
        work.outcomeResultDigest !== null ||
        work.outcomeKind !== null ||
        work.effectStatus !== null
      ) {
        return { status: "stale" };
      }
      if (input.capacityEvidence) {
        const plan = work.preparedCountPlan;
        if (
          work.mode !== "ordinary" ||
          plan?.state !== "pending" ||
          (plan.schemaVersion !== issueIndexPreparationVersion &&
            plan.schemaVersion !== issueGroupPreparationVersion) ||
          plan.workRequestDigest !== work.requestDigest ||
          plan.selectedSourceIds[0] !==
            input.capacityEvidence.selectedSourceRef.sourceId ||
          (input.capacityEvidence.issueGroup !== undefined &&
            (plan.schemaVersion !== issueGroupPreparationVersion ||
              input.capacityEvidence.projection !== "issue_index")) ||
          !work.selectedSourceRefs.some((ref) =>
            isDeepStrictEqual(ref, input.capacityEvidence!.selectedSourceRef),
          )
        ) {
          return { status: "invalid_input" };
        }
        const publicationRows = await transaction
          .select({
            dependencyContentHashes:
              sharedRuntimePublications.dependencyContentHashes,
          })
          .from(sharedRuntimePublications)
          .where(
            and(
              eq(sharedRuntimePublications.fixtureNamespace, fixtureNamespace),
              eq(
                sharedRuntimePublications.operationId,
                work.publicationOperationId,
              ),
              eq(
                sharedRuntimePublications.receiptId,
                work.publicationReceiptId,
              ),
              eq(sharedRuntimePublications.attemptId, work.attemptId),
              eq(sharedRuntimePublications.roomId, roomId),
            ),
          )
          .limit(2);
        if (publicationRows.length !== 1 || !publicationRows[0]) {
          return { status: "unavailable" };
        }
        if (
          publicationRows[0].dependencyContentHashes[
            input.capacityEvidence.selectedSourceRef.sourceId
          ] !== input.capacityEvidence.sourceContentHash
        ) {
          return { status: "stale" };
        }
      }

      const clock = await readDatabaseClock(transaction);
      if (!clock) return { status: "unavailable" };
      const leaseExpiry = new Date(work.leaseExpiresAt);
      const storedDeadline = work.dispatchDeadlineAt
        ? new Date(work.dispatchDeadlineAt)
        : null;
      const fallbackDeadline =
        storedDeadline === null && dispatchDurationMs !== undefined
          ? new Date(new Date(work.createdAt).getTime() + dispatchDurationMs)
          : null;
      const deadline = storedDeadline ?? fallbackDeadline;
      if (
        !Number.isFinite(leaseExpiry.getTime()) ||
        !deadline ||
        !Number.isFinite(deadline.getTime()) ||
        leaseExpiry.getTime() <= clock.now.getTime() ||
        deadline.getTime() <= clock.now.getTime()
      ) {
        return { status: "stale" };
      }

      const hasPhysicalAttempt =
        await hasConversationRuntimePhysicalAttemptUsing(transaction, {
          fixtureNamespace,
          operationId: work.maintenanceOperationId,
        });
      if (hasPhysicalAttempt) return { status: "stale" };

      const deadlineIsOpen =
        dispatchDurationMs === undefined
          ? sql`${sharedRuntimeCaseBriefMaintenanceWork.dispatchDeadlineAt} > clock_timestamp()`
          : sql`coalesce(
              ${sharedRuntimeCaseBriefMaintenanceWork.dispatchDeadlineAt},
              ${sharedRuntimeCaseBriefMaintenanceWork.createdAt} +
                (${dispatchDurationMs} * interval '1 millisecond')
            ) > clock_timestamp()`;
      const [updated] = await transaction
        .update(sharedRuntimeCaseBriefMaintenanceWork)
        .set({
          state: "capacity_exceeded_before_dispatch",
          ...(input.capacityEvidence === undefined
            ? {}
            : { capacityEvidence: input.capacityEvidence }),
          leaseOwner: null,
          leaseExpiresAt: null,
          updatedAt: sql<Date>`clock_timestamp()`,
        })
        .where(
          and(
            eq(
              sharedRuntimeCaseBriefMaintenanceWork.fixtureNamespace,
              fixtureNamespace,
            ),
            eq(sharedRuntimeCaseBriefMaintenanceWork.roomId, roomId),
            eq(
              sharedRuntimeCaseBriefMaintenanceWork.publicationOperationId,
              input.publicationOperationId,
            ),
            eq(sharedRuntimeCaseBriefMaintenanceWork.state, "claimed"),
            eq(
              sharedRuntimeCaseBriefMaintenanceWork.leaseOwner,
              input.workerId,
            ),
            eq(
              sharedRuntimeCaseBriefMaintenanceWork.claimFence,
              BigInt(input.fence),
            ),
            sql`${sharedRuntimeCaseBriefMaintenanceWork.leaseExpiresAt} > clock_timestamp()`,
            deadlineIsOpen,
            sql`${sharedRuntimeCaseBriefMaintenanceWork.terminalAttemptId} is null`,
            sql`${sharedRuntimeCaseBriefMaintenanceWork.terminalResultDigest} is null`,
            sql`${sharedRuntimeCaseBriefMaintenanceWork.terminalOutcomeKind} is null`,
            sql`${sharedRuntimeCaseBriefMaintenanceWork.terminalEffectStatus} is null`,
          ),
        )
        .returning();
      if (!updated) return { status: "stale" };
      const parsedWork = parseWorkRow(updated);
      return parsedWork?.state === "capacity_exceeded_before_dispatch"
        ? { status: "capacity_exceeded_before_dispatch", work: parsedWork }
        : { status: "unavailable" };
    } catch {
      return { status: "unavailable" };
    }
  }

  async function recordPreparedCountPlanWithin(
    transaction: Transaction,
    rawInput: unknown,
  ): Promise<PreparedCountPlanTransitionResult> {
    const input = parseInput(preparedCountPlanInputSchema, rawInput);
    if (!validOptions || !input || !validRevisionWithinBigint(input.fence)) {
      return { status: "invalid_input" };
    }
    if (
      input.preparedRequestDigest.length !== 64 ||
      input.preparedProjectionDigest.length !== 64 ||
      input.inputTokens > input.maxInputTokens ||
      new Set(input.selectedSourceIds).size !== input.selectedSourceIds.length
    ) {
      return { status: "invalid_input" };
    }

    try {
      const lookup = await lockPublishedWorkUsing(
        transaction,
        input.publicationOperationId,
      );
      if (lookup.status === "not_found") return { status: "stale" };
      if (lookup.status !== "found") return { status: "unavailable" };
      const work = lookup.work;
      if (
        work.maintenanceOperationId !== input.maintenanceOperationId ||
        work.requestDigest !== input.workRequestDigest ||
        work.scopeDigest !== input.scopeDigest ||
        work.claimFence !== input.fence ||
        work.mode !== "ordinary" ||
        !sourceIdsMatchOrderedPrefix(
          input.selectedSourceIds,
          work.selectedSourceRefs,
        )
      ) {
        return { status: "stale" };
      }
      if (
        work.state !== "claimed" ||
        work.leaseOwner !== input.workerId ||
        work.leaseExpiresAt === null ||
        work.outcomeAttemptId !== null ||
        work.outcomeResultDigest !== null ||
        work.outcomeKind !== null ||
        work.effectStatus !== null
      ) {
        return { status: "stale" };
      }
      const plan = work.preparedCountPlan;
      if (!plan || plan.workRequestDigest !== work.requestDigest) {
        return { status: "stale" };
      }
      if (
        (plan.schemaVersion === fullCandidatePreparationVersion &&
          input.projection !== undefined) ||
        ((plan.schemaVersion === issueIndexPreparationVersion ||
          plan.schemaVersion === issueGroupPreparationVersion) &&
          input.projection === undefined)
      ) {
        return { status: "invalid_input" };
      }
      if (
        input.indexFocus !== undefined &&
        (plan.schemaVersion === fullCandidatePreparationVersion ||
          input.projection !== "issue_index" ||
          input.selectedSourceIds.length !== 1)
      ) {
        return { status: "invalid_input" };
      }
      if (
        input.issueItems !== undefined &&
        (plan.schemaVersion !== issueGroupPreparationVersion ||
          input.projection !== "issue_index" ||
          input.selectedSourceIds.length !== 1 ||
          input.indexFocus !== undefined)
      ) {
        return { status: "invalid_input" };
      }
      const countProof = {
        state: "counted" as const,
        workRequestDigest: work.requestDigest,
        selectedSourceIds: [...input.selectedSourceIds],
        bindingDigest: input.bindingDigest,
        preparedRequestDigest: input.preparedRequestDigest,
        preparedProjectionDigest: input.preparedProjectionDigest,
        inputTokens: input.inputTokens,
        method: input.method,
        ...(input.indexFocus === undefined
          ? {}
          : { indexFocus: input.indexFocus }),
        ...(input.issueItems === undefined
          ? {}
          : { issueItems: input.issueItems }),
      };
      const frozenPlan: PreparedCountPlan =
        plan.schemaVersion === fullCandidatePreparationVersion
          ? {
              schemaVersion: fullCandidatePreparationVersion,
              ...countProof,
            }
          : plan.schemaVersion === issueIndexPreparationVersion
            ? {
                schemaVersion: issueIndexPreparationVersion,
                ...countProof,
                projection: input.projection!,
              }
            : {
                schemaVersion: issueGroupPreparationVersion,
                ...countProof,
                projection: input.projection!,
              };
      if (plan.state === "counted") {
        return isDeepStrictEqual(plan, frozenPlan)
          ? { status: "replayed", work }
          : { status: "stale" };
      }

      const clock = await readDatabaseClock(transaction);
      if (!clock) return { status: "unavailable" };
      const leaseExpiry = new Date(work.leaseExpiresAt);
      const storedDeadline = work.dispatchDeadlineAt
        ? new Date(work.dispatchDeadlineAt)
        : null;
      const fallbackDeadline =
        storedDeadline === null && dispatchDurationMs !== undefined
          ? new Date(new Date(work.createdAt).getTime() + dispatchDurationMs)
          : null;
      const deadline = storedDeadline ?? fallbackDeadline;
      if (
        !Number.isFinite(leaseExpiry.getTime()) ||
        !deadline ||
        !Number.isFinite(deadline.getTime()) ||
        leaseExpiry.getTime() <= clock.now.getTime() ||
        deadline.getTime() <= clock.now.getTime()
      ) {
        return { status: "stale" };
      }

      const hasPhysicalAttempt =
        await hasConversationRuntimePhysicalAttemptUsing(transaction, {
          fixtureNamespace,
          operationId: work.maintenanceOperationId,
        });
      if (hasPhysicalAttempt) return { status: "stale" };

      const deadlineIsOpen =
        dispatchDurationMs === undefined
          ? sql`${sharedRuntimeCaseBriefMaintenanceWork.dispatchDeadlineAt} > clock_timestamp()`
          : sql`coalesce(
              ${sharedRuntimeCaseBriefMaintenanceWork.dispatchDeadlineAt},
              ${sharedRuntimeCaseBriefMaintenanceWork.createdAt} +
                (${dispatchDurationMs} * interval '1 millisecond')
            ) > clock_timestamp()`;
      const [updated] = await transaction
        .update(sharedRuntimeCaseBriefMaintenanceWork)
        .set({
          preparedCountPlan: frozenPlan,
          updatedAt: sql<Date>`clock_timestamp()`,
        })
        .where(
          and(
            eq(
              sharedRuntimeCaseBriefMaintenanceWork.fixtureNamespace,
              fixtureNamespace,
            ),
            eq(sharedRuntimeCaseBriefMaintenanceWork.roomId, roomId),
            eq(
              sharedRuntimeCaseBriefMaintenanceWork.publicationOperationId,
              input.publicationOperationId,
            ),
            eq(sharedRuntimeCaseBriefMaintenanceWork.state, "claimed"),
            eq(
              sharedRuntimeCaseBriefMaintenanceWork.leaseOwner,
              input.workerId,
            ),
            eq(
              sharedRuntimeCaseBriefMaintenanceWork.claimFence,
              BigInt(input.fence),
            ),
            sql`${sharedRuntimeCaseBriefMaintenanceWork.requestDigest} = ${input.workRequestDigest}`,
            sql`${sharedRuntimeCaseBriefMaintenanceWork.scopeDigest} = ${input.scopeDigest}`,
            sql`${sharedRuntimeCaseBriefMaintenanceWork.leaseExpiresAt} > clock_timestamp()`,
            deadlineIsOpen,
            sql`${sharedRuntimeCaseBriefMaintenanceWork.terminalAttemptId} is null`,
            sql`${sharedRuntimeCaseBriefMaintenanceWork.terminalResultDigest} is null`,
            sql`${sharedRuntimeCaseBriefMaintenanceWork.terminalOutcomeKind} is null`,
            sql`${sharedRuntimeCaseBriefMaintenanceWork.terminalEffectStatus} is null`,
          ),
        )
        .returning();
      if (!updated) return { status: "stale" };
      const parsedWork = parseWorkRow(updated);
      return parsedWork?.preparedCountPlan?.state === "counted"
        ? { status: "frozen", work: parsedWork }
        : { status: "unavailable" };
    } catch {
      return { status: "unavailable" };
    }
  }

  async function authorizeCurrentClaimWithin(
    transaction: Transaction,
    rawInput: unknown,
  ): Promise<
    Readonly<{
      status: "authorized" | "stale" | "invalid_input" | "unavailable";
    }>
  > {
    if (!validOptions) return { status: "invalid_input" };
    const input = parseInput(authorizeInputSchema, rawInput);
    if (!input || !validRevisionWithinBigint(input.fence)) {
      return { status: "invalid_input" };
    }

    try {
      const rows = await transaction
        .select()
        .from(sharedRuntimeCaseBriefMaintenanceWork)
        .where(
          and(
            eq(
              sharedRuntimeCaseBriefMaintenanceWork.fixtureNamespace,
              fixtureNamespace,
            ),
            eq(sharedRuntimeCaseBriefMaintenanceWork.roomId, roomId),
            eq(
              sharedRuntimeCaseBriefMaintenanceWork.publicationOperationId,
              input.publicationOperationId,
            ),
            eq(
              sharedRuntimeCaseBriefMaintenanceWork.maintenanceOperationId,
              input.maintenanceOperationId,
            ),
            sql`exists (
              select 1 from shared_runtime_publications as publication
              where publication.fixture_namespace = ${sharedRuntimeCaseBriefMaintenanceWork.fixtureNamespace}
                and publication.operation_id = ${sharedRuntimeCaseBriefMaintenanceWork.publicationOperationId}
                and publication.receipt_id = ${sharedRuntimeCaseBriefMaintenanceWork.publicationReceiptId}
                and publication.attempt_id = ${sharedRuntimeCaseBriefMaintenanceWork.attemptId}
                and publication.room_id = ${roomId}::uuid
            )`,
          ),
        )
        .for("share")
        .limit(2);
      if (rows.length === 0) return { status: "stale" };
      if (rows.length !== 1 || !rows[0]) return { status: "unavailable" };
      const work = parseWorkRow(rows[0]);
      if (!work) return { status: "unavailable" };
      if (
        work.state !== "claimed" ||
        work.leaseOwner !== input.workerId ||
        work.claimFence !== input.fence ||
        work.leaseExpiresAt === null
      ) {
        return { status: "stale" };
      }
      if (input.expectedPreparedCountPlan) {
        const actualPlan = work.preparedCountPlan;
        const expectedPlan = input.expectedPreparedCountPlan;
        if (
          actualPlan?.state !== "counted" ||
          expectedPlan.workRequestDigest !== work.requestDigest ||
          !sourceIdsMatchOrderedPrefix(
            expectedPlan.selectedSourceIds,
            work.selectedSourceRefs,
          ) ||
          actualPlan.schemaVersion !== expectedPlan.schemaVersion ||
          actualPlan.workRequestDigest !== expectedPlan.workRequestDigest ||
          actualPlan.selectedSourceIds.length !==
            expectedPlan.selectedSourceIds.length ||
          !actualPlan.selectedSourceIds.every(
            (sourceId, index) =>
              sourceId === expectedPlan.selectedSourceIds[index],
          ) ||
          actualPlan.bindingDigest !== expectedPlan.bindingDigest ||
          actualPlan.preparedRequestDigest !==
            expectedPlan.preparedRequestDigest ||
          actualPlan.preparedProjectionDigest !==
            expectedPlan.preparedProjectionDigest ||
          actualPlan.inputTokens !== expectedPlan.inputTokens ||
          actualPlan.method !== expectedPlan.method ||
          !isDeepStrictEqual(
            actualPlan.schemaVersion === issueIndexPreparationVersion
              ? actualPlan.indexFocus
              : undefined,
            expectedPlan.schemaVersion === issueIndexPreparationVersion
              ? expectedPlan.indexFocus
              : undefined,
          ) ||
          (actualPlan.schemaVersion === issueIndexPreparationVersion &&
            (expectedPlan.schemaVersion !== issueIndexPreparationVersion ||
              actualPlan.projection !== expectedPlan.projection)) ||
          (actualPlan.schemaVersion === issueGroupPreparationVersion &&
            (expectedPlan.schemaVersion !== issueGroupPreparationVersion ||
              actualPlan.projection !== expectedPlan.projection ||
              !isDeepStrictEqual(
                actualPlan.indexFocus,
                expectedPlan.indexFocus,
              ) ||
              !isDeepStrictEqual(
                actualPlan.issueItems,
                expectedPlan.issueItems,
              )))
        ) {
          return { status: "stale" };
        }
      }
      const clock = await readDatabaseClock(transaction);
      if (!clock) return { status: "unavailable" };
      if (new Date(work.leaseExpiresAt).getTime() <= clock.now.getTime()) {
        return { status: "stale" };
      }
      return { status: "authorized" };
    } catch {
      return { status: "unavailable" };
    }
  }

  async function readPublishedIntakeContinuationWithin(
    transaction: Transaction,
    rawInput: unknown,
  ): Promise<SharedRuntimeCaseBriefMaintenanceWaterlineAuthorization> {
    if (!validOptions) return { status: "invalid_input" };
    const input = parseInput(intakeContinuationInputSchema, rawInput);
    if (!input || !validRevisionWithinBigint(input.fence)) {
      return { status: "invalid_input" };
    }

    try {
      const workRows = await transaction
        .select()
        .from(sharedRuntimeCaseBriefMaintenanceWork)
        .where(
          and(
            eq(
              sharedRuntimeCaseBriefMaintenanceWork.fixtureNamespace,
              fixtureNamespace,
            ),
            eq(sharedRuntimeCaseBriefMaintenanceWork.roomId, roomId),
            eq(
              sharedRuntimeCaseBriefMaintenanceWork.publicationOperationId,
              input.publicationOperationId,
            ),
            eq(
              sharedRuntimeCaseBriefMaintenanceWork.maintenanceOperationId,
              input.maintenanceOperationId,
            ),
          ),
        )
        .limit(2);
      if (workRows.length === 0) return { status: "stale" };
      if (workRows.length !== 1 || !workRows[0]) {
        return { status: "unavailable" };
      }
      const work = parseWorkRow(workRows[0]);
      if (!work) return { status: "unavailable" };
      if (
        work.mode !== "ordinary" ||
        work.preparationVersion === undefined ||
        work.state !== "claimed" ||
        work.leaseOwner !== input.workerId ||
        work.claimFence !== input.fence
      ) {
        return work.mode === "ordinary" &&
          work.state === "claimed" &&
          work.leaseOwner === input.workerId &&
          work.claimFence === input.fence
          ? { status: "not_applicable" }
          : { status: "stale" };
      }

      const publicationRows = await transaction
        .select({
          receiptId: sharedRuntimePublications.receiptId,
          operationId: sharedRuntimePublications.operationId,
          actorId: sharedRuntimePublications.actorUserId,
          attemptId: sharedRuntimePublications.attemptId,
          runtimeRevision: sharedRuntimePublications.runtimeRevision,
          policyRevision: sharedRuntimePublications.policyRevision,
          outputMessageId: sharedRuntimePublications.outputMessageId,
          outputSequence: sharedRuntimePublications.outputSequence,
        })
        .from(sharedRuntimePublications)
        .where(
          and(
            eq(sharedRuntimePublications.fixtureNamespace, fixtureNamespace),
            eq(
              sharedRuntimePublications.operationId,
              work.publicationOperationId,
            ),
            eq(sharedRuntimePublications.receiptId, work.publicationReceiptId),
            eq(sharedRuntimePublications.actorUserId, work.principalId),
            eq(sharedRuntimePublications.attemptId, work.attemptId),
            eq(sharedRuntimePublications.roomId, roomId),
            eq(sharedRuntimePublications.caseId, work.caseId),
            eq(sharedRuntimePublications.relationshipId, work.relationshipId),
            eq(sharedRuntimePublications.epoch, BigInt(work.epoch)),
            eq(sharedRuntimePublications.runtimeRevision, work.runtimeRevision),
            eq(sharedRuntimePublications.policyRevision, work.policyRevision),
          ),
        )
        .limit(2);
      if (publicationRows.length !== 1 || !publicationRows[0]) {
        return publicationRows.length === 0
          ? { status: "authority_changed" }
          : { status: "unavailable" };
      }
      const publication = publicationRows[0];
      const publicationMetadata: SharedRuntimePublishedIntakeMetadata = {
        ...publication,
        outputSequence: publication.outputSequence.toString(),
      };
      const intakeInput: IntakeEnqueueInput = {
        fixtureNamespace,
        roomId,
        caseId: work.caseId,
        epoch: work.epoch,
        outputSequence: publicationMetadata.outputSequence,
        outputMessageId: publication.outputMessageId,
        operationId: publication.operationId,
        receiptId: publication.receiptId,
        actorId: publication.actorId,
        attemptId: publication.attemptId,
        runtimeRevision: publication.runtimeRevision,
        policyRevision: publication.policyRevision,
      };
      if (!intakeInputMatchesMetadata(intakeInput, publicationMetadata)) {
        return { status: "authority_changed" };
      }

      const authority = await readPublishedSharedCaseBriefIntakeAuthorityUsing(
        transaction,
        intakeInput,
      );
      if (authority.status !== "available") {
        if (authority.status === "unavailable") {
          return { status: "unavailable" };
        }
        if (authority.status === "invalid_input") {
          return { status: "invalid_input" };
        }
        if (authority.status === "authority_changed") {
          return { status: "authority_changed" };
        }
        return { status: "stale" };
      }
      if (
        authority.principalId !== work.principalId ||
        authority.threadId !== roomId ||
        authority.operationId !== work.publicationOperationId ||
        authority.publicationReceiptId !== work.publicationReceiptId ||
        authority.attemptId !== work.attemptId ||
        authority.caseId !== work.caseId ||
        authority.epoch !== work.epoch ||
        authority.runtimeRevision !== work.runtimeRevision ||
        authority.policyRevision !== work.policyRevision ||
        authority.briefRevision !== work.expectedBriefRevision ||
        authority.scope.scopeDigest !== work.scopeDigest
      ) {
        return { status: "authority_changed" };
      }

      const workSourceIds = work.selectedSourceRefs.map(
        ({ sourceId }) => sourceId,
      );
      if (
        input.selectedSourceIds.length > workSourceIds.length ||
        !input.selectedSourceIds.every(
          (sourceId, index) => sourceId === workSourceIds[index],
        )
      ) {
        return { status: "stale" };
      }
      const selectedPlanRefs = work.selectedSourceRefs.slice(
        0,
        input.selectedSourceIds.length,
      );
      const selectedBelowWaterline = selectedPlanRefs.filter(
        ({ seq }) => BigInt(seq) <= BigInt(authority.briefThroughSeq),
      );
      const isIssueGroupPreparation =
        work.preparationVersion === issueGroupPreparationVersion;
      if (selectedBelowWaterline.length === 0 && !isIssueGroupPreparation) {
        return { status: "not_applicable" };
      }

      const currentHumanSourceRefs = authority.sourceRefs
        .filter((ref) => ref.threadId === roomId && ref.author.kind === "human")
        .sort(compareSourceRefsBySequence);
      const completedGroupSourceId = input.selectedSourceIds[0];
      const candidateSourceRefs = currentHumanSourceRefs.filter(
        ({ seq }) => BigInt(seq) > BigInt(authority.briefThroughSeq),
      );
      const progress = await readPreviouslyEvaluatedIntakeSourceIdsUsing(
        transaction,
        {
          fixtureNamespace,
          roomId,
          authority,
          candidateSourceRefs,
          waterlineSourceRefs: selectedBelowWaterline,
          intakePreparationVersion: work.preparationVersion,
          ...(completedGroupSourceId === undefined
            ? {}
            : { completedGroupSourceId }),
          ...(maintenanceInputsStore === undefined
            ? {}
            : { maintenanceStore: maintenanceInputsStore }),
        },
      );
      if (progress === null) return { status: "unavailable" };
      if (
        isIssueGroupPreparation &&
        input.selectedSourceIds.some((sourceId) =>
          progress.unresolvedSourceIds.has(sourceId),
        )
      ) {
        return { status: "stale" };
      }
      const completedIssueGroups = progress.completedIssueGroups.filter(
        ({ sourceId }) => sourceId === input.selectedSourceIds[0],
      );
      if (
        selectedBelowWaterline.length === 0 &&
        completedIssueGroups.length === 0
      ) {
        return { status: "not_applicable" };
      }
      if (!progress.continuationProofDigest) return { status: "stale" };

      const sourceIds = selectedBelowWaterline.map(({ sourceId }) => sourceId);
      if (
        sourceIds.some(
          (sourceId) => !progress.continuationSourceIds.has(sourceId),
        )
      ) {
        return { status: "stale" };
      }
      return {
        status: "authorized",
        sourceIds,
        completedIssueGroups,
        proofDigest: contentFreeCanonicalDigest(
          "shared_case_brief_intake_continuation_work/1",
          {
            work: {
              publicationOperationId: work.publicationOperationId,
              maintenanceOperationId: work.maintenanceOperationId,
              publicationReceiptId: work.publicationReceiptId,
              attemptId: work.attemptId,
              requestDigest: work.requestDigest,
              scopeDigest: work.scopeDigest,
              expectedBriefRevision: work.expectedBriefRevision,
              selectedSourceRefs: work.selectedSourceRefs,
              claimFence: work.claimFence,
            },
            selectedSourceIds: input.selectedSourceIds,
            sourceIds,
            continuationProofDigest: progress.continuationProofDigest,
          },
        ),
      };
    } catch {
      return { status: "unavailable" };
    }
  }

  return {
    enqueuePublishedWork,
    enqueuePublishedIntakeWork,
    enqueuePublishedRebuildIntakeWork,
    claimPublishedWork,
    expireBeforeDispatch,
    recordProposalEffectWithin,
    recordCapacityExceededBeforeDispatchWithin,
    recordPreparedCountPlanWithin,
    finalizeAttemptWithin,
    authorizeCurrentClaimWithin,
    readPublishedIntakeContinuationWithin,
  } as const;
}
