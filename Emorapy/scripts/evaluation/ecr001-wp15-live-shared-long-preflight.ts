import { z } from "zod";

import type { Ecr001Wp15SharedLongExpectedScope } from "./ecr001-wp15-shared-long-candidate";
import {
  ecr001Wp15SharedLongCandidatePolicy,
  ecr001Wp15SharedLongCaseId,
  ecr001Wp15SharedLongExactSourceCaseId,
} from "./ecr001-wp15-shared-long-case-material";
import {
  openEcr001Wp15FixedLiveReceipt,
  validateEcr001Wp15ApprovalEnvelope,
  type Ecr001Wp15ApprovalEnvelopeFailure,
  type Ecr001Wp15FixedLiveReceiptResult,
} from "./ecr001-wp15-live-short-preflight";
import {
  calculateEcr001Wp15GenerationReservationNanoUsd,
  ecr001Wp15BudgetLimits,
  ecr001Wp15SharedLongSummaryOutputTokenLimit,
} from "./ecr001-wp15-budget";

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const identifierSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/);
const batchIdSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
const priceVersionSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
const approvalRecordSchema = z
  .object({
    schemaVersion: z.literal("ecr001_wp15_live_shared_long_approval/1"),
    batchId: batchIdSchema,
    approvedAt: z.string().datetime({ offset: true }),
    expiresAt: z.string().datetime({ offset: true }),
    approvalRef: identifierSchema,
    caseId: z.enum([
      ecr001Wp15SharedLongCaseId,
      ecr001Wp15SharedLongExactSourceCaseId,
    ]),
    materialDigest: digestSchema,
    policyDigest: digestSchema,
    sourceManifestDigest: digestSchema,
    projectKeyDigest: digestSchema,
    credentialProfileLocatorDigest: digestSchema,
    priceVersion: priceVersionSchema,
    maxSpendNanoUsd: z.number().int().safe(),
    maxCountCalls: z.number().int().safe(),
    maxGenerations: z.number().int().safe(),
  })
  .strict();

const expectedScopeSchema = z
  .object({
    caseId: z.enum([
      ecr001Wp15SharedLongCaseId,
      ecr001Wp15SharedLongExactSourceCaseId,
    ]),
    materialDigest: digestSchema,
    policyDigest: digestSchema,
    sourceManifestDigest: digestSchema,
    projectKeyDigest: digestSchema,
    credentialProfileLocatorDigest: digestSchema,
    priceVersion: priceVersionSchema,
  })
  .strict();

const policy = ecr001Wp15SharedLongCandidatePolicy;
const acceptedCountCalls = policy.maxCountCalls;
const acceptedGenerations = policy.maxGenerations;
if (
  policy.generationInputTokenLimit > ecr001Wp15BudgetLimits.maxInputTokens ||
  policy.summaryOutputTokenLimit !==
    ecr001Wp15SharedLongSummaryOutputTokenLimit ||
  policy.replyOutputTokenLimit !== ecr001Wp15BudgetLimits.maxOutputTokens ||
  policy.retentionReserveTokens !== 3_000 ||
  policy.maxCountCalls > ecr001Wp15BudgetLimits.maxCountCalls ||
  !Number.isSafeInteger(policy.maxGenerations) ||
  policy.maxGenerations <= 0
) {
  throw new Error("shared_long_policy_exceeds_budget_limits");
}

const acceptedSpendNanoUsd =
  calculateEcr001Wp15GenerationReservationNanoUsd(
    policy.model,
    policy.summaryOutputTokenLimit,
  ) +
  calculateEcr001Wp15GenerationReservationNanoUsd(
    policy.model,
    policy.replyOutputTokenLimit,
  ) *
    (policy.maxGenerations - 1);
if (!Number.isSafeInteger(acceptedSpendNanoUsd)) {
  throw new Error("shared_long_reservation_invalid");
}

export const ecr001Wp15LiveSharedLongAcceptedLimits = Object.freeze({
  model: policy.model,
  reasoningEffort: policy.reasoningEffort,
  maxCountCalls: acceptedCountCalls,
  maxGenerations: acceptedGenerations,
  maxSpendNanoUsd: acceptedSpendNanoUsd,
});

export type Ecr001Wp15LiveSharedLongApprovalInput = Readonly<{
  approvalRecordBytes: Uint8Array;
  trustedApprovalDigest: string;
  observedAt: string;
  expectedScope: Ecr001Wp15SharedLongExpectedScope;
}>;

export type Ecr001Wp15LiveSharedLongAuthorizedScope = Readonly<{
  batchId: string;
  approvalRef: string;
  approvalDigest: string;
  caseId:
    | typeof ecr001Wp15SharedLongCaseId
    | typeof ecr001Wp15SharedLongExactSourceCaseId;
  materialDigest: string;
  policyDigest: string;
  sourceManifestDigest: string;
  projectKeyDigest: string;
  credentialProfileLocatorDigest: string;
  priceVersion: string;
  approvedAt: string;
  expiresAt: string;
  maxSpendNanoUsd: typeof acceptedSpendNanoUsd;
  maxCountCalls: typeof acceptedCountCalls;
  maxGenerations: typeof acceptedGenerations;
}>;

type ScopeFailure = "approval_scope_mismatch" | "approval_limits_invalid";

export type Ecr001Wp15LiveSharedLongPreflightResult =
  | Readonly<{
      status: "ready";
      scope: Ecr001Wp15LiveSharedLongAuthorizedScope;
    }>
  | Readonly<{
      status: "blocked";
      reason: Ecr001Wp15ApprovalEnvelopeFailure | ScopeFailure;
    }>;

export type Ecr001Wp15LiveSharedLongReceiptHandoff =
  | Extract<Ecr001Wp15LiveSharedLongPreflightResult, { status: "blocked" }>
  | Extract<Ecr001Wp15FixedLiveReceiptResult, { status: "blocked" }>
  | Readonly<{
      status: "opened";
      scope: Ecr001Wp15LiveSharedLongAuthorizedScope;
      receiptPath: string;
      receipt: Extract<Ecr001Wp15FixedLiveReceiptResult, { status: "opened" }>["receipt"];
    }>;

function expectedScopeMatches(
  approval: z.infer<typeof approvalRecordSchema>,
  expected: z.infer<typeof expectedScopeSchema>,
): boolean {
  return (
    approval.caseId === expected.caseId &&
    approval.materialDigest === expected.materialDigest &&
    approval.policyDigest === expected.policyDigest &&
    approval.sourceManifestDigest === expected.sourceManifestDigest &&
    approval.projectKeyDigest === expected.projectKeyDigest &&
    approval.credentialProfileLocatorDigest ===
      expected.credentialProfileLocatorDigest &&
    approval.priceVersion === expected.priceVersion
  );
}

function freezeAuthorizedScope(
  approval: z.infer<typeof approvalRecordSchema>,
  approvalDigest: string,
): Ecr001Wp15LiveSharedLongAuthorizedScope {
  return Object.freeze({
    batchId: approval.batchId,
    approvalRef: approval.approvalRef,
    approvalDigest,
    caseId: approval.caseId,
    materialDigest: approval.materialDigest,
    policyDigest: approval.policyDigest,
    sourceManifestDigest: approval.sourceManifestDigest,
    projectKeyDigest: approval.projectKeyDigest,
    credentialProfileLocatorDigest: approval.credentialProfileLocatorDigest,
    priceVersion: approval.priceVersion,
    approvedAt: approval.approvedAt,
    expiresAt: approval.expiresAt,
    maxSpendNanoUsd: acceptedSpendNanoUsd,
    maxCountCalls: acceptedCountCalls,
    maxGenerations: acceptedGenerations,
  });
}

export function validateEcr001Wp15LiveSharedLongApproval(
  input: Ecr001Wp15LiveSharedLongApprovalInput,
): Ecr001Wp15LiveSharedLongPreflightResult {
  const envelope = validateEcr001Wp15ApprovalEnvelope(input, {
    approval: approvalRecordSchema,
    expectedScope: expectedScopeSchema,
  });
  if (envelope.status !== "ready") return envelope;

  if (!expectedScopeMatches(envelope.approval, envelope.expectedScope)) {
    return Object.freeze({
      status: "blocked",
      reason: "approval_scope_mismatch",
    });
  }
  if (
    envelope.approval.maxCountCalls !== acceptedCountCalls ||
    envelope.approval.maxGenerations !== acceptedGenerations ||
    envelope.approval.maxSpendNanoUsd !== acceptedSpendNanoUsd
  ) {
    return Object.freeze({ status: "blocked", reason: "approval_limits_invalid" });
  }

  return Object.freeze({
    status: "ready",
    scope: freezeAuthorizedScope(envelope.approval, envelope.approvalDigest),
  });
}

export function openEcr001Wp15LiveSharedLongReceipt(
  input: Ecr001Wp15LiveSharedLongApprovalInput &
    Readonly<{ repositoryRoot: string }>,
): Ecr001Wp15LiveSharedLongReceiptHandoff {
  const preflight = validateEcr001Wp15LiveSharedLongApproval(input);
  if (preflight.status !== "ready") return preflight;

  const opened = openEcr001Wp15FixedLiveReceipt({
    repositoryRoot: input.repositoryRoot,
    batchId: preflight.scope.batchId,
    approvalDigest: preflight.scope.approvalDigest,
  });
  if (opened.status !== "opened") return opened;
  return Object.freeze({ ...opened, scope: preflight.scope });
}
