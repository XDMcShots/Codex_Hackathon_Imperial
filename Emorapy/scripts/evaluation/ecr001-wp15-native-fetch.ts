import { createHash } from "node:crypto";

import {
  ecr001Wp15BudgetSlots,
  type Ecr001Wp15BudgetGate,
  type Ecr001Wp15BudgetVerifiedAdmissionEvidence,
} from "./ecr001-wp15-budget";
import type { Ecr001Wp15BatchReceipt } from "./ecr001-wp15-batch-receipt";
import {
  projectEcr001Wp15GenerationRequest,
  validLocalFunctionTools,
  type Ecr001Wp15WireProjection,
} from "./ecr001-wp15-wire";
import {
  captureConversationInputCountProjection,
  type ConversationInputCountProjection,
} from "@/server/ai/conversation-runtime/conversation-request-preflight";

export type Ecr001Wp15NativeFetchSlotId =
  | "personal_ecr_1"
  | "personal_ecr_2"
  | "shared_ecr_1"
  | "shared_ecr_2"
  | "shared_long_history_1"
  | "shared_long_history_2"
  | "shared_long_history_3"
  | "shared_long_history_4";
const responsesURL = "https://api.openai.com/v1/responses";
const countURL = `${responsesURL}/input_tokens`;
export type Ecr001Wp15NativeFetchRequest = Readonly<{
  url: string;
  method: string;
  serializedRequest: string;
  clientRequestId: string | null;
}>;

export type Ecr001Wp15NativeFetchTransport = () => Promise<Response>;

export type Ecr001Wp15VerifiedNativeCount<Scope> = Readonly<{
  scope: Scope;
  operationId: string;
  countId: string;
  slotId: Ecr001Wp15NativeFetchSlotId;
  countRequestDigest: string;
  projectionDigest: string;
  inputTokens: number;
  preview: ConversationInputCountProjection;
}>;

export class Ecr001Wp15NativeCountStop extends Error {
  readonly reason = "compaction_not_triggered" as const;

  constructor() {
    super("ecr001_wp15_compaction_not_triggered");
    this.name = "Ecr001Wp15NativeCountStop";
  }
}

type CountOperation = Readonly<{ operationId: string }>;

type VerifiedGenerationAdmission = Readonly<{
  operationId: string;
  evidence: Ecr001Wp15BudgetVerifiedAdmissionEvidence;
}>;

export type Ecr001Wp15NativeFetch = (
  request: Ecr001Wp15NativeFetchRequest,
  transport: Ecr001Wp15NativeFetchTransport,
) => Promise<Response>;

export type Ecr001Wp15NativeFetchOptions<Scope> = Readonly<{
  slotId: Ecr001Wp15NativeFetchSlotId;
  subsequentSlotIds?: readonly Ecr001Wp15NativeFetchSlotId[];
  scope: Scope;
  budget: Ecr001Wp15BudgetGate;
  receipt: Ecr001Wp15BatchReceipt;
  resolveCountOperation: (
    scope: Scope,
  ) => Promise<CountOperation | null>;
  readVerifiedGenerationAdmission: (input: Readonly<{
    scope: Scope;
    operationId: string;
    countId: string;
    slotId: Ecr001Wp15NativeFetchSlotId;
    request: Ecr001Wp15NativeFetchRequest;
    projection: Extract<Ecr001Wp15WireProjection, { status: "projected" }>;
  }>) => Promise<VerifiedGenerationAdmission | null>;
  onVerifiedCount?: (input: Ecr001Wp15VerifiedNativeCount<Scope>) => void;
}>;

type CountRecord = Readonly<{
  countId: string;
  operationId: string;
  projectionDigest: string;
  slotId: Ecr001Wp15NativeFetchSlotId;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function parseCountRequest(
  serializedRequest: string,
  model: string,
): Readonly<{
  projectionDigest: string;
  preview: ConversationInputCountProjection;
}> {
  let value: unknown;
  try {
    value = JSON.parse(serializedRequest) as unknown;
  } catch {
    throw new Error("ecr001_native_count_invalid_json");
  }
  if (!isRecord(value)) throw new Error("ecr001_native_count_invalid_body");

  if (value.model !== model) {
    throw new Error("ecr001_native_count_invalid_body");
  }
  const rawDigest = sha256(serializedRequest);
  const projection = captureConversationInputCountProjection({
    schemaVersion: "ecr_input_count_projection/1",
    requestDigest: rawDigest,
    projectionDigest: rawDigest,
    request: value,
  });
  if (!projection || !validLocalFunctionTools(projection.request.tools)) {
    throw new Error("ecr001_native_count_invalid_body");
  }
  return Object.freeze({
    projectionDigest: rawDigest,
    preview: projection,
  });
}

function parseInputTokenCount(value: unknown): number | null {
  if (!isRecord(value) || value.object !== "response.input_tokens") {
    return null;
  }
  const inputTokens = value.input_tokens;
  return typeof inputTokens === "number" &&
    Number.isSafeInteger(inputTokens) &&
    inputTokens >= 0
    ? inputTokens
    : null;
}

function requireExactPost(request: Ecr001Wp15NativeFetchRequest, url: string) {
  if (request.method !== "POST" || request.url !== url) {
    throw new Error("ecr001_native_fetch_scope_rejected");
  }
}

function requireClientRequestId(request: Ecr001Wp15NativeFetchRequest): string {
  if (
    typeof request.clientRequestId !== "string" ||
    request.clientRequestId.trim().length === 0
  ) {
    throw new Error("ecr001_native_fetch_request_id_missing");
  }
  return request.clientRequestId;
}

export function createEcr001Wp15NativeFetch<Scope>(
  options: Ecr001Wp15NativeFetchOptions<Scope>,
): Ecr001Wp15NativeFetch {
  const slotIds = [options.slotId, ...(options.subsequentSlotIds ?? [])];
  const isSingleReplySlot =
    slotIds.length === 1 &&
    (slotIds[0] === "personal_ecr_1" ||
      slotIds[0] === "personal_ecr_2" ||
      slotIds[0] === "shared_ecr_1" ||
      slotIds[0] === "shared_ecr_2");
  const isSharedLongHistorySequence =
    (slotIds.length === 2 || slotIds.length === 4) &&
    slotIds[0] === "shared_long_history_1" &&
    slotIds[1] === "shared_long_history_2" &&
    (slotIds.length === 2 ||
      (slotIds[2] === "shared_long_history_3" &&
        slotIds[3] === "shared_long_history_4"));
  if (!isSingleReplySlot && !isSharedLongHistorySequence) {
    throw new Error("ecr001_native_fetch_slot_invalid");
  }
  const slots = slotIds.map((slotId) => {
    const slot = ecr001Wp15BudgetSlots.find(
      (candidate) => candidate.id === slotId,
    );
    if (
      !slot ||
      (slot.lane !== "personal_ecr" &&
        slot.lane !== "shared_ecr" &&
        slot.lane !== "shared_long_history")
    ) {
      throw new Error("ecr001_native_fetch_slot_invalid");
    }
    return slot;
  });

  const counts = new Map<string, CountRecord>();
  let generationSlotIndex = 0;

  return async (request, transport) => {
    if (request.url === countURL) {
      requireExactPost(request, countURL);
      const countId = requireClientRequestId(request);
      const activeSlotId = slotIds[generationSlotIndex];
      const activeSlot = slots[generationSlotIndex];
      if (!activeSlot || !activeSlotId) {
        throw new Error("ecr001_native_count_slot_sequence_exhausted");
      }
      const parsed = parseCountRequest(
        request.serializedRequest,
        activeSlot.model,
      );
      const operation = await options.resolveCountOperation(options.scope);
      if (
        !operation ||
        typeof operation.operationId !== "string" ||
        operation.operationId.length === 0
      ) {
        throw new Error("ecr001_native_count_operation_unavailable");
      }

      const started = options.budget.beginProjectedCount({
        lane: activeSlot.lane,
        slotId: activeSlot.id,
        countId,
        model: activeSlot.model,
        operationId: operation.operationId,
        projectionDigest: parsed.projectionDigest,
      });
      if (started.status !== "authorized") {
        throw new Error(`ecr001_native_count_${started.reason}`);
      }

      let response: Response;
      try {
        response = await transport();
      } catch {
        options.budget.completeProjectedCount(started.ticket, {
          status: "unavailable",
        });
        throw new Error("ecr001_native_count_transport_failed");
      }
      if (!response.ok) {
        options.budget.completeProjectedCount(started.ticket, {
          status: "unavailable",
        });
        return response;
      }

      const inputTokens = parseInputTokenCount(
        await response.clone().json().catch(() => null),
      );
      if (inputTokens === null) {
        options.budget.completeProjectedCount(started.ticket, {
          status: "unavailable",
        });
        throw new Error("ecr001_native_count_response_invalid");
      }
      const completed = options.budget.completeProjectedCount(started.ticket, {
        status: "counted",
        projectionDigest: parsed.projectionDigest,
        inputTokens,
        method: "provider_input_tokens",
      });
      if (completed.status !== "recorded") {
        throw new Error(`ecr001_native_count_${completed.reason}`);
      }
      counts.set(countId, Object.freeze({
        countId,
        operationId: operation.operationId,
        projectionDigest: parsed.projectionDigest,
        slotId: activeSlotId,
      }));
      options.onVerifiedCount?.(Object.freeze({
        scope: options.scope,
        operationId: operation.operationId,
        countId,
        slotId: activeSlotId,
        countRequestDigest: parsed.preview.requestDigest,
        projectionDigest: parsed.preview.projectionDigest,
        inputTokens,
        preview: parsed.preview,
      }));
      return response;
    }

    requireExactPost(request, responsesURL);
    requireClientRequestId(request);
    const activeSlotId = slotIds[generationSlotIndex];
    const activeSlot = slots[generationSlotIndex];
    if (!activeSlot || !activeSlotId) {
      throw new Error("ecr001_native_generation_slot_sequence_exhausted");
    }
    const projection = projectEcr001Wp15GenerationRequest({
      lane: activeSlot.lane,
      serializedRequest: request.serializedRequest,
    });
    const expectedKind =
      activeSlot.id === "shared_long_history_1"
        ? "native_summary"
        : "native_reply";
    if (
      projection.status !== "projected" ||
      projection.lane !== activeSlot.lane ||
      projection.kind !== expectedKind ||
      projection.model !== activeSlot.model
    ) {
      throw new Error("ecr001_native_generation_projection_rejected");
    }

    const matchingCounts = [...counts.values()].filter(
      (count) =>
        count.slotId === activeSlot.id &&
        count.projectionDigest === projection.projectionDigest,
    );
    if (matchingCounts.length !== 1) {
      throw new Error("ecr001_native_generation_count_unavailable");
    }
    const count = matchingCounts[0]!;
    const verified = await options.readVerifiedGenerationAdmission({
      scope: options.scope,
      operationId: count.operationId,
      countId: count.countId,
      slotId: activeSlotId,
      request,
      projection,
    });
    if (
      !verified ||
      verified.operationId !== count.operationId ||
      verified.evidence.operationId !== count.operationId
    ) {
      throw new Error("ecr001_native_generation_admission_unavailable");
    }

    const result = await options.budget.runGeneration(
      {
        lane: activeSlot.lane,
        slotId: activeSlot.id,
        countId: count.countId,
        model: activeSlot.model,
        requestDigest: projection.requestDigest,
        projectionDigest: projection.projectionDigest,
        outputTokenLimit: projection.outputTokenLimit,
      },
      async (reservation) => {
        const receiptResult = await options.receipt.runReservedGeneration(
          {
            slotId: activeSlot.id,
            requestDigest: projection.requestDigest,
            reservedNanoUsd: reservation.reservedNanoUsd,
          },
          async () => {
            const response = await transport();
            return response.ok && !response.redirected
              ? { status: "completed", value: response }
              : { status: "unknown" };
          },
        );
        return receiptResult.status === "completed"
          ? receiptResult
          : { status: "unknown" as const };
      },
      verified.evidence,
    );
    if (result.status === "blocked") {
      throw new Error(`ecr001_native_generation_${result.reason}`);
    }
    if (result.status !== "generated") {
      throw new Error("ecr001_native_generation_unknown");
    }
    counts.delete(count.countId);
    generationSlotIndex = Math.min(generationSlotIndex + 1, slots.length - 1);
    return result.value;
  };
}
