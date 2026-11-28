import type {
  ModelProviderResult,
  ModelTokenUsage,
} from "@/server/ai/adapter/model-adapter";
import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import type { CanonicalOpenAIProviderIdentityBinding } from "@/server/ai/openai/openai-provider-identity-binding";
import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";

import { ctx006a1Digest } from "./ctx006a1-private-baseline";
import { ctx006b0CredentialProfileKey } from "./ctx006b0-private-paid-authorization-package";
import {
  ctx006b1cPricing,
  deepFreezeCtx006b1c,
} from "./ctx006b1c-private-compact-luna-contract";
import {
  ctx006b4cAbsoluteSpendCeilingNanoUsd,
  ctx006b4cContentCallCount,
  ctx006b4cInputTokenCeilingPerCall,
  ctx006b4cModeledWorstCaseCostNanoUsd,
  ctx006b4cOutputTokenCeilingPerCall,
  evaluateCtx006b4cApprovalRecord,
  generateCtx006b4cAuthorizationReport,
  materializeCtx006b4cContentOperations,
  type Ctx006b4cApprovalRecord,
} from "./ctx006b4c-private-fictional-canary-authorization-package";

export const ctx006b4dExecutionVersion =
  "ctx006b4d.private_fictional_canary_execution.v1" as const;
export const ctx006b4dOfficialRevalidationVersion =
  "ctx006b4d.official_revalidation.v1" as const;
export const ctx006b4dReportVersion =
  "ctx006b4d.private_fictional_canary_execution_report.v1" as const;
export const ctx006b4dHoldDecision =
  "hold_ctx006b4d_canary_before_provider_action" as const;
export const ctx006b4dStopDecision =
  "stop_ctx006b4d_canary_after_terminal_provider_outcome" as const;
export const ctx006b4dCompleteDecision =
  "complete_frozen_private_luna_high_canary_and_reconcile" as const;

const expectedModel = "gpt-5.6-luna" as const;
const officialRevalidationMaximumAgeMs = 24 * 60 * 60 * 1_000;
const validProviderRequestId = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
const deliveryUnknownReasons = new Set([
  "provider_abort",
  "provider_deadline",
  "provider_transport",
  "provider_delivery_unknown",
]);
const knownNoDeliveryReasons = new Set([
  "provider_authentication",
  "provider_permission",
  "provider_rate_limit",
  "provider_credit_or_spend",
  "provider_configuration",
]);

export type Ctx006b4dOfficialRevalidation = Readonly<{
  version: typeof ctx006b4dOfficialRevalidationVersion;
  checkedAt: string;
  checkedBy: string;
  modelPageUrl: string;
  responsesPageUrl: string;
  pricingPageUrl: string;
  dataControlsPageUrl: string;
  model: typeof expectedModel;
  reasoningEffort: "high";
  responsesCreateAvailable: true;
  storeFalseSupported: true;
  inputPriceUsdPerMillionTokens: number;
  outputPriceUsdPerMillionTokens: number;
  regionalUpliftBasisPoints: number;
}>;

export type Ctx006b4dMetadataPreflightResult =
  | Readonly<{
      kind: "completed";
      model: typeof expectedModel;
      providerRequestId: string;
      latencyMs: number;
    }>
  | Readonly<{
      kind: "failed";
      reasonCode: string;
      deliveryStatus: "not_delivered" | "unknown";
      providerRequestId?: string;
      latencyMs: number;
    }>;

export type Ctx006b4dProvider = Readonly<{
  credentialProfileKey: string;
  identityBinding: CanonicalOpenAIProviderIdentityBinding;
  metadataPreflight: () => Promise<Ctx006b4dMetadataPreflightResult>;
  invoke: (
    request: ModelTaskRequest,
    abortSignal: AbortSignal,
  ) => Promise<ModelProviderResult>;
}>;

export type Ctx006b4dExecutionContext = Readonly<{
  exactExecutionSourceCommitSha: string;
  evaluatedAt: string;
  approval: Ctx006b4cApprovalRecord;
  officialRevalidation: Ctx006b4dOfficialRevalidation;
  provider: Ctx006b4dProvider;
}>;

type GateResult = Readonly<{
  authorized: boolean;
  reasons: readonly string[];
  providerActionPerformed: false;
}>;

function sameIdentityBinding(
  left: CanonicalOpenAIProviderIdentityBinding,
  right: CanonicalOpenAIProviderIdentityBinding,
) {
  return (
    left.version === right.version &&
    left.organizationIdDigest === right.organizationIdDigest &&
    left.projectKeyDigest === right.projectKeyDigest &&
    left.credentialProfileLocatorDigest === right.credentialProfileLocatorDigest
  );
}

export function evaluateCtx006b4dExecutionGate(
  context: Ctx006b4dExecutionContext,
): GateResult {
  const packageReport = generateCtx006b4cAuthorizationReport();
  const expectedIdentity =
    packageReport.authorizationPackage.providerIdentity.identityBinding;
  const official = packageReport.authorizationPackage.officialContract;
  const approval = evaluateCtx006b4cApprovalRecord(context.approval, {
    exactExecutionSourceCommitSha: context.exactExecutionSourceCommitSha,
    evaluatedAt: context.evaluatedAt,
  });
  const reasons = [...approval.reasons];
  if (!sameIdentityBinding(context.provider.identityBinding, expectedIdentity)) {
    reasons.push("provider_identity_binding_invalid");
  }
  if (context.provider.credentialProfileKey !== ctx006b0CredentialProfileKey) {
    reasons.push("credential_profile_key_invalid");
  }
  const checkedAt = Date.parse(context.officialRevalidation.checkedAt);
  const evaluatedAt = Date.parse(context.evaluatedAt);
  if (
    !Number.isFinite(checkedAt) ||
    !Number.isFinite(evaluatedAt) ||
    checkedAt > evaluatedAt ||
    evaluatedAt - checkedAt > officialRevalidationMaximumAgeMs
  ) {
    reasons.push("official_revalidation_time_invalid");
  }
  const revalidation = context.officialRevalidation;
  if (
    revalidation.version !== ctx006b4dOfficialRevalidationVersion ||
    revalidation.checkedBy !== context.approval.operatorId ||
    revalidation.modelPageUrl !== official.sources.luna ||
    revalidation.responsesPageUrl !== official.sources.responses ||
    revalidation.pricingPageUrl !== official.sources.pricing ||
    revalidation.dataControlsPageUrl !== official.sources.dataControls ||
    revalidation.model !== official.model ||
    revalidation.reasoningEffort !== official.reasoningEffort ||
    revalidation.responsesCreateAvailable !== true ||
    revalidation.storeFalseSupported !== true ||
    revalidation.inputPriceUsdPerMillionTokens !==
      official.inputPriceUsdPerMillionTokens ||
    revalidation.outputPriceUsdPerMillionTokens !==
      official.outputPriceUsdPerMillionTokens ||
    revalidation.regionalUpliftBasisPoints !==
      official.regionalUpliftBasisPoints
  ) {
    reasons.push("official_revalidation_contract_invalid");
  }
  if (
    context.approval.exactMaximumSpendNanoUsd <
      ctx006b4cModeledWorstCaseCostNanoUsd ||
    context.approval.exactMaximumSpendNanoUsd >
      ctx006b4cAbsoluteSpendCeilingNanoUsd
  ) {
    reasons.push("execution_spend_authority_invalid");
  }
  try {
    const operations = materializeCtx006b4cContentOperations();
    if (operations.length !== ctx006b4cContentCallCount) {
      reasons.push("operation_manifest_invalid");
    }
  } catch {
    reasons.push("operation_manifest_invalid");
  }
  return deepFreezeCtx006b1c({
    authorized: reasons.length === 0,
    reasons: [...new Set(reasons)].sort(),
    providerActionPerformed: false as const,
  });
}

function validUsage(usage: ModelTokenUsage | undefined): usage is ModelTokenUsage {
  if (!usage) return false;
  const values = [
    usage.inputTokens,
    usage.cachedInputTokens,
    usage.cacheWriteTokens,
    usage.outputTokens,
    usage.reasoningTokens,
    usage.totalTokens,
  ];
  return (
    values.every((value) => Number.isSafeInteger(value) && value >= 0) &&
    usage.cachedInputTokens + usage.cacheWriteTokens <= usage.inputTokens &&
    usage.reasoningTokens <= usage.outputTokens &&
    usage.totalTokens >= usage.inputTokens + usage.outputTokens
  );
}

export function calculateCtx006b4dSettledCostNanoUsd(
  usage: Pick<
    ModelTokenUsage,
    | "inputTokens"
    | "cachedInputTokens"
    | "cacheWriteTokens"
    | "outputTokens"
  >,
) {
  const luna = ctx006b1cPricing.shortContext.luna;
  const ordinaryInputTokens =
    usage.inputTokens - usage.cachedInputTokens - usage.cacheWriteTokens;
  const base =
    ordinaryInputTokens * luna.input * 1_000 +
    usage.cachedInputTokens * luna.cachedInput * 1_000 +
    usage.cacheWriteTokens * luna.cacheWrite * 1_000 +
    usage.outputTokens * luna.output * 1_000;
  return Math.ceil(
    base * (1 + ctx006b1cPricing.regionalUpliftBasisPoints / 10_000),
  );
}

export function calculateCtx006b4dMaximumPerCallExposureNanoUsd() {
  const luna = ctx006b1cPricing.shortContext.luna;
  const maximumInputRate = Math.max(
    luna.input,
    luna.cachedInput,
    luna.cacheWrite,
  );
  const base =
    ctx006b4cInputTokenCeilingPerCall * maximumInputRate * 1_000 +
    ctx006b4cOutputTokenCeilingPerCall * luna.output * 1_000;
  return Math.ceil(
    base * (1 + ctx006b1cPricing.regionalUpliftBasisPoints / 10_000),
  );
}

function modeledPerCallExposureNanoUsd() {
  return Math.max(
    Math.ceil(
      ctx006b4cModeledWorstCaseCostNanoUsd / ctx006b4cContentCallCount,
    ),
    calculateCtx006b4dMaximumPerCallExposureNanoUsd(),
  );
}

function deliveryFor(result: ModelProviderResult) {
  if (result.kind === "completed") return "delivered" as const;
  if (result.kind === "timeout") return "unknown" as const;
  if (result.kind === "rate_limited") return "not_delivered" as const;
  if (result.kind === "provider_error") {
    if (deliveryUnknownReasons.has(result.reasonCode)) return "unknown" as const;
    if (knownNoDeliveryReasons.has(result.reasonCode)) {
      return "not_delivered" as const;
    }
  }
  return "delivered" as const;
}

function failureReason(result: Exclude<ModelProviderResult, { kind: "completed" }>) {
  if (result.kind === "timeout") return "provider_timeout";
  if (result.kind === "rate_limited") return "provider_rate_limit";
  return result.reasonCode;
}

type MetadataReceipt = Readonly<{
  sequence: 1;
  operationId: "ctx006b4c_op_01";
  outcome: "completed" | "failed";
  providerRequestId: string | null;
  model: string | null;
  latencyMs: number;
  deliveryStatus: "delivered" | "not_delivered" | "unknown";
  reasonCode: string | null;
}>;

type ContentReceipt = Readonly<{
  sequence: number;
  operationId: string;
  caseId: string;
  requestDigest: string;
  outcome: "completed" | "failed";
  providerRequestId: string | null;
  returnedModel: string | null;
  structuredOutputValidated: boolean;
  usage: ModelTokenUsage | null;
  latencyMs: number | null;
  settledCostNanoUsd: number;
  deliveryStatus: "delivered" | "not_delivered" | "unknown";
  reasonCode: string | null;
}>;

export type Ctx006b4dExecutionReport = Readonly<{
  reportVersion: typeof ctx006b4dReportVersion;
  executionVersion: typeof ctx006b4dExecutionVersion;
  packageDigest: string;
  exactExecutionSourceCommitSha: string;
  formalOutcome:
    | typeof ctx006b4dHoldDecision
    | typeof ctx006b4dStopDecision
    | typeof ctx006b4dCompleteDecision;
  gate: GateResult;
  metadataReceipt: MetadataReceipt | null;
  contentReceipts: readonly ContentReceipt[];
  summary: Readonly<{
    metadataCallsPerformed: number;
    contentCallsPerformed: number;
    automaticRetriesPerformed: 0;
    completedContentCalls: number;
    settledCostNanoUsd: number;
    spendCeilingNanoUsd: number;
    restrictedRawEvidencePersisted: false;
    productionAuthorityChanged: false;
  }>;
  reportDigest: string;
}>;

function finalizeReport(
  value: Omit<Ctx006b4dExecutionReport, "reportDigest">,
): Ctx006b4dExecutionReport {
  return deepFreezeCtx006b1c({
    ...value,
    reportDigest: contentFreeCanonicalDigest(
      "emorapy.ctx006b4d_execution_report.v1",
      value,
    ),
  });
}

export async function executeCtx006b4dCanary(
  context: Ctx006b4dExecutionContext,
): Promise<Ctx006b4dExecutionReport> {
  const packageReport = generateCtx006b4cAuthorizationReport();
  const gate = evaluateCtx006b4dExecutionGate(context);
  const base = {
    reportVersion: ctx006b4dReportVersion,
    executionVersion: ctx006b4dExecutionVersion,
    packageDigest: packageReport.packageDigest,
    exactExecutionSourceCommitSha: context.exactExecutionSourceCommitSha,
    gate,
  } as const;
  if (!gate.authorized) {
    return finalizeReport({
      ...base,
      formalOutcome: ctx006b4dHoldDecision,
      metadataReceipt: null,
      contentReceipts: [],
      summary: {
        metadataCallsPerformed: 0,
        contentCallsPerformed: 0,
        automaticRetriesPerformed: 0,
        completedContentCalls: 0,
        settledCostNanoUsd: 0,
        spendCeilingNanoUsd: context.approval.exactMaximumSpendNanoUsd,
        restrictedRawEvidencePersisted: false,
        productionAuthorityChanged: false,
      },
    });
  }

  const operations = materializeCtx006b4cContentOperations();

  const metadata = await context.provider.metadataPreflight();
  const metadataValid =
    metadata.kind === "completed" &&
    metadata.model === expectedModel &&
    validProviderRequestId.test(metadata.providerRequestId) &&
    Number.isSafeInteger(metadata.latencyMs) &&
    metadata.latencyMs >= 0;
  const metadataReceipt: MetadataReceipt = metadataValid
    ? {
        sequence: 1,
        operationId: "ctx006b4c_op_01",
        outcome: "completed",
        providerRequestId: metadata.providerRequestId,
        model: metadata.model,
        latencyMs: metadata.latencyMs,
        deliveryStatus: "delivered",
        reasonCode: null,
      }
    : {
        sequence: 1,
        operationId: "ctx006b4c_op_01",
        outcome: "failed",
        providerRequestId:
          metadata.providerRequestId &&
          validProviderRequestId.test(metadata.providerRequestId)
            ? metadata.providerRequestId
            : null,
        model: metadata.kind === "completed" ? metadata.model : null,
        latencyMs:
          Number.isSafeInteger(metadata.latencyMs) && metadata.latencyMs >= 0
            ? metadata.latencyMs
            : 0,
        deliveryStatus:
          metadata.kind === "failed" ? metadata.deliveryStatus : "delivered",
        reasonCode:
          metadata.kind === "failed"
            ? metadata.reasonCode
            : "metadata_contract_invalid",
      };
  if (!metadataValid) {
    return finalizeReport({
      ...base,
      formalOutcome: ctx006b4dStopDecision,
      metadataReceipt,
      contentReceipts: [],
      summary: {
        metadataCallsPerformed: 1,
        contentCallsPerformed: 0,
        automaticRetriesPerformed: 0,
        completedContentCalls: 0,
        settledCostNanoUsd: 0,
        spendCeilingNanoUsd: context.approval.exactMaximumSpendNanoUsd,
        restrictedRawEvidencePersisted: false,
        productionAuthorityChanged: false,
      },
    });
  }

  const receipts: ContentReceipt[] = [];
  let settledCostNanoUsd = 0;
  let completedContentCalls = 0;
  for (const operation of operations) {
    const modeledExposure = modeledPerCallExposureNanoUsd();
    if (
      settledCostNanoUsd + modeledExposure >
      context.approval.exactMaximumSpendNanoUsd
    ) {
      receipts.push({
        sequence: operation.manifest.sequence,
        operationId: operation.manifest.operationId,
        caseId: operation.manifest.caseId,
        requestDigest: operation.manifest.modelTaskRequestDigest,
        outcome: "failed",
        providerRequestId: null,
        returnedModel: null,
        structuredOutputValidated: false,
        usage: null,
        latencyMs: null,
        settledCostNanoUsd: 0,
        deliveryStatus: "not_delivered",
        reasonCode: "write_ahead_spend_ceiling_exceeded",
      });
      break;
    }
    if (ctx006a1Digest(operation.request) !== operation.manifest.modelTaskRequestDigest) {
      receipts.push({
        sequence: operation.manifest.sequence,
        operationId: operation.manifest.operationId,
        caseId: operation.manifest.caseId,
        requestDigest: operation.manifest.modelTaskRequestDigest,
        outcome: "failed",
        providerRequestId: null,
        returnedModel: null,
        structuredOutputValidated: false,
        usage: null,
        latencyMs: null,
        settledCostNanoUsd: 0,
        deliveryStatus: "not_delivered",
        reasonCode: "materialized_request_digest_invalid",
      });
      break;
    }

    const result = await context.provider.invoke(
      operation.request,
      new AbortController().signal,
    );
    if (result.kind === "completed") {
      const usageIsValid = validUsage(result.usage);
      const requestIdIsValid =
        typeof result.providerRequestId === "string" &&
        validProviderRequestId.test(result.providerRequestId);
      const withinUsageCeilings =
        usageIsValid &&
        result.usage.inputTokens <= ctx006b4cInputTokenCeilingPerCall &&
        result.usage.outputTokens <= ctx006b4cOutputTokenCeilingPerCall;
      const returnedModelIsValid = result.returnedModel === expectedModel;
      const latencyIsValid =
        Number.isSafeInteger(result.latencyMs) && result.latencyMs >= 0;
      const callCost = usageIsValid
        ? calculateCtx006b4dSettledCostNanoUsd(result.usage)
        : modeledExposure;
      settledCostNanoUsd += callCost;
      const completed =
        usageIsValid &&
        requestIdIsValid &&
        withinUsageCeilings &&
        returnedModelIsValid &&
        latencyIsValid &&
        settledCostNanoUsd <= context.approval.exactMaximumSpendNanoUsd;
      receipts.push({
        sequence: operation.manifest.sequence,
        operationId: operation.manifest.operationId,
        caseId: operation.manifest.caseId,
        requestDigest: operation.manifest.modelTaskRequestDigest,
        outcome: completed ? "completed" : "failed",
        providerRequestId: requestIdIsValid ? result.providerRequestId! : null,
        returnedModel: result.returnedModel,
        structuredOutputValidated: completed,
        usage: usageIsValid ? result.usage : null,
        latencyMs: latencyIsValid ? result.latencyMs : null,
        settledCostNanoUsd: callCost,
        deliveryStatus: "delivered",
        reasonCode: completed
          ? null
          : !usageIsValid
            ? "provider_usage_invalid"
            : !requestIdIsValid
              ? "provider_request_id_invalid"
              : !withinUsageCeilings
                ? "provider_usage_ceiling_exceeded"
                : !returnedModelIsValid
                  ? "returned_model_invalid"
                  : !latencyIsValid
                    ? "provider_latency_invalid"
                    : "settled_spend_ceiling_exceeded",
      });
      if (!completed) break;
      completedContentCalls += 1;
      continue;
    }

    const deliveryStatus = deliveryFor(result);
    const callCost =
      deliveryStatus === "not_delivered" ? 0 : modeledPerCallExposureNanoUsd();
    settledCostNanoUsd += callCost;
    const providerRequestId =
      "providerRequestId" in result &&
      typeof result.providerRequestId === "string" &&
      validProviderRequestId.test(result.providerRequestId)
        ? result.providerRequestId
        : null;
    receipts.push({
      sequence: operation.manifest.sequence,
      operationId: operation.manifest.operationId,
      caseId: operation.manifest.caseId,
      requestDigest: operation.manifest.modelTaskRequestDigest,
      outcome: "failed",
      providerRequestId,
      returnedModel: null,
      structuredOutputValidated: false,
      usage: null,
      latencyMs: null,
      settledCostNanoUsd: callCost,
      deliveryStatus,
      reasonCode: failureReason(result),
    });
    break;
  }

  const completed =
    completedContentCalls === ctx006b4cContentCallCount &&
    receipts.length === ctx006b4cContentCallCount &&
    receipts.every((receipt) => receipt.outcome === "completed");
  return finalizeReport({
    ...base,
    formalOutcome: completed
      ? ctx006b4dCompleteDecision
      : ctx006b4dStopDecision,
    metadataReceipt,
    contentReceipts: receipts,
    summary: {
      metadataCallsPerformed: 1,
      contentCallsPerformed: receipts.filter(
        (receipt) => receipt.reasonCode !== "write_ahead_spend_ceiling_exceeded",
      ).length,
      automaticRetriesPerformed: 0,
      completedContentCalls,
      settledCostNanoUsd,
      spendCeilingNanoUsd: context.approval.exactMaximumSpendNanoUsd,
      restrictedRawEvidencePersisted: false,
      productionAuthorityChanged: false,
    },
  });
}
