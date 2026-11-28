import { randomUUID } from "node:crypto";

import { and, eq, or, sql } from "drizzle-orm";
import { z } from "zod";

import { modelInputVNextProfileIds } from "@/server/ai/contracts/model-input-vnext-task-profiles";
import { modelTaskIds } from "@/server/ai/contracts/task-registry";
import { countedOpenAIResponsesReconciliationProfileDigest } from "@/server/ai/provider-control/counted-openai-responses-generation-projection";
import {
  conversationRuntimeInputProfileId,
  conversationRuntimeTaskId,
} from "@/server/ai/conversation-runtime/contracts/operation-registration";
import {
  calculateCountAssistedGenerationCostNanoUsd,
  evaluateCountAssistedPreCountDecision,
  freezeCountAssistedAdmissionProfile,
  resolveCountAssistedBranchDecision,
  type CountAssistedAdmissionProfile,
  type CountAssistedCandidateBounds,
} from "@/server/ai/provider-control/count-assisted-admission-policy";
import type {
  ProviderBoundTransport,
  ProviderResponseMetadata,
  ProviderTransport,
} from "@/server/ai/provider-control/deterministic-provider-fake-transport";
import type { ProviderInputTokenCountTransport } from "@/server/ai/provider-control/openai-input-token-count-transport";
import {
  frozenProviderBatchReconciliationProfile,
  providerBatchEndpointClasses,
  providerBatchReconciliationProfileDigest,
} from "@/server/ai/provider-control/provider-batch-reconciliation-profile";
import {
  frozenProviderFilesLifecycleProfile,
  providerFilesEndpointClasses,
  providerFilesLifecycleProfileDigest,
} from "@/server/ai/provider-control/provider-files-lifecycle-profile";
import { freezeProviderContinuityCompatibilityProfile } from "@/server/ai/provider-control/provider-continuity-compatibility-profile";
import {
  approvedModelMappingDigest,
  contentFreeCanonicalDigest,
  evaluateProviderSemanticEvidence,
  freezeProviderExecutionProfile,
  providerSemanticEvidenceSchema,
  type ProviderExecutionProfile,
  type ProviderSemanticEvidence,
} from "@/server/ai/provider-control/provider-execution-profile";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  providerBudgetReservations,
  providerBatchOperationBindings,
  providerCountAdmissionBindings,
  providerCountAdmissionReceipts,
  providerCountedGenerationBindings,
  providerCountReconciliationBreakers,
  providerCountReconciliationReceipts,
  providerExposureAttempts,
  providerFileOperationBindings,
  providerInputTokenCountReceipts,
  providerAvailabilityGates,
  providerOperationAvailabilityBindings,
  providerOperationContinuityBindings,
  providerOperationSemanticBindings,
  providerOperationAuthorizationFences,
  providerOperationBranches,
  providerOperationGraphs,
  providerOperationNodes,
  providerNodeBudgetTruth,
  providerSemanticBreakers,
  providerSemanticValidationReceipts,
} from "@/server/data/schema";
import {
  createProviderContinuityValidationRecorder,
  type RecordProviderContinuityValidationInput,
} from "@/server/runtime/provider-continuity-validation-recorder";

export const providerOperationKernelVersion =
  "provider_operation_kernel.v1" as const;

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const contentSafeCodeSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(?:_[a-z0-9]+)*$/);
const providerRequestIdSchema = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const safeNonnegativeInteger = z
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER);
const positiveSafeInteger = z
  .number()
  .int()
  .min(1)
  .max(Number.MAX_SAFE_INTEGER);
const providerResponseMetadataSchema = z
  .object({
    httpStatus: z.number().int().min(100).max(599),
    retryAfterMs: safeNonnegativeInteger.optional(),
    rateLimitLimitRequests: safeNonnegativeInteger.optional(),
    rateLimitRemainingRequests: safeNonnegativeInteger.optional(),
    rateLimitLimitTokens: safeNonnegativeInteger.optional(),
    rateLimitRemainingTokens: safeNonnegativeInteger.optional(),
    rateLimitResetRequestsMs: safeNonnegativeInteger.optional(),
    rateLimitResetTokensMs: safeNonnegativeInteger.optional(),
    rateLimitLimitProjectTokens: safeNonnegativeInteger.optional(),
    rateLimitRemainingProjectTokens: safeNonnegativeInteger.optional(),
    rateLimitResetProjectTokensMs: safeNonnegativeInteger.optional(),
  })
  .strict();
const availabilityGateRegistrationSchema = z
  .object({
    gateId: z.uuid(),
    credentialProfileKey: contentSafeCodeSchema,
    projectKeyDigest: digestSchema,
    endpointClass: z.enum([
      "responses",
      "input_tokens",
      ...providerFilesEndpointClasses,
      ...providerBatchEndpointClasses,
    ]),
    state: z.enum(["available", "blocked"]),
    revision: positiveSafeInteger,
    notBefore: z.date().nullable(),
    reasonCode: contentSafeCodeSchema,
    decisionDigest: digestSchema,
  })
  .strict()
  .superRefine((gate, context) => {
    if (gate.state === "blocked" && gate.notBefore !== null) {
      context.addIssue({
        code: "custom",
        message: "A blocked availability gate cannot carry notBefore.",
      });
    }
  });

const semanticBreakerDecisionSchema = z
  .object({
    breakerId: z.uuid(),
    revision: positiveSafeInteger,
    reasonCode: contentSafeCodeSchema,
    decisionDigest: digestSchema,
  })
  .strict();
const countReconciliationBreakerRegistrationSchema = z
  .object({
    breakerId: z.uuid(),
    providerExecutionProfileDigest: digestSchema,
    reconciliationProfileDigest: digestSchema,
    revision: positiveSafeInteger,
    reasonCode: contentSafeCodeSchema,
    decisionDigest: digestSchema,
  })
  .strict();

const operationNodeSchema = z
  .object({
    nodeId: z.uuid(),
    logicalNodeKey: z.string().min(1).max(128),
    endpointClass: z.enum([
      "responses",
      "input_tokens",
      "compact",
      "files_create",
      "files_retrieve",
      "files_content",
      "files_list",
      "files_delete",
      "batches_create",
      "batches_retrieve",
      "batches_cancel",
    ]),
    purpose: z.enum([
      "generation",
      "reconciliation_generation",
      "admission_count",
      "compaction",
      "file_upload",
      "file_retrieve",
      "file_content_ingestion",
      "file_inventory",
      "file_delete",
      "batch_create",
      "batch_retrieve",
      "batch_cancel",
    ]),
    projectionHash: digestSchema,
    worstCaseInputTokens: safeNonnegativeInteger,
    worstCaseOutputTokens: safeNonnegativeInteger,
    worstCaseNanoUsd: positiveSafeInteger,
    predecessorNodeId: z.uuid().nullable(),
    allowedPredecessorOutcome: z
      .enum([
        "validated",
        "validated_count",
        "validated_fit",
        "validated_over_limit",
      ])
      .nullable(),
    branchGroupKey: z.string().min(1).max(128).nullable(),
  })
  .strict()
  .superRefine((node, context) => {
    if (
      (node.predecessorNodeId === null) !==
      (node.allowedPredecessorOutcome === null)
    ) {
      context.addIssue({
        code: "custom",
        message: "Predecessor identity and outcome must be present together.",
      });
    }
  });

const graphRegistrationSchema = z
  .object({
    graphId: z.uuid(),
    operationId: z.uuid(),
    taskId: z.enum(modelTaskIds),
    inputProfileId: z.enum(modelInputVNextProfileIds),
    scopeKeyDigest: digestSchema,
    authorization: z
      .object({
        state: z.enum(["authorized", "denied", "revoked"]),
        revision: positiveSafeInteger,
        decisionDigest: digestSchema,
      })
      .strict(),
    budget: z
      .object({
        reservationId: z.uuid(),
        revision: positiveSafeInteger,
        reservedInputTokens: safeNonnegativeInteger,
        reservedOutputTokens: safeNonnegativeInteger,
        reservedNanoUsd: safeNonnegativeInteger,
      })
      .strict(),
    nodes: z.array(operationNodeSchema).min(1).max(16),
    branches: z
      .array(
        z
          .object({
            branchGroupKey: z.string().min(1).max(128),
            version: positiveSafeInteger,
          })
          .strict(),
      )
      .max(8),
    availabilityBindings: z
      .array(
        z
          .object({
            nodeId: z.uuid(),
            gateId: z.uuid(),
            observedRevision: positiveSafeInteger,
          })
          .strict(),
      )
      .max(16)
      .optional()
      .default([]),
    fileBindings: z
      .array(
        z
          .object({
            nodeId: z.uuid(),
            lifecycleProfileDigest: digestSchema,
          })
          .strict(),
      )
      .max(16)
      .optional()
      .default([]),
    batchBindings: z
      .array(
        z
          .object({
            nodeId: z.uuid(),
            reconciliationProfileDigest: digestSchema,
          })
          .strict(),
      )
      .max(16)
      .optional()
      .default([]),
    semanticBindings: z
      .array(
        z
          .object({
            nodeId: z.uuid(),
            breakerId: z.uuid(),
            observedRevision: positiveSafeInteger,
            providerExecutionProfileDigest: digestSchema,
          })
          .strict(),
      )
      .max(16)
      .optional()
      .default([]),
    continuityBindings: z
      .array(
        z
          .object({
            nodeId: z.uuid(),
            breakerId: z.uuid(),
            observedRevision: positiveSafeInteger,
            providerExecutionProfileDigest: digestSchema,
            continuityProfileDigest: digestSchema,
          })
          .strict(),
      )
      .max(16)
      .optional()
      .default([]),
    countedGenerationBindings: z
      .array(
        z
          .object({
            nodeId: z.uuid(),
            countNodeId: z.uuid(),
            breakerId: z.uuid(),
            observedRevision: positiveSafeInteger,
            providerExecutionProfileDigest: digestSchema,
            bundleDigest: digestSchema,
            countProjectionDigest: digestSchema,
            generationProjectionDigest: digestSchema,
          })
          .strict(),
      )
      .max(8)
      .optional()
      .default([]),
    countAdmissionBindings: z
      .array(
        z
          .object({
            bindingId: z.uuid(),
            countNodeId: z.uuid(),
            primaryNodeId: z.uuid(),
            fallbackNodeId: z.uuid().nullable(),
            branchGroupKey: z.string().min(1).max(128),
            admissionProfileDigest: digestSchema,
            providerExecutionProfileDigest: digestSchema,
            reconciliationProfileDigest: digestSchema,
            preCountDecisionDigest: digestSchema,
            qualificationEvidenceDigest: digestSchema,
            countExposureReserveNanoUsd: positiveSafeInteger,
            primaryProjectionDigest: digestSchema,
            fallbackProjectionDigest: digestSchema.nullable(),
          })
          .strict(),
      )
      .max(8)
      .optional()
      .default([]),
  })
  .strict();

export type ProviderOperationGraphRegistration = z.input<
  typeof graphRegistrationSchema
>;
type ParsedProviderOperationGraphRegistration = z.output<
  typeof graphRegistrationSchema
>;

export type ProviderOperationReceipt = Readonly<{
  attemptId: string;
  graphId: string;
  nodeId: string;
  clientRequestId: string;
  availabilityGateId: string | null;
  availabilityRevision: number | null;
  semanticBreakerId: string | null;
  semanticBreakerRevision: number | null;
  providerExecutionProfileDigest: string | null;
  continuityBreakerId: string | null;
  continuityBreakerRevision: number | null;
  continuityProfileDigest: string | null;
  providerFilesLifecycleProfileDigest: string | null;
  providerBatchReconciliationProfileDigest: string | null;
  countReconciliationBreakerId: string | null;
  countReconciliationBreakerRevision: number | null;
  countedGenerationBundleDigest: string | null;
  providerRequestId: string | null;
  providerOutcome:
    | "dispatched"
    | "completed"
    | "count_completed"
    | "failed"
    | "delivery_unknown"
    | "runtime_known";
  validationOutcome: "pending" | "validated" | "rejected";
  validationOutcomeCode: string | null;
  publicationOutcome: "withheld" | "published";
  failureClass: string | null;
  providerMetadata: ProviderResponseMetadata | null;
}>;

export class ProviderOperationInvariantError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = "ProviderOperationInvariantError";
    this.code = code;
  }
}

type ServiceOptions = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now?: () => Date;
  createId?: () => string;
}>;

export type ProviderOperationTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];

type BeginDispatchInput = Readonly<{
  graphId: string;
  nodeId: string;
  expectedAuthorizationRevision: number;
  expectedBudgetRevision: number;
  expectedBranchVersion?: number;
  expectedAvailabilityRevision?: number;
  expectedSemanticBreakerRevision?: number;
  expectedProviderExecutionProfileDigest?: string;
  expectedContinuityBreakerRevision?: number;
  expectedContinuityProfileDigest?: string;
  expectedProviderFilesLifecycleProfileDigest?: string;
  expectedProviderBatchReconciliationProfileDigest?: string;
  expectedCountReconciliationBreakerRevision?: number;
  expectedCountedGenerationBundleDigest?: string;
  authorizeWithin?: (
    transaction: ProviderOperationTransaction,
  ) => Promise<void>;
}>;

type BeginProviderDispatchInput = BeginDispatchInput &
  Readonly<{
    expectedAvailabilityRevision: number;
    expectedSemanticBreakerRevision: number;
    expectedProviderExecutionProfileDigest: string;
    providerExecutionProfile: ProviderExecutionProfile;
  }>;

function fail(code: string): never {
  throw new ProviderOperationInvariantError(code);
}

function validateGraphTopology(
  input: ParsedProviderOperationGraphRegistration,
): void {
  const nodeIds = new Set(input.nodes.map((node) => node.nodeId));
  const logicalKeys = new Set(input.nodes.map((node) => node.logicalNodeKey));
  const branchKeys = new Set(
    input.branches.map((branch) => branch.branchGroupKey),
  );
  if (
    nodeIds.size !== input.nodes.length ||
    logicalKeys.size !== input.nodes.length ||
    branchKeys.size !== input.branches.length
  ) {
    fail("graph_identity_conflict");
  }

  for (const node of input.nodes) {
    if (
      (node.predecessorNodeId !== null &&
        !nodeIds.has(node.predecessorNodeId)) ||
      node.predecessorNodeId === node.nodeId
    ) {
      fail("graph_predecessor_invalid");
    }
    if (node.branchGroupKey !== null && !branchKeys.has(node.branchGroupKey)) {
      fail("graph_branch_missing");
    }
  }

  for (const branchKey of branchKeys) {
    if (!input.nodes.some((node) => node.branchGroupKey === branchKey)) {
      fail("graph_branch_empty");
    }
  }

  for (const node of input.nodes) {
    const seen = new Set<string>();
    let current: (typeof input.nodes)[number] | undefined = node;
    while (current?.predecessorNodeId) {
      if (seen.has(current.nodeId)) fail("graph_predecessor_cycle");
      seen.add(current.nodeId);
      current = input.nodes.find(
        (candidate) => candidate.nodeId === current?.predecessorNodeId,
      );
    }
  }

  const availabilityNodeIds = new Set(
    input.availabilityBindings.map((binding) => binding.nodeId),
  );
  if (availabilityNodeIds.size !== input.availabilityBindings.length) {
    fail("availability_binding_identity_conflict");
  }
  for (const binding of input.availabilityBindings) {
    if (!nodeIds.has(binding.nodeId)) fail("availability_binding_node_missing");
  }
  const fileNodeIds = new Set(
    input.fileBindings.map((binding) => binding.nodeId),
  );
  if (fileNodeIds.size !== input.fileBindings.length) {
    fail("file_binding_identity_conflict");
  }
  const filePurposeByEndpoint = new Map<
    (typeof providerFilesEndpointClasses)[number],
    string
  >([
    ["files_create", "file_upload"],
    ["files_retrieve", "file_retrieve"],
    ["files_content", "file_content_ingestion"],
    ["files_list", "file_inventory"],
    ["files_delete", "file_delete"],
  ]);
  for (const binding of input.fileBindings) {
    const node = input.nodes.find(
      (candidate) => candidate.nodeId === binding.nodeId,
    );
    const availability = input.availabilityBindings.find(
      (candidate) => candidate.nodeId === binding.nodeId,
    );
    if (
      !node ||
      !providerFilesEndpointClasses.includes(
        node.endpointClass as (typeof providerFilesEndpointClasses)[number],
      ) ||
      node.purpose !==
        filePurposeByEndpoint.get(
          node.endpointClass as (typeof providerFilesEndpointClasses)[number],
        ) ||
      !availability ||
      binding.lifecycleProfileDigest !== providerFilesLifecycleProfileDigest
    ) {
      fail("file_binding_topology_invalid");
    }
  }
  for (const node of input.nodes) {
    const isFileNode = providerFilesEndpointClasses.includes(
      node.endpointClass as (typeof providerFilesEndpointClasses)[number],
    );
    if (isFileNode !== fileNodeIds.has(node.nodeId)) {
      fail("file_binding_required");
    }
  }
  const batchNodeIds = new Set(
    input.batchBindings.map((binding) => binding.nodeId),
  );
  if (batchNodeIds.size !== input.batchBindings.length) {
    fail("batch_binding_identity_conflict");
  }
  const batchPurposeByEndpoint = new Map<
    (typeof providerBatchEndpointClasses)[number],
    string
  >([
    ["batches_create", "batch_create"],
    ["batches_retrieve", "batch_retrieve"],
    ["batches_cancel", "batch_cancel"],
  ]);
  for (const binding of input.batchBindings) {
    const node = input.nodes.find(
      (candidate) => candidate.nodeId === binding.nodeId,
    );
    const availability = input.availabilityBindings.find(
      (candidate) => candidate.nodeId === binding.nodeId,
    );
    if (
      !node ||
      !providerBatchEndpointClasses.includes(
        node.endpointClass as (typeof providerBatchEndpointClasses)[number],
      ) ||
      node.purpose !==
        batchPurposeByEndpoint.get(
          node.endpointClass as (typeof providerBatchEndpointClasses)[number],
        ) ||
      !availability ||
      binding.reconciliationProfileDigest !==
        providerBatchReconciliationProfileDigest
    ) {
      fail("batch_binding_topology_invalid");
    }
  }
  for (const node of input.nodes) {
    const isBatchNode = providerBatchEndpointClasses.includes(
      node.endpointClass as (typeof providerBatchEndpointClasses)[number],
    );
    if (isBatchNode !== batchNodeIds.has(node.nodeId)) {
      fail("batch_binding_required");
    }
  }
  const semanticNodeIds = new Set(
    input.semanticBindings.map((binding) => binding.nodeId),
  );
  if (semanticNodeIds.size !== input.semanticBindings.length) {
    fail("semantic_binding_identity_conflict");
  }
  for (const binding of input.semanticBindings) {
    if (!nodeIds.has(binding.nodeId)) fail("semantic_binding_node_missing");
  }
  const continuityNodeIds = new Set(
    input.continuityBindings.map((binding) => binding.nodeId),
  );
  if (continuityNodeIds.size !== input.continuityBindings.length) {
    fail("continuity_binding_identity_conflict");
  }
  for (const binding of input.continuityBindings) {
    const node = input.nodes.find(
      (candidate) => candidate.nodeId === binding.nodeId,
    );
    const baseBinding = input.semanticBindings.find(
      (candidate) => candidate.nodeId === binding.nodeId,
    );
    if (
      !node ||
      node.endpointClass !== "responses" ||
      !["generation", "reconciliation_generation"].includes(node.purpose) ||
      !baseBinding ||
      baseBinding.providerExecutionProfileDigest !==
        binding.providerExecutionProfileDigest
    ) {
      fail("continuity_binding_topology_invalid");
    }
  }
  const countedGenerationNodeIds = new Set(
    input.countedGenerationBindings.map((binding) => binding.nodeId),
  );
  const countedSourceNodeIds = new Set(
    input.countedGenerationBindings.map((binding) => binding.countNodeId),
  );
  if (
    countedGenerationNodeIds.size !== input.countedGenerationBindings.length ||
    countedSourceNodeIds.size !== input.countedGenerationBindings.length
  ) {
    fail("counted_generation_binding_identity_conflict");
  }
  for (const binding of input.countedGenerationBindings) {
    const generationNode = input.nodes.find(
      (node) => node.nodeId === binding.nodeId,
    );
    const countNode = input.nodes.find(
      (node) => node.nodeId === binding.countNodeId,
    );
    if (
      !generationNode ||
      !countNode ||
      generationNode.endpointClass !== "responses" ||
      generationNode.purpose !== "reconciliation_generation" ||
      countNode.endpointClass !== "input_tokens" ||
      countNode.purpose !== "admission_count" ||
      generationNode.predecessorNodeId !== countNode.nodeId ||
      !["validated_count", "validated_fit"].includes(
        generationNode.allowedPredecessorOutcome ?? "",
      ) ||
      generationNode.projectionHash !== binding.generationProjectionDigest ||
      countNode.projectionHash !== binding.countProjectionDigest
    ) {
      fail("counted_generation_binding_topology_invalid");
    }
  }

  const countAdmissionCountNodeIds = new Set(
    input.countAdmissionBindings.map((binding) => binding.countNodeId),
  );
  const countAdmissionBranchKeys = new Set(
    input.countAdmissionBindings.map((binding) => binding.branchGroupKey),
  );
  if (
    countAdmissionCountNodeIds.size !== input.countAdmissionBindings.length ||
    countAdmissionBranchKeys.size !== input.countAdmissionBindings.length
  ) {
    fail("count_admission_binding_identity_conflict");
  }
  for (const binding of input.countAdmissionBindings) {
    const countNode = input.nodes.find(
      (node) => node.nodeId === binding.countNodeId,
    );
    const primaryNode = input.nodes.find(
      (node) => node.nodeId === binding.primaryNodeId,
    );
    const fallbackNode = binding.fallbackNodeId
      ? input.nodes.find((node) => node.nodeId === binding.fallbackNodeId)
      : undefined;
    const countedBinding = input.countedGenerationBindings.find(
      (candidate) => candidate.nodeId === binding.primaryNodeId,
    );
    if (
      !countNode ||
      !primaryNode ||
      countNode.endpointClass !== "input_tokens" ||
      countNode.purpose !== "admission_count" ||
      countNode.branchGroupKey !== null ||
      countNode.worstCaseNanoUsd !== binding.countExposureReserveNanoUsd ||
      primaryNode.endpointClass !== "responses" ||
      primaryNode.purpose !== "reconciliation_generation" ||
      primaryNode.predecessorNodeId !== countNode.nodeId ||
      primaryNode.allowedPredecessorOutcome !== "validated_fit" ||
      primaryNode.branchGroupKey !== binding.branchGroupKey ||
      primaryNode.projectionHash !== binding.primaryProjectionDigest ||
      !countedBinding ||
      countedBinding.countNodeId !== countNode.nodeId ||
      countedBinding.providerExecutionProfileDigest !==
        binding.providerExecutionProfileDigest ||
      !branchKeys.has(binding.branchGroupKey) ||
      (binding.fallbackNodeId === null) !==
        (binding.fallbackProjectionDigest === null)
    ) {
      fail("count_admission_binding_topology_invalid");
    }
    if (
      fallbackNode &&
      (fallbackNode.endpointClass !== "responses" ||
        fallbackNode.purpose !== "generation" ||
        fallbackNode.predecessorNodeId !== countNode.nodeId ||
        fallbackNode.allowedPredecessorOutcome !== "validated_over_limit" ||
        fallbackNode.branchGroupKey !== binding.branchGroupKey ||
        fallbackNode.projectionHash !== binding.fallbackProjectionDigest)
    ) {
      fail("count_admission_fallback_topology_invalid");
    }
  }
}

function providerMetadataFromRow(
  row: typeof providerExposureAttempts.$inferSelect,
): ProviderResponseMetadata | null {
  if (row.providerHttpStatus === null) return null;
  return Object.fromEntries(
    Object.entries({
      httpStatus: row.providerHttpStatus,
      retryAfterMs: row.retryAfterMs,
      rateLimitLimitRequests: row.rateLimitLimitRequests,
      rateLimitRemainingRequests: row.rateLimitRemainingRequests,
      rateLimitLimitTokens: row.rateLimitLimitTokens,
      rateLimitRemainingTokens: row.rateLimitRemainingTokens,
      rateLimitResetRequestsMs: row.rateLimitResetRequestsMs,
      rateLimitResetTokensMs: row.rateLimitResetTokensMs,
      rateLimitLimitProjectTokens: row.rateLimitLimitProjectTokens,
      rateLimitRemainingProjectTokens: row.rateLimitRemainingProjectTokens,
      rateLimitResetProjectTokensMs: row.rateLimitResetProjectTokensMs,
    }).filter(([, value]) => value !== null),
  ) as ProviderResponseMetadata;
}

function providerMetadataValues(metadata?: ProviderResponseMetadata) {
  if (!metadata) return {};
  const parsed = providerResponseMetadataSchema.safeParse(metadata);
  if (!parsed.success) fail("provider_metadata_invalid");
  return {
    providerHttpStatus: parsed.data.httpStatus,
    retryAfterMs: parsed.data.retryAfterMs ?? null,
    rateLimitLimitRequests: parsed.data.rateLimitLimitRequests ?? null,
    rateLimitRemainingRequests: parsed.data.rateLimitRemainingRequests ?? null,
    rateLimitLimitTokens: parsed.data.rateLimitLimitTokens ?? null,
    rateLimitRemainingTokens: parsed.data.rateLimitRemainingTokens ?? null,
    rateLimitResetRequestsMs: parsed.data.rateLimitResetRequestsMs ?? null,
    rateLimitResetTokensMs: parsed.data.rateLimitResetTokensMs ?? null,
    rateLimitLimitProjectTokens:
      parsed.data.rateLimitLimitProjectTokens ?? null,
    rateLimitRemainingProjectTokens:
      parsed.data.rateLimitRemainingProjectTokens ?? null,
    rateLimitResetProjectTokensMs:
      parsed.data.rateLimitResetProjectTokensMs ?? null,
  };
}

function receiptFromRow(
  row: typeof providerExposureAttempts.$inferSelect,
): ProviderOperationReceipt {
  return {
    attemptId: row.attemptId,
    graphId: row.graphId,
    nodeId: row.nodeId,
    clientRequestId: row.clientRequestId,
    availabilityGateId: row.availabilityGateId,
    availabilityRevision: row.availabilityRevision,
    semanticBreakerId: row.semanticBreakerId,
    semanticBreakerRevision: row.semanticBreakerRevision,
    providerExecutionProfileDigest: row.providerExecutionProfileDigest,
    continuityBreakerId: row.continuityBreakerId,
    continuityBreakerRevision: row.continuityBreakerRevision,
    continuityProfileDigest: row.continuityProfileDigest,
    providerFilesLifecycleProfileDigest:
      row.providerFilesLifecycleProfileDigest,
    providerBatchReconciliationProfileDigest:
      row.providerBatchReconciliationProfileDigest,
    countReconciliationBreakerId: row.countReconciliationBreakerId,
    countReconciliationBreakerRevision: row.countReconciliationBreakerRevision,
    countedGenerationBundleDigest: row.countedGenerationBundleDigest,
    providerRequestId: row.providerRequestId,
    providerOutcome:
      row.providerOutcome as ProviderOperationReceipt["providerOutcome"],
    validationOutcome:
      row.validationOutcome as ProviderOperationReceipt["validationOutcome"],
    validationOutcomeCode: row.validationOutcomeCode,
    publicationOutcome:
      row.publicationOutcome as ProviderOperationReceipt["publicationOutcome"],
    failureClass: row.failureClass,
    providerMetadata: providerMetadataFromRow(row),
  };
}

export function createProviderOperationService(options: ServiceOptions) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;
  const recordContinuityValidation = createProviderContinuityValidationRecorder(
    {
      database: options.database,
      fixtureNamespace: options.fixtureNamespace,
      now,
      fail,
    },
  );

  return {
    async registerAvailabilityGate(
      rawInput: z.input<typeof availabilityGateRegistrationSchema>,
    ) {
      const parsed = availabilityGateRegistrationSchema.safeParse(rawInput);
      if (!parsed.success) fail("availability_gate_registration_invalid");
      const [created] = await options.database
        .insert(providerAvailabilityGates)
        .values({
          ...parsed.data,
          fixtureNamespace: options.fixtureNamespace,
        })
        .onConflictDoNothing()
        .returning();
      if (!created) fail("availability_gate_registration_conflict");
      return created;
    },

    async registerSemanticBreaker(
      rawInput: Readonly<{
        breakerId: string;
        providerExecutionProfile: ProviderExecutionProfile;
        revision: number;
        reasonCode: string;
        decisionDigest: string;
      }>,
    ) {
      const decision = semanticBreakerDecisionSchema.safeParse({
        breakerId: rawInput.breakerId,
        revision: rawInput.revision,
        reasonCode: rawInput.reasonCode,
        decisionDigest: rawInput.decisionDigest,
      });
      if (!decision.success) fail("semantic_breaker_registration_invalid");
      let frozen: ReturnType<typeof freezeProviderExecutionProfile>;
      try {
        frozen = freezeProviderExecutionProfile(
          rawInput.providerExecutionProfile,
        );
      } catch {
        fail("semantic_breaker_registration_invalid");
      }
      const profile = frozen.profile;
      const [created] = await options.database
        .insert(providerSemanticBreakers)
        .values({
          breakerId: decision.data.breakerId,
          credentialProfileKey: profile.credentialProfileKey,
          projectKeyDigest: profile.projectKeyDigest,
          endpointClass: profile.endpointClass,
          approvedModelMappingDigest: approvedModelMappingDigest(profile),
          configFamilyKey: profile.configFamily.key,
          providerExecutionProfileDigest: frozen.digest,
          breakerClass: "base_transport",
          continuityProfileDigest: null,
          state: "closed",
          revision: decision.data.revision,
          reasonCode: decision.data.reasonCode,
          decisionDigest: decision.data.decisionDigest,
          fixtureNamespace: options.fixtureNamespace,
        })
        .onConflictDoNothing()
        .returning();
      if (!created) fail("semantic_breaker_registration_conflict");
      return created;
    },

    async registerContinuityBreaker(
      rawInput: Readonly<{
        breakerId: string;
        providerExecutionProfile: ProviderExecutionProfile;
        operationalProfileDigest: string;
        revision: number;
        reasonCode: string;
        decisionDigest: string;
      }>,
    ) {
      const decision = semanticBreakerDecisionSchema.safeParse({
        breakerId: rawInput.breakerId,
        revision: rawInput.revision,
        reasonCode: rawInput.reasonCode,
        decisionDigest: rawInput.decisionDigest,
      });
      if (!decision.success) fail("continuity_breaker_registration_invalid");
      let frozen: ReturnType<
        typeof freezeProviderContinuityCompatibilityProfile
      >;
      try {
        frozen = freezeProviderContinuityCompatibilityProfile({
          providerExecutionProfile: rawInput.providerExecutionProfile,
          operationalProfileDigest: rawInput.operationalProfileDigest,
        });
      } catch {
        fail("continuity_breaker_registration_invalid");
      }
      const execution = freezeProviderExecutionProfile(
        rawInput.providerExecutionProfile,
      );
      const profile = execution.profile;
      const [created] = await options.database
        .insert(providerSemanticBreakers)
        .values({
          breakerId: decision.data.breakerId,
          credentialProfileKey: profile.credentialProfileKey,
          projectKeyDigest: profile.projectKeyDigest,
          endpointClass: profile.endpointClass,
          approvedModelMappingDigest: approvedModelMappingDigest(profile),
          configFamilyKey: profile.configFamily.key,
          providerExecutionProfileDigest: execution.digest,
          breakerClass: "continuity_profile",
          continuityProfileDigest: frozen.digest,
          state: "closed",
          revision: decision.data.revision,
          reasonCode: decision.data.reasonCode,
          decisionDigest: decision.data.decisionDigest,
          fixtureNamespace: options.fixtureNamespace,
        })
        .onConflictDoNothing()
        .returning();
      if (!created) fail("continuity_breaker_registration_conflict");
      return { breaker: created, continuityProfile: frozen.profile };
    },

    async registerCountReconciliationBreaker(
      rawInput: Readonly<{
        breakerId: string;
        providerExecutionProfile: ProviderExecutionProfile;
        reconciliationProfileDigest: string;
        revision: number;
        reasonCode: string;
        decisionDigest: string;
      }>,
    ) {
      let frozen: ReturnType<typeof freezeProviderExecutionProfile>;
      try {
        frozen = freezeProviderExecutionProfile(
          rawInput.providerExecutionProfile,
        );
      } catch {
        fail("count_reconciliation_breaker_registration_invalid");
      }
      const parsed = countReconciliationBreakerRegistrationSchema.safeParse({
        breakerId: rawInput.breakerId,
        providerExecutionProfileDigest: frozen.digest,
        reconciliationProfileDigest: rawInput.reconciliationProfileDigest,
        revision: rawInput.revision,
        reasonCode: rawInput.reasonCode,
        decisionDigest: rawInput.decisionDigest,
      });
      if (!parsed.success) {
        fail("count_reconciliation_breaker_registration_invalid");
      }
      if (
        parsed.data.reconciliationProfileDigest !==
        countedOpenAIResponsesReconciliationProfileDigest(frozen.digest)
      ) {
        fail("count_reconciliation_profile_digest_mismatch");
      }
      const [created] = await options.database
        .insert(providerCountReconciliationBreakers)
        .values({
          breakerId: parsed.data.breakerId,
          credentialProfileKey: frozen.profile.credentialProfileKey,
          projectKeyDigest: frozen.profile.projectKeyDigest,
          endpointClass: "responses",
          providerExecutionProfileDigest:
            parsed.data.providerExecutionProfileDigest,
          reconciliationProfileDigest: parsed.data.reconciliationProfileDigest,
          state: "closed",
          revision: parsed.data.revision,
          reasonCode: parsed.data.reasonCode,
          decisionDigest: parsed.data.decisionDigest,
          fixtureNamespace: options.fixtureNamespace,
        })
        .onConflictDoNothing()
        .returning();
      if (!created) fail("count_reconciliation_breaker_registration_conflict");
      return created;
    },

    async transitionAvailabilityGate(
      rawInput: Readonly<{
        gateId: string;
        expectedRevision: number;
        nextState: "available" | "blocked";
        notBefore: Date | null;
        reasonCode: string;
        decisionDigest: string;
      }>,
    ) {
      const parsed = availabilityGateRegistrationSchema.safeParse({
        gateId: rawInput.gateId,
        credentialProfileKey: "validation_only",
        projectKeyDigest: "0".repeat(64),
        endpointClass: "responses",
        state: rawInput.nextState,
        revision: rawInput.expectedRevision + 1,
        notBefore: rawInput.notBefore,
        reasonCode: rawInput.reasonCode,
        decisionDigest: rawInput.decisionDigest,
      });
      if (!parsed.success) fail("availability_transition_invalid");
      const [updated] = await options.database
        .update(providerAvailabilityGates)
        .set({
          state: rawInput.nextState,
          revision: rawInput.expectedRevision + 1,
          notBefore: rawInput.notBefore,
          reasonCode: rawInput.reasonCode,
          decisionDigest: rawInput.decisionDigest,
          updatedAt: now(),
        })
        .where(
          and(
            eq(
              providerAvailabilityGates.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(providerAvailabilityGates.gateId, rawInput.gateId),
            eq(providerAvailabilityGates.revision, rawInput.expectedRevision),
          ),
        )
        .returning();
      if (!updated) fail("availability_revision_stale");
      return updated;
    },

    async registerGraph(rawInput: ProviderOperationGraphRegistration) {
      const parsed = graphRegistrationSchema.safeParse(rawInput);
      if (!parsed.success) fail("graph_registration_invalid");
      const input = parsed.data;
      validateGraphTopology(input);

      return options.database.transaction(async (transaction) => {
        const [created] = await transaction
          .insert(providerOperationGraphs)
          .values({
            graphId: input.graphId,
            operationId: input.operationId,
            taskId: input.taskId,
            inputProfileId: input.inputProfileId,
            scopeKeyDigest: input.scopeKeyDigest,
            authorizationState: input.authorization.state,
            authorizationRevision: input.authorization.revision,
            authorizationDecisionDigest: input.authorization.decisionDigest,
            fixtureNamespace: options.fixtureNamespace,
          })
          .onConflictDoNothing()
          .returning({ graphId: providerOperationGraphs.graphId });
        if (!created) fail("graph_registration_conflict");

        await transaction.insert(providerBudgetReservations).values({
          reservationId: input.budget.reservationId,
          graphId: input.graphId,
          state: input.budget.reservedNanoUsd > 0 ? "reserved" : "denied",
          revision: input.budget.revision,
          reservedInputTokens: input.budget.reservedInputTokens,
          reservedOutputTokens: input.budget.reservedOutputTokens,
          reservedNanoUsd: input.budget.reservedNanoUsd,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction.insert(providerOperationAuthorizationFences).values({
          graphId: input.graphId,
          state: input.authorization.state,
          revision: input.authorization.revision,
          decisionDigest: input.authorization.decisionDigest,
          fixtureNamespace: options.fixtureNamespace,
        });

        for (const node of input.nodes) {
          await transaction.insert(providerOperationNodes).values({
            ...node,
            graphId: input.graphId,
            fixtureNamespace: options.fixtureNamespace,
          });
        }
        for (const binding of input.availabilityBindings) {
          await transaction.execute(sql`
            select gate_id
            from provider_availability_gates
            where fixture_namespace = ${options.fixtureNamespace}
              and gate_id = ${binding.gateId}
            for share
          `);
          const [gate] = await transaction
            .select()
            .from(providerAvailabilityGates)
            .where(
              and(
                eq(
                  providerAvailabilityGates.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(providerAvailabilityGates.gateId, binding.gateId),
              ),
            )
            .limit(1);
          const node = input.nodes.find(
            (candidate) => candidate.nodeId === binding.nodeId,
          );
          if (!gate) fail("availability_gate_missing");
          if (
            !node ||
            ![
              "responses",
              "input_tokens",
              ...providerFilesEndpointClasses,
              ...providerBatchEndpointClasses,
            ].includes(node.endpointClass) ||
            gate.endpointClass !== node.endpointClass
          ) {
            fail("availability_binding_endpoint_mismatch");
          }
          if (gate.revision !== binding.observedRevision) {
            fail("availability_revision_stale");
          }
          await transaction
            .insert(providerOperationAvailabilityBindings)
            .values({
              graphId: input.graphId,
              nodeId: binding.nodeId,
              gateId: binding.gateId,
              observedRevision: binding.observedRevision,
              fixtureNamespace: options.fixtureNamespace,
            });
        }
        for (const binding of input.fileBindings) {
          await transaction.insert(providerFileOperationBindings).values({
            graphId: input.graphId,
            nodeId: binding.nodeId,
            lifecycleProfileDigest: binding.lifecycleProfileDigest,
            fixtureNamespace: options.fixtureNamespace,
          });
        }
        for (const binding of input.batchBindings) {
          await transaction.insert(providerBatchOperationBindings).values({
            graphId: input.graphId,
            nodeId: binding.nodeId,
            reconciliationProfileDigest: binding.reconciliationProfileDigest,
            fixtureNamespace: options.fixtureNamespace,
          });
        }
        for (const binding of input.semanticBindings) {
          await transaction.execute(sql`
            select breaker_id
            from provider_semantic_breakers
            where fixture_namespace = ${options.fixtureNamespace}
              and breaker_id = ${binding.breakerId}
            for share
          `);
          const [breaker] = await transaction
            .select()
            .from(providerSemanticBreakers)
            .where(
              and(
                eq(
                  providerSemanticBreakers.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(providerSemanticBreakers.breakerId, binding.breakerId),
              ),
            )
            .limit(1);
          const node = input.nodes.find(
            (candidate) => candidate.nodeId === binding.nodeId,
          );
          if (!breaker) fail("semantic_breaker_missing");
          if (
            !node ||
            !["responses", "input_tokens"].includes(node.endpointClass) ||
            breaker.endpointClass !== "responses" ||
            breaker.breakerClass !== "base_transport" ||
            breaker.continuityProfileDigest !== null
          ) {
            fail("semantic_binding_endpoint_mismatch");
          }
          if (
            breaker.state !== "closed" ||
            breaker.revision !== binding.observedRevision ||
            breaker.providerExecutionProfileDigest !==
              binding.providerExecutionProfileDigest
          ) {
            fail("semantic_breaker_not_current");
          }
          await transaction.insert(providerOperationSemanticBindings).values({
            graphId: input.graphId,
            nodeId: binding.nodeId,
            breakerId: binding.breakerId,
            observedRevision: binding.observedRevision,
            providerExecutionProfileDigest:
              binding.providerExecutionProfileDigest,
            fixtureNamespace: options.fixtureNamespace,
          });
        }
        for (const binding of input.continuityBindings) {
          await transaction.execute(sql`
            select breaker_id
            from provider_semantic_breakers
            where fixture_namespace = ${options.fixtureNamespace}
              and breaker_id = ${binding.breakerId}
            for share
          `);
          const [breaker] = await transaction
            .select()
            .from(providerSemanticBreakers)
            .where(
              and(
                eq(
                  providerSemanticBreakers.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(providerSemanticBreakers.breakerId, binding.breakerId),
              ),
            )
            .limit(1);
          const baseBinding = input.semanticBindings.find(
            (candidate) => candidate.nodeId === binding.nodeId,
          );
          if (
            !breaker ||
            breaker.breakerClass !== "continuity_profile" ||
            breaker.state !== "closed" ||
            breaker.revision !== binding.observedRevision ||
            breaker.providerExecutionProfileDigest !==
              binding.providerExecutionProfileDigest ||
            breaker.continuityProfileDigest !==
              binding.continuityProfileDigest ||
            !baseBinding ||
            baseBinding.providerExecutionProfileDigest !==
              binding.providerExecutionProfileDigest
          ) {
            fail("continuity_breaker_not_current");
          }
          await transaction.insert(providerOperationContinuityBindings).values({
            graphId: input.graphId,
            nodeId: binding.nodeId,
            breakerId: binding.breakerId,
            observedRevision: binding.observedRevision,
            providerExecutionProfileDigest:
              binding.providerExecutionProfileDigest,
            continuityProfileDigest: binding.continuityProfileDigest,
            fixtureNamespace: options.fixtureNamespace,
          });
        }
        for (const binding of input.countedGenerationBindings) {
          await transaction.execute(sql`
            select breaker_id
            from provider_count_reconciliation_breakers
            where fixture_namespace = ${options.fixtureNamespace}
              and breaker_id = ${binding.breakerId}
            for share
          `);
          const [breaker] = await transaction
            .select()
            .from(providerCountReconciliationBreakers)
            .where(
              and(
                eq(
                  providerCountReconciliationBreakers.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(
                  providerCountReconciliationBreakers.breakerId,
                  binding.breakerId,
                ),
              ),
            )
            .limit(1);
          const semanticBinding = input.semanticBindings.find(
            (candidate) => candidate.nodeId === binding.nodeId,
          );
          if (
            !breaker ||
            breaker.state !== "closed" ||
            breaker.revision !== binding.observedRevision ||
            breaker.providerExecutionProfileDigest !==
              binding.providerExecutionProfileDigest ||
            !semanticBinding ||
            semanticBinding.providerExecutionProfileDigest !==
              binding.providerExecutionProfileDigest
          ) {
            fail("count_reconciliation_breaker_not_current");
          }
          await transaction.insert(providerCountedGenerationBindings).values({
            graphId: input.graphId,
            ...binding,
            fixtureNamespace: options.fixtureNamespace,
          });
        }
        if (input.branches.length > 0) {
          await transaction.insert(providerOperationBranches).values(
            input.branches.map((branch) => ({
              graphId: input.graphId,
              branchGroupKey: branch.branchGroupKey,
              version: branch.version,
              state: "pending",
              fixtureNamespace: options.fixtureNamespace,
            })),
          );
        }
        for (const binding of input.countAdmissionBindings) {
          const countBreaker = input.countedGenerationBindings.find(
            (candidate) => candidate.nodeId === binding.primaryNodeId,
          );
          if (!countBreaker) fail("count_admission_counted_binding_missing");
          const [registeredBreaker] = await transaction
            .select()
            .from(providerCountReconciliationBreakers)
            .where(
              and(
                eq(
                  providerCountReconciliationBreakers.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(
                  providerCountReconciliationBreakers.breakerId,
                  countBreaker.breakerId,
                ),
              ),
            )
            .limit(1);
          if (
            !registeredBreaker ||
            registeredBreaker.state !== "closed" ||
            registeredBreaker.reconciliationProfileDigest !==
              binding.reconciliationProfileDigest ||
            registeredBreaker.providerExecutionProfileDigest !==
              binding.providerExecutionProfileDigest
          ) {
            fail("count_admission_reconciliation_profile_not_current");
          }
          const [qualification] = await transaction
            .select()
            .from(providerCountReconciliationReceipts)
            .where(
              and(
                eq(
                  providerCountReconciliationReceipts.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(
                  providerCountReconciliationReceipts.evidenceDigest,
                  binding.qualificationEvidenceDigest,
                ),
                eq(
                  providerCountReconciliationReceipts.providerExecutionProfileDigest,
                  binding.providerExecutionProfileDigest,
                ),
                eq(
                  providerCountReconciliationReceipts.decision,
                  "reconciled_equal",
                ),
                eq(
                  providerCountReconciliationReceipts.resultingBreakerRevision,
                  registeredBreaker.revision,
                ),
              ),
            )
            .limit(1);
          if (!qualification) {
            fail("count_admission_qualification_missing");
          }
          await transaction.insert(providerCountAdmissionBindings).values({
            graphId: input.graphId,
            ...binding,
            fixtureNamespace: options.fixtureNamespace,
          });

          const boundNodeIds = [
            binding.countNodeId,
            binding.primaryNodeId,
            ...(binding.fallbackNodeId ? [binding.fallbackNodeId] : []),
          ];
          for (const nodeId of boundNodeIds) {
            const node = input.nodes.find(
              (candidate) => candidate.nodeId === nodeId,
            );
            if (!node) fail("count_admission_budget_node_missing");
            await transaction.insert(providerNodeBudgetTruth).values({
              nodeId,
              graphId: input.graphId,
              state: "reserved",
              revision: 1,
              costPosture: "reserved",
              reservedInputTokens: node.worstCaseInputTokens,
              reservedOutputTokens: node.worstCaseOutputTokens,
              reservedNanoUsd: node.worstCaseNanoUsd,
              fixtureNamespace: options.fixtureNamespace,
            });
          }
        }

        return { graphId: input.graphId, disposition: "registered" as const };
      });
    },

    async selectBranch(
      input: Readonly<{
        graphId: string;
        branchGroupKey: string;
        selectedNodeId: string;
        selection: "primary_selected" | "fallback_selected";
        expectedVersion: number;
      }>,
    ) {
      return options.database.transaction(async (transaction) => {
        const [countAdmissionBinding] = await transaction
          .select({ bindingId: providerCountAdmissionBindings.bindingId })
          .from(providerCountAdmissionBindings)
          .where(
            and(
              eq(
                providerCountAdmissionBindings.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerCountAdmissionBindings.graphId, input.graphId),
              eq(
                providerCountAdmissionBindings.branchGroupKey,
                input.branchGroupKey,
              ),
            ),
          )
          .limit(1);
        if (countAdmissionBinding) {
          fail("count_admission_branch_requires_canonical_decision");
        }
        const [node] = await transaction
          .select({ branchGroupKey: providerOperationNodes.branchGroupKey })
          .from(providerOperationNodes)
          .where(
            and(
              eq(
                providerOperationNodes.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerOperationNodes.graphId, input.graphId),
              eq(providerOperationNodes.nodeId, input.selectedNodeId),
            ),
          )
          .limit(1);
        if (!node || node.branchGroupKey !== input.branchGroupKey) {
          fail("branch_selection_invalid");
        }

        const [selected] = await transaction
          .update(providerOperationBranches)
          .set({
            state: input.selection,
            selectedNodeId: input.selectedNodeId,
            version: input.expectedVersion + 1,
            updatedAt: now(),
          })
          .where(
            and(
              eq(
                providerOperationBranches.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerOperationBranches.graphId, input.graphId),
              eq(
                providerOperationBranches.branchGroupKey,
                input.branchGroupKey,
              ),
              eq(providerOperationBranches.state, "pending"),
              eq(providerOperationBranches.version, input.expectedVersion),
            ),
          )
          .returning();
        if (!selected) fail("branch_revision_stale");
        return selected;
      });
    },

    async reduceAuthorization(
      input: Readonly<{
        graphId: string;
        expectedRevision: number;
        nextState: "denied" | "revoked";
        decisionDigest: string;
      }>,
    ) {
      if (!digestSchema.safeParse(input.decisionDigest).success) {
        fail("authorization_decision_invalid");
      }
      const [updated] = await options.database
        .update(providerOperationAuthorizationFences)
        .set({
          state: input.nextState,
          revision: input.expectedRevision + 1,
          decisionDigest: input.decisionDigest,
          updatedAt: now(),
        })
        .where(
          and(
            eq(
              providerOperationAuthorizationFences.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(providerOperationAuthorizationFences.graphId, input.graphId),
            eq(providerOperationAuthorizationFences.state, "authorized"),
            eq(
              providerOperationAuthorizationFences.revision,
              input.expectedRevision,
            ),
          ),
        )
        .returning();
      if (!updated) fail("authorization_revision_stale");
      return {
        graphId: updated.graphId,
        state: updated.state as "denied" | "revoked",
        revision: updated.revision,
      };
    },

    async beginDispatch(input: BeginDispatchInput) {
      if (
        input.expectedProviderFilesLifecycleProfileDigest !== undefined &&
        input.expectedProviderFilesLifecycleProfileDigest !==
          providerFilesLifecycleProfileDigest
      ) {
        fail("file_lifecycle_profile_not_current");
      }
      if (
        input.expectedProviderBatchReconciliationProfileDigest !== undefined &&
        input.expectedProviderBatchReconciliationProfileDigest !==
          providerBatchReconciliationProfileDigest
      ) {
        fail("batch_reconciliation_profile_not_current");
      }
      return options.database.transaction(async (transaction) => {
        await transaction.execute(sql`
          select graph_id
          from provider_operation_graphs
          where fixture_namespace = ${options.fixtureNamespace}
            and graph_id = ${input.graphId}
          for update
        `);

        const [graph] = await transaction
          .select()
          .from(providerOperationGraphs)
          .where(
            and(
              eq(
                providerOperationGraphs.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerOperationGraphs.graphId, input.graphId),
            ),
          )
          .limit(1);
        if (!graph) fail("graph_not_found");

        if (
          graph.taskId === conversationRuntimeTaskId ||
          graph.inputProfileId === conversationRuntimeInputProfileId
        ) {
          fail("runtime_dispatch_not_enabled");
        }

        const [existingAttempt] = await transaction
          .select()
          .from(providerExposureAttempts)
          .where(
            and(
              eq(
                providerExposureAttempts.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerExposureAttempts.graphId, input.graphId),
              eq(providerExposureAttempts.nodeId, input.nodeId),
            ),
          )
          .limit(1);
        if (existingAttempt) {
          return {
            disposition: "replayed" as const,
            receipt: receiptFromRow(existingAttempt),
          };
        }

        // Product authority and the write-ahead attempt share one commit.
        // Acquire product locks before shared provider/budget locks.
        await input.authorizeWithin?.(transaction);

        if (
          graph.authorizationRevision !== input.expectedAuthorizationRevision
        ) {
          fail("authorization_revision_stale");
        }
        if (graph.authorizationState !== "authorized") {
          fail("authorization_not_current");
        }

        await transaction.execute(sql`
          select graph_id
          from provider_operation_authorization_fences
          where fixture_namespace = ${options.fixtureNamespace}
            and graph_id = ${input.graphId}
          for update
        `);
        const [authorizationFence] = await transaction
          .select()
          .from(providerOperationAuthorizationFences)
          .where(
            and(
              eq(
                providerOperationAuthorizationFences.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerOperationAuthorizationFences.graphId, input.graphId),
            ),
          )
          .limit(1);
        if (!authorizationFence) fail("authorization_fence_missing");
        if (
          authorizationFence.revision !== input.expectedAuthorizationRevision
        ) {
          fail("authorization_revision_stale");
        }
        if (authorizationFence.state !== "authorized") {
          fail("authorization_not_current");
        }

        const [node] = await transaction
          .select()
          .from(providerOperationNodes)
          .where(
            and(
              eq(
                providerOperationNodes.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerOperationNodes.graphId, input.graphId),
              eq(providerOperationNodes.nodeId, input.nodeId),
            ),
          )
          .limit(1);
        if (!node) fail("operation_node_not_found");

        const [registeredAvailabilityBinding] = await transaction
          .select()
          .from(providerOperationAvailabilityBindings)
          .where(
            and(
              eq(
                providerOperationAvailabilityBindings.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerOperationAvailabilityBindings.graphId, input.graphId),
              eq(providerOperationAvailabilityBindings.nodeId, input.nodeId),
            ),
          )
          .limit(1);
        let availabilityBinding:
          typeof providerOperationAvailabilityBindings.$inferSelect | undefined;
        let availabilityGate:
          typeof providerAvailabilityGates.$inferSelect | undefined;
        if (input.expectedAvailabilityRevision === undefined) {
          if (registeredAvailabilityBinding) {
            fail("availability_revision_required");
          }
        } else {
          const binding = registeredAvailabilityBinding;
          if (!binding) fail("availability_binding_missing");
          if (binding.observedRevision !== input.expectedAvailabilityRevision) {
            fail("availability_revision_stale");
          }
          await transaction.execute(sql`
            select gate_id
            from provider_availability_gates
            where fixture_namespace = ${options.fixtureNamespace}
              and gate_id = ${binding.gateId}
            for update
          `);
          const [gate] = await transaction
            .select()
            .from(providerAvailabilityGates)
            .where(
              and(
                eq(
                  providerAvailabilityGates.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(providerAvailabilityGates.gateId, binding.gateId),
              ),
            )
            .limit(1);
          if (!gate) fail("availability_gate_missing");
          if (gate.endpointClass !== node.endpointClass) {
            fail("availability_binding_endpoint_mismatch");
          }
          if (gate.revision !== input.expectedAvailabilityRevision) {
            fail("availability_revision_stale");
          }
          if (gate.state !== "available") fail("availability_blocked");
          if (
            gate.notBefore !== null &&
            gate.notBefore.getTime() > now().getTime()
          ) {
            fail("availability_not_before");
          }
          availabilityBinding = binding;
          availabilityGate = gate;
        }

        const [registeredFileBinding] = await transaction
          .select()
          .from(providerFileOperationBindings)
          .where(
            and(
              eq(
                providerFileOperationBindings.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerFileOperationBindings.graphId, input.graphId),
              eq(providerFileOperationBindings.nodeId, input.nodeId),
            ),
          )
          .limit(1);
        const isFileNode = providerFilesEndpointClasses.includes(
          node.endpointClass as (typeof providerFilesEndpointClasses)[number],
        );
        let fileBinding:
          typeof providerFileOperationBindings.$inferSelect | undefined;
        if (isFileNode) {
          if (
            !registeredFileBinding ||
            input.expectedProviderFilesLifecycleProfileDigest !==
              providerFilesLifecycleProfileDigest ||
            registeredFileBinding.lifecycleProfileDigest !==
              input.expectedProviderFilesLifecycleProfileDigest
          ) {
            fail("file_lifecycle_profile_not_current");
          }
          fileBinding = registeredFileBinding;
        } else if (
          registeredFileBinding ||
          input.expectedProviderFilesLifecycleProfileDigest !== undefined
        ) {
          fail("file_lifecycle_profile_unexpected");
        }

        const [registeredBatchBinding] = await transaction
          .select()
          .from(providerBatchOperationBindings)
          .where(
            and(
              eq(
                providerBatchOperationBindings.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerBatchOperationBindings.graphId, input.graphId),
              eq(providerBatchOperationBindings.nodeId, input.nodeId),
            ),
          )
          .limit(1);
        const isBatchNode = providerBatchEndpointClasses.includes(
          node.endpointClass as (typeof providerBatchEndpointClasses)[number],
        );
        let batchBinding:
          typeof providerBatchOperationBindings.$inferSelect | undefined;
        if (isBatchNode) {
          if (
            !registeredBatchBinding ||
            input.expectedProviderBatchReconciliationProfileDigest !==
              providerBatchReconciliationProfileDigest ||
            registeredBatchBinding.reconciliationProfileDigest !==
              input.expectedProviderBatchReconciliationProfileDigest
          ) {
            fail("batch_reconciliation_profile_not_current");
          }
          batchBinding = registeredBatchBinding;
        } else if (
          registeredBatchBinding ||
          input.expectedProviderBatchReconciliationProfileDigest !== undefined
        ) {
          fail("batch_reconciliation_profile_unexpected");
        }

        const [registeredSemanticBinding] = await transaction
          .select()
          .from(providerOperationSemanticBindings)
          .where(
            and(
              eq(
                providerOperationSemanticBindings.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerOperationSemanticBindings.graphId, input.graphId),
              eq(providerOperationSemanticBindings.nodeId, input.nodeId),
            ),
          )
          .limit(1);
        let semanticBinding:
          typeof providerOperationSemanticBindings.$inferSelect | undefined;
        let semanticBreaker:
          typeof providerSemanticBreakers.$inferSelect | undefined;
        if (
          input.expectedSemanticBreakerRevision === undefined ||
          input.expectedProviderExecutionProfileDigest === undefined
        ) {
          if (registeredSemanticBinding) {
            fail("semantic_breaker_revision_required");
          }
        } else {
          const binding = registeredSemanticBinding;
          if (!binding) fail("semantic_binding_missing");
          if (
            binding.observedRevision !==
              input.expectedSemanticBreakerRevision ||
            binding.providerExecutionProfileDigest !==
              input.expectedProviderExecutionProfileDigest
          ) {
            fail("semantic_breaker_revision_stale");
          }
          await transaction.execute(sql`
            select breaker_id
            from provider_semantic_breakers
            where fixture_namespace = ${options.fixtureNamespace}
              and breaker_id = ${binding.breakerId}
            for update
          `);
          const [breaker] = await transaction
            .select()
            .from(providerSemanticBreakers)
            .where(
              and(
                eq(
                  providerSemanticBreakers.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(providerSemanticBreakers.breakerId, binding.breakerId),
              ),
            )
            .limit(1);
          if (!breaker) fail("semantic_breaker_missing");
          if (
            breaker.endpointClass !== "responses" ||
            breaker.breakerClass !== "base_transport" ||
            breaker.continuityProfileDigest !== null ||
            breaker.state !== "closed" ||
            breaker.revision !== input.expectedSemanticBreakerRevision ||
            breaker.providerExecutionProfileDigest !==
              input.expectedProviderExecutionProfileDigest
          ) {
            fail("semantic_breaker_not_current");
          }
          semanticBinding = binding;
          semanticBreaker = breaker;
        }

        const [registeredContinuityBinding] = await transaction
          .select()
          .from(providerOperationContinuityBindings)
          .where(
            and(
              eq(
                providerOperationContinuityBindings.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerOperationContinuityBindings.graphId, input.graphId),
              eq(providerOperationContinuityBindings.nodeId, input.nodeId),
            ),
          )
          .limit(1);
        let continuityBinding:
          typeof providerOperationContinuityBindings.$inferSelect | undefined;
        if (
          input.expectedContinuityBreakerRevision === undefined ||
          input.expectedContinuityProfileDigest === undefined
        ) {
          if (
            registeredContinuityBinding ||
            input.expectedContinuityBreakerRevision !== undefined ||
            input.expectedContinuityProfileDigest !== undefined
          ) {
            fail("continuity_breaker_revision_required");
          }
        } else {
          const binding = registeredContinuityBinding;
          if (!binding) fail("continuity_binding_missing");
          if (
            binding.observedRevision !==
              input.expectedContinuityBreakerRevision ||
            binding.continuityProfileDigest !==
              input.expectedContinuityProfileDigest ||
            binding.providerExecutionProfileDigest !==
              input.expectedProviderExecutionProfileDigest ||
            !semanticBinding
          ) {
            fail("continuity_breaker_revision_stale");
          }
          await transaction.execute(sql`
            select breaker_id
            from provider_semantic_breakers
            where fixture_namespace = ${options.fixtureNamespace}
              and breaker_id = ${binding.breakerId}
            for update
          `);
          const [breaker] = await transaction
            .select()
            .from(providerSemanticBreakers)
            .where(
              and(
                eq(
                  providerSemanticBreakers.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(providerSemanticBreakers.breakerId, binding.breakerId),
              ),
            )
            .limit(1);
          if (
            !breaker ||
            breaker.breakerClass !== "continuity_profile" ||
            breaker.state !== "closed" ||
            breaker.revision !== input.expectedContinuityBreakerRevision ||
            breaker.providerExecutionProfileDigest !==
              binding.providerExecutionProfileDigest ||
            breaker.continuityProfileDigest !==
              input.expectedContinuityProfileDigest
          ) {
            fail("continuity_breaker_not_current");
          }
          continuityBinding = binding;
        }

        if (isFileNode) {
          if (!availabilityBinding || semanticBinding || !fileBinding) {
            fail("provider_file_fence_binding_incomplete");
          }
          if (
            availabilityGate?.credentialProfileKey !==
              frozenProviderFilesLifecycleProfile.credentialProfileKey ||
            availabilityGate.projectKeyDigest !==
              frozenProviderFilesLifecycleProfile.projectKeyDigest
          ) {
            fail("provider_file_fence_identity_mismatch");
          }
        } else if (isBatchNode) {
          if (!availabilityBinding || semanticBinding || !batchBinding) {
            fail("provider_batch_fence_binding_incomplete");
          }
          if (
            availabilityGate?.credentialProfileKey !==
              frozenProviderBatchReconciliationProfile.credentialProfileKey ||
            availabilityGate.projectKeyDigest !==
              frozenProviderBatchReconciliationProfile.projectKeyDigest
          ) {
            fail("provider_batch_fence_identity_mismatch");
          }
        } else {
          if (
            (availabilityBinding === undefined) !==
            (semanticBinding === undefined)
          ) {
            fail("provider_fence_binding_incomplete");
          }
          if (
            availabilityGate &&
            semanticBreaker &&
            (availabilityGate.credentialProfileKey !==
              semanticBreaker.credentialProfileKey ||
              availabilityGate.projectKeyDigest !==
                semanticBreaker.projectKeyDigest)
          ) {
            fail("provider_fence_identity_mismatch");
          }
        }

        const [registeredCountedGenerationBinding] = await transaction
          .select()
          .from(providerCountedGenerationBindings)
          .where(
            and(
              eq(
                providerCountedGenerationBindings.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerCountedGenerationBindings.graphId, input.graphId),
              eq(providerCountedGenerationBindings.nodeId, input.nodeId),
            ),
          )
          .limit(1);
        let countedGenerationBinding:
          typeof providerCountedGenerationBindings.$inferSelect | undefined;
        if (registeredCountedGenerationBinding) {
          if (
            input.expectedCountReconciliationBreakerRevision === undefined ||
            input.expectedCountedGenerationBundleDigest === undefined
          ) {
            fail("count_reconciliation_breaker_revision_required");
          }
          if (
            registeredCountedGenerationBinding.observedRevision !==
              input.expectedCountReconciliationBreakerRevision ||
            registeredCountedGenerationBinding.bundleDigest !==
              input.expectedCountedGenerationBundleDigest ||
            registeredCountedGenerationBinding.generationProjectionDigest !==
              node.projectionHash ||
            registeredCountedGenerationBinding.providerExecutionProfileDigest !==
              input.expectedProviderExecutionProfileDigest
          ) {
            fail("count_reconciliation_breaker_revision_stale");
          }
          await transaction.execute(sql`
            select breaker_id
            from provider_count_reconciliation_breakers
            where fixture_namespace = ${options.fixtureNamespace}
              and breaker_id = ${registeredCountedGenerationBinding.breakerId}
            for update
          `);
          const [countBreaker] = await transaction
            .select()
            .from(providerCountReconciliationBreakers)
            .where(
              and(
                eq(
                  providerCountReconciliationBreakers.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(
                  providerCountReconciliationBreakers.breakerId,
                  registeredCountedGenerationBinding.breakerId,
                ),
              ),
            )
            .limit(1);
          if (
            !countBreaker ||
            countBreaker.state !== "closed" ||
            countBreaker.revision !==
              input.expectedCountReconciliationBreakerRevision ||
            countBreaker.providerExecutionProfileDigest !==
              registeredCountedGenerationBinding.providerExecutionProfileDigest ||
            !semanticBreaker ||
            countBreaker.credentialProfileKey !==
              semanticBreaker.credentialProfileKey ||
            countBreaker.projectKeyDigest !== semanticBreaker.projectKeyDigest
          ) {
            fail("count_reconciliation_breaker_not_current");
          }
          countedGenerationBinding = registeredCountedGenerationBinding;
        } else if (
          input.expectedCountReconciliationBreakerRevision !== undefined ||
          input.expectedCountedGenerationBundleDigest !== undefined
        ) {
          fail("counted_generation_binding_missing");
        }

        if (node.branchGroupKey !== null) {
          const [branch] = await transaction
            .select()
            .from(providerOperationBranches)
            .where(
              and(
                eq(
                  providerOperationBranches.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(providerOperationBranches.graphId, input.graphId),
                eq(
                  providerOperationBranches.branchGroupKey,
                  node.branchGroupKey,
                ),
              ),
            )
            .limit(1);
          if (
            !branch ||
            branch.selectedNodeId !== node.nodeId ||
            !["primary_selected", "fallback_selected"].includes(branch.state)
          ) {
            fail("branch_not_selected");
          }
          if (
            input.expectedBranchVersion === undefined ||
            branch.version !== input.expectedBranchVersion
          ) {
            fail("branch_revision_stale");
          }
        } else if (input.expectedBranchVersion !== undefined) {
          fail("branch_revision_unexpected");
        }

        if (node.predecessorNodeId !== null) {
          const [predecessor] = await transaction
            .select()
            .from(providerExposureAttempts)
            .where(
              and(
                eq(
                  providerExposureAttempts.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(providerExposureAttempts.graphId, input.graphId),
                eq(providerExposureAttempts.nodeId, node.predecessorNodeId),
              ),
            )
            .limit(1);
          if (
            node.allowedPredecessorOutcome === "validated_fit" ||
            node.allowedPredecessorOutcome === "validated_over_limit"
          ) {
            const [admissionReceipt] = await transaction
              .select()
              .from(providerCountAdmissionReceipts)
              .where(
                and(
                  eq(
                    providerCountAdmissionReceipts.fixtureNamespace,
                    options.fixtureNamespace,
                  ),
                  eq(providerCountAdmissionReceipts.graphId, input.graphId),
                  eq(
                    providerCountAdmissionReceipts.selectedNodeId,
                    node.nodeId,
                  ),
                  eq(
                    providerCountAdmissionReceipts.fitDecision,
                    node.allowedPredecessorOutcome,
                  ),
                ),
              )
              .limit(1);
            if (
              !predecessor ||
              predecessor.validationOutcome !== "validated" ||
              predecessor.validationOutcomeCode !== "validated_count" ||
              !admissionReceipt ||
              admissionReceipt.countAttemptId !== predecessor.attemptId
            ) {
              fail("predecessor_outcome_mismatch");
            }
          } else if (
            !predecessor ||
            predecessor.validationOutcome !== "validated" ||
            predecessor.validationOutcomeCode !== node.allowedPredecessorOutcome
          ) {
            fail("predecessor_outcome_mismatch");
          }
        }

        await transaction.execute(sql`
          select reservation_id
          from provider_budget_reservations
          where fixture_namespace = ${options.fixtureNamespace}
            and graph_id = ${input.graphId}
          for update
        `);
        const [reservation] = await transaction
          .select()
          .from(providerBudgetReservations)
          .where(
            and(
              eq(
                providerBudgetReservations.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerBudgetReservations.graphId, input.graphId),
            ),
          )
          .limit(1);
        if (!reservation) fail("budget_reservation_missing");
        if (reservation.revision !== input.expectedBudgetRevision) {
          fail("budget_revision_stale");
        }
        if (reservation.state !== "reserved") {
          fail("budget_reservation_not_current");
        }
        if (
          reservation.committedInputTokens + node.worstCaseInputTokens >
            reservation.reservedInputTokens ||
          reservation.committedOutputTokens + node.worstCaseOutputTokens >
            reservation.reservedOutputTokens ||
          reservation.committedNanoUsd + node.worstCaseNanoUsd >
            reservation.reservedNanoUsd
        ) {
          fail("budget_reservation_insufficient");
        }

        await transaction
          .update(providerBudgetReservations)
          .set({
            committedInputTokens:
              reservation.committedInputTokens + node.worstCaseInputTokens,
            committedOutputTokens:
              reservation.committedOutputTokens + node.worstCaseOutputTokens,
            committedNanoUsd:
              reservation.committedNanoUsd + node.worstCaseNanoUsd,
            revision: reservation.revision + 1,
            updatedAt: now(),
          })
          .where(
            and(
              eq(
                providerBudgetReservations.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(
                providerBudgetReservations.reservationId,
                reservation.reservationId,
              ),
              eq(providerBudgetReservations.revision, reservation.revision),
            ),
          );

        const [nodeBudget] = await transaction
          .select()
          .from(providerNodeBudgetTruth)
          .where(
            and(
              eq(
                providerNodeBudgetTruth.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerNodeBudgetTruth.graphId, input.graphId),
              eq(providerNodeBudgetTruth.nodeId, input.nodeId),
            ),
          )
          .limit(1);
        if (nodeBudget) {
          if (
            nodeBudget.state !== "reserved" ||
            nodeBudget.costPosture !== "reserved"
          ) {
            fail("node_budget_not_dispatchable");
          }
          await transaction
            .update(providerNodeBudgetTruth)
            .set({
              state: "committed",
              revision: nodeBudget.revision + 1,
              updatedAt: now(),
            })
            .where(
              and(
                eq(providerNodeBudgetTruth.nodeId, nodeBudget.nodeId),
                eq(providerNodeBudgetTruth.revision, nodeBudget.revision),
              ),
            );
        }

        const [attempt] = await transaction
          .insert(providerExposureAttempts)
          .values({
            attemptId: createId(),
            graphId: input.graphId,
            nodeId: input.nodeId,
            clientRequestId: createId(),
            availabilityGateId: availabilityBinding?.gateId ?? null,
            availabilityRevision: availabilityBinding?.observedRevision ?? null,
            semanticBreakerId: semanticBinding?.breakerId ?? null,
            qualificationEpochId: semanticBreaker?.qualificationEpochId ?? null,
            semanticBreakerRevision: semanticBinding?.observedRevision ?? null,
            providerExecutionProfileDigest:
              semanticBinding?.providerExecutionProfileDigest ?? null,
            continuityBreakerId: continuityBinding?.breakerId ?? null,
            continuityBreakerRevision:
              continuityBinding?.observedRevision ?? null,
            continuityProfileDigest:
              continuityBinding?.continuityProfileDigest ?? null,
            providerFilesLifecycleProfileDigest:
              fileBinding?.lifecycleProfileDigest ?? null,
            providerBatchReconciliationProfileDigest:
              batchBinding?.reconciliationProfileDigest ?? null,
            countReconciliationBreakerId:
              countedGenerationBinding?.breakerId ?? null,
            countReconciliationBreakerRevision:
              countedGenerationBinding?.observedRevision ?? null,
            countedGenerationBundleDigest:
              countedGenerationBinding?.bundleDigest ?? null,
            providerOutcome: "dispatched",
            validationOutcome: "pending",
            publicationOutcome: "withheld",
            dispatchedAt: now(),
            fixtureNamespace: options.fixtureNamespace,
          })
          .returning();
        if (!attempt) fail("dispatch_write_failed");
        return {
          disposition: "dispatched" as const,
          receipt: receiptFromRow(attempt),
        };
      });
    },

    async beginProviderDispatch(input: BeginProviderDispatchInput) {
      if (
        input.expectedContinuityBreakerRevision !== undefined ||
        input.expectedContinuityProfileDigest !== undefined ||
        input.expectedProviderFilesLifecycleProfileDigest !== undefined
      ) {
        fail("continuity_runtime_not_enabled");
      }
      if (
        !positiveSafeInteger.safeParse(input.expectedAvailabilityRevision)
          .success ||
        !positiveSafeInteger.safeParse(input.expectedSemanticBreakerRevision)
          .success ||
        !digestSchema.safeParse(input.expectedProviderExecutionProfileDigest)
          .success ||
        (input.expectedCountReconciliationBreakerRevision !== undefined &&
          !positiveSafeInteger.safeParse(
            input.expectedCountReconciliationBreakerRevision,
          ).success) ||
        (input.expectedCountedGenerationBundleDigest !== undefined &&
          !digestSchema.safeParse(input.expectedCountedGenerationBundleDigest)
            .success) ||
        (input.expectedCountReconciliationBreakerRevision === undefined) !==
          (input.expectedCountedGenerationBundleDigest === undefined)
      ) {
        fail("provider_fence_revision_invalid");
      }
      let frozen: ReturnType<typeof freezeProviderExecutionProfile>;
      try {
        frozen = freezeProviderExecutionProfile(input.providerExecutionProfile);
      } catch {
        fail("provider_execution_profile_invalid");
      }
      if (frozen.digest !== input.expectedProviderExecutionProfileDigest) {
        fail("provider_execution_profile_digest_mismatch");
      }
      return this.beginDispatch(input);
    },

    async recordProviderCompleted(
      input: Readonly<{
        attemptId: string;
        providerRequestId: string;
        usage: Readonly<{
          inputTokens: number;
          outputTokens: number;
          nanoUsd: number;
        }>;
        metadata?: ProviderResponseMetadata;
      }>,
    ) {
      if (
        !providerRequestIdSchema.safeParse(input.providerRequestId).success ||
        ![
          input.usage.inputTokens,
          input.usage.outputTokens,
          input.usage.nanoUsd,
        ].every((value) => Number.isSafeInteger(value) && value >= 0)
      ) {
        fail("provider_completion_invalid");
      }
      return options.database.transaction(async (transaction) => {
        await transaction.execute(sql`
          select attempt_id
          from provider_exposure_attempts
          where fixture_namespace = ${options.fixtureNamespace}
            and attempt_id = ${input.attemptId}
          for update
        `);
        const [attempt] = await transaction
          .select()
          .from(providerExposureAttempts)
          .where(
            and(
              eq(
                providerExposureAttempts.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerExposureAttempts.attemptId, input.attemptId),
            ),
          )
          .limit(1);
        if (!attempt) fail("attempt_not_found");
        if (attempt.providerOutcome !== "dispatched") {
          fail("provider_outcome_terminal");
        }

        await transaction.execute(sql`
          select reservation_id
          from provider_budget_reservations
          where fixture_namespace = ${options.fixtureNamespace}
            and graph_id = ${attempt.graphId}
          for update
        `);
        const [reservation] = await transaction
          .select()
          .from(providerBudgetReservations)
          .where(
            and(
              eq(
                providerBudgetReservations.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerBudgetReservations.graphId, attempt.graphId),
            ),
          )
          .limit(1);
        if (!reservation) fail("budget_reservation_missing");
        const nextActual = {
          input: reservation.actualInputTokens + input.usage.inputTokens,
          output: reservation.actualOutputTokens + input.usage.outputTokens,
          nanoUsd: reservation.actualNanoUsd + input.usage.nanoUsd,
        };
        const overrun =
          nextActual.input > reservation.reservedInputTokens ||
          nextActual.output > reservation.reservedOutputTokens ||
          nextActual.nanoUsd > reservation.reservedNanoUsd;

        await transaction
          .update(providerBudgetReservations)
          .set({
            actualInputTokens: nextActual.input,
            actualOutputTokens: nextActual.output,
            actualNanoUsd: nextActual.nanoUsd,
            state: overrun ? "overrun" : reservation.state,
            revision: reservation.revision + 1,
            updatedAt: now(),
          })
          .where(
            eq(
              providerBudgetReservations.reservationId,
              reservation.reservationId,
            ),
          );

        const [updated] = await transaction
          .update(providerExposureAttempts)
          .set({
            providerRequestId: input.providerRequestId,
            providerOutcome: "completed",
            actualInputTokens: input.usage.inputTokens,
            actualOutputTokens: input.usage.outputTokens,
            actualNanoUsd: input.usage.nanoUsd,
            ...providerMetadataValues(input.metadata),
            providerTerminalAt: now(),
          })
          .where(eq(providerExposureAttempts.attemptId, input.attemptId))
          .returning();
        if (!updated) fail("provider_completion_write_failed");
        return receiptFromRow(updated);
      });
    },

    async recordInputTokenCountCompleted(
      input: Readonly<{
        attemptId: string;
        projectionDigest: string;
        providerRequestId: string;
        responseObject: "response.input_tokens";
        inputTokens: number;
        metadata: ProviderResponseMetadata;
      }>,
    ) {
      if (
        !digestSchema.safeParse(input.projectionDigest).success ||
        !providerRequestIdSchema.safeParse(input.providerRequestId).success ||
        input.responseObject !== "response.input_tokens" ||
        !safeNonnegativeInteger.safeParse(input.inputTokens).success ||
        input.metadata.httpStatus < 200 ||
        input.metadata.httpStatus > 299
      ) {
        fail("input_token_count_completion_invalid");
      }
      const metadataValues = providerMetadataValues(input.metadata);
      return options.database.transaction(async (transaction) => {
        await transaction.execute(sql`
          select attempt_id
          from provider_exposure_attempts
          where fixture_namespace = ${options.fixtureNamespace}
            and attempt_id = ${input.attemptId}
          for update
        `);
        const [attempt] = await transaction
          .select()
          .from(providerExposureAttempts)
          .where(
            and(
              eq(
                providerExposureAttempts.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerExposureAttempts.attemptId, input.attemptId),
            ),
          )
          .limit(1);
        if (!attempt) fail("attempt_not_found");
        if (attempt.providerOutcome !== "dispatched") {
          fail("provider_outcome_terminal");
        }
        if (
          attempt.availabilityGateId === null ||
          attempt.availabilityRevision === null ||
          attempt.semanticBreakerId === null ||
          attempt.semanticBreakerRevision === null ||
          attempt.providerExecutionProfileDigest === null
        ) {
          fail("provider_fence_binding_incomplete");
        }

        const [node] = await transaction
          .select()
          .from(providerOperationNodes)
          .where(
            and(
              eq(
                providerOperationNodes.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerOperationNodes.graphId, attempt.graphId),
              eq(providerOperationNodes.nodeId, attempt.nodeId),
            ),
          )
          .limit(1);
        if (
          !node ||
          node.endpointClass !== "input_tokens" ||
          node.purpose !== "admission_count" ||
          node.projectionHash !== input.projectionDigest
        ) {
          fail("input_token_count_node_mismatch");
        }

        await transaction.execute(sql`
          select reservation_id
          from provider_budget_reservations
          where fixture_namespace = ${options.fixtureNamespace}
            and graph_id = ${attempt.graphId}
          for update
        `);
        const [reservation] = await transaction
          .select()
          .from(providerBudgetReservations)
          .where(
            and(
              eq(
                providerBudgetReservations.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerBudgetReservations.graphId, attempt.graphId),
            ),
          )
          .limit(1);
        if (!reservation || reservation.state !== "reserved") {
          fail("budget_reservation_not_current");
        }

        const [updated] = await transaction
          .update(providerExposureAttempts)
          .set({
            providerRequestId: input.providerRequestId,
            providerOutcome: "count_completed",
            validationOutcome: "validated",
            validationOutcomeCode: "validated_count",
            publicationOutcome: "withheld",
            ...metadataValues,
            providerTerminalAt: now(),
            validatedAt: now(),
          })
          .where(
            and(
              eq(providerExposureAttempts.attemptId, attempt.attemptId),
              eq(providerExposureAttempts.providerOutcome, "dispatched"),
            ),
          )
          .returning();
        if (!updated) fail("provider_completion_write_failed");

        await transaction.insert(providerInputTokenCountReceipts).values({
          attemptId: attempt.attemptId,
          projectionDigest: input.projectionDigest,
          providerExecutionProfileDigest:
            attempt.providerExecutionProfileDigest,
          availabilityGateId: attempt.availabilityGateId,
          observedAvailabilityRevision: attempt.availabilityRevision,
          semanticBreakerId: attempt.semanticBreakerId,
          observedSemanticRevision: attempt.semanticBreakerRevision,
          receiptVersion: "provider_input_token_count_receipt.v1",
          responseObject: input.responseObject,
          inputTokens: input.inputTokens,
          providerRequestId: input.providerRequestId,
          clientRequestId: attempt.clientRequestId,
          providerHttpStatus: input.metadata.httpStatus,
          metadataDigest: contentFreeCanonicalDigest(
            "emorapy.provider_input_token_count_metadata.v1",
            input.metadata,
          ),
          fixtureNamespace: options.fixtureNamespace,
        });
        const [reconciliationSuccessor] = await transaction
          .select({ nodeId: providerOperationNodes.nodeId })
          .from(providerOperationNodes)
          .where(
            and(
              eq(
                providerOperationNodes.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerOperationNodes.graphId, attempt.graphId),
              eq(providerOperationNodes.predecessorNodeId, attempt.nodeId),
              eq(providerOperationNodes.purpose, "reconciliation_generation"),
            ),
          )
          .limit(1);
        await transaction
          .update(providerBudgetReservations)
          .set({
            state: reconciliationSuccessor ? "reserved" : "retained_unknown",
            revision: reservation.revision + 1,
            updatedAt: now(),
          })
          .where(
            and(
              eq(
                providerBudgetReservations.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(
                providerBudgetReservations.reservationId,
                reservation.reservationId,
              ),
              eq(providerBudgetReservations.revision, reservation.revision),
            ),
          );
        await transaction
          .update(providerNodeBudgetTruth)
          .set({
            state: "retained_unknown",
            costPosture: "retained_unknown",
            revision: sql`${providerNodeBudgetTruth.revision} + 1`,
            updatedAt: now(),
          })
          .where(
            and(
              eq(
                providerNodeBudgetTruth.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerNodeBudgetTruth.graphId, attempt.graphId),
              eq(providerNodeBudgetTruth.nodeId, attempt.nodeId),
              eq(providerNodeBudgetTruth.state, "committed"),
              eq(providerNodeBudgetTruth.costPosture, "reserved"),
            ),
          );
        return receiptFromRow(updated);
      });
    },

    async recordProviderFailed(
      input: Readonly<{
        attemptId: string;
        failureClass: string;
        providerRequestId?: string;
        metadata?: ProviderResponseMetadata;
      }>,
    ) {
      if (!contentSafeCodeSchema.safeParse(input.failureClass).success) {
        fail("provider_failure_invalid");
      }
      if (
        input.providerRequestId !== undefined &&
        !providerRequestIdSchema.safeParse(input.providerRequestId).success
      ) {
        fail("provider_failure_invalid");
      }
      return options.database.transaction(async (transaction) => {
        await transaction.execute(sql`
          select attempt_id
          from provider_exposure_attempts
          where fixture_namespace = ${options.fixtureNamespace}
            and attempt_id = ${input.attemptId}
          for update
        `);
        const [attempt] = await transaction
          .select()
          .from(providerExposureAttempts)
          .where(
            and(
              eq(
                providerExposureAttempts.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerExposureAttempts.attemptId, input.attemptId),
            ),
          )
          .limit(1);
        if (!attempt || attempt.providerOutcome !== "dispatched") {
          fail("provider_outcome_terminal");
        }
        const [node] = await transaction
          .select({ endpointClass: providerOperationNodes.endpointClass })
          .from(providerOperationNodes)
          .where(
            and(
              eq(
                providerOperationNodes.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerOperationNodes.graphId, attempt.graphId),
              eq(providerOperationNodes.nodeId, attempt.nodeId),
            ),
          )
          .limit(1);
        if (!node) fail("operation_node_not_found");

        const [updated] = await transaction
          .update(providerExposureAttempts)
          .set({
            providerRequestId: input.providerRequestId ?? null,
            providerOutcome: "failed",
            validationOutcome: "rejected",
            validationOutcomeCode: input.failureClass,
            failureClass: input.failureClass,
            ...providerMetadataValues(input.metadata),
            providerTerminalAt: now(),
            validatedAt: now(),
          })
          .where(
            and(
              eq(providerExposureAttempts.attemptId, input.attemptId),
              eq(providerExposureAttempts.providerOutcome, "dispatched"),
            ),
          )
          .returning();
        if (!updated) fail("provider_outcome_terminal");

        if (node.endpointClass === "input_tokens") {
          await transaction.execute(sql`
            select reservation_id
            from provider_budget_reservations
            where fixture_namespace = ${options.fixtureNamespace}
              and graph_id = ${attempt.graphId}
            for update
          `);
          const [retained] = await transaction
            .update(providerBudgetReservations)
            .set({
              state: "retained_unknown",
              revision: sql`${providerBudgetReservations.revision} + 1`,
              updatedAt: now(),
            })
            .where(
              and(
                eq(
                  providerBudgetReservations.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(providerBudgetReservations.graphId, attempt.graphId),
                eq(providerBudgetReservations.state, "reserved"),
              ),
            )
            .returning({
              reservationId: providerBudgetReservations.reservationId,
            });
          if (!retained) fail("budget_reservation_not_current");
          await transaction
            .update(providerNodeBudgetTruth)
            .set({
              state: "retained_unknown",
              costPosture: "retained_unknown",
              revision: sql`${providerNodeBudgetTruth.revision} + 1`,
              updatedAt: now(),
            })
            .where(
              and(
                eq(
                  providerNodeBudgetTruth.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(providerNodeBudgetTruth.graphId, attempt.graphId),
                eq(providerNodeBudgetTruth.nodeId, attempt.nodeId),
                eq(providerNodeBudgetTruth.state, "committed"),
              ),
            );
        }
        return receiptFromRow(updated);
      });
    },

    async recordProviderInvalidResponse(
      input: Readonly<{
        attemptId: string;
        providerRequestId?: string;
        metadata?: ProviderResponseMetadata;
      }>,
    ) {
      if (
        input.providerRequestId !== undefined &&
        !providerRequestIdSchema.safeParse(input.providerRequestId).success
      ) {
        fail("provider_failure_invalid");
      }
      return options.database.transaction(async (transaction) => {
        await transaction.execute(sql`
          select attempt_id
          from provider_exposure_attempts
          where fixture_namespace = ${options.fixtureNamespace}
            and attempt_id = ${input.attemptId}
          for update
        `);
        const [attempt] = await transaction
          .select()
          .from(providerExposureAttempts)
          .where(
            and(
              eq(
                providerExposureAttempts.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerExposureAttempts.attemptId, input.attemptId),
            ),
          )
          .limit(1);
        if (!attempt) fail("attempt_not_found");
        if (attempt.providerOutcome !== "dispatched") {
          fail("provider_outcome_terminal");
        }
        if (
          attempt.semanticBreakerId === null ||
          attempt.semanticBreakerRevision === null ||
          attempt.providerExecutionProfileDigest === null
        ) {
          fail("semantic_binding_missing");
        }
        await transaction.execute(sql`
          select breaker_id
          from provider_semantic_breakers
          where fixture_namespace = ${options.fixtureNamespace}
            and breaker_id = ${attempt.semanticBreakerId}
          for update
        `);
        const [breaker] = await transaction
          .select()
          .from(providerSemanticBreakers)
          .where(
            and(
              eq(
                providerSemanticBreakers.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerSemanticBreakers.breakerId, attempt.semanticBreakerId),
            ),
          )
          .limit(1);
        if (!breaker) fail("semantic_breaker_missing");

        let validationOutcomeCode = "semantic_breaker_open_after_dispatch";
        if (
          breaker.breakerClass === "base_transport" &&
          breaker.continuityProfileDigest === null &&
          breaker.state === "closed" &&
          breaker.revision === attempt.semanticBreakerRevision &&
          breaker.providerExecutionProfileDigest ===
            attempt.providerExecutionProfileDigest
        ) {
          validationOutcomeCode = "provider_invalid_response";
          const [opened] = await transaction
            .update(providerSemanticBreakers)
            .set({
              state: "open",
              revision: breaker.revision + 1,
              reasonCode: validationOutcomeCode,
              decisionDigest: contentFreeCanonicalDigest(
                "emorapy.semantic_breaker_invalid_response.v1",
                {
                  attemptId: attempt.attemptId,
                  breakerId: breaker.breakerId,
                  observedRevision: breaker.revision,
                  providerExecutionProfileDigest:
                    attempt.providerExecutionProfileDigest,
                },
              ),
              updatedAt: now(),
            })
            .where(
              and(
                eq(
                  providerSemanticBreakers.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(providerSemanticBreakers.breakerId, breaker.breakerId),
                eq(providerSemanticBreakers.state, "closed"),
                eq(providerSemanticBreakers.revision, breaker.revision),
              ),
            )
            .returning({ breakerId: providerSemanticBreakers.breakerId });
          if (!opened) fail("semantic_breaker_revision_stale");
        }

        const [updated] = await transaction
          .update(providerExposureAttempts)
          .set({
            providerRequestId: input.providerRequestId ?? null,
            providerOutcome: "failed",
            validationOutcome: "rejected",
            validationOutcomeCode,
            failureClass: "provider_invalid_response",
            ...providerMetadataValues(input.metadata),
            providerTerminalAt: now(),
            validatedAt: now(),
          })
          .where(eq(providerExposureAttempts.attemptId, input.attemptId))
          .returning();
        if (!updated) fail("provider_failure_write_failed");
        return receiptFromRow(updated);
      });
    },

    async recoverDispatchedAttempt(
      input: Readonly<{
        attemptId: string;
        failureClass: string;
      }>,
    ) {
      if (!contentSafeCodeSchema.safeParse(input.failureClass).success) {
        fail("delivery_unknown_invalid");
      }
      return options.database.transaction(async (transaction) => {
        const [updated] = await transaction
          .update(providerExposureAttempts)
          .set({
            providerOutcome: "delivery_unknown",
            validationOutcome: "rejected",
            validationOutcomeCode: input.failureClass,
            failureClass: input.failureClass,
            providerTerminalAt: now(),
            validatedAt: now(),
          })
          .where(
            and(
              eq(
                providerExposureAttempts.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerExposureAttempts.attemptId, input.attemptId),
              eq(providerExposureAttempts.providerOutcome, "dispatched"),
            ),
          )
          .returning();
        if (!updated) fail("provider_outcome_terminal");
        await transaction
          .update(providerBudgetReservations)
          .set({
            state: "retained_unknown",
            revision: sql`${providerBudgetReservations.revision} + 1`,
            updatedAt: now(),
          })
          .where(
            and(
              eq(
                providerBudgetReservations.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerBudgetReservations.graphId, updated.graphId),
            ),
          );
        await transaction
          .update(providerNodeBudgetTruth)
          .set({
            state: "retained_unknown",
            costPosture: "retained_unknown",
            revision: sql`${providerNodeBudgetTruth.revision} + 1`,
            updatedAt: now(),
          })
          .where(
            and(
              eq(
                providerNodeBudgetTruth.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerNodeBudgetTruth.graphId, updated.graphId),
              eq(providerNodeBudgetTruth.nodeId, updated.nodeId),
              eq(providerNodeBudgetTruth.state, "committed"),
            ),
          );
        return receiptFromRow(updated);
      });
    },

    async recordValidation(
      input: Readonly<{
        attemptId: string;
        decision: "validated" | "rejected";
        outcomeCode:
          "validated" | "validated_fit" | "validated_over_limit" | string;
      }>,
    ) {
      if (!contentSafeCodeSchema.safeParse(input.outcomeCode).success) {
        fail("validation_outcome_invalid");
      }
      return options.database.transaction(async (transaction) => {
        await transaction.execute(sql`
          select attempt_id
          from provider_exposure_attempts
          where fixture_namespace = ${options.fixtureNamespace}
            and attempt_id = ${input.attemptId}
          for update
        `);
        const [attempt] = await transaction
          .select()
          .from(providerExposureAttempts)
          .where(
            and(
              eq(
                providerExposureAttempts.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerExposureAttempts.attemptId, input.attemptId),
            ),
          )
          .limit(1);
        if (!attempt) fail("attempt_not_found");
        if (attempt.providerOutcome !== "completed") {
          fail("provider_completion_required");
        }
        if (attempt.validationOutcome !== "pending") {
          fail("validation_outcome_terminal");
        }
        if (attempt.semanticBreakerId !== null) {
          fail("semantic_validation_required");
        }

        await transaction.execute(sql`
          select reservation_id
          from provider_budget_reservations
          where fixture_namespace = ${options.fixtureNamespace}
            and graph_id = ${attempt.graphId}
          for update
        `);
        const [reservation] = await transaction
          .select({ state: providerBudgetReservations.state })
          .from(providerBudgetReservations)
          .where(
            and(
              eq(
                providerBudgetReservations.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerBudgetReservations.graphId, attempt.graphId),
            ),
          )
          .limit(1);
        if (
          input.decision === "validated" &&
          (!reservation || reservation.state !== "reserved")
        ) {
          fail("budget_not_publishable");
        }

        const [updated] = await transaction
          .update(providerExposureAttempts)
          .set({
            validationOutcome: input.decision,
            validationOutcomeCode: input.outcomeCode,
            validatedAt: now(),
          })
          .where(
            and(
              eq(providerExposureAttempts.attemptId, input.attemptId),
              eq(providerExposureAttempts.validationOutcome, "pending"),
            ),
          )
          .returning();
        if (!updated) fail("validation_outcome_terminal");
        return receiptFromRow(updated);
      });
    },

    async recordSemanticValidation(
      rawInput: Readonly<{
        attemptId: string;
        providerExecutionProfile: ProviderExecutionProfile;
        semanticEvidence: ProviderSemanticEvidence;
      }>,
    ) {
      const evidence = providerSemanticEvidenceSchema.safeParse(
        rawInput.semanticEvidence,
      );
      if (!evidence.success) fail("semantic_evidence_invalid");
      let frozen: ReturnType<typeof freezeProviderExecutionProfile>;
      try {
        frozen = freezeProviderExecutionProfile(
          rawInput.providerExecutionProfile,
        );
      } catch {
        fail("provider_execution_profile_invalid");
      }

      return options.database.transaction(async (transaction) => {
        await transaction.execute(sql`
          select attempt_id
          from provider_exposure_attempts
          where fixture_namespace = ${options.fixtureNamespace}
            and attempt_id = ${rawInput.attemptId}
          for update
        `);
        const [attempt] = await transaction
          .select()
          .from(providerExposureAttempts)
          .where(
            and(
              eq(
                providerExposureAttempts.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerExposureAttempts.attemptId, rawInput.attemptId),
            ),
          )
          .limit(1);
        if (!attempt) fail("attempt_not_found");
        if (attempt.providerOutcome !== "completed") {
          fail("provider_completion_required");
        }
        if (attempt.validationOutcome !== "pending") {
          fail("validation_outcome_terminal");
        }
        if (
          attempt.semanticBreakerId === null ||
          attempt.semanticBreakerRevision === null ||
          attempt.providerExecutionProfileDigest === null
        ) {
          fail("semantic_binding_missing");
        }
        if (attempt.continuityBreakerId !== null) {
          fail("continuity_validation_required");
        }
        if (
          attempt.providerExecutionProfileDigest !== frozen.digest ||
          evidence.data.providerExecutionProfileDigest !== frozen.digest
        ) {
          fail("provider_execution_profile_digest_mismatch");
        }

        await transaction.execute(sql`
          select breaker_id
          from provider_semantic_breakers
          where fixture_namespace = ${options.fixtureNamespace}
            and breaker_id = ${attempt.semanticBreakerId}
          for update
        `);
        const [breaker] = await transaction
          .select()
          .from(providerSemanticBreakers)
          .where(
            and(
              eq(
                providerSemanticBreakers.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerSemanticBreakers.breakerId, attempt.semanticBreakerId),
            ),
          )
          .limit(1);
        if (!breaker) fail("semantic_breaker_missing");

        let result =
          attempt.actualInputTokens !== evidence.data.inputTokens ||
          attempt.actualOutputTokens !== evidence.data.outputTokens
            ? {
                decision: "rejected" as const,
                outcomeCode: "semantic_usage_receipt_mismatch",
              }
            : evaluateProviderSemanticEvidence(frozen.profile, evidence.data);
        let resultingBreakerRevision = breaker.revision;
        if (
          breaker.state !== "closed" ||
          breaker.revision !== attempt.semanticBreakerRevision ||
          breaker.providerExecutionProfileDigest !== frozen.digest
        ) {
          result = {
            decision: "rejected",
            outcomeCode: "semantic_breaker_open_after_dispatch",
          };
        } else if (result.decision === "rejected") {
          const decisionDigest = contentFreeCanonicalDigest(
            "emorapy.semantic_breaker_open.v1",
            {
              breakerId: breaker.breakerId,
              observedRevision: breaker.revision,
              outcomeCode: result.outcomeCode,
              providerExecutionProfileDigest: frozen.digest,
              semanticEvidenceDigest: contentFreeCanonicalDigest(
                "emorapy.provider_semantic_evidence.v1",
                evidence.data,
              ),
            },
          );
          const [opened] = await transaction
            .update(providerSemanticBreakers)
            .set({
              state: "open",
              revision: breaker.revision + 1,
              reasonCode: result.outcomeCode,
              decisionDigest,
              updatedAt: now(),
            })
            .where(
              and(
                eq(
                  providerSemanticBreakers.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(providerSemanticBreakers.breakerId, breaker.breakerId),
                eq(providerSemanticBreakers.state, "closed"),
                eq(providerSemanticBreakers.revision, breaker.revision),
              ),
            )
            .returning({ revision: providerSemanticBreakers.revision });
          if (!opened) fail("semantic_breaker_revision_stale");
          resultingBreakerRevision = opened.revision;
        }

        await transaction.insert(providerSemanticValidationReceipts).values({
          attemptId: attempt.attemptId,
          breakerId: attempt.semanticBreakerId,
          observedBreakerRevision: attempt.semanticBreakerRevision,
          resultingBreakerRevision,
          providerExecutionProfileDigest: frozen.digest,
          semanticEvidenceDigest: contentFreeCanonicalDigest(
            "emorapy.provider_semantic_evidence.v1",
            evidence.data,
          ),
          decision: result.decision,
          outcomeCode: result.outcomeCode,
          evidenceVersion: evidence.data.version,
          returnedModel: evidence.data.returnedModel,
          effectiveServiceTier: evidence.data.effectiveServiceTier,
          storeEvidence: evidence.data.store,
          conversationEvidence: evidence.data.conversation,
          previousResponseEvidence: evidence.data.previousResponseId,
          backgroundEvidence: evidence.data.background,
          truncationEvidence: evidence.data.truncation,
          reasoningContextEvidence: evidence.data.reasoningContext,
          reasoningModeEvidence: evidence.data.reasoningMode,
          reasoningEffortEvidence: evidence.data.reasoningEffort,
          reasoningSummaryEvidence: evidence.data.reasoningSummary,
          textVerbosityEvidence: evidence.data.textVerbosity,
          returnedToolsCount: evidence.data.returnedToolsCount,
          inputTokens: evidence.data.inputTokens,
          outputTokens: evidence.data.outputTokens,
          totalTokens: evidence.data.totalTokens,
          cachedInputTokens: evidence.data.cachedInputTokens,
          cacheWriteTokens: evidence.data.cacheWriteTokens,
          reasoningTokens: evidence.data.reasoningTokens,
          fixtureNamespace: options.fixtureNamespace,
        });

        const [updated] = await transaction
          .update(providerExposureAttempts)
          .set({
            validationOutcome: result.decision,
            validationOutcomeCode: result.outcomeCode,
            validatedAt: now(),
          })
          .where(
            and(
              eq(providerExposureAttempts.attemptId, attempt.attemptId),
              eq(providerExposureAttempts.validationOutcome, "pending"),
            ),
          )
          .returning();
        if (!updated) fail("validation_outcome_terminal");
        return receiptFromRow(updated);
      });
    },

    async recordContinuityValidation(
      rawInput: RecordProviderContinuityValidationInput,
    ) {
      return receiptFromRow(await recordContinuityValidation(rawInput));
    },
    async decideCountAssistedAdmission(
      input: Readonly<{
        graphId: string;
        branchGroupKey: string;
        expectedBranchVersion: number;
        admissionProfile: CountAssistedAdmissionProfile;
        preCountBounds: CountAssistedCandidateBounds;
        fallback?: Readonly<{
          projectionDigest: string;
          upperBoundInputTokens: number;
          reservedOutputTokens: number;
        }>;
      }>,
    ) {
      const frozenProfile = freezeCountAssistedAdmissionProfile(
        input.admissionProfile,
      );
      const preCountDecision = evaluateCountAssistedPreCountDecision(
        frozenProfile,
        input.preCountBounds,
      );
      if (preCountDecision.decision !== "count_required") {
        fail("count_admission_count_not_justified");
      }

      return options.database.transaction(async (transaction) => {
        await transaction.execute(sql`
          select branch_id
          from provider_operation_branches
          where fixture_namespace = ${options.fixtureNamespace}
            and graph_id = ${input.graphId}
            and branch_group_key = ${input.branchGroupKey}
          for update
        `);
        const [binding] = await transaction
          .select()
          .from(providerCountAdmissionBindings)
          .where(
            and(
              eq(
                providerCountAdmissionBindings.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerCountAdmissionBindings.graphId, input.graphId),
              eq(
                providerCountAdmissionBindings.branchGroupKey,
                input.branchGroupKey,
              ),
            ),
          )
          .limit(1);
        if (!binding) fail("count_admission_binding_missing");
        if (
          binding.admissionProfileDigest !== frozenProfile.digest ||
          binding.preCountDecisionDigest !== preCountDecision.decisionDigest ||
          binding.providerExecutionProfileDigest !==
            frozenProfile.profile.providerExecutionProfileDigest ||
          binding.reconciliationProfileDigest !==
            frozenProfile.profile.reconciliationProfileDigest ||
          binding.countExposureReserveNanoUsd !==
            frozenProfile.profile.countExposure.reserveNanoUsd
        ) {
          fail("count_admission_profile_identity_mismatch");
        }
        if (
          (binding.fallbackProjectionDigest === null) !==
            (input.fallback === undefined) ||
          (input.fallback !== undefined &&
            binding.fallbackProjectionDigest !==
              input.fallback.projectionDigest)
        ) {
          fail("count_admission_fallback_identity_mismatch");
        }

        const [existing] = await transaction
          .select()
          .from(providerCountAdmissionReceipts)
          .where(
            and(
              eq(
                providerCountAdmissionReceipts.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerCountAdmissionReceipts.bindingId, binding.bindingId),
            ),
          )
          .limit(1);
        if (existing) return existing;

        const [countAttempt] = await transaction
          .select()
          .from(providerExposureAttempts)
          .where(
            and(
              eq(
                providerExposureAttempts.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerExposureAttempts.graphId, input.graphId),
              eq(providerExposureAttempts.nodeId, binding.countNodeId),
            ),
          )
          .limit(1);
        if (
          !countAttempt ||
          countAttempt.providerOutcome !== "count_completed" ||
          countAttempt.validationOutcome !== "validated" ||
          countAttempt.validationOutcomeCode !== "validated_count"
        ) {
          fail("count_admission_count_not_validated");
        }
        const [countReceipt] = await transaction
          .select()
          .from(providerInputTokenCountReceipts)
          .where(
            and(
              eq(
                providerInputTokenCountReceipts.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(
                providerInputTokenCountReceipts.attemptId,
                countAttempt.attemptId,
              ),
            ),
          )
          .limit(1);
        if (!countReceipt) fail("count_admission_count_receipt_missing");

        const [countedBinding] = await transaction
          .select()
          .from(providerCountedGenerationBindings)
          .where(
            and(
              eq(
                providerCountedGenerationBindings.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerCountedGenerationBindings.graphId, input.graphId),
              eq(
                providerCountedGenerationBindings.nodeId,
                binding.primaryNodeId,
              ),
            ),
          )
          .limit(1);
        if (!countedBinding) fail("count_admission_counted_binding_missing");
        await transaction.execute(sql`
          select breaker_id
          from provider_count_reconciliation_breakers
          where fixture_namespace = ${options.fixtureNamespace}
            and breaker_id = ${countedBinding.breakerId}
          for update
        `);
        const [breaker] = await transaction
          .select()
          .from(providerCountReconciliationBreakers)
          .where(
            and(
              eq(
                providerCountReconciliationBreakers.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(
                providerCountReconciliationBreakers.breakerId,
                countedBinding.breakerId,
              ),
            ),
          )
          .limit(1);
        const [qualification] = await transaction
          .select()
          .from(providerCountReconciliationReceipts)
          .where(
            and(
              eq(
                providerCountReconciliationReceipts.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(
                providerCountReconciliationReceipts.evidenceDigest,
                binding.qualificationEvidenceDigest,
              ),
              eq(
                providerCountReconciliationReceipts.decision,
                "reconciled_equal",
              ),
            ),
          )
          .limit(1);
        if (
          !breaker ||
          breaker.state !== "closed" ||
          breaker.revision !== countedBinding.observedRevision ||
          breaker.providerExecutionProfileDigest !==
            binding.providerExecutionProfileDigest ||
          breaker.reconciliationProfileDigest !==
            binding.reconciliationProfileDigest ||
          !qualification ||
          qualification.resultingBreakerRevision !== breaker.revision
        ) {
          fail("count_admission_qualification_not_current");
        }

        const branchDecision = resolveCountAssistedBranchDecision(
          frozenProfile,
          {
            kind: "validated_count",
            countedInputTokens: countReceipt.inputTokens,
            reservedOutputTokens: input.preCountBounds.reservedOutputTokens,
            primaryProjectionDigest: binding.primaryProjectionDigest,
            ...(input.fallback ? { fallback: input.fallback } : {}),
          },
        );
        const selectedNodeId =
          branchDecision.branchState === "primary_selected"
            ? binding.primaryNodeId
            : branchDecision.branchState === "fallback_selected"
              ? binding.fallbackNodeId
              : null;
        if (
          branchDecision.selectedProjectionDigest !==
            (branchDecision.branchState === "primary_selected"
              ? binding.primaryProjectionDigest
              : branchDecision.branchState === "fallback_selected"
                ? binding.fallbackProjectionDigest
                : null) ||
          (branchDecision.branchState !== "terminated" && !selectedNodeId)
        ) {
          fail("count_admission_branch_identity_mismatch");
        }

        const [selectedBranch] = await transaction
          .update(providerOperationBranches)
          .set({
            state: branchDecision.branchState,
            selectedNodeId,
            version: input.expectedBranchVersion + 1,
            updatedAt: now(),
          })
          .where(
            and(
              eq(
                providerOperationBranches.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerOperationBranches.graphId, input.graphId),
              eq(
                providerOperationBranches.branchGroupKey,
                input.branchGroupKey,
              ),
              eq(providerOperationBranches.state, "pending"),
              eq(
                providerOperationBranches.version,
                input.expectedBranchVersion,
              ),
            ),
          )
          .returning();
        if (!selectedBranch) fail("branch_revision_stale");

        const releaseNodeIds = [
          binding.primaryNodeId,
          ...(binding.fallbackNodeId ? [binding.fallbackNodeId] : []),
        ].filter((nodeId) => nodeId !== selectedNodeId);
        for (const nodeId of releaseNodeIds) {
          await transaction
            .update(providerNodeBudgetTruth)
            .set({
              state: "released",
              costPosture: "released",
              revision: sql`${providerNodeBudgetTruth.revision} + 1`,
              updatedAt: now(),
            })
            .where(
              and(
                eq(
                  providerNodeBudgetTruth.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(providerNodeBudgetTruth.graphId, input.graphId),
                eq(providerNodeBudgetTruth.nodeId, nodeId),
                eq(providerNodeBudgetTruth.state, "reserved"),
              ),
            );
        }
        if (branchDecision.branchState === "terminated") {
          await transaction.execute(sql`
            select reservation_id
            from provider_budget_reservations
            where fixture_namespace = ${options.fixtureNamespace}
              and graph_id = ${input.graphId}
            for update
          `);
          const [reservation] = await transaction
            .select()
            .from(providerBudgetReservations)
            .where(
              and(
                eq(
                  providerBudgetReservations.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(providerBudgetReservations.graphId, input.graphId),
              ),
            )
            .limit(1);
          if (!reservation || reservation.state !== "reserved") {
            fail("budget_reservation_not_terminable");
          }
          const [retained] = await transaction
            .update(providerBudgetReservations)
            .set({
              state: "retained_unknown",
              revision: reservation.revision + 1,
              updatedAt: now(),
            })
            .where(
              and(
                eq(
                  providerBudgetReservations.reservationId,
                  reservation.reservationId,
                ),
                eq(providerBudgetReservations.revision, reservation.revision),
              ),
            )
            .returning({
              reservationId: providerBudgetReservations.reservationId,
            });
          if (!retained) fail("budget_reservation_revision_stale");
        }

        const primary = branchDecision.primary;
        if (!primary) fail("count_admission_primary_decision_missing");
        const [receipt] = await transaction
          .insert(providerCountAdmissionReceipts)
          .values({
            decisionId: createId(),
            bindingId: binding.bindingId,
            graphId: input.graphId,
            countAttemptId: countAttempt.attemptId,
            branchGroupKey: input.branchGroupKey,
            admissionProfileDigest: frozenProfile.digest,
            fitDecision: primary.decision,
            branchState: branchDecision.branchState,
            outcomeCode: branchDecision.outcomeCode,
            countedInputTokens: primary.countedInputTokens,
            reservedOutputTokens: primary.reservedOutputTokens,
            effectiveInputLimit: primary.effectiveInputLimit,
            pricingTierKey: primary.pricingTierKey,
            maximumCostNanoUsd: primary.maximumCostNanoUsd,
            selectedNodeId,
            selectedProjectionDigest: branchDecision.selectedProjectionDigest,
            decisionDigest: branchDecision.decisionDigest,
            fixtureNamespace: options.fixtureNamespace,
          })
          .returning();
        if (!receipt) fail("count_admission_receipt_write_failed");
        return receipt;
      });
    },

    async terminateCountAssistedAdmission(
      input: Readonly<{
        graphId: string;
        branchGroupKey: string;
        expectedBranchVersion: number;
        admissionProfile: CountAssistedAdmissionProfile;
      }>,
    ) {
      const frozenProfile = freezeCountAssistedAdmissionProfile(
        input.admissionProfile,
      );
      return options.database.transaction(async (transaction) => {
        await transaction.execute(sql`
          select branch_id
          from provider_operation_branches
          where fixture_namespace = ${options.fixtureNamespace}
            and graph_id = ${input.graphId}
            and branch_group_key = ${input.branchGroupKey}
          for update
        `);
        const [binding] = await transaction
          .select()
          .from(providerCountAdmissionBindings)
          .where(
            and(
              eq(
                providerCountAdmissionBindings.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerCountAdmissionBindings.graphId, input.graphId),
              eq(
                providerCountAdmissionBindings.branchGroupKey,
                input.branchGroupKey,
              ),
            ),
          )
          .limit(1);
        if (!binding) fail("count_admission_binding_missing");
        if (
          binding.admissionProfileDigest !== frozenProfile.digest ||
          binding.providerExecutionProfileDigest !==
            frozenProfile.profile.providerExecutionProfileDigest ||
          binding.reconciliationProfileDigest !==
            frozenProfile.profile.reconciliationProfileDigest ||
          binding.countExposureReserveNanoUsd !==
            frozenProfile.profile.countExposure.reserveNanoUsd
        ) {
          fail("count_admission_profile_identity_mismatch");
        }

        const [existing] = await transaction
          .select()
          .from(providerCountAdmissionReceipts)
          .where(
            and(
              eq(
                providerCountAdmissionReceipts.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerCountAdmissionReceipts.bindingId, binding.bindingId),
            ),
          )
          .limit(1);
        if (existing) {
          if (existing.branchState !== "terminated") {
            fail("count_admission_decision_terminal");
          }
          return existing;
        }

        const [countAttempt] = await transaction
          .select()
          .from(providerExposureAttempts)
          .where(
            and(
              eq(
                providerExposureAttempts.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerExposureAttempts.graphId, input.graphId),
              eq(providerExposureAttempts.nodeId, binding.countNodeId),
            ),
          )
          .limit(1);
        const [availabilityBinding] = await transaction
          .select()
          .from(providerOperationAvailabilityBindings)
          .where(
            and(
              eq(
                providerOperationAvailabilityBindings.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerOperationAvailabilityBindings.graphId, input.graphId),
              eq(
                providerOperationAvailabilityBindings.nodeId,
                binding.countNodeId,
              ),
            ),
          )
          .limit(1);
        if (!availabilityBinding) fail("count_admission_availability_missing");
        const [availabilityGate] = await transaction
          .select()
          .from(providerAvailabilityGates)
          .where(
            and(
              eq(
                providerAvailabilityGates.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerAvailabilityGates.gateId, availabilityBinding.gateId),
            ),
          )
          .limit(1);
        const [countedBinding] = await transaction
          .select()
          .from(providerCountedGenerationBindings)
          .where(
            and(
              eq(
                providerCountedGenerationBindings.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerCountedGenerationBindings.graphId, input.graphId),
              eq(
                providerCountedGenerationBindings.nodeId,
                binding.primaryNodeId,
              ),
            ),
          )
          .limit(1);
        if (!countedBinding) fail("count_admission_counted_binding_missing");
        const [countBreaker] = await transaction
          .select()
          .from(providerCountReconciliationBreakers)
          .where(
            and(
              eq(
                providerCountReconciliationBreakers.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(
                providerCountReconciliationBreakers.breakerId,
                countedBinding.breakerId,
              ),
            ),
          )
          .limit(1);
        if (!availabilityGate || !countBreaker) {
          fail("count_admission_termination_fence_missing");
        }

        const terminationKind =
          countAttempt?.providerOutcome === "delivery_unknown"
            ? ("count_delivery_unknown" as const)
            : countAttempt?.providerOutcome === "failed"
              ? ("count_unavailable" as const)
              : countBreaker.state !== "closed"
                ? ("count_breaker_blocked" as const)
                : availabilityGate.state !== "available" ||
                    (availabilityGate.notBefore !== null &&
                      availabilityGate.notBefore.getTime() > now().getTime())
                  ? ("count_unavailable" as const)
                  : availabilityGate.revision !==
                        availabilityBinding.observedRevision ||
                      countBreaker.revision !== countedBinding.observedRevision
                    ? ("count_stale" as const)
                    : null;
        if (terminationKind === null) {
          fail("count_admission_termination_not_justified");
        }
        const branchDecision = resolveCountAssistedBranchDecision(
          frozenProfile,
          { kind: terminationKind },
        );

        const [terminatedBranch] = await transaction
          .update(providerOperationBranches)
          .set({
            state: "terminated",
            selectedNodeId: null,
            version: input.expectedBranchVersion + 1,
            updatedAt: now(),
          })
          .where(
            and(
              eq(
                providerOperationBranches.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerOperationBranches.graphId, input.graphId),
              eq(
                providerOperationBranches.branchGroupKey,
                input.branchGroupKey,
              ),
              eq(providerOperationBranches.state, "pending"),
              eq(
                providerOperationBranches.version,
                input.expectedBranchVersion,
              ),
            ),
          )
          .returning();
        if (!terminatedBranch) fail("branch_revision_stale");

        for (const nodeId of [
          binding.primaryNodeId,
          ...(binding.fallbackNodeId ? [binding.fallbackNodeId] : []),
        ]) {
          await transaction
            .update(providerNodeBudgetTruth)
            .set({
              state: "released",
              costPosture: "released",
              revision: sql`${providerNodeBudgetTruth.revision} + 1`,
              updatedAt: now(),
            })
            .where(
              and(
                eq(
                  providerNodeBudgetTruth.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(providerNodeBudgetTruth.graphId, input.graphId),
                eq(providerNodeBudgetTruth.nodeId, nodeId),
                eq(providerNodeBudgetTruth.state, "reserved"),
              ),
            );
        }
        if (countAttempt === undefined) {
          await transaction
            .update(providerNodeBudgetTruth)
            .set({
              state: "released",
              costPosture: "released",
              revision: sql`${providerNodeBudgetTruth.revision} + 1`,
              updatedAt: now(),
            })
            .where(
              and(
                eq(
                  providerNodeBudgetTruth.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(providerNodeBudgetTruth.graphId, input.graphId),
                eq(providerNodeBudgetTruth.nodeId, binding.countNodeId),
                eq(providerNodeBudgetTruth.state, "reserved"),
              ),
            );
        } else {
          await transaction
            .update(providerNodeBudgetTruth)
            .set({
              state: "retained_unknown",
              costPosture: "retained_unknown",
              revision: sql`${providerNodeBudgetTruth.revision} + 1`,
              updatedAt: now(),
            })
            .where(
              and(
                eq(
                  providerNodeBudgetTruth.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(providerNodeBudgetTruth.graphId, input.graphId),
                eq(providerNodeBudgetTruth.nodeId, binding.countNodeId),
                eq(providerNodeBudgetTruth.state, "committed"),
              ),
            );
        }

        await transaction.execute(sql`
          select reservation_id
          from provider_budget_reservations
          where fixture_namespace = ${options.fixtureNamespace}
            and graph_id = ${input.graphId}
          for update
        `);
        const [reservation] = await transaction
          .select()
          .from(providerBudgetReservations)
          .where(
            and(
              eq(
                providerBudgetReservations.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerBudgetReservations.graphId, input.graphId),
            ),
          )
          .limit(1);
        if (!reservation) fail("budget_reservation_missing");
        if (!["reserved", "retained_unknown"].includes(reservation.state)) {
          fail("budget_reservation_not_terminable");
        }
        const nextReservationState = countAttempt
          ? "retained_unknown"
          : "released";
        await transaction
          .update(providerBudgetReservations)
          .set({
            state: nextReservationState,
            revision: reservation.revision + 1,
            updatedAt: now(),
          })
          .where(
            and(
              eq(
                providerBudgetReservations.reservationId,
                reservation.reservationId,
              ),
              eq(providerBudgetReservations.revision, reservation.revision),
            ),
          );

        const [receipt] = await transaction
          .insert(providerCountAdmissionReceipts)
          .values({
            decisionId: createId(),
            bindingId: binding.bindingId,
            graphId: input.graphId,
            countAttemptId: null,
            branchGroupKey: input.branchGroupKey,
            admissionProfileDigest: frozenProfile.digest,
            fitDecision: "not_evaluated",
            branchState: "terminated",
            outcomeCode: branchDecision.outcomeCode,
            countedInputTokens: null,
            reservedOutputTokens: null,
            effectiveInputLimit: null,
            pricingTierKey: null,
            maximumCostNanoUsd: null,
            selectedNodeId: null,
            selectedProjectionDigest: null,
            decisionDigest: branchDecision.decisionDigest,
            fixtureNamespace: options.fixtureNamespace,
          })
          .returning();
        if (!receipt) fail("count_admission_receipt_write_failed");
        return receipt;
      });
    },

    async recordCountToGenerationReconciliation(
      input: Readonly<{
        generationAttemptId: string;
        expectedBundleDigest: string;
      }>,
    ) {
      if (!digestSchema.safeParse(input.expectedBundleDigest).success) {
        fail("count_reconciliation_bundle_invalid");
      }
      return options.database.transaction(async (transaction) => {
        await transaction.execute(sql`
          select attempt_id
          from provider_exposure_attempts
          where fixture_namespace = ${options.fixtureNamespace}
            and attempt_id = ${input.generationAttemptId}
          for update
        `);
        const [generationAttempt] = await transaction
          .select()
          .from(providerExposureAttempts)
          .where(
            and(
              eq(
                providerExposureAttempts.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerExposureAttempts.attemptId, input.generationAttemptId),
            ),
          )
          .limit(1);
        if (!generationAttempt) fail("attempt_not_found");

        const [binding] = await transaction
          .select()
          .from(providerCountedGenerationBindings)
          .where(
            and(
              eq(
                providerCountedGenerationBindings.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(
                providerCountedGenerationBindings.graphId,
                generationAttempt.graphId,
              ),
              eq(
                providerCountedGenerationBindings.nodeId,
                generationAttempt.nodeId,
              ),
            ),
          )
          .limit(1);
        if (!binding) fail("counted_generation_binding_missing");
        if (
          binding.bundleDigest !== input.expectedBundleDigest ||
          generationAttempt.countReconciliationBreakerId !==
            binding.breakerId ||
          generationAttempt.countReconciliationBreakerRevision !==
            binding.observedRevision ||
          generationAttempt.countedGenerationBundleDigest !==
            binding.bundleDigest ||
          generationAttempt.providerExecutionProfileDigest !==
            binding.providerExecutionProfileDigest
        ) {
          fail("count_reconciliation_identity_mismatch");
        }

        const [existing] = await transaction
          .select()
          .from(providerCountReconciliationReceipts)
          .where(
            and(
              eq(
                providerCountReconciliationReceipts.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(
                providerCountReconciliationReceipts.generationAttemptId,
                generationAttempt.attemptId,
              ),
            ),
          )
          .limit(1);
        if (existing) {
          if (existing.bundleDigest !== input.expectedBundleDigest) {
            fail("count_reconciliation_identity_mismatch");
          }
          return existing;
        }

        if (
          generationAttempt.providerOutcome !== "completed" ||
          generationAttempt.validationOutcome !== "validated" ||
          generationAttempt.actualInputTokens === null
        ) {
          fail("count_reconciliation_generation_not_comparable");
        }
        const [generationEvidence] = await transaction
          .select()
          .from(providerSemanticValidationReceipts)
          .where(
            and(
              eq(
                providerSemanticValidationReceipts.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(
                providerSemanticValidationReceipts.attemptId,
                generationAttempt.attemptId,
              ),
            ),
          )
          .limit(1);
        if (
          !generationEvidence ||
          generationEvidence.decision !== "validated" ||
          generationEvidence.inputTokens !==
            generationAttempt.actualInputTokens ||
          generationEvidence.providerExecutionProfileDigest !==
            binding.providerExecutionProfileDigest
        ) {
          fail("count_reconciliation_generation_evidence_invalid");
        }

        const [countAttempt] = await transaction
          .select()
          .from(providerExposureAttempts)
          .where(
            and(
              eq(
                providerExposureAttempts.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerExposureAttempts.graphId, generationAttempt.graphId),
              eq(providerExposureAttempts.nodeId, binding.countNodeId),
            ),
          )
          .limit(1);
        if (
          !countAttempt ||
          countAttempt.providerOutcome !== "count_completed" ||
          countAttempt.validationOutcome !== "validated" ||
          countAttempt.validationOutcomeCode !== "validated_count"
        ) {
          fail("count_reconciliation_count_not_comparable");
        }
        const [countReceipt] = await transaction
          .select()
          .from(providerInputTokenCountReceipts)
          .where(
            and(
              eq(
                providerInputTokenCountReceipts.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(
                providerInputTokenCountReceipts.attemptId,
                countAttempt.attemptId,
              ),
            ),
          )
          .limit(1);
        if (
          !countReceipt ||
          countReceipt.projectionDigest !== binding.countProjectionDigest ||
          countReceipt.providerExecutionProfileDigest !==
            binding.providerExecutionProfileDigest
        ) {
          fail("count_reconciliation_count_evidence_invalid");
        }

        await transaction.execute(sql`
          select breaker_id
          from provider_count_reconciliation_breakers
          where fixture_namespace = ${options.fixtureNamespace}
            and breaker_id = ${binding.breakerId}
          for update
        `);
        const [breaker] = await transaction
          .select()
          .from(providerCountReconciliationBreakers)
          .where(
            and(
              eq(
                providerCountReconciliationBreakers.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(
                providerCountReconciliationBreakers.breakerId,
                binding.breakerId,
              ),
            ),
          )
          .limit(1);
        if (
          !breaker ||
          breaker.state !== "closed" ||
          breaker.revision !== binding.observedRevision ||
          breaker.providerExecutionProfileDigest !==
            binding.providerExecutionProfileDigest
        ) {
          fail("count_reconciliation_breaker_not_current");
        }

        const equal =
          countReceipt.inputTokens === generationAttempt.actualInputTokens;
        const decision = equal
          ? ("reconciled_equal" as const)
          : ("rejected_mismatch" as const);
        const outcomeCode = equal
          ? ("count_usage_equal" as const)
          : ("count_usage_mismatch" as const);
        const evidence = {
          receiptVersion: "provider_count_reconciliation_receipt.v1",
          graphId: generationAttempt.graphId,
          generationAttemptId: generationAttempt.attemptId,
          countAttemptId: countAttempt.attemptId,
          providerExecutionProfileDigest:
            binding.providerExecutionProfileDigest,
          bundleDigest: binding.bundleDigest,
          countProjectionDigest: binding.countProjectionDigest,
          generationProjectionDigest: binding.generationProjectionDigest,
          countedInputTokens: countReceipt.inputTokens,
          generatedInputTokens: generationAttempt.actualInputTokens,
          decision,
          outcomeCode,
        } as const;
        const evidenceDigest = contentFreeCanonicalDigest(
          "emorapy.provider_count_reconciliation_evidence.v1",
          evidence,
        );
        let resultingBreakerRevision = breaker.revision;
        if (!equal) {
          const [opened] = await transaction
            .update(providerCountReconciliationBreakers)
            .set({
              state: "open",
              revision: breaker.revision + 1,
              reasonCode: outcomeCode,
              decisionDigest: contentFreeCanonicalDigest(
                "emorapy.count_reconciliation_breaker_open.v1",
                {
                  breakerId: breaker.breakerId,
                  observedRevision: breaker.revision,
                  evidenceDigest,
                  outcomeCode,
                },
              ),
              updatedAt: now(),
            })
            .where(
              and(
                eq(
                  providerCountReconciliationBreakers.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(
                  providerCountReconciliationBreakers.breakerId,
                  breaker.breakerId,
                ),
                eq(providerCountReconciliationBreakers.state, "closed"),
                eq(
                  providerCountReconciliationBreakers.revision,
                  breaker.revision,
                ),
              ),
            )
            .returning({
              revision: providerCountReconciliationBreakers.revision,
            });
          if (!opened) fail("count_reconciliation_breaker_revision_stale");
          resultingBreakerRevision = opened.revision;
        }

        const [receipt] = await transaction
          .insert(providerCountReconciliationReceipts)
          .values({
            generationAttemptId: generationAttempt.attemptId,
            countAttemptId: countAttempt.attemptId,
            graphId: generationAttempt.graphId,
            breakerId: breaker.breakerId,
            observedBreakerRevision: binding.observedRevision,
            resultingBreakerRevision,
            providerExecutionProfileDigest:
              binding.providerExecutionProfileDigest,
            bundleDigest: binding.bundleDigest,
            countProjectionDigest: binding.countProjectionDigest,
            generationProjectionDigest: binding.generationProjectionDigest,
            receiptVersion: evidence.receiptVersion,
            decision,
            outcomeCode,
            countedInputTokens: countReceipt.inputTokens,
            generatedInputTokens: generationAttempt.actualInputTokens,
            evidenceDigest,
            fixtureNamespace: options.fixtureNamespace,
          })
          .returning();
        if (!receipt) fail("count_reconciliation_receipt_write_failed");
        return receipt;
      });
    },

    async settleCountAssistedGenerationBudget(
      input: Readonly<{
        generationAttemptId: string;
        admissionProfile: CountAssistedAdmissionProfile;
      }>,
    ) {
      const frozenProfile = freezeCountAssistedAdmissionProfile(
        input.admissionProfile,
      );
      return options.database.transaction(async (transaction) => {
        await transaction.execute(sql`
          select attempt_id
          from provider_exposure_attempts
          where fixture_namespace = ${options.fixtureNamespace}
            and attempt_id = ${input.generationAttemptId}
          for update
        `);
        const [attempt] = await transaction
          .select()
          .from(providerExposureAttempts)
          .where(
            and(
              eq(
                providerExposureAttempts.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerExposureAttempts.attemptId, input.generationAttemptId),
            ),
          )
          .limit(1);
        if (
          !attempt ||
          attempt.providerOutcome !== "completed" ||
          attempt.validationOutcome !== "validated"
        ) {
          fail("count_admission_generation_not_settleable");
        }
        const [binding] = await transaction
          .select()
          .from(providerCountAdmissionBindings)
          .where(
            and(
              eq(
                providerCountAdmissionBindings.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerCountAdmissionBindings.graphId, attempt.graphId),
              or(
                eq(
                  providerCountAdmissionBindings.primaryNodeId,
                  attempt.nodeId,
                ),
                eq(
                  providerCountAdmissionBindings.fallbackNodeId,
                  attempt.nodeId,
                ),
              ),
            ),
          )
          .limit(1);
        if (
          !binding ||
          binding.admissionProfileDigest !== frozenProfile.digest ||
          binding.providerExecutionProfileDigest !==
            frozenProfile.profile.providerExecutionProfileDigest ||
          binding.reconciliationProfileDigest !==
            frozenProfile.profile.reconciliationProfileDigest
        ) {
          fail("count_admission_profile_identity_mismatch");
        }
        const [admissionReceipt] = await transaction
          .select()
          .from(providerCountAdmissionReceipts)
          .where(
            and(
              eq(
                providerCountAdmissionReceipts.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerCountAdmissionReceipts.bindingId, binding.bindingId),
              eq(providerCountAdmissionReceipts.selectedNodeId, attempt.nodeId),
            ),
          )
          .limit(1);
        if (!admissionReceipt) fail("count_admission_receipt_missing");

        const [semanticReceipt] = await transaction
          .select()
          .from(providerSemanticValidationReceipts)
          .where(
            and(
              eq(
                providerSemanticValidationReceipts.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(
                providerSemanticValidationReceipts.attemptId,
                attempt.attemptId,
              ),
              eq(providerSemanticValidationReceipts.decision, "validated"),
            ),
          )
          .limit(1);
        if (
          !semanticReceipt ||
          semanticReceipt.providerExecutionProfileDigest !==
            binding.providerExecutionProfileDigest ||
          semanticReceipt.cachedInputTokens !== 0 ||
          semanticReceipt.cacheWriteTokens !== 0
        ) {
          fail("count_admission_generation_usage_invalid");
        }
        if (attempt.nodeId === binding.primaryNodeId) {
          const [reconciliation] = await transaction
            .select()
            .from(providerCountReconciliationReceipts)
            .where(
              and(
                eq(
                  providerCountReconciliationReceipts.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(
                  providerCountReconciliationReceipts.generationAttemptId,
                  attempt.attemptId,
                ),
                eq(
                  providerCountReconciliationReceipts.decision,
                  "reconciled_equal",
                ),
              ),
            )
            .limit(1);
          if (!reconciliation) {
            fail("count_admission_reconciliation_missing");
          }
        }

        const actual = calculateCountAssistedGenerationCostNanoUsd(
          frozenProfile,
          {
            inputTokens: semanticReceipt.inputTokens,
            outputTokens: semanticReceipt.outputTokens,
          },
        );
        await transaction.execute(sql`
          select node_id
          from provider_node_budget_truth
          where fixture_namespace = ${options.fixtureNamespace}
            and graph_id = ${attempt.graphId}
            and node_id = ${attempt.nodeId}
          for update
        `);
        const [nodeBudget] = await transaction
          .select()
          .from(providerNodeBudgetTruth)
          .where(
            and(
              eq(
                providerNodeBudgetTruth.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerNodeBudgetTruth.graphId, attempt.graphId),
              eq(providerNodeBudgetTruth.nodeId, attempt.nodeId),
            ),
          )
          .limit(1);
        if (!nodeBudget || nodeBudget.state !== "committed") {
          fail("node_budget_not_settleable");
        }
        const overrun =
          semanticReceipt.inputTokens > nodeBudget.reservedInputTokens ||
          semanticReceipt.outputTokens > nodeBudget.reservedOutputTokens ||
          actual.costNanoUsd > nodeBudget.reservedNanoUsd;
        const [settled] = await transaction
          .update(providerNodeBudgetTruth)
          .set({
            state: overrun ? "overrun" : "settled",
            costPosture: "actual_known",
            actualInputTokens: semanticReceipt.inputTokens,
            actualOutputTokens: semanticReceipt.outputTokens,
            actualNanoUsd: actual.costNanoUsd,
            revision: nodeBudget.revision + 1,
            updatedAt: now(),
          })
          .where(
            and(
              eq(providerNodeBudgetTruth.nodeId, nodeBudget.nodeId),
              eq(providerNodeBudgetTruth.revision, nodeBudget.revision),
            ),
          )
          .returning();
        if (!settled) fail("node_budget_revision_stale");

        const [reservation] = await transaction
          .select()
          .from(providerBudgetReservations)
          .where(
            and(
              eq(
                providerBudgetReservations.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerBudgetReservations.graphId, attempt.graphId),
            ),
          )
          .limit(1);
        if (!reservation || attempt.actualNanoUsd === null) {
          fail("budget_reservation_missing");
        }
        const canonicalActualNanoUsd =
          reservation.actualNanoUsd -
          attempt.actualNanoUsd +
          actual.costNanoUsd;
        await transaction
          .update(providerBudgetReservations)
          .set({
            actualNanoUsd: canonicalActualNanoUsd,
            state:
              overrun || canonicalActualNanoUsd > reservation.reservedNanoUsd
                ? "overrun"
                : "retained_unknown",
            revision: reservation.revision + 1,
            updatedAt: now(),
          })
          .where(
            eq(
              providerBudgetReservations.reservationId,
              reservation.reservationId,
            ),
          );
        return {
          ...settled,
          pricingTierKey: actual.pricingTierKey,
          graphBudgetState:
            overrun || canonicalActualNanoUsd > reservation.reservedNanoUsd
              ? ("overrun" as const)
              : ("retained_unknown" as const),
        };
      });
    },

    async publishValidatedAttempt(
      input: Readonly<{ attemptId: string }>,
      within?: ProviderOperationTransaction,
    ) {
      const publish = async (transaction: ProviderOperationTransaction) => {
        await transaction.execute(sql`
          select attempt_id
          from provider_exposure_attempts
          where fixture_namespace = ${options.fixtureNamespace}
            and attempt_id = ${input.attemptId}
          for update
        `);
        const [attempt] = await transaction
          .select()
          .from(providerExposureAttempts)
          .where(
            and(
              eq(
                providerExposureAttempts.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerExposureAttempts.attemptId, input.attemptId),
            ),
          )
          .limit(1);
        if (!attempt) fail("attempt_not_found");
        const [countAdmissionBinding] = await transaction
          .select({ bindingId: providerCountAdmissionBindings.bindingId })
          .from(providerCountAdmissionBindings)
          .where(
            and(
              eq(
                providerCountAdmissionBindings.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerCountAdmissionBindings.graphId, attempt.graphId),
              or(
                eq(
                  providerCountAdmissionBindings.primaryNodeId,
                  attempt.nodeId,
                ),
                eq(
                  providerCountAdmissionBindings.fallbackNodeId,
                  attempt.nodeId,
                ),
              ),
            ),
          )
          .limit(1);
        if (countAdmissionBinding) {
          fail("count_assisted_publication_not_authorized");
        }
        const [countedGenerationBinding] = await transaction
          .select({ nodeId: providerCountedGenerationBindings.nodeId })
          .from(providerCountedGenerationBindings)
          .where(
            and(
              eq(
                providerCountedGenerationBindings.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerCountedGenerationBindings.graphId, attempt.graphId),
              eq(providerCountedGenerationBindings.nodeId, attempt.nodeId),
            ),
          )
          .limit(1);
        if (countedGenerationBinding) {
          fail("count_assisted_publication_not_authorized");
        }
        if (
          attempt.semanticBreakerId !== null &&
          attempt.semanticBreakerRevision !== null &&
          attempt.providerExecutionProfileDigest !== null
        ) {
          await transaction.execute(sql`
            select breaker_id
            from provider_semantic_breakers
            where fixture_namespace = ${options.fixtureNamespace}
              and breaker_id = ${attempt.semanticBreakerId}
            for update
          `);
          const [breaker] = await transaction
            .select()
            .from(providerSemanticBreakers)
            .where(
              and(
                eq(
                  providerSemanticBreakers.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(
                  providerSemanticBreakers.breakerId,
                  attempt.semanticBreakerId,
                ),
              ),
            )
            .limit(1);
          if (
            !breaker ||
            breaker.breakerClass !== "base_transport" ||
            breaker.continuityProfileDigest !== null ||
            breaker.state !== "closed" ||
            breaker.revision !== attempt.semanticBreakerRevision ||
            breaker.providerExecutionProfileDigest !==
              attempt.providerExecutionProfileDigest
          ) {
            fail("semantic_breaker_not_current");
          }
        }
        if (
          attempt.continuityBreakerId !== null &&
          attempt.continuityBreakerRevision !== null &&
          attempt.continuityProfileDigest !== null
        ) {
          await transaction.execute(sql`
            select breaker_id
            from provider_semantic_breakers
            where fixture_namespace = ${options.fixtureNamespace}
              and breaker_id = ${attempt.continuityBreakerId}
            for update
          `);
          const [breaker] = await transaction
            .select()
            .from(providerSemanticBreakers)
            .where(
              and(
                eq(
                  providerSemanticBreakers.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(
                  providerSemanticBreakers.breakerId,
                  attempt.continuityBreakerId,
                ),
              ),
            )
            .limit(1);
          if (
            !breaker ||
            breaker.breakerClass !== "continuity_profile" ||
            breaker.state !== "closed" ||
            breaker.revision !== attempt.continuityBreakerRevision ||
            breaker.providerExecutionProfileDigest !==
              attempt.providerExecutionProfileDigest ||
            breaker.continuityProfileDigest !== attempt.continuityProfileDigest
          ) {
            fail("continuity_breaker_not_current");
          }
        }
        await transaction.execute(sql`
          select reservation_id
          from provider_budget_reservations
          where fixture_namespace = ${options.fixtureNamespace}
            and graph_id = ${attempt.graphId}
          for update
        `);
        const [reservation] = await transaction
          .select({ state: providerBudgetReservations.state })
          .from(providerBudgetReservations)
          .where(
            and(
              eq(
                providerBudgetReservations.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerBudgetReservations.graphId, attempt.graphId),
            ),
          )
          .limit(1);
        if (!reservation || reservation.state !== "reserved") {
          fail("budget_not_publishable");
        }
        const [updated] = await transaction
          .update(providerExposureAttempts)
          .set({ publicationOutcome: "published", publishedAt: now() })
          .where(
            and(
              eq(providerExposureAttempts.attemptId, input.attemptId),
              eq(providerExposureAttempts.providerOutcome, "completed"),
              eq(providerExposureAttempts.validationOutcome, "validated"),
              eq(providerExposureAttempts.publicationOutcome, "withheld"),
            ),
          )
          .returning();
        if (!updated) fail("attempt_not_validated");
        return receiptFromRow(updated);
      };
      return within ? publish(within) : options.database.transaction(publish);
    },

    async executeWithTransport(
      input: BeginDispatchInput,
      transport: ProviderTransport,
    ) {
      if (
        input.expectedContinuityBreakerRevision !== undefined ||
        input.expectedContinuityProfileDigest !== undefined
      ) {
        fail("continuity_runtime_not_enabled");
      }
      const dispatch = await this.beginDispatch(input);
      if (dispatch.disposition === "replayed") return dispatch;

      let outcome: Awaited<ReturnType<typeof transport.handoff>>;
      try {
        outcome = await transport.handoff({
          attemptId: dispatch.receipt.attemptId,
          graphId: dispatch.receipt.graphId,
          nodeId: dispatch.receipt.nodeId,
          clientRequestId: dispatch.receipt.clientRequestId,
        });
      } catch {
        return {
          disposition: "dispatched" as const,
          receipt: await this.recoverDispatchedAttempt({
            attemptId: dispatch.receipt.attemptId,
            failureClass: "transport_outcome_unknown",
          }),
        };
      }

      if (outcome.kind === "completed") {
        return {
          disposition: "dispatched" as const,
          receipt: await this.recordProviderCompleted({
            attemptId: dispatch.receipt.attemptId,
            providerRequestId: outcome.providerRequestId,
            usage: outcome.usage,
            ...(outcome.metadata ? { metadata: outcome.metadata } : {}),
          }),
        };
      }
      if (outcome.kind === "failed") {
        return {
          disposition: "dispatched" as const,
          receipt: await this.recordProviderFailed({
            attemptId: dispatch.receipt.attemptId,
            failureClass: outcome.failureClass,
            ...(outcome.providerRequestId
              ? { providerRequestId: outcome.providerRequestId }
              : {}),
            ...(outcome.metadata ? { metadata: outcome.metadata } : {}),
          }),
        };
      }
      return {
        disposition: "dispatched" as const,
        receipt: await this.recoverDispatchedAttempt({
          attemptId: dispatch.receipt.attemptId,
          failureClass: outcome.failureClass,
        }),
      };
    },

    async executeWithProviderTransport(
      input: BeginProviderDispatchInput,
      transport: ProviderBoundTransport,
    ) {
      const dispatch = await this.beginProviderDispatch(input);
      if (dispatch.disposition === "replayed") return dispatch;

      let outcome: Awaited<ReturnType<typeof transport.providerHandoff>>;
      try {
        outcome = await transport.providerHandoff({
          attemptId: dispatch.receipt.attemptId,
          graphId: dispatch.receipt.graphId,
          nodeId: dispatch.receipt.nodeId,
          clientRequestId: dispatch.receipt.clientRequestId,
        });
      } catch {
        return {
          disposition: "dispatched" as const,
          receipt: await this.recoverDispatchedAttempt({
            attemptId: dispatch.receipt.attemptId,
            failureClass: "transport_outcome_unknown",
          }),
        };
      }

      if (outcome.kind === "completed") {
        const completed = await this.recordProviderCompleted({
          attemptId: dispatch.receipt.attemptId,
          providerRequestId: outcome.providerRequestId,
          usage: outcome.usage,
          ...(outcome.metadata ? { metadata: outcome.metadata } : {}),
        });
        return {
          disposition: "dispatched" as const,
          receipt: await this.recordSemanticValidation({
            attemptId: completed.attemptId,
            providerExecutionProfile: input.providerExecutionProfile,
            semanticEvidence: outcome.semanticEvidence,
          }),
        };
      }
      if (outcome.kind === "failed") {
        return {
          disposition: "dispatched" as const,
          receipt:
            outcome.failureClass === "provider_invalid_response"
              ? await this.recordProviderInvalidResponse({
                  attemptId: dispatch.receipt.attemptId,
                  ...(outcome.providerRequestId
                    ? { providerRequestId: outcome.providerRequestId }
                    : {}),
                  ...(outcome.metadata ? { metadata: outcome.metadata } : {}),
                })
              : await this.recordProviderFailed({
                  attemptId: dispatch.receipt.attemptId,
                  failureClass: outcome.failureClass,
                  ...(outcome.providerRequestId
                    ? { providerRequestId: outcome.providerRequestId }
                    : {}),
                  ...(outcome.metadata ? { metadata: outcome.metadata } : {}),
                }),
        };
      }
      return {
        disposition: "dispatched" as const,
        receipt: await this.recoverDispatchedAttempt({
          attemptId: dispatch.receipt.attemptId,
          failureClass: outcome.failureClass,
        }),
      };
    },

    async executeInputTokenCount(
      input: BeginProviderDispatchInput &
        Readonly<{ projectionDigest: string }>,
      transport: ProviderInputTokenCountTransport,
    ) {
      if (!digestSchema.safeParse(input.projectionDigest).success) {
        fail("input_token_count_projection_invalid");
      }
      const dispatch = await this.beginProviderDispatch(input);
      if (dispatch.disposition === "replayed") return dispatch;

      let outcome: Awaited<ReturnType<typeof transport.handoff>>;
      try {
        outcome = await transport.handoff({
          attemptId: dispatch.receipt.attemptId,
          graphId: dispatch.receipt.graphId,
          nodeId: dispatch.receipt.nodeId,
          clientRequestId: dispatch.receipt.clientRequestId,
        });
      } catch {
        return {
          disposition: "dispatched" as const,
          receipt: await this.recoverDispatchedAttempt({
            attemptId: dispatch.receipt.attemptId,
            failureClass: "transport_outcome_unknown",
          }),
        };
      }

      if (outcome.kind === "completed") {
        return {
          disposition: "dispatched" as const,
          receipt: await this.recordInputTokenCountCompleted({
            attemptId: dispatch.receipt.attemptId,
            projectionDigest: input.projectionDigest,
            providerRequestId: outcome.providerRequestId,
            responseObject: outcome.responseObject,
            inputTokens: outcome.inputTokens,
            metadata: outcome.metadata,
          }),
        };
      }
      if (outcome.kind === "failed") {
        return {
          disposition: "dispatched" as const,
          receipt: await this.recordProviderFailed({
            attemptId: dispatch.receipt.attemptId,
            failureClass: outcome.failureClass,
            ...(outcome.providerRequestId
              ? { providerRequestId: outcome.providerRequestId }
              : {}),
            ...(outcome.metadata ? { metadata: outcome.metadata } : {}),
          }),
        };
      }
      return {
        disposition: "dispatched" as const,
        receipt: await this.recoverDispatchedAttempt({
          attemptId: dispatch.receipt.attemptId,
          failureClass: outcome.failureClass,
        }),
      };
    },
  };
}
