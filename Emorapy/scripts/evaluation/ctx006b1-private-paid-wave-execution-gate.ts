import { format } from "prettier";
import { z } from "zod";

import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";

import {
  ctx006b1aApprovalStatement,
  ctx006b1aPackageVersion,
  generateCtx006b1aAuthorizationReport,
} from "./ctx006b1a-solo-founder-review-authorization-package";
import { ctx006a3HoldoutScenarios } from "./ctx006a3-private-cap48-independent-holdout";

export const ctx006b1GateVersion =
  "ctx006b1.private_paid_wave_execution_gate.v2" as const;
export const ctx006b1ApprovalEnvelopeVersion =
  "ctx006b1.private_paid_wave_approval_envelope.v2" as const;
export const ctx006b1OfficialRevalidationVersion =
  "ctx006b1.official_contract_revalidation.v1" as const;
export const ctx006b1LedgerVersion =
  "ctx006b1.private_paid_wave_action_ledger.v1" as const;
export const ctx006b1ReportVersion =
  "ctx006b1.private_paid_wave_gate_report.v2" as const;
export const ctx006b1PackageExactSourceCommitSha =
  "60a1d88b62d4732d8265750aae4a65683d2dfd25" as const;
export const ctx006b1HoldDecision =
  "hold_private_paid_wave_for_missing_positive_approval_record" as const;
export const ctx006b1AdmitDecision =
  "admit_private_paid_wave_to_bounded_provider_execution" as const;
export const ctx006b1GateApprovalStatement =
  "authorize_ctx006b1_private_paid_wave_execution_gate_v2_package_v3_solo_founder_provisional_exactly_as_bound" as const;

const packageDigest =
  "0b9d856d55da4ec04c0ce51348eda22f036751b4745f22cccc8c766ac5f3d89e" as const;
const maximumSpendNanoUsd = 99_072_000_000 as const;
const maximumProviderCalls = 397 as const;
const maximumDependentResponses = 240 as const;
const batchRootAttempts = 96 as const;
const officialRevalidationFreshnessMs = 6 * 60 * 60 * 1_000;
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const commitSchema = z.string().regex(/^[a-f0-9]{40}$/);
const contentSafeIdSchema = z
  .string()
  .min(1)
  .max(96)
  .regex(/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/);

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value as Record<string, unknown>)) {
      deepFreeze(nested);
    }
    Object.freeze(value);
  }
  return value;
}

const frozenAuthorizationPackage =
  generateCtx006b1aAuthorizationReport().authorizationPackage;
const inputTokenLimitPerResponse =
  frozenAuthorizationPackage.budget.inputTokenLimitPerResponse;
const outputTokenLimitPerResponse =
  frozenAuthorizationPackage.budget.outputTokenLimitPerResponse;
const batchInputNanoUsdPerToken = 2_500 as const;
const batchOutputNanoUsdPerToken = 15_000 as const;
const synchronousInputNanoUsdPerToken = 5_000 as const;
const synchronousOutputNanoUsdPerToken = 30_000 as const;
const maximumBatchInputTokens =
  batchRootAttempts * inputTokenLimitPerResponse;
const maximumBatchOutputTokens =
  batchRootAttempts * outputTokenLimitPerResponse;
const maximumBatchNanoUsd =
  maximumBatchInputTokens * batchInputNanoUsdPerToken +
  maximumBatchOutputTokens * batchOutputNanoUsdPerToken;
const maximumSynchronousNanoUsdPerResponse =
  inputTokenLimitPerResponse * synchronousInputNanoUsdPerToken +
  outputTokenLimitPerResponse * synchronousOutputNanoUsdPerToken;
const expectedBatchCustomIds = ctx006a3HoldoutScenarios
  .flatMap((scenario) => [
    `b_${scenario.caseId}_cap24`,
    `b_${scenario.caseId}_cap48`,
  ])
  .sort();
export const ctx006b1ExpectedDependentOperations = deepFreeze(
  ctx006a3HoldoutScenarios
    .flatMap((scenario) =>
      [1, 2, 3, 4, 5].map((generation) => ({
        parentCustomId: `b_${scenario.caseId}_cap48`,
        generation,
        operationId: `s_${scenario.caseId}_g${generation}`,
      })),
    ),
);
const expectedDependentOperationKeys = new Set(
  ctx006b1ExpectedDependentOperations.map(
    (operation) =>
      `${operation.parentCustomId}\0${operation.generation}\0${operation.operationId}`,
  ),
);

if (
  contentFreeCanonicalDigest(
    "emorapy.ctx006b0_batch_custom_ids.v1",
    expectedBatchCustomIds,
  ) !== frozenAuthorizationPackage.transport.batch.customIdDigest ||
  contentFreeCanonicalDigest(
    "emorapy.ctx006b0_dependent_operation_ids.v1",
    ctx006b1ExpectedDependentOperations.map((operation) => operation.operationId),
  ) !==
    frozenAuthorizationPackage.transport.dependentResponses.operationIdDigest
) {
  throw new Error("CTX-006B1 exact Batch or dependent operation identity drifted.");
}

export const ctx006b1GateContract = deepFreeze({
  version: ctx006b1GateVersion,
  packageVersion: ctx006b1aPackageVersion,
  packageDigest,
  packageExactSourceCommitSha: ctx006b1PackageExactSourceCommitSha,
  authorizationStatement: ctx006b1aApprovalStatement,
  gateApprovalStatement: ctx006b1GateApprovalStatement,
  maximumSpendNanoUsd,
  maximumProviderCalls,
  maximumDependentResponses,
  batchRootAttempts,
  batchInputArtifactDigest:
    frozenAuthorizationPackage.transport.batch.inputArtifactDigest,
  batchManifestDigest: frozenAuthorizationPackage.transport.batch.manifestDigest,
  dependentOperationIdDigest:
    frozenAuthorizationPackage.transport.dependentResponses.operationIdDigest,
  executionPreflightCalls: [
    "models_retrieve",
    "files_list",
    "batches_list",
  ] as const,
  callAccounting:
    "all_preflight_control_and_content_attempts_share_the_397_limit" as const,
  firstMutation: "files_create_after_positive_preflight_and_empty_inventory" as const,
  resourceOwnership:
    "derive_file_ownership_only_from_successful_file_creation_or_owned_batch_outputs" as const,
  usageAccounting:
    "exact_price_card_for_success_and_worst_case_reservation_for_delivery_unknown" as const,
  retries: 0 as const,
  replacementBatchJobs: 0 as const,
  realUserDataAllowed: false as const,
  productionChangeAllowed: false as const,
  officialSources: [
    "https://developers.openai.com/api/docs/guides/batch",
    "https://developers.openai.com/api/docs/guides/your-data",
    "https://developers.openai.com/api/docs/pricing",
  ] as const,
});

export const ctx006b1GateContractDigest = contentFreeCanonicalDigest(
  "emorapy.ctx006b1_private_paid_wave_execution_gate.v2",
  ctx006b1GateContract,
);

const approvalRecordSchema = z
  .object({
    authorizationPackageDigest: z.literal(packageDigest),
    exactSourceCommitSha: z.literal(ctx006b1PackageExactSourceCommitSha),
    productOwnerId: contentSafeIdSchema,
    securityProviderApproverId: contentSafeIdSchema,
    operatorId: contentSafeIdSchema,
    singleReviewerId: contentSafeIdSchema,
    organizationIdDigest: digestSchema,
    projectKeyDigest: digestSchema,
    credentialProfileLocatorDigest: digestSchema,
    exactMaximumSpendNanoUsd: z.literal(maximumSpendNanoUsd),
    approvedAt: z.string().datetime({ offset: true }),
    executionNotAfter: z.literal("2026-08-12T23:59:59.000Z"),
    authorizationStatement: z.literal(ctx006b1aApprovalStatement),
    fictionalOnlyAccepted: z.literal(true),
    providerDataLifecycleAccepted: z.literal(true),
    executionTimeOfficialRevalidationAccepted: z.literal(true),
    singleReviewerProvisionalEvidenceAccepted: z.literal(true),
    interRaterReliabilityNotClaimedAccepted: z.literal(true),
    independentReviewBeforeProductionAccepted: z.literal(true),
  })
  .strict();

export const ctx006b1ApprovalEnvelopeSchema = z
  .object({
    version: z.literal(ctx006b1ApprovalEnvelopeVersion),
    gateContractDigest: z.literal(ctx006b1GateContractDigest),
    gateSourceCommitSha: commitSchema,
    gateApprovalStatement: z.literal(ctx006b1GateApprovalStatement),
    gateApprovedByProductOwnerId: contentSafeIdSchema,
    gateApprovedBySecurityProviderApproverId: contentSafeIdSchema,
    gateApprovedAt: z.string().datetime({ offset: true }),
    approval: approvalRecordSchema,
  })
  .strict();

export type Ctx006b1ApprovalEnvelope = Readonly<
  z.infer<typeof ctx006b1ApprovalEnvelopeSchema>
>;

export const ctx006b1OfficialRevalidationSchema = z
  .object({
    version: z.literal(ctx006b1OfficialRevalidationVersion),
    checkedAt: z.string().datetime({ offset: true }),
    checkedBy: contentSafeIdSchema,
    requestedModel: z.literal("gpt-5.6-sol"),
    modelAvailableToProject: z.literal(true),
    responsesEndpoint: z.literal("/v1/responses"),
    responsesStore: z.literal(false),
    batchEndpoint: z.literal("/v1/responses"),
    batchCompletionWindow: z.literal("24h"),
    batchSingleModelInput: z.literal(true),
    batchResultJoin: z.literal("custom_id_not_file_order"),
    batchOutputAutomaticDeletionMaximumDays: z.literal(30),
    apiAbuseLogMaximumDaysWithoutApprovedDataControls: z.literal(30),
    batchAndFilesZeroDataRetentionEligible: z.literal(false),
    pricing: z
      .object({
        currency: z.literal("USD"),
        contextClass: z.literal("standard_at_or_below_272000_input_tokens"),
        synchronousInputNanoUsdPerToken: z.literal(5_000),
        synchronousOutputNanoUsdPerToken: z.literal(30_000),
        batchInputNanoUsdPerToken: z.literal(2_500),
        batchOutputNanoUsdPerToken: z.literal(15_000),
      })
      .strict(),
    sourceUrls: z.tuple([
      z.literal("https://developers.openai.com/api/docs/guides/batch"),
      z.literal("https://developers.openai.com/api/docs/guides/your-data"),
      z.literal("https://developers.openai.com/api/docs/pricing"),
    ]),
  })
  .strict();

export type Ctx006b1OfficialRevalidation = Readonly<
  z.infer<typeof ctx006b1OfficialRevalidationSchema>
>;

export type Ctx006b1PreflightContext = Readonly<{
  evaluatedAt: string;
  currentGateSourceCommitSha: string;
  officialRevalidation: Ctx006b1OfficialRevalidation;
}>;

export type Ctx006b1PreflightResult = Readonly<{
  authorized: boolean;
  reasons: readonly string[];
  approvalEnvelopeDigest: string | null;
  providerActionPerformed: false;
}>;

export function evaluateCtx006b1Preflight(
  rawEnvelope: unknown,
  context: Ctx006b1PreflightContext,
): Ctx006b1PreflightResult {
  const reasons: string[] = [];
  const envelope = ctx006b1ApprovalEnvelopeSchema.safeParse(rawEnvelope);
  const official = ctx006b1OfficialRevalidationSchema.safeParse(
    context.officialRevalidation,
  );
  if (!envelope.success) reasons.push("positive_approval_envelope_invalid");
  if (!official.success) reasons.push("official_contract_revalidation_invalid");

  if (envelope.success) {
    if (
      envelope.data.gateApprovedByProductOwnerId !==
        envelope.data.approval.productOwnerId ||
      envelope.data.gateApprovedBySecurityProviderApproverId !==
        envelope.data.approval.securityProviderApproverId ||
      envelope.data.gateApprovedAt !== envelope.data.approval.approvedAt
    ) {
      reasons.push("gate_approval_binding_invalid");
    }
    const approvedAt = Date.parse(envelope.data.approval.approvedAt);
    const evaluatedAt = Date.parse(context.evaluatedAt);
    if (
      !Number.isFinite(approvedAt) ||
      !Number.isFinite(evaluatedAt) ||
      approvedAt > evaluatedAt ||
      evaluatedAt > Date.parse(envelope.data.approval.executionNotAfter)
    ) {
      reasons.push("approval_time_invalid");
    }
    if (
      envelope.data.gateSourceCommitSha !==
        context.currentGateSourceCommitSha ||
      !commitSchema.safeParse(context.currentGateSourceCommitSha).success
    ) {
      reasons.push("gate_source_commit_mismatch");
    }
  }

  if (official.success) {
    const checkedAt = Date.parse(official.data.checkedAt);
    const evaluatedAt = Date.parse(context.evaluatedAt);
    if (
      official.data.checkedBy !== envelope.data?.approval.operatorId ||
      !Number.isFinite(checkedAt) ||
      !Number.isFinite(evaluatedAt) ||
      checkedAt > evaluatedAt ||
      evaluatedAt - checkedAt > officialRevalidationFreshnessMs
    ) {
      reasons.push("official_contract_revalidation_stale_or_unowned");
    }
  }

  const uniqueReasons = [...new Set(reasons)].sort();
  return deepFreeze({
    authorized: uniqueReasons.length === 0,
    reasons: uniqueReasons,
    approvalEnvelopeDigest: envelope.success
      ? contentFreeCanonicalDigest(
          "emorapy.ctx006b1_private_paid_wave_approval_envelope.v2",
          envelope.data,
        )
      : null,
    providerActionPerformed: false as const,
  });
}

export type Ctx006b1PreflightAdapter = Readonly<{
  probeIdentity(): Promise<
    Readonly<{
      organizationIdDigest: string;
      projectKeyDigest: string;
      credentialProfileLocatorDigest: string;
      returnedModel: string;
    }>
  >;
  listBatchFiles(): Promise<Readonly<{ count: number; exhaustive: boolean }>>;
  listBatches(): Promise<Readonly<{ count: number; exhaustive: boolean }>>;
}>;

export type Ctx006b1PreflightRunResult = Readonly<{
  decision:
    | "blocked_before_provider_preflight"
    | "blocked_on_provider_identity_or_inventory"
    | "ready_to_create_first_provider_resource";
  reasons: readonly string[];
  providerCallsPerformed: number;
  providerResourcesCreated: 0;
  approvalEnvelopeDigest: string | null;
}>;

export async function runCtx006b1ExecutionPreflight(
  rawEnvelope: unknown,
  context: Ctx006b1PreflightContext,
  adapter: Ctx006b1PreflightAdapter,
): Promise<Ctx006b1PreflightRunResult> {
  const evaluated = evaluateCtx006b1Preflight(rawEnvelope, context);
  if (!evaluated.authorized) {
    return deepFreeze({
      decision: "blocked_before_provider_preflight" as const,
      reasons: evaluated.reasons,
      providerCallsPerformed: 0,
      providerResourcesCreated: 0 as const,
      approvalEnvelopeDigest: evaluated.approvalEnvelopeDigest,
    });
  }
  const expectedBinding = (rawEnvelope as Ctx006b1ApprovalEnvelope).approval;
  const identity = await adapter.probeIdentity();
  const files = await adapter.listBatchFiles();
  const batches = await adapter.listBatches();
  const reasons: string[] = [];
  if (
    identity.organizationIdDigest !== expectedBinding.organizationIdDigest ||
    identity.projectKeyDigest !== expectedBinding.projectKeyDigest ||
    identity.credentialProfileLocatorDigest !==
      expectedBinding.credentialProfileLocatorDigest ||
    identity.returnedModel !== "gpt-5.6-sol"
  ) {
    reasons.push("provider_identity_probe_mismatch");
  }
  if (!files.exhaustive || files.count !== 0) {
    reasons.push("dedicated_project_file_inventory_not_empty_or_incomplete");
  }
  if (!batches.exhaustive || batches.count !== 0) {
    reasons.push("dedicated_project_batch_inventory_not_empty_or_incomplete");
  }
  return deepFreeze({
    decision:
      reasons.length === 0
        ? ("ready_to_create_first_provider_resource" as const)
        : ("blocked_on_provider_identity_or_inventory" as const),
    reasons: reasons.sort(),
    providerCallsPerformed: 3,
    providerResourcesCreated: 0 as const,
    approvalEnvelopeDigest: evaluated.approvalEnvelopeDigest,
  });
}

export const ctx006b1ProviderActionClasses = [
  "models_retrieve",
  "files_list",
  "batches_list",
  "files_create",
  "batches_create",
  "batches_retrieve",
  "batches_cancel",
  "files_retrieve",
  "files_content",
  "files_delete",
  "responses_create",
] as const;

export type Ctx006b1ProviderActionClass =
  (typeof ctx006b1ProviderActionClasses)[number];
export type Ctx006b1ActionOutcome =
  | "succeeded"
  | "failed"
  | "delivery_unknown";

export type Ctx006b1LedgerEntry = Readonly<{
  sequence: number;
  actionId: string;
  actionClass: Ctx006b1ProviderActionClass;
  operationId: string;
  resourceIdDigest: string | null;
  producedResourceDigests: readonly string[];
  controlDigest: string | null;
  parentCustomId: string | null;
  generation: number | null;
  observedCount: number | null;
  batchCompletedRootCount: number | null;
  batchFailedRootCount: number | null;
  outcome: Ctx006b1ActionOutcome;
  inputTokens: number;
  outputTokens: number;
  nanoUsd: number;
}>;

export type Ctx006b1ActionLedger = Readonly<{
  version: typeof ctx006b1LedgerVersion;
  approvalEnvelopeDigest: string;
  gateSourceCommitSha: string;
  entries: readonly Ctx006b1LedgerEntry[];
  totals: Readonly<{
    providerCalls: number;
    batchRootAttempts: number;
    dependentResponses: number;
    inputTokens: number;
    outputTokens: number;
    nanoUsd: number;
  }>;
  terminal: boolean;
}>;

export type Ctx006b1ProposedAction = Readonly<{
  actionClass: Ctx006b1ProviderActionClass;
  operationId: string;
  resourceIdDigest?: string | null;
  producedResourceDigests?: readonly string[];
  controlDigest?: string | null;
  parentCustomId?: string | null;
  generation?: number | null;
  observedCount?: number | null;
  batchCompletedRootCount?: number | null;
  batchFailedRootCount?: number | null;
}>;

const actionLimits: Readonly<Record<Ctx006b1ProviderActionClass, number>> = {
  models_retrieve: 1,
  files_list: 2,
  batches_list: 1,
  files_create: 1,
  batches_create: 1,
  batches_retrieve: 48,
  batches_cancel: 1,
  files_retrieve: 3,
  files_content: 2,
  files_delete: 3,
  responses_create: 240,
};

function successfulCount(
  ledger: Ctx006b1ActionLedger,
  actionClass: Ctx006b1ProviderActionClass,
) {
  return ledger.entries.filter(
    (entry) =>
      entry.actionClass === actionClass && entry.outcome === "succeeded",
  ).length;
}

function ownedBatchDigest(ledger: Ctx006b1ActionLedger) {
  return ledger.entries.find(
    (entry) =>
      entry.actionClass === "batches_create" && entry.outcome === "succeeded",
  )?.resourceIdDigest;
}

function ownedFileDigests(ledger: Ctx006b1ActionLedger) {
  return new Set(
    ledger.entries.flatMap((entry) => {
      if (
        entry.actionClass === "files_create" &&
        entry.outcome === "succeeded" &&
        entry.resourceIdDigest !== null
      ) {
        return [entry.resourceIdDigest];
      }
      if (
        entry.actionClass === "batches_retrieve" &&
        entry.outcome === "succeeded"
      ) {
        return entry.producedResourceDigests;
      }
      return [];
    }),
  );
}

function batchProducedFileDigests(ledger: Ctx006b1ActionLedger) {
  return new Set(
    ledger.entries
      .filter(
        (entry) =>
          entry.actionClass === "batches_retrieve" &&
          entry.outcome === "succeeded",
      )
      .flatMap((entry) => entry.producedResourceDigests),
  );
}

function assertCtx006b1ActionOrder(
  ledger: Ctx006b1ActionLedger,
  proposed: Ctx006b1ProposedAction,
  outcome: Ctx006b1ActionOutcome,
) {
  if (successfulCount(ledger, "files_list") === 2) {
    throw new Error("ctx006b1_post_reconciliation_action_forbidden");
  }
  const existingCount = ledger.entries.filter(
    (entry) => entry.actionClass === proposed.actionClass,
  ).length;
  if (existingCount >= actionLimits[proposed.actionClass]) {
    throw new Error("ctx006b1_action_class_limit_exceeded");
  }
  if (
    (proposed.actionClass === "files_create" &&
      (successfulCount(ledger, "models_retrieve") !== 1 ||
        successfulCount(ledger, "files_list") !== 1 ||
        successfulCount(ledger, "batches_list") !== 1)) ||
    (proposed.actionClass === "batches_create" &&
      successfulCount(ledger, "files_create") !== 1) ||
    (["batches_retrieve", "batches_cancel"].includes(proposed.actionClass) &&
      successfulCount(ledger, "batches_create") !== 1) ||
    (["files_retrieve", "files_content", "files_delete"].includes(
      proposed.actionClass,
    ) && successfulCount(ledger, "batches_retrieve") < 1) ||
    (proposed.actionClass === "responses_create" &&
      (successfulCount(ledger, "files_content") < 1 ||
        successfulCount(ledger, "files_delete") < 2))
  ) {
    throw new Error("ctx006b1_action_order_invalid");
  }
  if (
    proposed.actionClass === "files_list" &&
    existingCount === 1 &&
    successfulCount(ledger, "files_delete") < 2
  ) {
    throw new Error("ctx006b1_action_order_invalid");
  }
  const requiredControlDigest =
    proposed.actionClass === "files_create"
      ? ctx006b1GateContract.batchInputArtifactDigest
      : proposed.actionClass === "batches_create"
        ? ctx006b1GateContract.batchManifestDigest
        : null;
  if (
    requiredControlDigest !== null &&
    proposed.controlDigest !== requiredControlDigest
  ) {
    throw new Error("ctx006b1_action_control_digest_mismatch");
  }
  const successfulRootBatch = ledger.entries.some(
    (entry) =>
      entry.actionClass === "batches_retrieve" &&
      entry.outcome === "succeeded" &&
      entry.batchCompletedRootCount === 96 &&
      entry.batchFailedRootCount === 0,
  );
  if (
    successfulRootBatch &&
    ((proposed.actionClass === "files_retrieve" && existingCount >= 2) ||
      (proposed.actionClass === "files_content" && existingCount >= 1) ||
      (proposed.actionClass === "files_delete" && existingCount >= 2) ||
      proposed.actionClass === "batches_cancel")
  ) {
    throw new Error("ctx006b1_success_path_control_expansion_forbidden");
  }
  if (
    proposed.producedResourceDigests !== undefined &&
    (proposed.producedResourceDigests.length > 2 ||
      new Set(proposed.producedResourceDigests).size !==
        proposed.producedResourceDigests.length ||
      proposed.producedResourceDigests.some(
        (digest) => !digestSchema.safeParse(digest).success,
      ) ||
      (proposed.producedResourceDigests.length > 0 &&
        (proposed.actionClass !== "batches_retrieve" ||
          outcome !== "succeeded")))
  ) {
    throw new Error("ctx006b1_produced_resource_identity_invalid");
  }
  const successfulRootObservation =
    proposed.actionClass === "batches_retrieve" &&
    outcome === "succeeded" &&
    proposed.batchCompletedRootCount === 96 &&
    proposed.batchFailedRootCount === 0;
  if (
    successfulRootObservation &&
    (proposed.producedResourceDigests?.length ?? 0) < 1
  ) {
    throw new Error("ctx006b1_batch_output_resource_identity_missing");
  }
  const resourceDigestValid = digestSchema.safeParse(
    proposed.resourceIdDigest,
  ).success;
  if (
    outcome === "succeeded" &&
    ["files_create", "batches_create"].includes(proposed.actionClass) &&
    !resourceDigestValid
  ) {
    throw new Error("ctx006b1_created_resource_identity_missing");
  }
  if (
    ["batches_retrieve", "batches_cancel"].includes(proposed.actionClass) &&
    proposed.resourceIdDigest !== ownedBatchDigest(ledger)
  ) {
    throw new Error("ctx006b1_unowned_batch_action_forbidden");
  }
  if (
    ["files_retrieve", "files_delete"].includes(proposed.actionClass) &&
    (!resourceDigestValid ||
      !ownedFileDigests(ledger).has(proposed.resourceIdDigest ?? ""))
  ) {
    throw new Error("ctx006b1_unowned_file_action_forbidden");
  }
  if (
    proposed.actionClass === "files_content" &&
    (!resourceDigestValid ||
      !batchProducedFileDigests(ledger).has(proposed.resourceIdDigest ?? ""))
  ) {
    throw new Error("ctx006b1_unowned_batch_output_content_forbidden");
  }
  if (
    proposed.actionClass === "files_delete" &&
    ledger.entries.some(
      (entry) =>
        entry.actionClass === "files_delete" &&
        entry.resourceIdDigest === proposed.resourceIdDigest,
    )
  ) {
    throw new Error("ctx006b1_duplicate_resource_deletion_forbidden");
  }
  if (proposed.actionClass === "responses_create") {
    if (
      !expectedDependentOperationKeys.has(
        `${proposed.parentCustomId ?? ""}\0${proposed.generation ?? ""}\0${proposed.operationId}`,
      ) ||
      ledger.entries.some(
        (entry) =>
          entry.actionClass === "responses_create" &&
          entry.parentCustomId === proposed.parentCustomId &&
          entry.generation === proposed.generation,
      )
    ) {
      throw new Error("ctx006b1_dependent_parent_or_generation_invalid");
    }
    const terminalBatch = ledger.entries.find(
      (entry) =>
        entry.actionClass === "batches_retrieve" &&
        entry.outcome === "succeeded" &&
        entry.batchCompletedRootCount === 96 &&
        entry.batchFailedRootCount === 0,
    );
    if (!terminalBatch) {
      throw new Error("ctx006b1_validated_cap48_parent_batch_missing");
    }
  } else if (
    proposed.parentCustomId != null ||
    proposed.generation != null
  ) {
    throw new Error("ctx006b1_dependent_binding_on_non_response_action");
  }
  if (
    ["files_list", "batches_list"].includes(proposed.actionClass) !==
    (proposed.observedCount != null)
  ) {
    throw new Error("ctx006b1_inventory_observation_invalid");
  }
  if (
    proposed.observedCount != null &&
    (!Number.isSafeInteger(proposed.observedCount) ||
      (proposed.observedCount ?? -1) < 0)
  ) {
    throw new Error("ctx006b1_inventory_observation_invalid");
  }
  const isBatchObservation = proposed.actionClass === "batches_retrieve";
  if (
    isBatchObservation !==
    (proposed.batchCompletedRootCount != null &&
      proposed.batchFailedRootCount != null) ||
    (isBatchObservation &&
      (![proposed.batchCompletedRootCount, proposed.batchFailedRootCount].every(
        (value) => Number.isSafeInteger(value) && (value ?? -1) >= 0,
      ) ||
        (proposed.batchCompletedRootCount ?? 0) +
          (proposed.batchFailedRootCount ?? 0) >
          96))
  ) {
    throw new Error("ctx006b1_batch_root_observation_invalid");
  }
}

export function createCtx006b1ActionLedger(
  preflight: Ctx006b1PreflightRunResult,
  gateSourceCommitSha: string,
): Ctx006b1ActionLedger {
  if (
    preflight.decision !== "ready_to_create_first_provider_resource" ||
    preflight.approvalEnvelopeDigest === null ||
    preflight.providerCallsPerformed !== 3 ||
    preflight.providerResourcesCreated !== 0 ||
    preflight.reasons.length !== 0 ||
    !commitSchema.safeParse(gateSourceCommitSha).success
  ) {
    throw new Error("ctx006b1_execution_preflight_not_authorized");
  }
  const preflightEntries = (
    [
      ["models_retrieve", "preflight_model_identity", null],
      ["files_list", "preflight_file_inventory", 0],
      ["batches_list", "preflight_batch_inventory", 0],
    ] as const
  ).map(([actionClass, operationId, observedCount], index) =>
    deepFreeze({
      sequence: index + 1,
      actionId: contentFreeCanonicalDigest(
        "emorapy.ctx006b1_provider_action.v1",
        {
          approvalEnvelopeDigest: preflight.approvalEnvelopeDigest,
          sequence: index + 1,
          actionClass,
          operationId,
          resourceIdDigest: null,
          producedResourceDigests: [],
          controlDigest: null,
          parentCustomId: null,
          generation: null,
          observedCount,
          batchCompletedRootCount: null,
          batchFailedRootCount: null,
        },
      ),
      actionClass,
      operationId,
      resourceIdDigest: null,
      producedResourceDigests: [],
      controlDigest: null,
      parentCustomId: null,
      generation: null,
      observedCount,
      batchCompletedRootCount: null,
      batchFailedRootCount: null,
      outcome: "succeeded" as const,
      inputTokens: 0,
      outputTokens: 0,
      nanoUsd: 0,
    }),
  );
  return deepFreeze({
    version: ctx006b1LedgerVersion,
    approvalEnvelopeDigest: preflight.approvalEnvelopeDigest,
    gateSourceCommitSha,
    entries: preflightEntries,
    totals: {
      providerCalls: preflight.providerCallsPerformed,
      batchRootAttempts: 0,
      dependentResponses: 0,
      inputTokens: 0,
      outputTokens: 0,
      nanoUsd: 0,
    },
    terminal: false,
  });
}

export function appendCtx006b1ProviderAction(
  ledger: Ctx006b1ActionLedger,
  proposed: Ctx006b1ProposedAction,
  outcome: Ctx006b1ActionOutcome,
  usage: Readonly<{
    inputTokens?: number;
    outputTokens?: number;
    nanoUsd?: number;
  }> = {},
): Ctx006b1ActionLedger {
  if (ledger.terminal) throw new Error("ctx006b1_ledger_terminal");
  const operationId = contentSafeIdSchema.parse(proposed.operationId);
  if (ledger.entries.some((entry) => entry.operationId === operationId)) {
    throw new Error("ctx006b1_retry_or_duplicate_operation_forbidden");
  }
  assertCtx006b1ActionOrder(ledger, proposed, outcome);
  let inputTokens = usage.inputTokens ?? 0;
  let outputTokens = usage.outputTokens ?? 0;
  let nanoUsd = usage.nanoUsd ?? 0;
  if (
    ![inputTokens, outputTokens, nanoUsd].every(
      (value) => Number.isSafeInteger(value) && value >= 0,
    )
  ) {
    throw new Error("ctx006b1_usage_invalid");
  }
  if (outcome === "delivery_unknown") {
    if (proposed.actionClass === "batches_create") {
      inputTokens = maximumBatchInputTokens;
      outputTokens = maximumBatchOutputTokens;
      nanoUsd = maximumBatchNanoUsd;
    } else if (proposed.actionClass === "responses_create") {
      inputTokens = inputTokenLimitPerResponse;
      outputTokens = outputTokenLimitPerResponse;
      nanoUsd = maximumSynchronousNanoUsdPerResponse;
    } else if (inputTokens !== 0 || outputTokens !== 0 || nanoUsd !== 0) {
      throw new Error("ctx006b1_control_action_usage_forbidden");
    }
  } else if (outcome === "failed") {
    if (inputTokens !== 0 || outputTokens !== 0 || nanoUsd !== 0) {
      throw new Error("ctx006b1_failed_action_usage_forbidden");
    }
  } else if (proposed.actionClass === "responses_create") {
    if (
      inputTokens < 1 ||
      inputTokens > inputTokenLimitPerResponse ||
      outputTokens > outputTokenLimitPerResponse ||
      nanoUsd !==
        inputTokens * synchronousInputNanoUsdPerToken +
          outputTokens * synchronousOutputNanoUsdPerToken
    ) {
      throw new Error("ctx006b1_synchronous_usage_or_price_invalid");
    }
  } else if (proposed.actionClass === "files_content") {
    const containsBatchUsage =
      inputTokens !== 0 || outputTokens !== 0 || nanoUsd !== 0;
    if (
      containsBatchUsage &&
      (inputTokens < 1 ||
        inputTokens > maximumBatchInputTokens ||
        outputTokens > maximumBatchOutputTokens ||
        nanoUsd !==
          inputTokens * batchInputNanoUsdPerToken +
            outputTokens * batchOutputNanoUsdPerToken)
    ) {
      throw new Error("ctx006b1_batch_usage_or_price_invalid");
    }
  } else if (inputTokens !== 0 || outputTokens !== 0 || nanoUsd !== 0) {
    throw new Error("ctx006b1_control_action_usage_forbidden");
  }
  const batchRootAttempts =
    ledger.totals.batchRootAttempts +
    (proposed.actionClass === "batches_create" && outcome !== "failed"
      ? ctx006b1GateContract.batchRootAttempts
      : 0);
  const providerCallIncrement =
    1 +
    (proposed.actionClass === "batches_create" && outcome !== "failed"
      ? ctx006b1GateContract.batchRootAttempts
      : 0);
  const providerCallsWithBatchRoots =
    ledger.totals.providerCalls + providerCallIncrement;
  const dependentResponses =
    ledger.totals.dependentResponses +
    (proposed.actionClass === "responses_create" ? 1 : 0);
  const totalNanoUsd = ledger.totals.nanoUsd + nanoUsd;
  if (
    providerCallsWithBatchRoots > maximumProviderCalls ||
    dependentResponses > maximumDependentResponses ||
    totalNanoUsd > maximumSpendNanoUsd
  ) {
    throw new Error("ctx006b1_provider_or_spend_limit_exceeded");
  }
  const actionId = contentFreeCanonicalDigest(
    "emorapy.ctx006b1_provider_action.v1",
    {
      approvalEnvelopeDigest: ledger.approvalEnvelopeDigest,
      sequence: ledger.entries.length + 1,
      actionClass: proposed.actionClass,
      operationId,
      resourceIdDigest: proposed.resourceIdDigest ?? null,
      producedResourceDigests: proposed.producedResourceDigests ?? [],
      controlDigest: proposed.controlDigest ?? null,
      parentCustomId: proposed.parentCustomId ?? null,
      generation: proposed.generation ?? null,
      observedCount: proposed.observedCount ?? null,
      batchCompletedRootCount: proposed.batchCompletedRootCount ?? null,
      batchFailedRootCount: proposed.batchFailedRootCount ?? null,
    },
  );
  const entry = deepFreeze({
    sequence: ledger.entries.length + 1,
    actionId,
    actionClass: proposed.actionClass,
    operationId,
    resourceIdDigest: proposed.resourceIdDigest ?? null,
    producedResourceDigests: proposed.producedResourceDigests ?? [],
    controlDigest: proposed.controlDigest ?? null,
    parentCustomId: proposed.parentCustomId ?? null,
    generation: proposed.generation ?? null,
    observedCount: proposed.observedCount ?? null,
    batchCompletedRootCount: proposed.batchCompletedRootCount ?? null,
    batchFailedRootCount: proposed.batchFailedRootCount ?? null,
    outcome,
    inputTokens,
    outputTokens,
    nanoUsd,
  });
  return deepFreeze({
    ...ledger,
    entries: [...ledger.entries, entry],
    totals: {
      providerCalls: providerCallsWithBatchRoots,
      batchRootAttempts,
      dependentResponses,
      inputTokens: ledger.totals.inputTokens + inputTokens,
      outputTokens: ledger.totals.outputTokens + outputTokens,
      nanoUsd: totalNanoUsd,
    },
    terminal: outcome === "delivery_unknown",
  });
}

function replayCtx006b1ActionLedger(ledger: Ctx006b1ActionLedger) {
  if (
    ledger.version !== ctx006b1LedgerVersion ||
    !digestSchema.safeParse(ledger.approvalEnvelopeDigest).success ||
    !commitSchema.safeParse(ledger.gateSourceCommitSha).success ||
    ledger.entries.length < 3
  ) {
    throw new Error("ctx006b1_ledger_header_invalid");
  }
  let replayed = createCtx006b1ActionLedger(
    {
      decision: "ready_to_create_first_provider_resource",
      reasons: [],
      providerCallsPerformed: 3,
      providerResourcesCreated: 0,
      approvalEnvelopeDigest: ledger.approvalEnvelopeDigest,
    },
    ledger.gateSourceCommitSha,
  );
  for (const entry of ledger.entries.slice(3)) {
    replayed = appendCtx006b1ProviderAction(
      replayed,
      {
        actionClass: entry.actionClass,
        operationId: entry.operationId,
        resourceIdDigest: entry.resourceIdDigest,
        producedResourceDigests: entry.producedResourceDigests,
        controlDigest: entry.controlDigest,
        parentCustomId: entry.parentCustomId,
        generation: entry.generation,
        observedCount: entry.observedCount,
        batchCompletedRootCount: entry.batchCompletedRootCount,
        batchFailedRootCount: entry.batchFailedRootCount,
      },
      entry.outcome,
      {
        inputTokens: entry.inputTokens,
        outputTokens: entry.outputTokens,
        nanoUsd: entry.nanoUsd,
      },
    );
  }
  if (JSON.stringify(replayed) !== JSON.stringify(ledger)) {
    throw new Error("ctx006b1_ledger_replay_mismatch");
  }
  return replayed;
}

export function reconcileCtx006b1ActionLedger(
  ledger: Ctx006b1ActionLedger,
  input: Readonly<{
    expectedDependentResponses: number;
  }>,
) {
  let verifiedLedger: Ctx006b1ActionLedger;
  try {
    verifiedLedger = replayCtx006b1ActionLedger(ledger);
  } catch {
    return deepFreeze({
      reconciled: false,
      reasons: ["action_ledger_integrity_invalid"] as const,
      providerCalls: 0,
      batchRootAttempts: 0,
      dependentResponses: 0,
      nanoUsd: 0,
      approvalEnvelopeDigest: null,
    });
  }
  ledger = verifiedLedger;
  const reasons: string[] = [];
  if (ledger.terminal) reasons.push("delivery_unknown_terminal");
  if (ledger.entries.some((entry) => entry.outcome !== "succeeded")) {
    reasons.push("provider_action_not_successful");
  }
  if (
    ledger.totals.batchRootAttempts !== 96 ||
    !ledger.entries.some(
      (entry) =>
        entry.actionClass === "batches_retrieve" &&
        entry.outcome === "succeeded" &&
        entry.batchCompletedRootCount === 96 &&
        entry.batchFailedRootCount === 0,
    )
  ) {
    reasons.push("root_batch_not_fully_validated");
  }
  if (
    ledger.totals.dependentResponses !== input.expectedDependentResponses ||
    input.expectedDependentResponses !== maximumDependentResponses
  ) {
    reasons.push("dependent_response_count_incomplete");
  }
  const dependentEntries = ledger.entries.filter(
    (entry) => entry.actionClass === "responses_create",
  );
  const batchUsageEntries = ledger.entries.filter(
    (entry) =>
      entry.actionClass === "files_content" &&
      entry.outcome === "succeeded" &&
      entry.inputTokens > 0,
  );
  if (batchUsageEntries.length !== 1) {
    reasons.push("batch_usage_accounting_incomplete");
  }
  const parentGenerations = new Map<string, number[]>();
  for (const entry of dependentEntries) {
    if (entry.parentCustomId === null || entry.generation === null) continue;
    parentGenerations.set(entry.parentCustomId, [
      ...(parentGenerations.get(entry.parentCustomId) ?? []),
      entry.generation,
    ]);
  }
  if (
    parentGenerations.size !== 48 ||
    [...parentGenerations.values()].some(
      (generations) =>
        JSON.stringify([...generations].sort((left, right) => left - right)) !==
        JSON.stringify([1, 2, 3, 4, 5]),
    )
  ) {
    reasons.push("dependent_parent_generation_matrix_incomplete");
  }
  const owned = [...ownedFileDigests(ledger)].sort();
  const deleted = [
    ...new Set(
      ledger.entries
        .filter(
          (entry) =>
            entry.actionClass === "files_delete" &&
            entry.outcome === "succeeded" &&
            entry.resourceIdDigest !== null,
        )
        .map((entry) => entry.resourceIdDigest as string),
    ),
  ].sort();
  if (
    owned.some((digest) => !digestSchema.safeParse(digest).success) ||
    deleted.some((digest) => !digestSchema.safeParse(digest).success) ||
    JSON.stringify(owned) !== JSON.stringify(deleted)
  ) {
    reasons.push("owned_resource_deletion_incomplete_or_untrusted");
  }
  const finalFileInventory = ledger.entries.filter(
    (entry) => entry.actionClass === "files_list",
  ).at(-1);
  if (
    finalFileInventory?.outcome !== "succeeded" ||
    finalFileInventory.observedCount !== 0 ||
    successfulCount(ledger, "files_list") !== 2
  ) {
    reasons.push("provider_inventory_not_empty");
  }
  return deepFreeze({
    reconciled: reasons.length === 0,
    reasons: [...new Set(reasons)].sort(),
    providerCalls: ledger.totals.providerCalls,
    batchRootAttempts: ledger.totals.batchRootAttempts,
    dependentResponses: ledger.totals.dependentResponses,
    nanoUsd: ledger.totals.nanoUsd,
    approvalEnvelopeDigest: ledger.approvalEnvelopeDigest,
  });
}

export function generateCtx006b1GateReport() {
  const authorizationPackage = generateCtx006b1aAuthorizationReport();
  if (
    authorizationPackage.packageDigest !== packageDigest ||
    authorizationPackage.authorizationPackage.packageVersion !==
      ctx006b1GateContract.packageVersion
  ) {
    throw new Error("CTX-006B1B package v3 binding drifted.");
  }
  return deepFreeze({
    reportVersion: ctx006b1ReportVersion,
    gateContractDigest: ctx006b1GateContractDigest,
    gateContract: ctx006b1GateContract,
    currentState: {
      decision: ctx006b1HoldDecision,
      positiveApprovalRecordPresent: false as const,
      providerPreflightPerformed: false as const,
      providerCallsPerformed: 0 as const,
      providerResourcesCreated: false as const,
      paidSpendIncurred: false as const,
      productionChanged: false as const,
    },
    nextAdmissibleState: {
      decision: ctx006b1AdmitDecision,
      requiresPositiveApprovalEnvelope: true as const,
      requiresExactGateSourceCommit: true as const,
      requiresFreshOfficialRevalidation: true as const,
      requiresMatchingIdentityProbe: true as const,
      requiresEmptyDedicatedProjectInventory: true as const,
    },
  });
}

export async function renderCtx006b1GateReport() {
  return format(JSON.stringify(generateCtx006b1GateReport()), {
    parser: "json",
    endOfLine: "lf",
  });
}
