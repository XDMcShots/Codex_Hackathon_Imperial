import { isDeepStrictEqual } from "node:util";

import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import type { SharedAiSourceTimeEnvironment } from "@/server/config/shared-ai-source-time-environment";
import type { RuntimeBudgetEnvironment } from "@/server/config/runtime-budget-environment";
import { sharedCaseBriefMaintenanceResponseFormatName } from "@/server/ai/conversation-runtime/contracts/context";
import { createConversationInputTokenCounter } from "@/server/ai/conversation-runtime/conversation-input-token-counter";
import type { ConversationContextCountResult } from "@/server/ai/conversation-runtime/conversation-context-assembler";
import {
  bindConversationRuntimeRequest,
  type ConversationRuntimeRequestBinding,
} from "@/server/ai/conversation-runtime/provider-request-binding";
import type { ConversationRuntimeAttemptAdmissionReceipt } from "@/server/ai/conversation-runtime/contracts/attempt-admission";
import type { ConversationRuntimeAttemptResultPayload } from "@/server/ai/conversation-runtime/contracts/attempt-result";
import type { ConversationRuntimeBeginDispatchInput } from "@/server/runtime/conversation-runtime-authority-port";
import type { ConversationRuntimeRunPolicy } from "@/server/ai/conversation-runtime/contracts/operation-registration";
import type { FrozenConversationRuntimeProviderProfile } from "@/server/ai/conversation-runtime/provider-request-binding";
import type { CaseIssueGroupItem } from "@/server/ai/conversation-runtime/contracts/case";
import { hardenedOpenAISDKVersion } from "@/server/ai/openai/hardened-openai-responses-boundary";
import type {
  HardenedOpenAIInputTokenCountBoundary,
  HardenedOpenAIResponsesRawBoundary,
} from "@/server/ai/openai/hardened-openai-responses-boundary";
import { deriveOpenAISafetyIdentifier } from "@/server/ai/openai/openai-model-adapter";
import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";
import type { EmorapyDatabase } from "@/server/data/database";
import { sharedRuntimeCaseBriefMaintenanceReceipts } from "@/server/data/schema/shared-runtime";
import { createSharedRuntimeCaseBriefStore } from "@/server/domain/room/shared-runtime-case-brief-store";
import {
  excludeCompletedSharedCaseBriefMaintenanceIssueGroupItems,
  selectSharedCaseBriefMaintenanceIssueGroupItems,
} from "@/server/ai/conversation-runtime/shared-case-brief-maintenance-proposal";
import { lockSharedAiSourceTimeControlForDispatchUsing } from "@/server/domain/room/shared-ai-source-time-authority";
import {
  readPublishedSharedCaseBriefAuthorityUsing,
  readPublishedSharedCaseBriefRebuildAuthorityUsing,
  type PublishedSharedCaseBriefAuthorityResult,
} from "@/server/domain/room/shared-runtime-case-brief-maintenance-authority";
import {
  createSharedRuntimeCaseBriefMaintenanceWorkStore,
  type ClaimPublishedWorkResult,
  type SharedRuntimeCaseBriefMaintenanceCapacityEvidence,
  type SharedRuntimeCaseBriefMaintenanceEffectStatus,
  type SharedRuntimeCaseBriefMaintenanceOutcomeKind,
  type SharedRuntimeCaseBriefMaintenanceWaterlineAuthorization,
  type SharedRuntimeCaseBriefMaintenanceWork,
} from "@/server/domain/room/shared-runtime-case-brief-maintenance-work-store";
import { sharedRuntimeProviderScopeKeyDigest } from "@/server/domain/room/shared-runtime-provider-scope";
import {
  executeSharedCaseBriefMaintenance,
  prepareSharedCaseBriefMaintenance,
  verifySharedCaseBriefMaintenanceFocusUsing,
  verifySharedCaseBriefMaintenanceIssueGroupUsing,
  verifySharedCaseBriefMaintenanceWaterlineContinuationUsing,
  type SharedCaseBriefMaintenancePreparedHandle,
  type SharedCaseBriefMaintenanceWaterlineContinuation,
} from "@/server/domain/room/shared-runtime-case-brief-maintenance-executor";
import {
  readConversationRuntimeProviderProfileQualificationUsing,
  type ConversationRuntimeProviderProfileQualification,
} from "@/server/runtime/conversation-runtime-product-provider-planner";
import { createConversationRuntimeOperationService } from "@/server/runtime/conversation-runtime-operation-service";
import { createConversationRuntimeAttemptService } from "@/server/runtime/conversation-runtime-attempt-service";
import { createModelBudgetRepository } from "@/server/runtime-budget/model-budget-repository";
import type { ConversationRuntimeRegistrationReceipt } from "@/server/runtime/conversation-runtime-operation-service";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type Store = ReturnType<typeof createSharedRuntimeCaseBriefStore>;
type MaintenanceWorkStore = ReturnType<
  typeof createSharedRuntimeCaseBriefMaintenanceWorkStore
>;
type MaintenanceAttemptService = ReturnType<
  typeof createConversationRuntimeAttemptService
>;
type CurrentMaintenanceClaim = Extract<
  ClaimPublishedWorkResult,
  { status: "claimed" | "reclaimed" }
>;
type CountedPreparedCountPlan = Extract<
  NonNullable<SharedRuntimeCaseBriefMaintenanceWork["preparedCountPlan"]>,
  { state: "counted" }
>;
type IssueIndexCountedPreparedCountPlan = Extract<
  CountedPreparedCountPlan,
  { schemaVersion: "ecr_case_maintenance_issue_index_v2" }
>;
type IssueGroupCountedPreparedCountPlan = Extract<
  CountedPreparedCountPlan,
  { schemaVersion: "ecr_case_maintenance_issue_group_v3" }
>;
type PreparedMaintenance = Extract<
  Awaited<ReturnType<typeof prepareSharedCaseBriefMaintenance>>,
  { status: "prepared" }
>;
type CountedContextCount = Extract<
  ConversationContextCountResult,
  { status: "counted" }
>;
type ProviderCountedContext = CountedContextCount &
  Readonly<{ method: "provider_input_tokens" }>;
type AvailableAuthority = Extract<
  PublishedSharedCaseBriefAuthorityResult,
  { status: "available" }
>;
type ActiveRuntimeBudgetEnvironment = Exclude<
  RuntimeBudgetEnvironment,
  { profileId: "disabled" }
>;

type ClaimedRunnerPolicy = Readonly<{
  runPolicyRevision: string;
  operationDurationMs: number;
  maxInputTokens: number;
  inputNanoUsdCeilingPerToken: number;
  outputNanoUsdCeilingPerToken: number;
  providerTimeoutMs: number;
}>;

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/u);
const issueIndexPreparationVersion =
  "ecr_case_maintenance_issue_index_v2" as const;
const issueGroupPreparationVersion =
  "ecr_case_maintenance_issue_group_v3" as const;
const maintenanceOutcomeKindSchema = z.enum([
  "case_maintenance_proposal",
  "case_maintenance_no_change",
  "failed_known",
  "outcome_unknown",
  "not_sent",
  "recovery_without_result",
]);
const durableEffectStatuses = [
  "applied",
  "noop",
  "replayed",
  "conflict",
  "stale",
  "authority_changed",
  "invalid_input",
  "not_required",
] as const satisfies readonly SharedRuntimeCaseBriefMaintenanceEffectStatus[];

function durableEffectStatus(
  value: string,
): SharedRuntimeCaseBriefMaintenanceEffectStatus | undefined {
  return durableEffectStatuses.find((status) => status === value);
}

const runInputSchema = z
  .object({
    publicationOperationId: z.uuid(),
    workerId: z
      .string()
      .min(1)
      .refine((value) => value.trim().length > 0),
  })
  .strict();
const positiveSafeIntegerSchema = z
  .number()
  .int()
  .positive()
  .refine(Number.isSafeInteger);

type ReadyGates = Readonly<{
  availability: Readonly<{ gateId: string; revision: number }>;
  semantic: Readonly<{ breakerId: string; revision: number }>;
}>;

type CurrentCheckResult =
  | Readonly<{ status: "ready"; gates: ReadyGates }>
  | Readonly<{ status: "capacity_exceeded_before_dispatch" }>
  | Readonly<{
      status:
        | "invalid_input"
        | "stale"
        | "authority_changed"
        | "not_ready"
        | "not_required"
        | "unavailable"
        | "cancelled";
    }>;
type CapacityCountProof = Readonly<{
  preparedRequestDigest: string;
  preparedProjectionDigest: string;
  requiresNoBriefSourceId?: string;
  capacityEvidence?: Omit<
    SharedRuntimeCaseBriefMaintenanceCapacityEvidence,
    "sourceContentHash"
  >;
  countEvidence: Readonly<{
    requestDigest: string;
    projectionDigest: string;
    inputTokens: number;
    method: "provider_input_tokens";
  }>;
}>;
type PreparedCountPlanProof = CapacityCountProof &
  Readonly<{
    bindingDigest: string;
    selectedSourceIds: readonly string[];
    projection?: "full" | "issue_index";
    indexFocus?: IssueIndexCountedPreparedCountPlan["indexFocus"];
    issueItems?: NonNullable<IssueGroupCountedPreparedCountPlan["issueItems"]>;
  }>;
type FinishedMaintenanceExecution = Extract<
  Awaited<ReturnType<typeof executeSharedCaseBriefMaintenance>>,
  { status: "finished" }
>;
type DurableAttemptOutcome = Readonly<{
  attemptId: string;
  resultDigest: string;
  outcomeKind: SharedRuntimeCaseBriefMaintenanceOutcomeKind;
}>;
type SafeDurableWorkOutcome = Readonly<{
  maintenanceOperationId: string;
  attemptId: string;
  resultDigest: string;
  outcomeKind: SharedRuntimeCaseBriefMaintenanceOutcomeKind;
  effectStatus: SharedRuntimeCaseBriefMaintenanceEffectStatus | null;
}>;

function parseDbDate(value: unknown): Date | null {
  const date =
    value instanceof Date ? new Date(value) : new Date(String(value));
  return Number.isFinite(date.getTime()) ? date : null;
}

async function readDatabaseNowUsing(
  transaction: Transaction,
): Promise<Date | null> {
  const result = await transaction.execute<{ now: Date | string }>(
    sql`select clock_timestamp() as now`,
  );
  const value = result.rows[0]?.now;
  return value === undefined ? null : parseDbDate(value);
}

function readyGates(
  qualification: ConversationRuntimeProviderProfileQualification,
): ReadyGates | null {
  if (
    qualification.availability.status !== "available" ||
    qualification.semantic.status !== "closed"
  ) {
    return null;
  }
  return {
    availability: {
      gateId: qualification.availability.gateId,
      revision: qualification.availability.revision,
    },
    semantic: {
      breakerId: qualification.semantic.breakerId,
      revision: qualification.semantic.revision,
    },
  };
}

function deadlineAtForWork(
  work: SharedRuntimeCaseBriefMaintenanceWork,
  operationDurationMs: number,
): string | null {
  if (work.dispatchDeadlineAt !== null) {
    const dispatchDeadline = parseDbDate(work.dispatchDeadlineAt);
    return dispatchDeadline?.toISOString() ?? null;
  }
  const createdAt = parseDbDate(work.createdAt);
  if (!createdAt) return null;
  const deadline = new Date(createdAt.getTime() + operationDurationMs);
  return Number.isFinite(deadline.getTime()) ? deadline.toISOString() : null;
}

function durableOutcomeFromPayload(
  attemptId: string,
  payload: ConversationRuntimeAttemptResultPayload,
): DurableAttemptOutcome | null {
  if (!z.uuid().safeParse(attemptId).success) return null;
  if (
    payload.source === "recovery" &&
    payload.reason === "recovery_without_result" &&
    digestSchema.safeParse(payload.resultDigest).success
  ) {
    return {
      attemptId,
      resultDigest: payload.resultDigest,
      outcomeKind: "recovery_without_result",
    };
  }
  if (payload.source !== "provider") return null;
  const outcomeKind = maintenanceOutcomeKindSchema.safeParse(
    payload.outcomeKind,
  );
  if (
    !outcomeKind.success ||
    !digestSchema.safeParse(payload.resultDigest).success
  ) {
    return null;
  }
  return {
    attemptId,
    resultDigest: payload.resultDigest,
    outcomeKind: outcomeKind.data,
  };
}

function safeDurableWorkOutcome(
  work: SharedRuntimeCaseBriefMaintenanceWork,
): SafeDurableWorkOutcome | null {
  if (
    work.outcomeAttemptId === null ||
    work.outcomeResultDigest === null ||
    work.outcomeKind === null
  ) {
    return null;
  }
  return {
    maintenanceOperationId: work.maintenanceOperationId,
    attemptId: work.outcomeAttemptId,
    resultDigest: work.outcomeResultDigest,
    outcomeKind: work.outcomeKind,
    effectStatus: work.effectStatus,
  };
}

async function originalAttemptLeaseExpired(
  database: EmorapyDatabase,
  receipt: ConversationRuntimeAttemptAdmissionReceipt,
): Promise<boolean | null> {
  const leaseExpiresAt = parseDbDate(
    receipt.admission.authorityProof.leaseExpiresAt,
  );
  if (!leaseExpiresAt) return null;
  try {
    const now = await database.transaction(readDatabaseNowUsing);
    return now === null ? null : now.getTime() >= leaseExpiresAt.getTime();
  } catch {
    return null;
  }
}

async function finalizeAttemptForCurrentClaim(
  database: EmorapyDatabase,
  workStore: MaintenanceWorkStore,
  work: SharedRuntimeCaseBriefMaintenanceWork,
  claim: Readonly<{ workerId: string; fence: string }>,
  outcome: DurableAttemptOutcome,
  effectStatus?: SharedRuntimeCaseBriefMaintenanceEffectStatus,
) {
  try {
    return await database.transaction((transaction) =>
      workStore.finalizeAttemptWithin(transaction, {
        publicationOperationId: work.publicationOperationId,
        maintenanceOperationId: work.maintenanceOperationId,
        workerId: claim.workerId,
        fence: claim.fence,
        attemptId: outcome.attemptId,
        resultDigest: outcome.resultDigest,
        outcomeKind: outcome.outcomeKind,
        ...(effectStatus === undefined ? {} : { effectStatus }),
      }),
    );
  } catch {
    return { status: "unavailable" as const };
  }
}

async function reconcileExistingAttempt(
  input: Readonly<{
    database: EmorapyDatabase;
    workStore: MaintenanceWorkStore;
    attemptService: MaintenanceAttemptService;
    work: SharedRuntimeCaseBriefMaintenanceWork;
    claim: Pick<CurrentMaintenanceClaim, "workerId" | "fence">;
    registration: ConversationRuntimeRegistrationReceipt;
    initialReceipt: ConversationRuntimeAttemptAdmissionReceipt;
  }>,
): Promise<SharedCaseBriefMaintenanceClaimedRunnerResult> {
  const { database, workStore, attemptService, work, claim, registration } =
    input;
  let receipt = input.initialReceipt;
  if (
    registration.operationId !== work.maintenanceOperationId ||
    registration.firstNode.purpose !== "case_maintenance" ||
    registration.firstNode.ordinal !== 1 ||
    receipt.operationId !== work.maintenanceOperationId ||
    receipt.nodeId !== registration.firstNode.nodeId ||
    receipt.attemptId !== receipt.admission.attemptId ||
    receipt.admission.operationId !== work.maintenanceOperationId ||
    receipt.admission.purpose !== "case_maintenance" ||
    receipt.admission.ordinal !== 1 ||
    receipt.admission.authorityProof.authorityDigest !== work.scopeDigest
  ) {
    return { status: "registration_conflict" };
  }

  if (receipt.firstTerminal === null) {
    const leaseExpired = await originalAttemptLeaseExpired(database, receipt);
    if (leaseExpired === null) return { status: "unavailable" };
    if (!leaseExpired) {
      return {
        status: "attempt_exists",
        maintenanceOperationId: work.maintenanceOperationId,
        attempt: receipt,
      };
    }
    const recovered = await attemptService.recover({
      operationId: receipt.operationId,
      nodeId: receipt.nodeId,
      attemptId: receipt.attemptId,
      admissionEventDigest: receipt.eventDigest,
    });
    if (recovered.status !== "recorded" && recovered.status !== "replayed") {
      return recovered.status === "conflict" ||
        recovered.status === "invalid_input"
        ? { status: "registration_conflict" }
        : { status: "unavailable" };
    }
    const latest = await attemptService.read({
      operationId: receipt.operationId,
      nodeId: receipt.nodeId,
    });
    if (latest.status !== "found") return { status: "unavailable" };
    receipt = latest.receipt;
    if (receipt.firstTerminal === null) {
      return { status: "unavailable" };
    }
  }

  const terminal = receipt.firstTerminal;
  if (terminal === null) return { status: "unavailable" };
  const outcome = durableOutcomeFromPayload(
    receipt.attemptId,
    terminal.payload,
  );
  if (!outcome) return { status: "unavailable" };
  const matchesRecordedEffect =
    work.outcomeAttemptId === outcome.attemptId &&
    work.outcomeResultDigest === outcome.resultDigest &&
    work.outcomeKind === outcome.outcomeKind;
  const recordedEffectStatus = matchesRecordedEffect
    ? (work.effectStatus ?? undefined)
    : undefined;
  const finalized = await finalizeAttemptForCurrentClaim(
    database,
    workStore,
    work,
    claim,
    outcome,
    recordedEffectStatus,
  );
  if (
    (finalized.status === "terminal" ||
      finalized.status === "needs_reconciliation" ||
      finalized.status === "replayed") &&
    finalized.work !== undefined
  ) {
    const safeOutcome = safeDurableWorkOutcome(finalized.work);
    if (!safeOutcome) return { status: "unavailable" };
    return finalized.work.state === "needs_reconciliation"
      ? { status: "needs_reconciliation", outcome: safeOutcome }
      : { status: "terminal", outcome: safeOutcome };
  }
  return finalized.status === "stale"
    ? { status: "stale" }
    : finalized.status === "conflict"
      ? { status: "registration_conflict" }
      : { status: "unavailable" };
}

async function hasMaintenanceReceiptUsing(
  transaction: Transaction,
  fixtureNamespace: string,
  publicationOperationId: string,
): Promise<boolean | null> {
  const rows = await transaction
    .select({
      operationId: sharedRuntimeCaseBriefMaintenanceReceipts.operationId,
    })
    .from(sharedRuntimeCaseBriefMaintenanceReceipts)
    .where(
      and(
        eq(
          sharedRuntimeCaseBriefMaintenanceReceipts.fixtureNamespace,
          fixtureNamespace,
        ),
        eq(
          sharedRuntimeCaseBriefMaintenanceReceipts.operationId,
          publicationOperationId,
        ),
      ),
    )
    .limit(2);
  if (rows.length > 1) return null;
  return rows.length === 1;
}

function registrationMatchesPreparedRequest(
  receipt: ConversationRuntimeRegistrationReceipt,
  expected: Readonly<{
    operationId: string;
    scopeKeyDigest: string;
    runtimeRevision: string;
    authorization: ConversationRuntimeRegistrationReceipt["authorization"];
    runPolicy: ConversationRuntimeRunPolicy;
    reservation: Readonly<{
      inputTokens: number;
      outputTokens: number;
      nanoUsd: number;
    }>;
    firstNode: Readonly<{
      logicalNodeKey: string;
      snapshotId: string;
      purpose: ConversationRuntimeRegistrationReceipt["firstNode"]["purpose"];
      profile: FrozenConversationRuntimeProviderProfile;
      binding: ConversationRuntimeRequestBinding;
      worstCase: Readonly<{
        inputTokens: number;
        outputTokens: number;
        nanoUsd: number;
      }>;
    }>;
  }>,
): boolean {
  return isDeepStrictEqual(
    {
      operationId: receipt.operationId,
      scopeKeyDigest: receipt.scopeKeyDigest,
      runtimeRevision: receipt.runtimeRevision,
      authorization: receipt.authorization,
      runPolicy: receipt.runPolicy,
      reservation: {
        inputTokens: receipt.reservation.inputTokens,
        outputTokens: receipt.reservation.outputTokens,
        nanoUsd: receipt.reservation.nanoUsd,
      },
      firstNode: {
        logicalNodeKey: receipt.firstNode.logicalNodeKey,
        snapshotId: receipt.firstNode.snapshotId,
        purpose: receipt.firstNode.purpose,
        profile: receipt.firstNode.profile,
        binding: receipt.firstNode.binding,
        worstCase: receipt.firstNode.worstCase,
      },
    },
    expected,
  );
}

function requestWindowIsOpen(
  input: Readonly<{
    now: Date;
    leaseExpiresAt: string;
    deadlineAt: string;
    requiredMs: number;
  }>,
): boolean {
  const leaseExpiry = parseDbDate(input.leaseExpiresAt);
  const deadline = parseDbDate(input.deadlineAt);
  if (!leaseExpiry || !deadline) return false;
  const requiredUntil = input.now.getTime() + input.requiredMs;
  return (
    leaseExpiry.getTime() >= requiredUntil &&
    deadline.getTime() >= requiredUntil
  );
}

function originForWork(work: SharedRuntimeCaseBriefMaintenanceWork) {
  return {
    principalId: work.principalId,
    threadId: work.roomId,
    operationId: work.publicationOperationId,
    publicationReceiptId: work.publicationReceiptId,
    attemptId: work.attemptId,
    runtimeRevision: work.runtimeRevision,
    policyRevision: work.policyRevision,
    expectedBriefRevision: work.expectedBriefRevision,
  } as const;
}

function authorityMatchesWork(
  authority: AvailableAuthority,
  work: SharedRuntimeCaseBriefMaintenanceWork,
): boolean {
  const selectedById = new Map(
    authority.sourceRefs.map((ref) => [ref.sourceId, ref]),
  );
  return (
    authority.principalId === work.principalId &&
    authority.threadId === work.roomId &&
    authority.operationId === work.publicationOperationId &&
    authority.publicationReceiptId === work.publicationReceiptId &&
    authority.attemptId === work.attemptId &&
    authority.caseId === work.caseId &&
    authority.relationshipId === work.relationshipId &&
    authority.epoch === work.epoch &&
    authority.runtimeRevision === work.runtimeRevision &&
    authority.policyRevision === work.policyRevision &&
    authority.briefRevision === work.expectedBriefRevision &&
    authority.scope.scopeDigest === work.scopeDigest &&
    work.selectedSourceRefs.every((selected) => {
      const current = selectedById.get(selected.sourceId);
      return current !== undefined && isDeepStrictEqual(current, selected);
    })
  );
}

function qualificationMatches(
  qualification: ConversationRuntimeProviderProfileQualification,
  expected: ReadyGates | null,
): ReadyGates | null {
  const current = readyGates(qualification);
  if (!current) return null;
  if (
    expected &&
    (current.availability.gateId !== expected.availability.gateId ||
      current.availability.revision !== expected.availability.revision ||
      current.semantic.breakerId !== expected.semantic.breakerId ||
      current.semantic.revision !== expected.semantic.revision)
  ) {
    return null;
  }
  return current;
}

function worstCaseFor(
  policy: ClaimedRunnerPolicy,
  profile: FrozenConversationRuntimeProviderProfile,
) {
  const outputTokens = profile.profile.modelProfile.maxOutputTokens;
  const nanoUsd =
    BigInt(policy.maxInputTokens) * BigInt(policy.inputNanoUsdCeilingPerToken) +
    BigInt(outputTokens) * BigInt(policy.outputNanoUsdCeilingPerToken);
  if (nanoUsd <= 0n || nanoUsd > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return {
    inputTokens: policy.maxInputTokens,
    outputTokens,
    nanoUsd: Number(nanoUsd),
  };
}

function registrationAuthorizationDigest(
  input: Readonly<{
    maintenanceOperationId: string;
    requestDigest: string;
    scopeDigest: string;
    profileDigest: string;
  }>,
): string {
  return contentFreeCanonicalDigest(
    "emorapy.ecr_case_brief_maintenance_registration_authority.v1",
    input,
  );
}

function preparedMaintenanceBindingDigest(
  binding: ConversationRuntimeRequestBinding,
): string {
  return contentFreeCanonicalDigest(
    "emorapy.ecr_case_maintenance_prepared_binding.v1",
    binding,
  );
}

function sourceRefsAreChronological(
  refs: readonly SharedRuntimeCaseBriefMaintenanceWork["selectedSourceRefs"][number][],
): boolean {
  for (let index = 1; index < refs.length; index += 1) {
    const prior = refs[index - 1];
    const current = refs[index];
    if (!prior || !current || BigInt(prior.seq) >= BigInt(current.seq)) {
      return false;
    }
  }
  return refs.length > 0;
}

function requiredWindowMs(
  policy: ClaimedRunnerPolicy,
  includeCount: boolean,
): number {
  return (
    policy.providerTimeoutMs +
    (includeCount ? policy.providerTimeoutMs : 0) +
    500
  );
}

function requiredWindowForCountProbesMs(
  policy: ClaimedRunnerPolicy,
  countProbeCount: number,
): number {
  return policy.providerTimeoutMs * (countProbeCount + 1) + 500;
}

export type SharedCaseBriefMaintenanceClaimedRunnerResult =
  | Readonly<{
      status:
        | "invalid_input"
        | "busy"
        | "not_found"
        | "expired_before_dispatch"
        | "not_ready"
        | "not_required"
        | "authority_changed"
        | "stale"
        | "count_unavailable"
        | "capacity_exceeded_before_dispatch"
        | "registration_conflict"
        | "unavailable"
        | "cancelled";
    }>
  | Readonly<{
      status: "terminal";
      outcome: SafeDurableWorkOutcome;
    }>
  | Readonly<{
      status: "needs_reconciliation";
      outcome: SafeDurableWorkOutcome;
    }>
  | Readonly<{
      status: "attempt_exists";
      maintenanceOperationId: string;
      attempt: ConversationRuntimeAttemptAdmissionReceipt;
    }>
  | Readonly<{
      status: "finished";
      maintenanceOperationId: string;
      providerOutcomeKind: FinishedMaintenanceExecution["providerOutcomeKind"];
      finish: FinishedMaintenanceExecution["finish"];
      effect: FinishedMaintenanceExecution["effect"];
      workStatus:
        | "terminal"
        | "needs_reconciliation"
        | "awaiting_current_claim"
        | "pending";
    }>;

export type SharedCaseBriefMaintenanceRecoveryRunnerResult =
  | Readonly<{ status: "capacity_exceeded_before_dispatch" }>
  | Readonly<{
      status: "terminal" | "needs_reconciliation";
      outcome: SafeDurableWorkOutcome;
    }>
  | Readonly<{
      status: "attempt_exists";
      maintenanceOperationId: string;
      attempt: ConversationRuntimeAttemptAdmissionReceipt;
    }>
  | Readonly<{
      status:
        | "invalid_input"
        | "busy"
        | "not_found"
        | "expired_before_dispatch"
        | "not_dispatched"
        | "stale"
        | "registration_conflict"
        | "unavailable";
    }>;

export function createSharedCaseBriefMaintenanceClaimedRunner(
  options: Readonly<{
    database: EmorapyDatabase;
    fixtureNamespace: string;
    roomId: string;
    leaseDurationMs: number;
    preparationVersion?:
      SharedRuntimeCaseBriefMaintenanceWork["preparationVersion"] | null;
    profile: FrozenConversationRuntimeProviderProfile;
    boundary: HardenedOpenAIResponsesRawBoundary;
    countBoundary: HardenedOpenAIInputTokenCountBoundary;
    runtimeBudgetEnvironment: RuntimeBudgetEnvironment;
    sourceTimeEnvironment: SharedAiSourceTimeEnvironment;
    safetyIdentifierSecret: string;
    policy: ClaimedRunnerPolicy;
  }>,
) {
  const {
    database,
    fixtureNamespace,
    roomId,
    leaseDurationMs,
    preparationVersion,
    profile,
    boundary,
    countBoundary,
    runtimeBudgetEnvironment,
    sourceTimeEnvironment,
    safetyIdentifierSecret,
    policy,
  } = options;
  const enforcesPreparationVersion = Object.hasOwn(
    options,
    "preparationVersion",
  );
  const expectedPreparationVersion = preparationVersion ?? null;
  if (
    !z.string().min(1).max(128).safeParse(fixtureNamespace).success ||
    !z.uuid().safeParse(roomId).success ||
    !Number.isSafeInteger(leaseDurationMs) ||
    leaseDurationMs < 1_000 ||
    leaseDurationMs > 300_000 ||
    !z.string().min(1).safeParse(safetyIdentifierSecret).success ||
    runtimeBudgetEnvironment.profileId === "disabled" ||
    sourceTimeEnvironment.mode !== "enforced" ||
    boundary.version !== "hardened_openai_responses_raw_boundary.v1" ||
    countBoundary.version !== "hardened_openai_input_token_count_boundary.v1" ||
    boundary.credentialProfileKey !== profile.profile.credentialProfileKey ||
    countBoundary.credentialProfileKey !==
      profile.profile.credentialProfileKey ||
    boundary.projectKeyDigest !== profile.profile.projectKeyDigest ||
    countBoundary.projectKeyDigest !== profile.profile.projectKeyDigest ||
    profile.profile.sdkVersion !== hardenedOpenAISDKVersion ||
    !positiveSafeIntegerSchema.safeParse(policy.operationDurationMs).success ||
    !positiveSafeIntegerSchema.safeParse(policy.maxInputTokens).success ||
    !positiveSafeIntegerSchema.safeParse(policy.inputNanoUsdCeilingPerToken)
      .success ||
    !positiveSafeIntegerSchema.safeParse(policy.outputNanoUsdCeilingPerToken)
      .success ||
    !positiveSafeIntegerSchema.safeParse(policy.providerTimeoutMs).success ||
    !z.string().min(1).safeParse(policy.runPolicyRevision).success ||
    policy.providerTimeoutMs >= leaseDurationMs ||
    profile.profile.modelProfile.responseFormat !==
      sharedCaseBriefMaintenanceResponseFormatName
  ) {
    throw new TypeError("invalid_shared_case_brief_maintenance_runner");
  }
  const worstCaseCandidate = worstCaseFor(policy, profile);
  if (worstCaseCandidate === null) {
    throw new TypeError("invalid_shared_case_maintenance_cost");
  }
  const worstCase: NonNullable<typeof worstCaseCandidate> = worstCaseCandidate;

  const workStore = createSharedRuntimeCaseBriefMaintenanceWorkStore({
    database,
    fixtureNamespace,
    roomId,
    leaseDurationMs,
    dispatchDurationMs: policy.operationDurationMs,
    ...(expectedPreparationVersion === issueGroupPreparationVersion
      ? { automaticIntakePreparationVersion: issueGroupPreparationVersion }
      : {}),
  });
  const operationService = createConversationRuntimeOperationService({
    database,
    fixtureNamespace,
  });
  const attemptService = createConversationRuntimeAttemptService({
    database,
    fixtureNamespace,
  });
  const budgetRepository = createModelBudgetRepository({
    database,
    environment: runtimeBudgetEnvironment as ActiveRuntimeBudgetEnvironment,
  });
  const countInput = createConversationInputTokenCounter({
    boundary: countBoundary,
    modelIds: [profile.profile.modelProfile.requestedModel],
  });
  const maintenanceStore: Store = createSharedRuntimeCaseBriefStore({
    database,
    fixtureNamespace,
  });

  async function checkCurrent(
    work: SharedRuntimeCaseBriefMaintenanceWork,
    claim: Readonly<{
      workerId: string;
      fence: string;
      leaseExpiresAt: string;
    }>,
    expectedGates: ReadyGates | null,
    requiredMs: number,
    signal?: AbortSignal,
    capacityCountProof?: CapacityCountProof,
    preparedCountPlanProof?: PreparedCountPlanProof,
    expectedPreparedCountPlan?: CountedPreparedCountPlan,
    preparedFocusHandle?: SharedCaseBriefMaintenancePreparedHandle,
    preparedContinuationHandle?: SharedCaseBriefMaintenancePreparedHandle,
    preparedIssueGroupHandle?: SharedCaseBriefMaintenancePreparedHandle,
  ): Promise<CurrentCheckResult> {
    if (signal?.aborted) return { status: "cancelled" };
    const deadlineAt = deadlineAtForWork(work, policy.operationDurationMs);
    if (!deadlineAt) return { status: "unavailable" };
    try {
      return await database.transaction(async (transaction) => {
        const origin = originForWork(work);
        const authority =
          work.mode === "ordinary"
            ? await readPublishedSharedCaseBriefAuthorityUsing(transaction, {
                fixtureNamespace,
                ...origin,
              })
            : await readPublishedSharedCaseBriefRebuildAuthorityUsing(
                transaction,
                { fixtureNamespace, ...origin },
              );
        if (authority.status !== "available") {
          return {
            status:
              authority.status === "stale"
                ? "stale"
                : authority.status === "not_ready" ||
                    authority.status === "not_required"
                  ? authority.status
                  : authority.status === "invalid_input"
                    ? "invalid_input"
                    : authority.status === "authority_changed"
                      ? "authority_changed"
                      : "unavailable",
          };
        }
        if (!authorityMatchesWork(authority, work)) {
          return { status: "authority_changed" };
        }
        const hasReceipt = await hasMaintenanceReceiptUsing(
          transaction,
          fixtureNamespace,
          work.publicationOperationId,
        );
        if (hasReceipt === null) return { status: "unavailable" };
        if (hasReceipt) return { status: "not_required" };
        if (
          !(await lockSharedAiSourceTimeControlForDispatchUsing(transaction, {
            fixtureNamespace,
            runtime: sourceTimeEnvironment,
          }))
        ) {
          return { status: "not_ready" };
        }
        if (preparedFocusHandle?.indexFocus) {
          const focusVerification =
            await verifySharedCaseBriefMaintenanceFocusUsing(
              transaction,
              preparedFocusHandle,
            );
          if (focusVerification.status === "unavailable") {
            return { status: "unavailable" };
          }
          if (focusVerification.status !== "verified") {
            return { status: "authority_changed" };
          }
        }
        if (preparedIssueGroupHandle?.issueItems) {
          const groupVerification =
            await verifySharedCaseBriefMaintenanceIssueGroupUsing(
              transaction,
              preparedIssueGroupHandle,
            );
          if (groupVerification.status === "unavailable") {
            return { status: "unavailable" };
          }
          if (groupVerification.status !== "verified") {
            return {
              status:
                groupVerification.status === "invalid_input"
                  ? "invalid_input"
                  : "authority_changed",
            };
          }
        }
        if (preparedContinuationHandle) {
          const continuationVerification =
            await verifySharedCaseBriefMaintenanceWaterlineContinuationUsing(
              transaction,
              preparedContinuationHandle,
            );
          if (continuationVerification.status === "unavailable") {
            return { status: "unavailable" };
          }
          if (
            continuationVerification.status !== "verified" &&
            continuationVerification.status !== "not_applicable"
          ) {
            return { status: "authority_changed" };
          }
        }
        if (
          capacityCountProof === undefined &&
          preparedCountPlanProof === undefined
        ) {
          const claimed = await workStore.authorizeCurrentClaimWithin(
            transaction,
            {
              publicationOperationId: work.publicationOperationId,
              maintenanceOperationId: work.maintenanceOperationId,
              workerId: claim.workerId,
              fence: claim.fence,
              ...(expectedPreparedCountPlan === undefined
                ? {}
                : { expectedPreparedCountPlan }),
            },
          );
          if (claimed.status === "stale") return { status: "stale" };
          if (claimed.status !== "authorized") {
            return {
              status:
                claimed.status === "invalid_input"
                  ? "invalid_input"
                  : "unavailable",
            };
          }
        }
        const now = await readDatabaseNowUsing(transaction);
        if (!now) return { status: "unavailable" };
        if (
          !requestWindowIsOpen({
            now,
            leaseExpiresAt: claim.leaseExpiresAt,
            deadlineAt,
            requiredMs,
          })
        ) {
          return { status: "stale" };
        }
        const qualification =
          await readConversationRuntimeProviderProfileQualificationUsing({
            database: transaction,
            fixtureNamespace,
            profile,
            snapshotTime: now,
          });
        const gates = qualificationMatches(qualification, expectedGates);
        if (!gates) return { status: "not_ready" };
        if (capacityCountProof !== undefined) {
          if (capacityCountProof.requiresNoBriefSourceId !== undefined) {
            const noBriefInputs =
              await maintenanceStore.readPublishedMaintenanceInputsWithin(
                transaction,
                {
                  ...originForWork(work),
                  mode: "ordinary",
                  sourceIds: [capacityCountProof.requiresNoBriefSourceId],
                },
              );
            if (noBriefInputs.status !== "available") {
              return { status: noBriefInputs.status };
            }
            const selectedSource = noBriefInputs.sources[0];
            if (
              noBriefInputs.scopeDigest !== work.scopeDigest ||
              noBriefInputs.sources.length !== 1 ||
              selectedSource?.ref.sourceId !==
                capacityCountProof.requiresNoBriefSourceId ||
              (capacityCountProof.capacityEvidence !== undefined &&
                !isDeepStrictEqual(
                  selectedSource.ref,
                  capacityCountProof.capacityEvidence.selectedSourceRef,
                ))
            ) {
              return { status: "authority_changed" };
            }
            if (noBriefInputs.caseBrief !== null) {
              return { status: "authority_changed" };
            }
          }
          let capacityEvidence:
            SharedRuntimeCaseBriefMaintenanceCapacityEvidence | undefined;
          if (capacityCountProof.capacityEvidence !== undefined) {
            const sourceHashBinding = authority.originalSourceHashBindings.find(
              ({ ref }) =>
                isDeepStrictEqual(
                  ref,
                  capacityCountProof.capacityEvidence?.selectedSourceRef,
                ),
            );
            if (!sourceHashBinding) return { status: "authority_changed" };
            capacityEvidence = {
              ...capacityCountProof.capacityEvidence,
              sourceContentHash: sourceHashBinding.contentHash,
            };
          }
          const recorded =
            await workStore.recordCapacityExceededBeforeDispatchWithin(
              transaction,
              {
                publicationOperationId: work.publicationOperationId,
                maintenanceOperationId: work.maintenanceOperationId,
                workerId: claim.workerId,
                fence: claim.fence,
                workRequestDigest: work.requestDigest,
                scopeDigest: work.scopeDigest,
                preparedRequestDigest: capacityCountProof.preparedRequestDigest,
                preparedProjectionDigest:
                  capacityCountProof.preparedProjectionDigest,
                maxInputTokens: policy.maxInputTokens,
                countEvidence: capacityCountProof.countEvidence,
                ...(capacityEvidence === undefined ? {} : { capacityEvidence }),
              },
            );
          if (recorded.status === "capacity_exceeded_before_dispatch") {
            return { status: recorded.status };
          }
          return {
            status:
              recorded.status === "invalid_input"
                ? "invalid_input"
                : recorded.status === "stale"
                  ? "stale"
                  : "unavailable",
          };
        }
        if (preparedCountPlanProof !== undefined) {
          const recorded = await workStore.recordPreparedCountPlanWithin(
            transaction,
            {
              publicationOperationId: work.publicationOperationId,
              maintenanceOperationId: work.maintenanceOperationId,
              workerId: claim.workerId,
              fence: claim.fence,
              workRequestDigest: work.requestDigest,
              scopeDigest: work.scopeDigest,
              selectedSourceIds: preparedCountPlanProof.selectedSourceIds,
              bindingDigest: preparedCountPlanProof.bindingDigest,
              preparedRequestDigest:
                preparedCountPlanProof.preparedRequestDigest,
              preparedProjectionDigest:
                preparedCountPlanProof.preparedProjectionDigest,
              ...(preparedCountPlanProof.projection === undefined
                ? {}
                : { projection: preparedCountPlanProof.projection }),
              ...(preparedCountPlanProof.indexFocus === undefined
                ? {}
                : { indexFocus: preparedCountPlanProof.indexFocus }),
              ...(preparedCountPlanProof.issueItems === undefined
                ? {}
                : { issueItems: preparedCountPlanProof.issueItems }),
              maxInputTokens: policy.maxInputTokens,
              inputTokens: preparedCountPlanProof.countEvidence.inputTokens,
              method: preparedCountPlanProof.countEvidence.method,
            },
          );
          if (recorded.status === "frozen" || recorded.status === "replayed") {
            return { status: "ready", gates };
          }
          return {
            status:
              recorded.status === "invalid_input"
                ? "invalid_input"
                : recorded.status === "stale"
                  ? "stale"
                  : "unavailable",
          };
        }
        return { status: "ready", gates };
      });
    } catch {
      return { status: "unavailable" };
    }
  }

  async function waterlineContinuationForCandidate(
    work: SharedRuntimeCaseBriefMaintenanceWork,
    claim: CurrentMaintenanceClaim,
    selectedSourceIds: readonly string[],
  ): Promise<
    | Readonly<{
        status: "ready";
        waterlineContinuation?: SharedCaseBriefMaintenanceWaterlineContinuation;
        completedIssueItems?: readonly CaseIssueGroupItem[];
        verifyWaterlineContinuationUsing?: (
          transaction: Transaction,
          expected: SharedCaseBriefMaintenanceWaterlineContinuation,
        ) => Promise<SharedRuntimeCaseBriefMaintenanceWaterlineAuthorization>;
      }>
    | Readonly<{
        status: "invalid_input" | "authority_changed" | "unavailable";
      }>
  > {
    if (
      work.mode !== "ordinary" ||
      (work.preparationVersion !== issueIndexPreparationVersion &&
        work.preparationVersion !== issueGroupPreparationVersion)
    ) {
      return { status: "ready" };
    }
    const capturedSourceIds = [...selectedSourceIds];
    const lookupInput = {
      publicationOperationId: work.publicationOperationId,
      maintenanceOperationId: work.maintenanceOperationId,
      workerId: claim.workerId,
      fence: claim.fence,
      selectedSourceIds: capturedSourceIds,
    };
    let authorization: SharedRuntimeCaseBriefMaintenanceWaterlineAuthorization;
    try {
      authorization = await database.transaction((transaction) =>
        workStore.readPublishedIntakeContinuationWithin(
          transaction,
          lookupInput,
        ),
      );
    } catch {
      return { status: "unavailable" };
    }
    if (authorization.status === "not_applicable") {
      return { status: "ready" };
    }
    if (authorization.status !== "authorized") {
      return authorization.status === "unavailable"
        ? { status: "unavailable" }
        : authorization.status === "invalid_input"
          ? { status: "invalid_input" }
          : { status: "authority_changed" };
    }
    const completedIssueItems =
      authorization.completedIssueGroups.find(
        ({ sourceId }) => sourceId === capturedSourceIds[0],
      )?.issueItems ?? [];
    if (authorization.sourceIds.length === 0) {
      return { status: "ready", completedIssueItems };
    }
    const waterlineContinuation = {
      sourceIds: [...authorization.sourceIds],
      proofDigest: authorization.proofDigest,
    };
    return {
      status: "ready",
      waterlineContinuation,
      completedIssueItems,
      verifyWaterlineContinuationUsing: async (transaction, expected) => {
        const current = await workStore.readPublishedIntakeContinuationWithin(
          transaction,
          lookupInput,
        );
        if (current.status !== "authorized") return current;
        if (
          !isDeepStrictEqual(current.sourceIds, expected.sourceIds) ||
          current.proofDigest !== expected.proofDigest ||
          !isDeepStrictEqual(
            current.completedIssueGroups.find(
              ({ sourceId }) => sourceId === capturedSourceIds[0],
            )?.issueItems ?? [],
            completedIssueItems,
          )
        ) {
          return { status: "stale" };
        }
        return current;
      },
    };
  }

  async function run(
    rawInput: unknown,
    abortSignal?: AbortSignal,
  ): Promise<SharedCaseBriefMaintenanceClaimedRunnerResult> {
    let captured: unknown;
    try {
      captured = structuredClone(rawInput);
    } catch {
      return { status: "invalid_input" };
    }
    const parsed = runInputSchema.safeParse(captured);
    if (!parsed.success) return { status: "invalid_input" };
    if (abortSignal?.aborted) return { status: "cancelled" };

    const claimResult = await workStore.claimPublishedWork(parsed.data);
    if (
      claimResult.status === "terminal" ||
      claimResult.status === "needs_reconciliation"
    ) {
      const outcome = safeDurableWorkOutcome(claimResult.work);
      return outcome
        ? { status: claimResult.status, outcome }
        : { status: "unavailable" };
    }
    if (claimResult.status === "capacity_exceeded_before_dispatch") {
      return { status: claimResult.status };
    }
    if (
      claimResult.status !== "claimed" &&
      claimResult.status !== "reclaimed"
    ) {
      return { status: claimResult.status };
    }
    const claim = claimResult;
    const work = claim.work;
    const preparedCountPlan = work.preparedCountPlan;
    if (
      work.fixtureNamespace !== fixtureNamespace ||
      work.roomId !== roomId ||
      work.publicationOperationId !== parsed.data.publicationOperationId
    ) {
      return { status: "authority_changed" };
    }
    const deadlineAt = deadlineAtForWork(work, policy.operationDurationMs);
    if (!deadlineAt) return { status: "unavailable" };

    const priorRegistration = await operationService.read({
      operationId: work.maintenanceOperationId,
    });
    if (priorRegistration.status === "unavailable") {
      return { status: "unavailable" };
    }
    let existingRegistration: ConversationRuntimeRegistrationReceipt | null =
      null;
    if (priorRegistration.status === "found") {
      existingRegistration = priorRegistration.receipt;
      const priorAttempt = await attemptService.read({
        operationId: work.maintenanceOperationId,
        nodeId: priorRegistration.receipt.firstNode.nodeId,
      });
      if (priorAttempt.status === "unavailable")
        return { status: "unavailable" };
      if (priorAttempt.status === "found") {
        return reconcileExistingAttempt({
          database,
          workStore,
          attemptService,
          work,
          claim,
          registration: priorRegistration.receipt,
          initialReceipt: priorAttempt.receipt,
        });
      }
      if (priorAttempt.status !== "not_found") return { status: "unavailable" };
    } else if (priorRegistration.status !== "not_found") {
      return { status: "unavailable" };
    }

    if (
      work.preparationVersion === issueGroupPreparationVersion &&
      expectedPreparationVersion !== issueGroupPreparationVersion
    ) {
      return { status: "invalid_input" };
    }
    if (
      enforcesPreparationVersion &&
      (work.preparationVersion ?? null) !== expectedPreparationVersion
    ) {
      return { status: "authority_changed" };
    }

    const operationId = work.maintenanceOperationId;
    const snapshotId = work.maintenanceOperationId;
    const scopeKeyDigest = sharedRuntimeProviderScopeKeyDigest({
      fixtureNamespace,
      roomId: work.roomId,
      epoch: work.epoch,
    });
    if (!digestSchema.safeParse(scopeKeyDigest).success) {
      return { status: "unavailable" };
    }

    const fullCandidateSourceIds = work.selectedSourceRefs.map(
      ({ sourceId }) => sourceId,
    );
    const canProbePrefixes =
      work.mode === "ordinary" &&
      work.preparationVersion === "ecr_case_maintenance_full_candidate_v1" &&
      preparedCountPlan?.state === "pending";
    const canUseIssueIndex =
      work.mode === "ordinary" &&
      (work.preparationVersion === issueIndexPreparationVersion ||
        work.preparationVersion === issueGroupPreparationVersion);
    if (
      (canProbePrefixes || canUseIssueIndex) &&
      !sourceRefsAreChronological(work.selectedSourceRefs)
    ) {
      return { status: "authority_changed" };
    }
    const candidatePlans: Array<
      Readonly<{
        selectedSourceIds: readonly string[];
        projection: "full" | "issue_index";
        requiredCountProbes: number;
        skipIfWindowInsufficient?: boolean;
        prepareMode?: "reply_issue";
        issueItems?: readonly CaseIssueGroupItem[];
        issueGroupSelection?: Readonly<{
          sizingInputTokens: number;
          singleSourceCapacity?: Readonly<{
            prepared: PreparedMaintenance;
            count: ProviderCountedContext;
          }>;
        }>;
        capacityFallbackWithoutBrief?: boolean;
        prepared?: PreparedMaintenance;
      }>
    > =
      preparedCountPlan?.state === "counted"
        ? [
            {
              selectedSourceIds: preparedCountPlan.selectedSourceIds,
              projection:
                preparedCountPlan.schemaVersion ===
                  issueIndexPreparationVersion ||
                preparedCountPlan.schemaVersion === issueGroupPreparationVersion
                  ? preparedCountPlan.projection
                  : "full",
              requiredCountProbes: 0,
              ...(preparedCountPlan.schemaVersion ===
                issueIndexPreparationVersion ||
              preparedCountPlan.schemaVersion === issueGroupPreparationVersion
                ? preparedCountPlan.indexFocus !== undefined
                  ? { prepareMode: "reply_issue" as const }
                  : {}
                : {}),
              ...(preparedCountPlan.schemaVersion ===
                issueGroupPreparationVersion &&
              preparedCountPlan.issueItems !== undefined
                ? { issueItems: preparedCountPlan.issueItems }
                : {}),
            },
          ]
        : canProbePrefixes
          ? [
              ...new Set([
                fullCandidateSourceIds.length,
                Math.floor(fullCandidateSourceIds.length / 2),
                1,
              ]),
            ]
              .filter((length) => length > 0)
              .map((length) => ({
                selectedSourceIds: fullCandidateSourceIds.slice(0, length),
                projection: "full" as const,
                requiredCountProbes: 1,
              }))
          : [
              {
                selectedSourceIds: fullCandidateSourceIds,
                projection: "full",
                requiredCountProbes: 1,
              },
            ];
    if (candidatePlans.length === 0) return { status: "invalid_input" };

    const hasCandidate = (
      candidateProjection: "full" | "issue_index",
      candidateSourceIds: readonly string[],
      candidatePrepareMode?: "reply_issue",
      candidateIssueItems?: readonly CaseIssueGroupItem[],
    ) =>
      candidatePlans.some(
        (candidate) =>
          candidate.projection === candidateProjection &&
          candidate.prepareMode === candidatePrepareMode &&
          isDeepStrictEqual(candidate.issueItems, candidateIssueItems) &&
          candidate.selectedSourceIds.length === candidateSourceIds.length &&
          candidate.selectedSourceIds.every(
            (sourceId, index) => sourceId === candidateSourceIds[index],
          ),
      );

    let expectedGates: ReadyGates | null = null;
    let skippedIssueGroupForWindow = false;
    let issueGroupSizingInputTokens: number | undefined;
    let selected: Readonly<{
      prepared: PreparedMaintenance;
      binding: ConversationRuntimeRequestBinding;
      count: ProviderCountedContext;
      afterCount: Extract<CurrentCheckResult, { status: "ready" }>;
      frozenCountPlanForDispatch: CountedPreparedCountPlan | undefined;
    }> | null = null;

    for (
      let candidateIndex = 0;
      candidateIndex < candidatePlans.length;
      candidateIndex += 1
    ) {
      const candidatePlan = candidatePlans[candidateIndex];
      if (!candidatePlan) return { status: "invalid_input" };
      const { selectedSourceIds, projection } = candidatePlan;
      const beforeCandidate = await checkCurrent(
        work,
        claim,
        expectedGates,
        candidatePlan.issueGroupSelection?.singleSourceCapacity !== undefined
          ? 0
          : candidatePlan.requiredCountProbes === 0
            ? requiredWindowMs(policy, false)
            : requiredWindowForCountProbesMs(
                policy,
                candidatePlan.requiredCountProbes,
              ),
        abortSignal,
        undefined,
        undefined,
        preparedCountPlan?.state === "counted" ? preparedCountPlan : undefined,
      );
      if (beforeCandidate.status !== "ready") {
        if (
          candidatePlan.skipIfWindowInsufficient &&
          beforeCandidate.status === "stale"
        ) {
          if (candidatePlan.issueItems !== undefined) {
            skippedIssueGroupForWindow = true;
          }
          if (candidatePlan.issueGroupSelection !== undefined) {
            skippedIssueGroupForWindow = true;
          }
          continue;
        }
        return beforeCandidate;
      }
      expectedGates = beforeCandidate.gates;

      const waterlinePlan = await waterlineContinuationForCandidate(
        work,
        claim,
        selectedSourceIds,
      );
      if (waterlinePlan.status !== "ready") return waterlinePlan;

      if (
        work.mode === "ordinary" &&
        work.preparationVersion === issueGroupPreparationVersion &&
        preparedCountPlan?.state === "pending" &&
        candidatePlan.projection === "full" &&
        candidatePlan.prepareMode === undefined &&
        candidatePlan.issueItems === undefined &&
        candidatePlan.issueGroupSelection === undefined &&
        candidatePlan.selectedSourceIds.length ===
          fullCandidateSourceIds.length &&
        candidatePlan.selectedSourceIds.every(
          (sourceId, index) => sourceId === fullCandidateSourceIds[index],
        ) &&
        (waterlinePlan.completedIssueItems?.length ?? 0) > 0
      ) {
        const firstSourceId = fullCandidateSourceIds[0];
        if (!firstSourceId) return { status: "invalid_input" };
        const groupInputs =
          await maintenanceStore.readPublishedMaintenanceInputs({
            ...originForWork(work),
            mode: "ordinary",
            sourceIds: [firstSourceId],
            replyFocus: true,
          });
        if (groupInputs.status !== "available") {
          return { status: groupInputs.status };
        }
        const selectedSource = groupInputs.sources[0];
        if (
          groupInputs.scopeDigest !== work.scopeDigest ||
          groupInputs.sources.length !== 1 ||
          selectedSource?.ref.sourceId !== firstSourceId
        ) {
          return { status: "authority_changed" };
        }
        if (!selectedSource) return { status: "authority_changed" };
        if (
          groupInputs.caseBrief !== null &&
          (selectedSource.replyTarget === null ||
            selectedSource.replyTarget === undefined)
        ) {
          const firstSourceContinuationIds = (
            waterlinePlan.waterlineContinuation?.sourceIds ?? []
          ).filter((sourceId) => sourceId === firstSourceId);
          const remainingIssueItems =
            excludeCompletedSharedCaseBriefMaintenanceIssueGroupItems(
              selectSharedCaseBriefMaintenanceIssueGroupItems({
                maintenanceInputs: groupInputs,
                newIssueId: operationId,
                continuationSourceIds: firstSourceContinuationIds,
              }),
              waterlinePlan.completedIssueItems ?? [],
            );
          const firstRemainingIssueItem = remainingIssueItems[0];
          if (firstRemainingIssueItem) {
            candidatePlans[candidateIndex] = {
              selectedSourceIds: [firstSourceId],
              projection: "issue_index",
              requiredCountProbes: 1,
              skipIfWindowInsufficient: true,
              issueItems: [firstRemainingIssueItem],
            };
            candidateIndex -= 1;
            continue;
          }
        }
      }

      if (candidatePlan.issueGroupSelection !== undefined) {
        const groupInputs =
          await maintenanceStore.readPublishedMaintenanceInputs({
            ...originForWork(work),
            mode: "ordinary",
            sourceIds: selectedSourceIds,
            replyFocus: true,
          });
        if (groupInputs.status !== "available") {
          return { status: groupInputs.status };
        }
        const selectedSource = groupInputs.sources[0];
        if (
          groupInputs.scopeDigest !== work.scopeDigest ||
          groupInputs.sources.length !== 1 ||
          selectedSource?.ref.sourceId !== selectedSourceIds[0]
        ) {
          return { status: "authority_changed" };
        }
        if (!selectedSource) return { status: "authority_changed" };
        if (groupInputs.caseBrief === null) {
          const singleSourceCapacity =
            candidatePlan.issueGroupSelection.singleSourceCapacity;
          if (singleSourceCapacity !== undefined) {
            const selectedSourceRef = work.selectedSourceRefs[0];
            if (
              !selectedSourceRef ||
              selectedSourceRef.sourceId !== selectedSourceIds[0]
            ) {
              return { status: "authority_changed" };
            }
            const { prepared: fullPrepared, count: fullCount } =
              singleSourceCapacity;
            const capacityTransition = await checkCurrent(
              work,
              claim,
              expectedGates,
              0,
              abortSignal,
              {
                preparedRequestDigest:
                  fullPrepared.handle.countProjection.requestDigest,
                preparedProjectionDigest:
                  fullPrepared.handle.countProjection.projectionDigest,
                requiresNoBriefSourceId: selectedSourceRef.sourceId,
                capacityEvidence: {
                  schemaVersion:
                    "ecr_case_maintenance_single_source_capacity_v1",
                  workRequestDigest: work.requestDigest,
                  selectedSourceRef,
                  projection: "full",
                  preparedRequestDigest:
                    fullPrepared.handle.countProjection.requestDigest,
                  preparedProjectionDigest:
                    fullPrepared.handle.countProjection.projectionDigest,
                  profileDigest: profile.digest,
                  inputTokens: fullCount.inputTokens,
                  maxInputTokens: policy.maxInputTokens,
                  method: fullCount.method,
                },
                countEvidence: {
                  requestDigest: fullCount.requestDigest,
                  projectionDigest: fullCount.projectionDigest,
                  inputTokens: fullCount.inputTokens,
                  method: fullCount.method,
                },
              },
              undefined,
              undefined,
              undefined,
              fullPrepared.handle,
            );
            return capacityTransition.status === "ready"
              ? { status: "unavailable" }
              : capacityTransition;
          }

          const firstSourceId = selectedSourceIds[0];
          if (!firstSourceId) return { status: "invalid_input" };
          const firstSourceIds = [firstSourceId];
          if (!hasCandidate("full", firstSourceIds)) {
            candidatePlans.push({
              selectedSourceIds: firstSourceIds,
              projection: "full",
              requiredCountProbes: 1,
              skipIfWindowInsufficient: true,
              capacityFallbackWithoutBrief: true,
            });
          }
          continue;
        }
        if (
          selectedSource.replyTarget !== null &&
          selectedSource.replyTarget !== undefined
        ) {
          if (!hasCandidate("issue_index", selectedSourceIds, "reply_issue")) {
            candidatePlans.push({
              selectedSourceIds,
              projection: "issue_index",
              requiredCountProbes: 1,
              skipIfWindowInsufficient: true,
              prepareMode: "reply_issue",
            });
          }
          continue;
        }

        const continuationSourceIds =
          waterlinePlan.waterlineContinuation?.sourceIds ?? [];
        const eligibleIssueItems =
          excludeCompletedSharedCaseBriefMaintenanceIssueGroupItems(
            selectSharedCaseBriefMaintenanceIssueGroupItems({
              maintenanceInputs: groupInputs,
              newIssueId: operationId,
              continuationSourceIds,
            }),
            waterlinePlan.completedIssueItems ?? [],
          );
        if (eligibleIssueItems.length === 0) return { status: "not_ready" };

        const sizingInputTokens =
          issueGroupSizingInputTokens ??
          candidatePlan.issueGroupSelection.sizingInputTokens;
        const initialGroupSize = Math.min(
          eligibleIssueItems.length,
          Math.max(
            1,
            Math.floor(
              (eligibleIssueItems.length * policy.maxInputTokens) /
                sizingInputTokens,
            ),
          ),
        );
        const groupSizes = [initialGroupSize];
        while (groupSizes.at(-1) !== 1) {
          const nextSize = Math.floor((groupSizes.at(-1) ?? 1) / 2);
          if (nextSize < 1 || groupSizes.includes(nextSize)) break;
          groupSizes.push(nextSize);
        }
        let addedGroupCandidates = 0;
        for (const size of groupSizes) {
          const issueItems = eligibleIssueItems.slice(0, size);
          if (
            hasCandidate(
              "issue_index",
              selectedSourceIds,
              undefined,
              issueItems,
            )
          ) {
            continue;
          }
          candidatePlans.push({
            selectedSourceIds,
            projection: "issue_index",
            issueItems,
            requiredCountProbes: size === 1 ? 1 : 2,
            skipIfWindowInsufficient: true,
          });
          addedGroupCandidates += 1;
        }
        if (addedGroupCandidates === 0) return { status: "not_ready" };
        continue;
      }

      const prepared =
        candidatePlan.prepared ??
        (await prepareSharedCaseBriefMaintenance({
          fixtureNamespace,
          store: maintenanceStore,
          mode: work.mode,
          origin: originForWork(work),
          sourceIds: selectedSourceIds,
          profile,
          issueId: work.maintenanceOperationId,
          projection,
          ...(candidatePlan.prepareMode === undefined
            ? {}
            : { prepareMode: candidatePlan.prepareMode }),
          ...(candidatePlan.issueItems === undefined
            ? {}
            : { issueItems: candidatePlan.issueItems }),
          ...(waterlinePlan.waterlineContinuation === undefined ||
          waterlinePlan.verifyWaterlineContinuationUsing === undefined
            ? {}
            : {
                waterlineContinuation: waterlinePlan.waterlineContinuation,
                verifyWaterlineContinuationUsing:
                  waterlinePlan.verifyWaterlineContinuationUsing,
              }),
          safetyIdentifier: deriveOpenAISafetyIdentifier(
            `owner:${work.principalId}`,
            safetyIdentifierSecret,
          ),
        }));
      if (prepared.status !== "prepared") {
        if (
          preparedCountPlan?.state === "counted" &&
          preparedCountPlan.schemaVersion === issueIndexPreparationVersion &&
          preparedCountPlan.indexFocus !== undefined &&
          candidatePlan.prepareMode === "reply_issue"
        ) {
          if (prepared.status === "unavailable") {
            return { status: "unavailable" };
          }
          if (prepared.status === "not_ready") {
            return { status: "not_ready" };
          }
          return { status: "authority_changed" };
        }
        return prepared.status === "not_required" ||
          prepared.status === "not_ready" ||
          prepared.status === "stale" ||
          prepared.status === "authority_changed" ||
          prepared.status === "invalid_input" ||
          prepared.status === "unavailable"
          ? prepared
          : { status: "unavailable" };
      }
      if (prepared.handle.scopeDigest !== work.scopeDigest) {
        return { status: "authority_changed" };
      }
      if (
        candidatePlan.prepareMode === "reply_issue" &&
        !prepared.handle.indexFocus
      ) {
        return { status: "authority_changed" };
      }
      if (
        candidatePlan.issueItems !== undefined &&
        !isDeepStrictEqual(prepared.handle.issueItems, candidatePlan.issueItems)
      ) {
        return { status: "authority_changed" };
      }

      let binding: ConversationRuntimeRequestBinding;
      try {
        binding = bindConversationRuntimeRequest({
          profile,
          requestKind: "case_maintenance",
          preview: prepared.handle.preview,
          boundary,
        });
      } catch {
        return { status: "registration_conflict" };
      }
      const countProjection = prepared.handle.countProjection;
      if (
        binding.requestDigest !== countProjection.requestDigest ||
        binding.projectionDigest !== countProjection.projectionDigest
      ) {
        return { status: "registration_conflict" };
      }
      const bindingDigest = preparedMaintenanceBindingDigest(binding);
      const expectedPlanSourceIds =
        preparedCountPlan?.state === "pending"
          ? fullCandidateSourceIds
          : selectedSourceIds;
      if (
        preparedCountPlan &&
        (preparedCountPlan.workRequestDigest !== work.requestDigest ||
          preparedCountPlan.selectedSourceIds.length !==
            expectedPlanSourceIds.length ||
          !preparedCountPlan.selectedSourceIds.every(
            (sourceId, index) => sourceId === expectedPlanSourceIds[index],
          ) ||
          (preparedCountPlan.state === "counted" &&
            (preparedCountPlan.bindingDigest !== bindingDigest ||
              (preparedCountPlan.schemaVersion ===
                issueIndexPreparationVersion &&
                (preparedCountPlan.projection !== projection ||
                  !isDeepStrictEqual(
                    preparedCountPlan.indexFocus,
                    prepared.handle.indexFocus,
                  ))) ||
              (preparedCountPlan.schemaVersion ===
                issueGroupPreparationVersion &&
                (preparedCountPlan.projection !== projection ||
                  !isDeepStrictEqual(
                    preparedCountPlan.indexFocus,
                    prepared.handle.indexFocus,
                  ) ||
                  !isDeepStrictEqual(
                    preparedCountPlan.issueItems,
                    prepared.handle.issueItems,
                  ))) ||
              preparedCountPlan.preparedRequestDigest !==
                countProjection.requestDigest ||
              preparedCountPlan.preparedProjectionDigest !==
                countProjection.projectionDigest)))
      ) {
        return { status: "registration_conflict" };
      }

      const beforeCount = await checkCurrent(
        work,
        claim,
        expectedGates,
        candidatePlan.requiredCountProbes === 0
          ? requiredWindowMs(policy, false)
          : requiredWindowForCountProbesMs(
              policy,
              candidatePlan.requiredCountProbes,
            ),
        abortSignal,
        undefined,
        undefined,
        preparedCountPlan?.state === "counted" ? preparedCountPlan : undefined,
        prepared.handle.indexFocus ? prepared.handle : undefined,
        prepared.handle,
        prepared.handle.issueItems ? prepared.handle : undefined,
      );
      if (beforeCount.status !== "ready") {
        if (
          candidatePlan.skipIfWindowInsufficient &&
          beforeCount.status === "stale"
        ) {
          if (candidatePlan.issueItems !== undefined) {
            skippedIssueGroupForWindow = true;
          }
          continue;
        }
        return beforeCount;
      }
      let count: ConversationContextCountResult;
      if (preparedCountPlan?.state === "counted") {
        count = {
          status: "counted",
          requestDigest: preparedCountPlan.preparedRequestDigest,
          projectionDigest: preparedCountPlan.preparedProjectionDigest,
          inputTokens: preparedCountPlan.inputTokens,
          method: preparedCountPlan.method,
        };
      } else {
        try {
          count = await countInput(countProjection, abortSignal);
        } catch {
          return { status: "count_unavailable" };
        }
      }
      if (count.status !== "counted") return { status: "count_unavailable" };
      if (
        count.method !== "provider_input_tokens" ||
        count.requestDigest !== countProjection.requestDigest ||
        count.projectionDigest !== countProjection.projectionDigest
      ) {
        return { status: "count_unavailable" };
      }
      const providerCount: ProviderCountedContext = {
        ...count,
        method: "provider_input_tokens",
      };
      if (count.inputTokens > policy.maxInputTokens) {
        if (preparedCountPlan?.state === "counted") {
          return { status: "registration_conflict" };
        }
        if (
          expectedPreparationVersion === issueGroupPreparationVersion &&
          work.mode === "ordinary" &&
          projection === "issue_index" &&
          candidatePlan.prepareMode === undefined &&
          candidatePlan.issueItems === undefined
        ) {
          issueGroupSizingInputTokens = count.inputTokens;
        }
        if (
          expectedPreparationVersion === issueGroupPreparationVersion &&
          work.mode === "ordinary" &&
          projection === "full"
        ) {
          const isInitialFullCandidate =
            selectedSourceIds.length === fullCandidateSourceIds.length &&
            selectedSourceIds.every(
              (sourceId, index) => sourceId === fullCandidateSourceIds[index],
            );
          if (isInitialFullCandidate) {
            issueGroupSizingInputTokens = count.inputTokens;
            const firstSourceIds = fullCandidateSourceIds.slice(0, 1);
            if (firstSourceIds.length !== 1 || !firstSourceIds[0]) {
              return { status: "invalid_input" };
            }
            if (
              prepared.handle.issueIndexAvailable &&
              !hasCandidate("issue_index", firstSourceIds)
            ) {
              candidatePlans.push({
                selectedSourceIds: firstSourceIds,
                projection: "issue_index",
                requiredCountProbes: 2,
                skipIfWindowInsufficient: true,
              });
            }
            candidatePlans.push({
              selectedSourceIds: firstSourceIds,
              projection: "issue_index",
              requiredCountProbes: 1,
              skipIfWindowInsufficient: true,
              issueGroupSelection: {
                sizingInputTokens: count.inputTokens,
                ...(selectedSourceIds.length === 1
                  ? {
                      singleSourceCapacity: {
                        prepared,
                        count: providerCount,
                      },
                    }
                  : {}),
              },
            });
            continue;
          }
        }
        if (
          expectedPreparationVersion !== issueGroupPreparationVersion &&
          canUseIssueIndex &&
          projection === "full"
        ) {
          const isInitialFullCandidate =
            selectedSourceIds.length === fullCandidateSourceIds.length &&
            selectedSourceIds.every(
              (sourceId, index) => sourceId === fullCandidateSourceIds[index],
            );
          const hasIssueIndexFallback = prepared.handle.issueIndexAvailable;

          if (isInitialFullCandidate && fullCandidateSourceIds.length > 1) {
            const halfLength = Math.floor(fullCandidateSourceIds.length / 2);
            if (halfLength > 0 && halfLength < fullCandidateSourceIds.length) {
              const halfSourceIds = fullCandidateSourceIds.slice(0, halfLength);
              if (!hasCandidate("full", halfSourceIds)) {
                candidatePlans.push({
                  selectedSourceIds: halfSourceIds,
                  projection: "full",
                  requiredCountProbes:
                    hasIssueIndexFallback || halfLength > 1 ? 2 : 1,
                  skipIfWindowInsufficient: true,
                });
              }
            }
          }

          if (hasIssueIndexFallback && isInitialFullCandidate) {
            const firstSourceIds = fullCandidateSourceIds.slice(0, 1);
            const focusSourceId = firstSourceIds[0];
            if (!focusSourceId) return { status: "invalid_input" };
            const waterlinePlan = await waterlineContinuationForCandidate(
              work,
              claim,
              firstSourceIds,
            );
            if (waterlinePlan.status !== "ready") return waterlinePlan;

            let normalIndexPrepared: PreparedMaintenance | undefined;
            if (!hasCandidate("issue_index", firstSourceIds)) {
              const normalIndex = await prepareSharedCaseBriefMaintenance({
                fixtureNamespace,
                store: maintenanceStore,
                mode: work.mode,
                origin: originForWork(work),
                sourceIds: firstSourceIds,
                profile,
                issueId: work.maintenanceOperationId,
                projection: "issue_index",
                ...(waterlinePlan.waterlineContinuation === undefined ||
                waterlinePlan.verifyWaterlineContinuationUsing === undefined
                  ? {}
                  : {
                      waterlineContinuation:
                        waterlinePlan.waterlineContinuation,
                      verifyWaterlineContinuationUsing:
                        waterlinePlan.verifyWaterlineContinuationUsing,
                    }),
                safetyIdentifier: deriveOpenAISafetyIdentifier(
                  `owner:${work.principalId}`,
                  safetyIdentifierSecret,
                ),
              });
              if (normalIndex.status === "prepared") {
                normalIndexPrepared = normalIndex;
              } else if (normalIndex.status !== "invalid_input") {
                return normalIndex;
              }
            }

            let focusedPrepared: PreparedMaintenance | undefined;
            if (
              normalIndexPrepared &&
              !hasCandidate("issue_index", firstSourceIds, "reply_issue")
            ) {
              const focusCandidate = await prepareSharedCaseBriefMaintenance({
                fixtureNamespace,
                store: maintenanceStore,
                mode: work.mode,
                origin: originForWork(work),
                sourceIds: firstSourceIds,
                profile,
                issueId: work.maintenanceOperationId,
                projection: "issue_index",
                prepareMode: "reply_issue",
                ...(waterlinePlan.waterlineContinuation === undefined ||
                waterlinePlan.verifyWaterlineContinuationUsing === undefined
                  ? {}
                  : {
                      waterlineContinuation:
                        waterlinePlan.waterlineContinuation,
                      verifyWaterlineContinuationUsing:
                        waterlinePlan.verifyWaterlineContinuationUsing,
                    }),
                safetyIdentifier: deriveOpenAISafetyIdentifier(
                  `owner:${work.principalId}`,
                  safetyIdentifierSecret,
                ),
              });
              if (focusCandidate.status === "prepared") {
                if (!focusCandidate.handle.indexFocus) {
                  return { status: "authority_changed" };
                }
                focusedPrepared = focusCandidate;
              } else if (focusCandidate.status !== "invalid_input") {
                return focusCandidate;
              }
            }

            if (normalIndexPrepared) {
              candidatePlans.push({
                selectedSourceIds: firstSourceIds,
                projection: "issue_index",
                requiredCountProbes: focusedPrepared ? 2 : 1,
                ...(focusedPrepared ? { skipIfWindowInsufficient: true } : {}),
                prepared: normalIndexPrepared,
              });
            } else if (!hasCandidate("issue_index", firstSourceIds)) {
              candidatePlans.push({
                selectedSourceIds: firstSourceIds,
                projection: "issue_index",
                requiredCountProbes: 1,
              });
            }
            if (focusedPrepared) {
              candidatePlans.push({
                selectedSourceIds: firstSourceIds,
                projection: "issue_index",
                requiredCountProbes: 1,
                prepareMode: "reply_issue",
                prepared: focusedPrepared,
              });
            }
            continue;
          }

          if (isInitialFullCandidate && fullCandidateSourceIds.length > 1) {
            const firstSourceIds = fullCandidateSourceIds.slice(0, 1);
            if (!hasCandidate("full", firstSourceIds)) {
              candidatePlans.push({
                selectedSourceIds: firstSourceIds,
                projection: "full",
                requiredCountProbes: 1,
                skipIfWindowInsufficient: true,
              });
            }
            continue;
          }
        }

        if (candidateIndex < candidatePlans.length - 1) continue;

        const isIssueGroupCapacityCandidate =
          projection === "issue_index" &&
          candidatePlan.prepareMode !== "reply_issue" &&
          candidatePlan.issueItems?.length === 1;
        const isReplyFocusCapacityCandidate =
          projection === "issue_index" &&
          candidatePlan.prepareMode === "reply_issue" &&
          selectedSourceIds.length === 1 &&
          prepared.handle.indexFocus !== undefined &&
          prepared.handle.issueItems === undefined;
        const isNoBriefFullCapacityCandidate =
          candidatePlan.capacityFallbackWithoutBrief === true &&
          projection === "full" &&
          selectedSourceIds.length === 1;
        if (
          expectedPreparationVersion === issueGroupPreparationVersion &&
          !isIssueGroupCapacityCandidate &&
          !isReplyFocusCapacityCandidate &&
          !isNoBriefFullCapacityCandidate
        ) {
          return { status: "not_ready" };
        }

        const capacityEvidenceSourceRef =
          selectedSourceIds.length === 1 &&
          (preparedCountPlan?.schemaVersion === issueIndexPreparationVersion ||
            preparedCountPlan?.schemaVersion ===
              issueGroupPreparationVersion) &&
          preparedCountPlan.state === "pending" &&
          selectedSourceIds[0] === preparedCountPlan.selectedSourceIds[0] &&
          preparedCountPlan.workRequestDigest === work.requestDigest &&
          work.selectedSourceRefs[0]?.sourceId === selectedSourceIds[0]
            ? work.selectedSourceRefs[0]
            : undefined;
        const capacityEvidence =
          work.mode === "ordinary" &&
          (preparedCountPlan?.schemaVersion === issueIndexPreparationVersion ||
            preparedCountPlan?.schemaVersion ===
              issueGroupPreparationVersion) &&
          preparedCountPlan.state === "pending" &&
          (preparedCountPlan.schemaVersion !== issueGroupPreparationVersion ||
            isIssueGroupCapacityCandidate ||
            isReplyFocusCapacityCandidate ||
            isNoBriefFullCapacityCandidate) &&
          capacityEvidenceSourceRef &&
          count.inputTokens > policy.maxInputTokens
            ? {
                schemaVersion:
                  "ecr_case_maintenance_single_source_capacity_v1" as const,
                workRequestDigest: work.requestDigest,
                selectedSourceRef: capacityEvidenceSourceRef,
                projection,
                ...(prepared.handle.indexFocus === undefined
                  ? {}
                  : { indexFocus: prepared.handle.indexFocus }),
                preparedRequestDigest: countProjection.requestDigest,
                preparedProjectionDigest: countProjection.projectionDigest,
                profileDigest: profile.digest,
                inputTokens: count.inputTokens,
                maxInputTokens: policy.maxInputTokens,
                method: count.method,
                ...(preparedCountPlan.schemaVersion ===
                  issueGroupPreparationVersion &&
                prepared.handle.issueItems?.length === 1 &&
                projection === "issue_index"
                  ? { issueGroup: prepared.handle.issueItems[0] }
                  : {}),
              }
            : undefined;
        const capacityTransition = await checkCurrent(
          work,
          claim,
          expectedGates,
          0,
          abortSignal,
          {
            preparedRequestDigest: countProjection.requestDigest,
            preparedProjectionDigest: countProjection.projectionDigest,
            ...(isNoBriefFullCapacityCandidate
              ? { requiresNoBriefSourceId: selectedSourceIds[0] }
              : {}),
            ...(capacityEvidence === undefined ? {} : { capacityEvidence }),
            countEvidence: {
              requestDigest: count.requestDigest,
              projectionDigest: count.projectionDigest,
              inputTokens: count.inputTokens,
              method: count.method,
            },
          },
          undefined,
          undefined,
          prepared.handle.indexFocus ? prepared.handle : undefined,
          prepared.handle,
          prepared.handle.issueItems ? prepared.handle : undefined,
        );
        if (capacityTransition.status === "ready") {
          return { status: "unavailable" };
        }
        return capacityTransition;
      }

      const frozenCountPlanForDispatch: CountedPreparedCountPlan | undefined =
        preparedCountPlan?.state === "counted"
          ? preparedCountPlan
          : preparedCountPlan?.state === "pending"
            ? preparedCountPlan.schemaVersion === issueIndexPreparationVersion
              ? {
                  schemaVersion: issueIndexPreparationVersion,
                  state: "counted",
                  workRequestDigest: work.requestDigest,
                  selectedSourceIds: [...selectedSourceIds],
                  projection,
                  bindingDigest,
                  preparedRequestDigest: countProjection.requestDigest,
                  preparedProjectionDigest: countProjection.projectionDigest,
                  inputTokens: count.inputTokens,
                  method: "provider_input_tokens",
                  ...(prepared.handle.indexFocus === undefined
                    ? {}
                    : { indexFocus: prepared.handle.indexFocus }),
                }
              : preparedCountPlan.schemaVersion === issueGroupPreparationVersion
                ? {
                    schemaVersion: issueGroupPreparationVersion,
                    state: "counted",
                    workRequestDigest: work.requestDigest,
                    selectedSourceIds: [...selectedSourceIds],
                    projection,
                    bindingDigest,
                    preparedRequestDigest: countProjection.requestDigest,
                    preparedProjectionDigest: countProjection.projectionDigest,
                    inputTokens: count.inputTokens,
                    method: "provider_input_tokens",
                    ...(prepared.handle.indexFocus === undefined
                      ? {}
                      : { indexFocus: prepared.handle.indexFocus }),
                    ...(prepared.handle.issueItems === undefined
                      ? {}
                      : { issueItems: [...prepared.handle.issueItems] }),
                  }
                : {
                    schemaVersion: preparedCountPlan.schemaVersion,
                    state: "counted",
                    workRequestDigest: work.requestDigest,
                    selectedSourceIds: [...selectedSourceIds],
                    bindingDigest,
                    preparedRequestDigest: countProjection.requestDigest,
                    preparedProjectionDigest: countProjection.projectionDigest,
                    inputTokens: count.inputTokens,
                    method: "provider_input_tokens",
                  }
            : undefined;
      const afterCount = await checkCurrent(
        work,
        claim,
        expectedGates,
        requiredWindowMs(policy, false),
        abortSignal,
        undefined,
        preparedCountPlan?.state === "pending"
          ? {
              bindingDigest,
              selectedSourceIds,
              ...(canUseIssueIndex ? { projection } : {}),
              preparedRequestDigest: countProjection.requestDigest,
              preparedProjectionDigest: countProjection.projectionDigest,
              countEvidence: {
                requestDigest: count.requestDigest,
                projectionDigest: count.projectionDigest,
                inputTokens: count.inputTokens,
                method: count.method,
              },
              ...(prepared.handle.indexFocus === undefined
                ? {}
                : { indexFocus: prepared.handle.indexFocus }),
              ...(prepared.handle.issueItems === undefined
                ? {}
                : { issueItems: [...prepared.handle.issueItems] }),
            }
          : undefined,
        frozenCountPlanForDispatch,
        prepared.handle.indexFocus ? prepared.handle : undefined,
        prepared.handle,
        prepared.handle.issueItems ? prepared.handle : undefined,
      );
      if (afterCount.status !== "ready") return afterCount;
      selected = {
        prepared,
        binding,
        count: providerCount,
        afterCount,
        frozenCountPlanForDispatch,
      };
      break;
    }

    if (!selected) {
      return skippedIssueGroupForWindow
        ? { status: "not_ready" }
        : { status: "unavailable" };
    }
    const { prepared, binding, count, afterCount, frozenCountPlanForDispatch } =
      selected;
    const runPolicy: ConversationRuntimeRunPolicy = {
      schemaVersion: "ecr_runtime_run_policy/1",
      revision: policy.runPolicyRevision,
      maxProviderAttempts: 1,
      deadlineAt,
      approvedProfileDigests: [profile.digest],
    };
    const authorization = {
      state: "authorized" as const,
      revision: 1,
      decisionDigest: registrationAuthorizationDigest({
        maintenanceOperationId: operationId,
        requestDigest: work.requestDigest,
        scopeDigest: work.scopeDigest,
        profileDigest: profile.digest,
      }),
    };
    const expectedRegistration = {
      operationId,
      scopeKeyDigest,
      runtimeRevision: work.runtimeRevision,
      authorization,
      runPolicy,
      reservation: worstCase,
      firstNode: {
        logicalNodeKey: "case-brief-maintenance",
        snapshotId,
        purpose: "case_maintenance" as const,
        profile,
        binding,
        worstCase,
      },
    };
    if (
      existingRegistration &&
      !registrationMatchesPreparedRequest(
        existingRegistration,
        expectedRegistration,
      )
    ) {
      return { status: "registration_conflict" };
    }

    const costEvidence = {
      countEvidence: {
        requestDigest: count.requestDigest,
        projectionDigest: count.projectionDigest,
        inputTokens: count.inputTokens,
        method: count.method,
      },
      costPolicyRef: profile.profile.costPolicyRef,
      worstCase,
    };
    let registration: ConversationRuntimeRegistrationReceipt;
    if (existingRegistration) {
      registration = existingRegistration;
    } else {
      const registered = await operationService.register({
        operationId,
        scopeKeyDigest,
        runtimeRevision: work.runtimeRevision,
        authorization,
        runPolicy,
        reservation: worstCase,
        firstNode: {
          logicalNodeKey: "case-brief-maintenance",
          snapshotId,
          purpose: "case_maintenance",
          profile,
          requestKind: "case_maintenance",
          preview: prepared.handle.preview,
          boundary,
          worstCase,
        },
      });
      if (registered.status === "conflict") {
        return { status: "registration_conflict" };
      }
      if (
        registered.status !== "registered" &&
        registered.status !== "replayed"
      ) {
        return { status: "unavailable" };
      }
      registration = registered.receipt;
    }
    const gates = afterCount.gates;
    const beginDispatchInput: Omit<
      ConversationRuntimeBeginDispatchInput,
      | "profile"
      | "requestKind"
      | "preview"
      | "applyCaseMaintenanceProposalWithin"
    > = {
      operationId,
      nodeId: registration.firstNode.nodeId,
      snapshotId,
      expectedAuthorizationRevision: registration.authorization.revision,
      expectedBudgetRevision: 1,
      availability: gates.availability,
      semantic: gates.semantic,
      costEvidence,
      boundary,
      authorizeWithin: async (transaction, identity) => {
        if (
          identity.operationId !== operationId ||
          identity.scopeKeyDigest !== scopeKeyDigest ||
          identity.snapshotId !== snapshotId
        ) {
          return { status: "denied" };
        }
        const currentAuthority =
          work.mode === "ordinary"
            ? await readPublishedSharedCaseBriefAuthorityUsing(transaction, {
                fixtureNamespace,
                ...originForWork(work),
              })
            : await readPublishedSharedCaseBriefRebuildAuthorityUsing(
                transaction,
                { fixtureNamespace, ...originForWork(work) },
              );
        if (
          currentAuthority.status !== "available" ||
          !authorityMatchesWork(currentAuthority, work) ||
          currentAuthority.scope.scopeDigest !== prepared.handle.scopeDigest
        ) {
          return currentAuthority.status === "unavailable"
            ? { status: "unavailable" }
            : { status: "denied" };
        }
        if (
          work.mode === "ordinary" &&
          work.preparationVersion === issueGroupPreparationVersion
        ) {
          if (
            frozenCountPlanForDispatch?.state !== "counted" ||
            frozenCountPlanForDispatch.schemaVersion !==
              issueGroupPreparationVersion
          ) {
            return { status: "denied" };
          }
          const currentIntakeContinuation =
            await workStore.readPublishedIntakeContinuationWithin(transaction, {
              publicationOperationId: work.publicationOperationId,
              maintenanceOperationId: operationId,
              workerId: claim.workerId,
              fence: claim.fence,
              selectedSourceIds: [
                ...frozenCountPlanForDispatch.selectedSourceIds,
              ],
            });
          if (currentIntakeContinuation.status === "unavailable") {
            return { status: "unavailable" };
          }
          if (
            currentIntakeContinuation.status !== "authorized" &&
            currentIntakeContinuation.status !== "not_applicable"
          ) {
            return { status: "denied" };
          }
        }
        const hasReceipt = await hasMaintenanceReceiptUsing(
          transaction,
          fixtureNamespace,
          work.publicationOperationId,
        );
        if (hasReceipt === null) return { status: "unavailable" };
        if (hasReceipt) return { status: "denied" };
        if (
          !(await lockSharedAiSourceTimeControlForDispatchUsing(transaction, {
            fixtureNamespace,
            runtime: sourceTimeEnvironment,
          }))
        ) {
          return { status: "denied" };
        }
        const currentClaim = await workStore.authorizeCurrentClaimWithin(
          transaction,
          {
            publicationOperationId: work.publicationOperationId,
            maintenanceOperationId: operationId,
            workerId: claim.workerId,
            fence: claim.fence,
            ...(frozenCountPlanForDispatch === undefined
              ? {}
              : { expectedPreparedCountPlan: frozenCountPlanForDispatch }),
          },
        );
        if (currentClaim.status !== "authorized") {
          return currentClaim.status === "unavailable"
            ? { status: "unavailable" }
            : { status: "denied" };
        }
        const now = await readDatabaseNowUsing(transaction);
        if (
          !now ||
          !requestWindowIsOpen({
            now,
            leaseExpiresAt: claim.leaseExpiresAt,
            deadlineAt,
            requiredMs: requiredWindowMs(policy, false),
          })
        ) {
          return { status: "denied" };
        }
        const qualification =
          await readConversationRuntimeProviderProfileQualificationUsing({
            database: transaction,
            fixtureNamespace,
            profile,
            snapshotTime: now,
          });
        const currentGates = qualificationMatches(qualification, gates);
        if (!currentGates) return { status: "denied" };
        const budget = await budgetRepository.reserveAttemptWithin(
          transaction,
          {
            operationId,
            attemptNumber: 1,
            principalScope: `case:${work.caseId}`,
            reservedNanoUsd: worstCase.nanoUsd,
          },
        );
        if (budget.status !== "reserved") {
          return {
            status: budget.status === "denied" ? "denied" : "unavailable",
          };
        }
        return {
          status: "authorized",
          proof: {
            operationId,
            scopeKeyDigest,
            snapshotId,
            requestDigest: identity.requestDigest,
            executionFence: claim.fence,
            authorityDigest: work.scopeDigest,
            leaseExpiresAt: claim.leaseExpiresAt,
          },
          modelBudgetReservation: budget.binding,
        };
      },
    };
    const executed = await executeSharedCaseBriefMaintenance({
      handle: prepared.handle,
      beginDispatch: (input) => attemptService.beginDispatch(input),
      beginDispatchInput,
      observedAt: () => new Date().toISOString(),
      recordProposalEffectWithin: async (transaction, effect, effectStatus) => {
        const recorded = await workStore.recordProposalEffectWithin(
          transaction,
          {
            publicationOperationId: work.publicationOperationId,
            maintenanceOperationId: operationId,
            attemptId: effect.attemptId,
            resultDigest: effect.resultDigest,
            outcomeKind: "case_maintenance_proposal",
            effectStatus,
          },
        );
        if (recorded.status !== "recorded" && recorded.status !== "replayed") {
          throw new Error("shared_case_brief_maintenance_outcome_unavailable");
        }
      },
      ...(abortSignal === undefined ? {} : { abortSignal }),
    });
    if (executed.status !== "finished") {
      return executed.status === "denied"
        ? { status: "authority_changed" }
        : executed.status === "conflict"
          ? { status: "registration_conflict" }
          : executed.status === "invalid_input" ||
              executed.status === "not_found" ||
              executed.status === "unavailable"
            ? { status: executed.status }
            : { status: "unavailable" };
    }
    let workStatus:
      | "terminal"
      | "needs_reconciliation"
      | "awaiting_current_claim"
      | "pending" = "pending";
    if (
      (executed.finish.status === "recorded" ||
        executed.finish.status === "replayed") &&
      executed.finish.disposition === "first_terminal" &&
      executed.finish.event.sequence === 1 &&
      executed.finish.event.kind === "result"
    ) {
      const outcome = durableOutcomeFromPayload(
        executed.finish.receipt.attemptId,
        executed.finish.event.payload,
      );
      if (!outcome) return { status: "unavailable" };
      const effectStatus =
        outcome.outcomeKind === "case_maintenance_proposal" &&
        executed.effect.status !== "not_run" &&
        executed.effect.status !== "unconfirmed"
          ? durableEffectStatus(executed.effect.status)
          : undefined;
      const finalized = await finalizeAttemptForCurrentClaim(
        database,
        workStore,
        work,
        claim,
        outcome,
        effectStatus,
      );
      if (
        (finalized.status === "terminal" || finalized.status === "replayed") &&
        finalized.work?.state === "terminal"
      ) {
        workStatus = "terminal";
      } else if (
        (finalized.status === "needs_reconciliation" ||
          finalized.status === "replayed") &&
        finalized.work?.state === "needs_reconciliation"
      ) {
        workStatus = "needs_reconciliation";
      } else {
        workStatus = "awaiting_current_claim";
      }
    } else if (
      executed.finish.status === "recorded" ||
      executed.finish.status === "replayed"
    ) {
      workStatus = "awaiting_current_claim";
    }
    return {
      status: "finished",
      maintenanceOperationId: operationId,
      providerOutcomeKind: executed.providerOutcomeKind,
      finish: executed.finish,
      effect: executed.effect,
      workStatus,
    };
  }

  return Object.freeze({ run });
}

export function createSharedCaseBriefMaintenanceRecoveryRunner(
  options: Readonly<{
    database: EmorapyDatabase;
    fixtureNamespace: string;
    roomId: string;
    leaseDurationMs: number;
  }>,
) {
  const { database, fixtureNamespace, roomId, leaseDurationMs } = options;
  const validOptions =
    z.string().min(1).max(128).safeParse(fixtureNamespace).success &&
    z.uuid().safeParse(roomId).success &&
    Number.isSafeInteger(leaseDurationMs) &&
    leaseDurationMs >= 1_000 &&
    leaseDurationMs <= 300_000;
  const workStore = createSharedRuntimeCaseBriefMaintenanceWorkStore({
    database,
    fixtureNamespace,
    roomId,
    leaseDurationMs,
  });
  const operationService = createConversationRuntimeOperationService({
    database,
    fixtureNamespace,
  });
  const attemptService = createConversationRuntimeAttemptService({
    database,
    fixtureNamespace,
  });

  async function run(
    rawInput: unknown,
  ): Promise<SharedCaseBriefMaintenanceRecoveryRunnerResult> {
    if (!validOptions) return { status: "invalid_input" };
    let captured: unknown;
    try {
      captured = structuredClone(rawInput);
    } catch {
      return { status: "invalid_input" };
    }
    const parsed = runInputSchema.safeParse(captured);
    if (!parsed.success) return { status: "invalid_input" };

    const claimResult = await workStore.claimPublishedWork(parsed.data);
    if (
      claimResult.status === "terminal" ||
      claimResult.status === "needs_reconciliation"
    ) {
      const outcome = safeDurableWorkOutcome(claimResult.work);
      return outcome
        ? { status: claimResult.status, outcome }
        : { status: "unavailable" };
    }
    if (claimResult.status === "capacity_exceeded_before_dispatch") {
      return { status: claimResult.status };
    }
    if (
      claimResult.status !== "claimed" &&
      claimResult.status !== "reclaimed"
    ) {
      return { status: claimResult.status };
    }

    const { work } = claimResult;
    if (
      work.fixtureNamespace !== fixtureNamespace ||
      work.roomId !== roomId ||
      work.publicationOperationId !== parsed.data.publicationOperationId
    ) {
      return { status: "registration_conflict" };
    }
    const registration = await operationService.read({
      operationId: work.maintenanceOperationId,
    });
    if (registration.status === "unavailable") {
      return { status: "unavailable" };
    }
    if (registration.status === "not_found") {
      return { status: "not_dispatched" };
    }
    if (registration.status !== "found") {
      return { status: "registration_conflict" };
    }
    if (
      registration.receipt.operationId !== work.maintenanceOperationId ||
      registration.receipt.firstNode.purpose !== "case_maintenance" ||
      registration.receipt.firstNode.ordinal !== 1
    ) {
      return { status: "registration_conflict" };
    }
    const attempt = await attemptService.read({
      operationId: work.maintenanceOperationId,
      nodeId: registration.receipt.firstNode.nodeId,
    });
    if (attempt.status === "unavailable") {
      return { status: "unavailable" };
    }
    if (attempt.status === "not_found") {
      return { status: "not_dispatched" };
    }
    if (attempt.status !== "found") {
      return { status: "registration_conflict" };
    }
    const reconciled = await reconcileExistingAttempt({
      database,
      workStore,
      attemptService,
      work,
      claim: claimResult,
      registration: registration.receipt,
      initialReceipt: attempt.receipt,
    });
    if (
      reconciled.status === "terminal" ||
      reconciled.status === "needs_reconciliation" ||
      reconciled.status === "attempt_exists"
    ) {
      return reconciled;
    }
    if (reconciled.status === "stale") return { status: "stale" };
    if (reconciled.status === "registration_conflict") {
      return { status: "registration_conflict" };
    }
    return { status: "unavailable" };
  }

  return Object.freeze({ run });
}
