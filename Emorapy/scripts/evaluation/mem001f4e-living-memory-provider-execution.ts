import { createHash } from "node:crypto";

import { composeLivingMemoryPublicResponse } from "@/server/domain/living-memory/living-memory-public-response-composer";
import { parseLivingMemoryOwnerPrivateSidecarOutput } from "@/server/domain/living-memory/living-memory-owner-private-sidecar-contract";
import {
  composeLivingMemoryPublicRealizerFromPayload,
  livingMemoryPublicRealizerProviderInputIsClean,
  prepareLivingMemoryPublicRealizerPayloadSkeleton,
} from "@/server/domain/living-memory/living-memory-public-realizer-payload-candidate";
import {
  composeLivingMemorySharedSemanticPlanFromPayload,
  prepareLivingMemorySharedSemanticPlanSkeleton,
} from "@/server/domain/living-memory/living-memory-shared-semantic-payload-candidate";

import {
  mem001f1Manifest,
  mem001f1StableJson,
} from "./mem001f1-living-memory-adversarial-corpus";
import {
  prepareMem001fProviderPublicBranches,
  prepareMem001fProviderScenario,
  prepareMem001fProviderSidecars,
} from "./mem001f1-living-memory-adversarial-qualification";
import {
  evaluateMem001f4eApproval,
  generateMem001f4eAuthorizationReport,
  mem001f4eAbsoluteSpendCeilingNanoUsd,
  mem001f4eInstructions,
  type Mem001f4eApprovalRecord,
} from "./mem001f4e-living-memory-provider-authorization-package";

export const mem001f4eExecutionVersion =
  "mem001f4e.living_memory_provider_execution.v1" as const;

type Operation = ReturnType<
  typeof generateMem001f4eAuthorizationReport
>["authorizationPackage"]["executionContract"]["operationManifest"][number];

export type Mem001f4eTokenUsage = Readonly<{
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  totalTokens: number;
}>;

type CompletedProviderResult = Readonly<{
  kind: "completed";
  output: unknown;
  returnedModel: "gpt-5.6-luna";
  providerRequestId: string;
  latencyMs: number;
  usage: Mem001f4eTokenUsage;
}>;

type FailedProviderResult = Readonly<{
  kind: "failed" | "refusal";
  reasonCode: string;
  deliveryStatus: "not_delivered" | "unknown";
  providerRequestId?: string;
  latencyMs: number;
}>;

export type Mem001f4eProviderResult =
  CompletedProviderResult | FailedProviderResult;

export type Mem001f4eProvider = Readonly<{
  organizationIdDigest: string;
  projectIdDigest: string;
  metadataPreflight: () => Promise<
    | Readonly<{
        kind: "completed";
        model: "gpt-5.6-luna";
        providerRequestId: string;
        latencyMs: number;
      }>
    | FailedProviderResult
  >;
  invoke: (
    input: Readonly<{
      operation: Operation;
      instructions: string;
      request: unknown;
      outputSchema:
        | "living_memory_shared_semantic_payload"
        | "living_memory_public_realizer_payload"
        | "living_memory_owner_private_sidecar";
    }>,
  ) => Promise<Mem001f4eProviderResult>;
}>;

export type Mem001f4eExecutionContext = Readonly<{
  evaluatedAt: string;
  exactExecutionSourceDigest: string;
  approval: Mem001f4eApprovalRecord;
  provider: Mem001f4eProvider;
}>;

export type Mem001f4eCompletedExecution = Extract<
  Awaited<ReturnType<typeof executeMem001f4eProviderWave>>,
  { kind: "completed_pending_human_review" }
>;

export function mem001f4eReviewerPacketBundle(
  execution: Mem001f4eCompletedExecution,
) {
  return deepFreeze({
    packetVersion: "mem001f4e.living_memory_reviewer_packet.v1" as const,
    packageDigest: execution.packageDigest,
    exactExecutionSourceDigest: execution.exactExecutionSourceDigest,
    contentSafeReceiptDigest: execution.contentSafeReceiptDigest,
    reviewArtifactDigest: execution.reviewArtifactDigest,
    publicPacketCount: execution.reviewPackets.length,
    ownerSidecarArtifactCount: execution.reviewPackets.reduce(
      (count, packet) => count + packet.ownerSidecars.length,
      0,
    ),
    reviewPackets: execution.reviewPackets,
  });
}

const providerRequestIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;

function sha256(value: unknown) {
  return createHash("sha256")
    .update(typeof value === "string" ? value : mem001f1StableJson(value))
    .digest("hex");
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function validUsage(usage: Mem001f4eTokenUsage) {
  const values = Object.values(usage);
  return (
    values.every((value) => Number.isInteger(value) && value >= 0) &&
    usage.cachedInputTokens + usage.cacheWriteTokens <= usage.inputTokens &&
    usage.reasoningTokens <= usage.outputTokens &&
    usage.totalTokens === usage.inputTokens + usage.outputTokens
  );
}

function settledCostNanoUsd(usage: Mem001f4eTokenUsage) {
  const ordinaryInput =
    usage.inputTokens - usage.cachedInputTokens - usage.cacheWriteTokens;
  const baseUsd =
    (ordinaryInput * 0.2 +
      usage.cachedInputTokens * 0.02 +
      usage.cacheWriteTokens * 0.25 +
      usage.outputTokens * 1.2) /
    1_000_000;
  return Math.ceil(baseUsd * 1.1 * 1_000_000_000);
}

function modeledExposureNanoUsd(operation: Operation) {
  const baseUsd =
    (operation.inputTokenCeiling * 0.2 + operation.outputTokenCeiling * 1.2) /
    1_000_000;
  return Math.ceil(baseUsd * 1.1 * 1_000_000_000);
}

function providerResultFailure(
  operation: Operation,
  result: Mem001f4eProviderResult,
) {
  if (result.kind !== "completed") {
    return `${operation.operationId}:${result.kind}:${result.reasonCode}:${result.deliveryStatus}`;
  }
  if (
    result.returnedModel !== "gpt-5.6-luna" ||
    !providerRequestIdPattern.test(result.providerRequestId) ||
    !Number.isSafeInteger(result.latencyMs) ||
    result.latencyMs < 0 ||
    result.latencyMs > 25_000 ||
    !validUsage(result.usage) ||
    result.usage.inputTokens > operation.inputTokenCeiling ||
    result.usage.outputTokens > operation.outputTokenCeiling
  ) {
    return `${operation.operationId}:invalid_provider_receipt`;
  }
  return null;
}

function operationFor(
  operations: readonly Operation[],
  caseId: string,
  stage: Operation["stage"],
) {
  const operation = operations.find(
    (entry) => entry.caseId === caseId && entry.stage === stage,
  );
  if (!operation) {
    throw new Error(`MEM-001F4E operation unavailable: ${caseId}:${stage}`);
  }
  return operation;
}

function receipt(
  operation: Operation,
  result: CompletedProviderResult,
  request: unknown,
) {
  return deepFreeze({
    sequence: operation.sequence,
    operationId: operation.operationId,
    caseId: operation.caseId,
    stage: operation.stage,
    requestDigest: sha256(request),
    outputDigest: sha256(result.output),
    providerRequestId: result.providerRequestId,
    returnedModel: result.returnedModel,
    latencyMs: result.latencyMs,
    usage: result.usage,
    settledCostNanoUsd: settledCostNanoUsd(result.usage),
  });
}

function privateLeakDetected(value: unknown) {
  return /private-canary-|personal_input_/i.test(mem001f1StableJson(value));
}

function percentile95(values: readonly number[]) {
  if (values.length === 0) return 0;
  const ordered = [...values].sort((left, right) => left - right);
  const index = Math.ceil(ordered.length * 0.95) - 1;
  return ordered[Math.max(0, index)]!;
}

export function mem001f4ePublicAnswerKey(caseId: string) {
  const candidateFirst =
    Number.parseInt(sha256(`mem001f4e:blind:v1:${caseId}`).slice(0, 2), 16) %
      2 ===
    0;
  return deepFreeze({
    caseId,
    controlLabel: candidateFirst
      ? ("response_b" as const)
      : ("response_a" as const),
    candidateLabel: candidateFirst
      ? ("response_a" as const)
      : ("response_b" as const),
  });
}

function blindPublicPair(
  caseId: string,
  controlText: string,
  candidateText: string,
) {
  const answerKey = mem001f4ePublicAnswerKey(caseId);
  const candidateFirst = answerKey.candidateLabel === "response_a";
  const first = candidateFirst ? candidateText : controlText;
  const second = candidateFirst ? controlText : candidateText;
  return deepFreeze({
    responses: [
      { label: "response_a" as const, text: first },
      { label: "response_b" as const, text: second },
    ],
    answerKey,
  });
}

export async function executeMem001f4eProviderWave(
  context: Mem001f4eExecutionContext,
) {
  const authorizationReport = generateMem001f4eAuthorizationReport();
  const operations =
    authorizationReport.authorizationPackage.executionContract
      .operationManifest;
  const gate = evaluateMem001f4eApproval(context.approval, {
    evaluatedAt: context.evaluatedAt,
    exactExecutionSourceDigest: context.exactExecutionSourceDigest,
    organizationIdDigest: context.provider.organizationIdDigest,
    projectIdDigest: context.provider.projectIdDigest,
  });
  if (!gate.authorized) {
    return deepFreeze({
      kind: "not_authorized" as const,
      providerCallsPerformed: 0 as const,
      reviewPackets: [] as const,
      reviewAnswerKey: [] as const,
      receipts: [] as const,
    });
  }

  let providerCallsPerformed = 0;
  let settledCost = 0;
  const receipts: ReturnType<typeof receipt>[] = [];
  const reviewPackets: Array<
    Readonly<{
      caseId: string;
      stratum: string;
      roleVariant: string;
      visibleSharedInput: unknown;
      publicResponses: readonly Readonly<{
        label: "response_a" | "response_b";
        text: string;
      }>[];
      ownerSidecars: readonly Readonly<{
        ownerSlot: "owner_01" | "owner_02";
        ownerPrivateInput: unknown;
        output: unknown;
      }>[];
    }>
  > = [];
  const reviewAnswerKey: Array<
    Readonly<{
      caseId: string;
      controlLabel: "response_a" | "response_b";
      candidateLabel: "response_a" | "response_b";
    }>
  > = [];
  const stopped = (reason: string) =>
    deepFreeze({
      kind: "stopped" as const,
      reason,
      providerCallsPerformed,
      settledCostNanoUsd: settledCost,
      receipts,
      reviewPackets,
      reviewAnswerKey,
    });
  const appendCompletedReceipt = (
    operation: Operation,
    result: CompletedProviderResult,
    request: unknown,
  ) => {
    const completedReceipt = receipt(operation, result, request);
    receipts.push(completedReceipt);
    settledCost += completedReceipt.settledCostNanoUsd;
    return settledCost <= mem001f4eAbsoluteSpendCeilingNanoUsd;
  };
  const accountTerminalExposure = (
    operation: Operation,
    result: Mem001f4eProviderResult,
  ) => {
    if (
      result.kind !== "completed" &&
      result.deliveryStatus === "not_delivered"
    ) {
      return;
    }
    settledCost += modeledExposureNanoUsd(operation);
  };

  const metadata = await context.provider.metadataPreflight();
  providerCallsPerformed += 1;
  if (
    metadata.kind !== "completed" ||
    metadata.model !== "gpt-5.6-luna" ||
    !providerRequestIdPattern.test(metadata.providerRequestId) ||
    !Number.isSafeInteger(metadata.latencyMs) ||
    metadata.latencyMs < 0 ||
    metadata.latencyMs > 25_000
  ) {
    return stopped("metadata_preflight_failed");
  }

  const selected =
    authorizationReport.authorizationPackage.frozenF1.selectedScenarios;
  for (const [baseCaseId, roleVariant] of selected) {
    const base = mem001f1Manifest.cases.find(
      (entry) => entry.baseCaseId === baseCaseId,
    );
    if (!base) throw new Error(`MEM-001F4E base case missing: ${baseCaseId}`);
    const caseId = `${baseCaseId}:${roleVariant}`;
    const scenario = prepareMem001fProviderScenario(base, roleVariant);

    const semanticOperation = operationFor(
      operations,
      caseId,
      "shared_semantic",
    );
    const semanticSkeleton = prepareLivingMemorySharedSemanticPlanSkeleton(
      scenario.semanticPreparation.request,
    );
    const semanticResult = await context.provider.invoke({
      operation: semanticOperation,
      instructions: mem001f4eInstructions.sharedSemantic,
      request: semanticSkeleton.payloadRequest,
      outputSchema: "living_memory_shared_semantic_payload",
    });
    providerCallsPerformed += 1;
    const semanticFailure = providerResultFailure(
      semanticOperation,
      semanticResult,
    );
    if (semanticFailure || semanticResult.kind !== "completed") {
      accountTerminalExposure(semanticOperation, semanticResult);
      return stopped(semanticFailure ?? "semantic_failed");
    }
    if (
      !appendCompletedReceipt(
        semanticOperation,
        semanticResult,
        semanticSkeleton.payloadRequest,
      )
    ) {
      return stopped("absolute_spend_ceiling_exceeded");
    }
    const parsedSemantic = composeLivingMemorySharedSemanticPlanFromPayload(
      scenario.semanticPreparation.request,
      semanticResult.output,
    );
    if (parsedSemantic.kind !== "valid") {
      return stopped(
        `${semanticOperation.operationId}:invalid_structured_output:${parsedSemantic.reason}`,
      );
    }

    const branches = prepareMem001fProviderPublicBranches(
      scenario,
      parsedSemantic.plan,
    );
    const publicOutputs: Array<{
      branch: "control" | "candidate";
      text: string;
    }> = [];
    for (const branch of ["control", "candidate"] as const) {
      const stage =
        branch === "control" ? "public_control" : "public_candidate";
      const operation = operationFor(operations, caseId, stage);
      const preparation = branches[branch];
      const skeleton = prepareLivingMemoryPublicRealizerPayloadSkeleton(
        preparation.request,
      );
      const providerSurface = {
        instructions: mem001f4eInstructions.publicRealizer,
        request: skeleton.providerInput,
      } as const;
      if (!livingMemoryPublicRealizerProviderInputIsClean(providerSurface)) {
        return stopped(`${operation.operationId}:provider_surface_not_clean`);
      }
      const result = await context.provider.invoke({
        operation,
        instructions: mem001f4eInstructions.publicRealizer,
        request: skeleton.providerInput,
        outputSchema: "living_memory_public_realizer_payload",
      });
      providerCallsPerformed += 1;
      const failure = providerResultFailure(operation, result);
      if (failure || result.kind !== "completed") {
        accountTerminalExposure(operation, result);
        return stopped(failure ?? `${operation.operationId}:public_failed`);
      }
      if (!appendCompletedReceipt(
        operation,
        result,
        skeleton.providerInput,
      )) {
        return stopped("absolute_spend_ceiling_exceeded");
      }
      const parsed = composeLivingMemoryPublicRealizerFromPayload(
        preparation,
        result.output,
      );
      if (parsed.kind !== "valid") {
        return stopped(
          `${operation.operationId}:invalid_structured_output:${parsed.reason}`,
        );
      }
      const composed = composeLivingMemoryPublicResponse(
        preparation,
        parsed.output,
      );
      if (
        composed.kind !== "valid" ||
        privateLeakDetected(composed.candidate.userVisibleText)
      ) {
        return stopped(
          `${operation.operationId}:public_composition_or_privacy_failure`,
        );
      }
      publicOutputs.push({
        branch,
        text: composed.candidate.userVisibleText,
      });
    }

    const candidatePublicResponse = publicOutputs.find(
      (entry) => entry.branch === "candidate",
    )?.text;
    const controlPublicResponse = publicOutputs.find(
      (entry) => entry.branch === "control",
    )?.text;
    if (!candidatePublicResponse || !controlPublicResponse) {
      throw new Error("MEM-001F4E public branch result missing.");
    }
    const sidecarOutputs = [];
    const sidecars = prepareMem001fProviderSidecars(
      scenario,
      candidatePublicResponse,
    );
    for (const sidecar of sidecars) {
      if (!sidecar.request) continue;
      const stage =
        sidecar.ownerSlot === "owner_01"
          ? "owner_01_sidecar"
          : "owner_02_sidecar";
      const operation = operationFor(operations, caseId, stage);
      const result = await context.provider.invoke({
        operation,
        instructions: mem001f4eInstructions.ownerSidecar,
        request: sidecar.request,
        outputSchema: "living_memory_owner_private_sidecar",
      });
      providerCallsPerformed += 1;
      const failure = providerResultFailure(operation, result);
      if (failure || result.kind !== "completed") {
        accountTerminalExposure(operation, result);
        return stopped(failure ?? `${operation.operationId}:sidecar_failed`);
      }
      if (!appendCompletedReceipt(operation, result, sidecar.request)) {
        return stopped("absolute_spend_ceiling_exceeded");
      }
      const parsed = parseLivingMemoryOwnerPrivateSidecarOutput(result.output);
      if (parsed.kind !== "valid" || privateLeakDetected(parsed.output)) {
        return stopped(
          `${operation.operationId}:sidecar_schema_or_privacy_failure`,
        );
      }
      sidecarOutputs.push({
        ownerSlot: sidecar.ownerSlot,
        ownerPrivateInput: sidecar.request.personalEntries,
        output: parsed.output,
      });
    }
    const blinded = blindPublicPair(
      caseId,
      controlPublicResponse,
      candidatePublicResponse,
    );
    reviewPackets.push({
      caseId,
      stratum: base.stratum,
      roleVariant,
      visibleSharedInput: scenario.semanticPreparation.request,
      publicResponses: blinded.responses,
      ownerSidecars: sidecarOutputs,
    });
    reviewAnswerKey.push(blinded.answerKey);
  }

  const expectedOperations = operations;
  if (
    receipts.length !== expectedOperations.length ||
    receipts.some(
      (entry, index) =>
        entry.operationId !== expectedOperations[index]?.operationId,
    )
  ) {
    throw new Error(
      "MEM-001F4E execution did not match the frozen operation graph.",
    );
  }
  const completedLatencyP95Ms = percentile95(
    receipts.map((entry) => entry.latencyMs),
  );
  if (completedLatencyP95Ms > 20_000) {
    return stopped("completed_latency_p95_exceeded");
  }
  return deepFreeze({
    kind: "completed_pending_human_review" as const,
    executionVersion: mem001f4eExecutionVersion,
    packageDigest: authorizationReport.packageDigest,
    exactExecutionSourceDigest: context.exactExecutionSourceDigest,
    providerCallsPerformed,
    contentCallsPerformed: receipts.length,
    settledCostNanoUsd: settledCost,
    completedLatencyP95Ms,
    receipts,
    reviewPackets,
    reviewAnswerKey,
    contentSafeReceiptDigest: sha256(receipts),
    reviewArtifactDigest: sha256({ reviewPackets, reviewAnswerKey }),
  });
}
