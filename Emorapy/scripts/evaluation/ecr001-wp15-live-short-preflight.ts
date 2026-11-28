import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

import { z } from "zod";

import {
  openEcr001Wp15BatchReceipt,
  type Ecr001Wp15BatchReceipt,
} from "./ecr001-wp15-batch-receipt";
import type {
  Ecr001Wp15LiveShortCaseBindings,
} from "./ecr001-wp15-live-short-candidate";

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

const mixedCaseBindingsSchema = z.tuple([
  z
    .object({
      caseId: z.literal("personal_assistant_anchor"),
      materialDigest: digestSchema,
    })
    .strict(),
  z
    .object({
      caseId: z.literal("shared_speaker_handoff"),
      materialDigest: digestSchema,
    })
    .strict(),
]);
const revisionCaseBindingsSchema = z.tuple([
  z
    .object({
      caseId: z.literal("personal_assistant_revision"),
      materialDigest: digestSchema,
    })
    .strict(),
]);
const caseBindingsSchema = z.union([
  mixedCaseBindingsSchema,
  revisionCaseBindingsSchema,
]);

const approvalRecordSchema = z
  .object({
    schemaVersion: z.literal("ecr001_wp15_live_short_approval/1"),
    batchId: batchIdSchema,
    approvedAt: z.string().datetime({ offset: true }),
    expiresAt: z.string().datetime({ offset: true }),
    approvalRef: identifierSchema,
    sourceManifestDigest: digestSchema,
    caseBindings: caseBindingsSchema,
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
    sourceManifestDigest: digestSchema,
    caseBindings: caseBindingsSchema,
    projectKeyDigest: digestSchema,
    credentialProfileLocatorDigest: digestSchema,
    priceVersion: priceVersionSchema,
  })
  .strict();

const observedAtSchema = z.string().datetime({ offset: true });

const acceptedMixedSpendNanoUsd = 629_024_000;
const acceptedMixedCountCalls = 8;
const acceptedMixedGenerations = 8;
const acceptedPersonalRevisionSpendNanoUsd = 30_624_000;
const acceptedPersonalRevisionCountCalls = 4;
const acceptedPersonalRevisionGenerations = 4;
const liveReceiptRelativeDirectory = join(
  "output",
  "model-evals",
  "ecr001-d4",
  "live-receipts",
);

export type Ecr001Wp15LiveShortExpectedScope = Readonly<{
  sourceManifestDigest: string;
  caseBindings: Ecr001Wp15LiveShortCaseBindings;
  projectKeyDigest: string;
  credentialProfileLocatorDigest: string;
  priceVersion: string;
}>;

export type Ecr001Wp15LiveShortApprovalInput = Readonly<{
  approvalRecordBytes: Uint8Array;
  trustedApprovalDigest: string;
  observedAt: string;
  expectedScope: Ecr001Wp15LiveShortExpectedScope;
}>;

export type Ecr001Wp15LiveShortAuthorizedScope = Readonly<{
  batchId: string;
  approvalRef: string;
  approvalDigest: string;
  sourceManifestDigest: string;
  caseBindings: Ecr001Wp15LiveShortCaseBindings;
  projectKeyDigest: string;
  credentialProfileLocatorDigest: string;
  priceVersion: string;
  approvedAt: string;
  expiresAt: string;
  maxSpendNanoUsd:
    | typeof acceptedMixedSpendNanoUsd
    | typeof acceptedPersonalRevisionSpendNanoUsd;
  maxCountCalls:
    | typeof acceptedMixedCountCalls
    | typeof acceptedPersonalRevisionCountCalls;
  maxGenerations:
    | typeof acceptedMixedGenerations
    | typeof acceptedPersonalRevisionGenerations;
}>;

export type Ecr001Wp15LiveShortPreflightResult =
  | Readonly<{
      status: "ready";
      scope: Ecr001Wp15LiveShortAuthorizedScope;
    }>
  | Readonly<{
      status: "blocked";
      reason:
        | "approval_bytes_invalid"
        | "approval_record_invalid"
        | "approval_digest_invalid"
        | "approval_digest_mismatch"
        | "expected_scope_invalid"
        | "approval_scope_mismatch"
        | "approval_not_yet_valid"
        | "approval_expired"
        | "approval_limits_invalid"
        | "repository_root_invalid"
        | "receipt_directory_unavailable";
    }>;

export type Ecr001Wp15LiveShortReceiptHandoff =
  | Ecr001Wp15LiveShortPreflightResult
  | Readonly<{
      status: "opened";
      scope: Ecr001Wp15LiveShortAuthorizedScope;
      receiptPath: string;
      receipt: Ecr001Wp15BatchReceipt;
    }>;

function snapshotApprovalBytes(bytes: Uint8Array): Buffer | null {
  if (bytes.byteLength === 0 || bytes.byteLength > 32_768) return null;
  try {
    return Buffer.from(bytes);
  } catch {
    return null;
  }
}

function parseApprovalBytes(bytes: Buffer): unknown | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

export type Ecr001Wp15ApprovalEnvelopeFailure =
  | "approval_bytes_invalid"
  | "approval_record_invalid"
  | "approval_digest_invalid"
  | "approval_digest_mismatch"
  | "expected_scope_invalid"
  | "approval_not_yet_valid"
  | "approval_expired";

export type Ecr001Wp15ApprovalEnvelopeResult<
  ApprovalSchema extends z.ZodTypeAny,
  ExpectedSchema extends z.ZodTypeAny,
> =
  | Readonly<{
      status: "ready";
      approval: z.infer<ApprovalSchema>;
      expectedScope: z.infer<ExpectedSchema>;
      approvalDigest: string;
    }>
  | Readonly<{ status: "blocked"; reason: Ecr001Wp15ApprovalEnvelopeFailure }>;

export function validateEcr001Wp15ApprovalEnvelope<
  ApprovalSchema extends z.ZodTypeAny,
  ExpectedSchema extends z.ZodTypeAny,
>(
  input: Readonly<{
    approvalRecordBytes: unknown;
    trustedApprovalDigest: unknown;
    observedAt: unknown;
    expectedScope: unknown;
  }>,
  schemas: Readonly<{
    approval: ApprovalSchema;
    expectedScope: ExpectedSchema;
  }>,
): Ecr001Wp15ApprovalEnvelopeResult<ApprovalSchema, ExpectedSchema> {
  if (!(input.approvalRecordBytes instanceof Uint8Array)) {
    return Object.freeze({ status: "blocked", reason: "approval_bytes_invalid" });
  }
  if (!digestSchema.safeParse(input.trustedApprovalDigest).success) {
    return Object.freeze({ status: "blocked", reason: "approval_digest_invalid" });
  }
  if (!observedAtSchema.safeParse(input.observedAt).success) {
    return Object.freeze({ status: "blocked", reason: "approval_record_invalid" });
  }
  const expected = schemas.expectedScope.safeParse(input.expectedScope);
  if (!expected.success) {
    return Object.freeze({ status: "blocked", reason: "expected_scope_invalid" });
  }

  const approvalBytes = snapshotApprovalBytes(input.approvalRecordBytes);
  if (approvalBytes === null) {
    return Object.freeze({ status: "blocked", reason: "approval_bytes_invalid" });
  }
  const actualApprovalDigest = createHash("sha256")
    .update(approvalBytes)
    .digest("hex");
  if (actualApprovalDigest !== input.trustedApprovalDigest) {
    return Object.freeze({
      status: "blocked",
      reason: "approval_digest_mismatch",
    });
  }

  const parsedApproval = parseApprovalBytes(approvalBytes);
  const approval = schemas.approval.safeParse(parsedApproval);
  if (!approval.success) {
    return Object.freeze({ status: "blocked", reason: "approval_record_invalid" });
  }

  const approvalTimes = z
    .object({
      approvedAt: z.string().datetime({ offset: true }),
      expiresAt: z.string().datetime({ offset: true }),
    })
    .passthrough()
    .safeParse(approval.data);
  if (!approvalTimes.success) {
    return Object.freeze({ status: "blocked", reason: "approval_record_invalid" });
  }
  const observedAt = Date.parse(input.observedAt as string);
  const approvedAt = Date.parse(approvalTimes.data.approvedAt);
  const expiresAt = Date.parse(approvalTimes.data.expiresAt);
  if (
    !Number.isFinite(observedAt) ||
    !Number.isFinite(approvedAt) ||
    !Number.isFinite(expiresAt) ||
    expiresAt <= approvedAt
  ) {
    return Object.freeze({ status: "blocked", reason: "approval_record_invalid" });
  }
  if (observedAt < approvedAt) {
    return Object.freeze({
      status: "blocked",
      reason: "approval_not_yet_valid",
    });
  }
  if (observedAt >= expiresAt) {
    return Object.freeze({ status: "blocked", reason: "approval_expired" });
  }

  return Object.freeze({
    status: "ready",
    approval: approval.data,
    expectedScope: expected.data,
    approvalDigest: actualApprovalDigest,
  });
}

function expectedScopeMatches(
  approval: z.infer<typeof approvalRecordSchema>,
  expected: z.infer<typeof expectedScopeSchema>,
): boolean {
  const matchesCaseBindings =
    approval.caseBindings.length === expected.caseBindings.length &&
    approval.caseBindings.every((binding, index) => {
      const expectedBinding = expected.caseBindings[index];
      return (
        expectedBinding !== undefined &&
        binding.caseId === expectedBinding.caseId &&
        binding.materialDigest === expectedBinding.materialDigest
      );
    });
  return (
    approval.sourceManifestDigest === expected.sourceManifestDigest &&
    matchesCaseBindings &&
    approval.projectKeyDigest === expected.projectKeyDigest &&
    approval.credentialProfileLocatorDigest ===
      expected.credentialProfileLocatorDigest &&
    approval.priceVersion === expected.priceVersion
  );
}

function acceptedLimitsForCaseBindings(
  caseBindings: Ecr001Wp15LiveShortCaseBindings,
): Pick<
  Ecr001Wp15LiveShortAuthorizedScope,
  "maxSpendNanoUsd" | "maxCountCalls" | "maxGenerations"
> {
  return caseBindings.length === 1
    ? {
        maxSpendNanoUsd: acceptedPersonalRevisionSpendNanoUsd,
        maxCountCalls: acceptedPersonalRevisionCountCalls,
        maxGenerations: acceptedPersonalRevisionGenerations,
      }
    : {
        maxSpendNanoUsd: acceptedMixedSpendNanoUsd,
        maxCountCalls: acceptedMixedCountCalls,
        maxGenerations: acceptedMixedGenerations,
      };
}

function freezeAuthorizedScope(
  approval: z.infer<typeof approvalRecordSchema>,
  approvalDigest: string,
): Ecr001Wp15LiveShortAuthorizedScope {
  const caseBindings: Ecr001Wp15LiveShortCaseBindings =
    approval.caseBindings.length === 1
      ? Object.freeze([Object.freeze({ ...approval.caseBindings[0] })] as const)
      : Object.freeze([
          Object.freeze({ ...approval.caseBindings[0] }),
          Object.freeze({ ...approval.caseBindings[1] }),
        ] as const);
  const acceptedLimits = acceptedLimitsForCaseBindings(caseBindings);

  return Object.freeze({
    batchId: approval.batchId,
    approvalRef: approval.approvalRef,
    approvalDigest,
    sourceManifestDigest: approval.sourceManifestDigest,
    caseBindings,
    projectKeyDigest: approval.projectKeyDigest,
    credentialProfileLocatorDigest: approval.credentialProfileLocatorDigest,
    priceVersion: approval.priceVersion,
    approvedAt: approval.approvedAt,
    expiresAt: approval.expiresAt,
    ...acceptedLimits,
  });
}

export function validateEcr001Wp15LiveShortApproval(
  input: Ecr001Wp15LiveShortApprovalInput,
): Ecr001Wp15LiveShortPreflightResult {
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

  const acceptedLimits = acceptedLimitsForCaseBindings(
    envelope.approval.caseBindings,
  );
  if (
    envelope.approval.maxCountCalls !== acceptedLimits.maxCountCalls ||
    envelope.approval.maxGenerations !== acceptedLimits.maxGenerations ||
    envelope.approval.maxSpendNanoUsd !== acceptedLimits.maxSpendNanoUsd
  ) {
    return Object.freeze({ status: "blocked", reason: "approval_limits_invalid" });
  }

  return Object.freeze({
    status: "ready",
    scope: freezeAuthorizedScope(envelope.approval, envelope.approvalDigest),
  });
}

export type Ecr001Wp15FixedLiveReceiptResult =
  | Readonly<{
      status: "opened";
      receiptPath: string;
      receipt: Ecr001Wp15BatchReceipt;
    }>
  | Readonly<{
      status: "blocked";
      reason: "repository_root_invalid" | "receipt_directory_unavailable";
    }>;

export function openEcr001Wp15FixedLiveReceipt(input: Readonly<{
  repositoryRoot: string;
  batchId: string;
  approvalDigest: string;
}>): Ecr001Wp15FixedLiveReceiptResult {
  if (
    !batchIdSchema.safeParse(input.batchId).success ||
    !digestSchema.safeParse(input.approvalDigest).success
  ) {
    throw new Error("invalid_live_receipt_identity");
  }
  if (typeof input.repositoryRoot !== "string" || !isAbsolute(input.repositoryRoot)) {
    return Object.freeze({ status: "blocked", reason: "repository_root_invalid" });
  }
  let canonicalRoot: string;
  try {
    canonicalRoot = realpathSync(input.repositoryRoot);
    const rootStat = lstatSync(canonicalRoot);
    if (
      canonicalRoot !== resolve(input.repositoryRoot) ||
      rootStat.isSymbolicLink() ||
      !rootStat.isDirectory()
    ) {
      return Object.freeze({
        status: "blocked",
        reason: "receipt_directory_unavailable",
      });
    }
    const directories = liveReceiptRelativeDirectory.split(/[\\/]/);
    let currentDirectory = canonicalRoot;
    for (const [index, segment] of directories.entries()) {
      currentDirectory = join(currentDirectory, segment);
      try {
        mkdirSync(currentDirectory, {
          mode: index === directories.length - 1 ? 0o700 : 0o755,
        });
      } catch (error) {
        if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") {
          throw error;
        }
      }
      const directoryStat = lstatSync(currentDirectory);
      if (
        directoryStat.isSymbolicLink() ||
        !directoryStat.isDirectory() ||
        (index === directories.length - 1 &&
          (directoryStat.mode & 0o777) !== 0o700)
      ) {
        return Object.freeze({
          status: "blocked",
          reason: "receipt_directory_unavailable",
        });
      }
    }
  } catch {
    return Object.freeze({
      status: "blocked",
      reason: "receipt_directory_unavailable",
    });
  }

  const receiptPath = join(
    canonicalRoot,
    liveReceiptRelativeDirectory,
    `${input.batchId}.jsonl`,
  );
  const receipt = openEcr001Wp15BatchReceipt({
    path: receiptPath,
    batchId: input.batchId,
    sourceDigest: input.approvalDigest,
  });
  return Object.freeze({
    status: "opened",
    receiptPath,
    receipt,
  });
}

export function openEcr001Wp15LiveShortReceipt(
  input: Ecr001Wp15LiveShortApprovalInput & Readonly<{ repositoryRoot: string }>,
): Ecr001Wp15LiveShortReceiptHandoff {
  const preflight = validateEcr001Wp15LiveShortApproval(input);
  if (preflight.status !== "ready") return preflight;

  const opened = openEcr001Wp15FixedLiveReceipt({
    repositoryRoot: input.repositoryRoot,
    batchId: preflight.scope.batchId,
    approvalDigest: preflight.scope.approvalDigest,
  });
  if (opened.status !== "opened") return opened;
  return Object.freeze({ ...opened, scope: preflight.scope });
}
