import { createHash } from "node:crypto";

import type { InputTokenCountParams } from "openai/resources/responses/input-tokens";

import {
  createHardenedOpenAIInputTokenCountBoundary,
  type HardenedOpenAIProviderProfile,
} from "@/server/ai/openai/hardened-openai-responses-boundary";

import {
  ecr001Wp15BudgetSlots,
  type Ecr001Wp15BudgetGate,
} from "./ecr001-wp15-budget";
import type { Ecr001Wp15BatchReceipt } from "./ecr001-wp15-batch-receipt";
import { projectEcr001Wp15GenerationRequest } from "./ecr001-wp15-wire";

const responsesURL = "https://api.openai.com/v1/responses";
const legacySlotIds = [
  "personal_legacy_1",
  "personal_legacy_2",
  "shared_legacy_1",
  "shared_legacy_2",
] as const;
type LegacySlotId = (typeof legacySlotIds)[number];

export type Ecr001Wp15LegacyFetchRequest = Readonly<{
  url: string;
  method: string;
  serializedRequest: string;
  clientRequestId: string | null;
  abortSignal?: AbortSignal;
}>;

export type Ecr001Wp15LegacyFetchTransport = () => Promise<Response>;

export type Ecr001Wp15LegacyCountRequest = Readonly<{
  url: string;
  method: string;
  serializedRequest: string;
  clientRequestId: string | null;
}>;

export type Ecr001Wp15LegacyCountOutboundPreflight = (
  request: Ecr001Wp15LegacyCountRequest,
) => void;

export type Ecr001Wp15LegacyCountExecution = Readonly<{
  data: unknown;
  response: Response;
  request: Ecr001Wp15LegacyCountRequest;
}>;

export type Ecr001Wp15LegacyCountBoundary = Readonly<{
  countInputTokens: (
    request: Readonly<InputTokenCountParams>,
    options: Readonly<{
      clientRequestId: string;
      abortSignal?: AbortSignal;
      preflightOutbound: Ecr001Wp15LegacyCountOutboundPreflight;
    }>,
  ) => Promise<Ecr001Wp15LegacyCountExecution>;
}>;

export type Ecr001Wp15HardenedLegacyCountBoundaryOptions = Readonly<{
  environment: Readonly<Record<string, string | undefined>>;
  profile: HardenedOpenAIProviderProfile;
  fetch: typeof globalThis.fetch;
}>;

export type Ecr001Wp15LegacyFetch = (
  request: Ecr001Wp15LegacyFetchRequest,
  transport: Ecr001Wp15LegacyFetchTransport,
) => Promise<Response>;

export type Ecr001Wp15LegacyFetchOptions = Readonly<{
  slotId: LegacySlotId;
  budget: Ecr001Wp15BudgetGate;
  receipt: Ecr001Wp15BatchReceipt;
  countBoundary: Ecr001Wp15LegacyCountBoundary;
}>;

export function createEcr001Wp15HardenedLegacyCountBoundary(
  options: Ecr001Wp15HardenedLegacyCountBoundaryOptions,
): Ecr001Wp15LegacyCountBoundary {
  type ActiveCall = {
    preflightOutbound: Ecr001Wp15LegacyCountOutboundPreflight;
    request: Ecr001Wp15LegacyCountRequest | null;
    fetchStarted: boolean;
  };

  let activeCall: ActiveCall | null = null;

  const boundary = createHardenedOpenAIInputTokenCountBoundary({
    environment: options.environment,
    profile: options.profile,
    fetch: async (input, init) => {
      const call = activeCall;
      if (!call) throw new Error("ecr001_legacy_count_scope_missing");
      if (call.fetchStarted) {
        throw new Error("ecr001_legacy_count_request_reused");
      }
      call.fetchStarted = true;

      const request = new Request(input, { ...init, redirect: "manual" });
      const outboundRequest = Object.freeze({
        url: request.url,
        method: request.method.toUpperCase(),
        serializedRequest: await request.clone().text(),
        clientRequestId: request.headers.get("x-client-request-id"),
      });
      call.request = outboundRequest;
      call.preflightOutbound(outboundRequest);
      return options.fetch(request);
    },
  });

  return Object.freeze({
    async countInputTokens(request, requestOptions) {
      if (activeCall !== null) {
        throw new Error("ecr001_legacy_count_parallel_call_rejected");
      }

      const call: ActiveCall = {
        preflightOutbound: requestOptions.preflightOutbound,
        request: null,
        fetchStarted: false,
      };
      activeCall = call;
      try {
        const execution = await boundary.countInputTokens(request, {
          clientRequestId: requestOptions.clientRequestId,
          ...(requestOptions.abortSignal
            ? { abortSignal: requestOptions.abortSignal }
            : {}),
        });
        if (call.request === null) {
          throw new Error("ecr001_legacy_count_raw_request_missing");
        }
        return {
          data: execution.data,
          response: execution.response,
          request: call.request,
        };
      } finally {
        activeCall = null;
      }
    },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function inputTokenCount(value: unknown): number | null {
  if (!isRecord(value) || value.object !== "response.input_tokens") {
    return null;
  }
  return typeof value.input_tokens === "number" &&
    Number.isSafeInteger(value.input_tokens) &&
    value.input_tokens >= 0
    ? value.input_tokens
    : null;
}

function requireGenerationRequest(request: Ecr001Wp15LegacyFetchRequest) {
  if (request.method !== "POST" || request.url !== responsesURL) {
    throw new Error("ecr001_legacy_fetch_scope_rejected");
  }
  if (
    typeof request.clientRequestId !== "string" ||
    request.clientRequestId.trim().length === 0
  ) {
    throw new Error("ecr001_legacy_fetch_request_id_missing");
  }
}

export function createEcr001Wp15LegacyFetch(
  options: Ecr001Wp15LegacyFetchOptions,
): Ecr001Wp15LegacyFetch {
  const slot = ecr001Wp15BudgetSlots.find(
    (candidate) => candidate.id === options.slotId,
  );
  if (
    !slot ||
    !legacySlotIds.includes(slot.id as LegacySlotId) ||
    (slot.lane !== "personal_legacy" && slot.lane !== "shared_legacy")
  ) {
    throw new Error("ecr001_legacy_fetch_slot_invalid");
  }

  return async (request, transport) => {
    requireGenerationRequest(request);
    const projection = projectEcr001Wp15GenerationRequest({
      lane: slot.lane,
      serializedRequest: request.serializedRequest,
    });
    if (
      projection.status !== "projected" ||
      projection.lane !== slot.lane ||
      projection.kind !==
        (slot.lane === "personal_legacy"
          ? "legacy_personal_reply"
          : "legacy_shared_reply") ||
      projection.model !== slot.model
    ) {
      throw new Error("ecr001_legacy_generation_projection_rejected");
    }
    if (request.abortSignal?.aborted) {
      throw new Error("ecr001_legacy_generation_aborted");
    }

    const countId = `legacy_count_${sha256(request.clientRequestId!)}`;
    const started = options.budget.beginCount({
      lane: slot.lane,
      slotId: slot.id,
      countId,
      model: slot.model,
      expectedRequestDigest: projection.requestDigest,
      expectedProjectionDigest: projection.projectionDigest,
      outputTokenLimit: projection.outputTokenLimit,
    });
    if (started.status !== "authorized") {
      throw new Error(`ecr001_legacy_count_${started.reason}`);
    }

    let countExecution: Ecr001Wp15LegacyCountExecution;
    const outboundPreflight = {
      consumed: false,
      failureReason: null as "rejected" | "reused" | null,
      verifiedRequest: null as Ecr001Wp15LegacyCountRequest | null,
    };
    const preflightOutbound: Ecr001Wp15LegacyCountOutboundPreflight = (
      outboundRequest,
    ) => {
      if (outboundPreflight.consumed) {
        outboundPreflight.failureReason = "reused";
        throw new Error("ecr001_legacy_count_outbound_reused");
      }
      outboundPreflight.consumed = true;
      if (
        outboundRequest.url !== `${responsesURL}/input_tokens` ||
        outboundRequest.method !== "POST" ||
        outboundRequest.clientRequestId !== countId ||
        sha256(outboundRequest.serializedRequest) !==
          projection.projectionDigest
      ) {
        outboundPreflight.failureReason = "rejected";
        throw new Error("ecr001_legacy_count_outbound_rejected");
      }
      outboundPreflight.verifiedRequest = Object.freeze({ ...outboundRequest });
    };
    try {
      countExecution = await options.countBoundary.countInputTokens(
        projection.countRequest,
        {
          clientRequestId: countId,
          ...(request.abortSignal ? { abortSignal: request.abortSignal } : {}),
          preflightOutbound,
        },
      );
    } catch {
      options.budget.completeCount(started.ticket, { status: "unavailable" });
      throw new Error(
        outboundPreflight.failureReason === null
          ? "ecr001_legacy_count_transport_failed"
          : `ecr001_legacy_count_outbound_${outboundPreflight.failureReason}`,
      );
    }
    if (
      outboundPreflight.failureReason !== null ||
      outboundPreflight.verifiedRequest === null
    ) {
      options.budget.completeCount(started.ticket, { status: "unavailable" });
      throw new Error(
        outboundPreflight.failureReason === null
          ? "ecr001_legacy_count_outbound_missing"
          : `ecr001_legacy_count_outbound_${outboundPreflight.failureReason}`,
      );
    }
    const verifiedOutboundRequest = outboundPreflight.verifiedRequest;

    const countRequestMatches =
      countExecution.request.url === `${responsesURL}/input_tokens` &&
      countExecution.request.method === "POST" &&
      countExecution.request.clientRequestId === countId &&
      countExecution.request.url === verifiedOutboundRequest.url &&
      countExecution.request.method === verifiedOutboundRequest.method &&
      countExecution.request.clientRequestId ===
        verifiedOutboundRequest.clientRequestId &&
      countExecution.request.serializedRequest ===
        verifiedOutboundRequest.serializedRequest &&
      sha256(countExecution.request.serializedRequest) ===
        projection.projectionDigest;
    const countedTokens = countRequestMatches &&
      countExecution.response.ok &&
      !countExecution.response.redirected
      ? inputTokenCount(countExecution.data)
      : null;
    if (countedTokens === null) {
      options.budget.completeCount(started.ticket, { status: "unavailable" });
      throw new Error("ecr001_legacy_count_response_invalid");
    }
    if (request.abortSignal?.aborted) {
      options.budget.completeCount(started.ticket, { status: "unavailable" });
      throw new Error("ecr001_legacy_count_aborted");
    }
    const completedCount = options.budget.completeCount(started.ticket, {
      status: "counted",
      requestDigest: projection.requestDigest,
      projectionDigest: projection.projectionDigest,
      inputTokens: countedTokens,
      method: "provider_input_tokens",
    });
    if (completedCount.status !== "recorded") {
      throw new Error(`ecr001_legacy_count_${completedCount.reason}`);
    }

    const generated = await options.budget.runGeneration(
      {
        lane: slot.lane,
        slotId: slot.id,
        countId,
        model: slot.model,
        requestDigest: projection.requestDigest,
        projectionDigest: projection.projectionDigest,
        outputTokenLimit: projection.outputTokenLimit,
      },
      async (reservation) => {
        const receiptResult = await options.receipt.runReservedGeneration(
          {
            slotId: slot.id,
            requestDigest: projection.requestDigest,
            reservedNanoUsd: reservation.reservedNanoUsd,
          },
          async () => {
            if (request.abortSignal?.aborted) {
              throw new Error("ecr001_legacy_generation_aborted");
            }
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
    );

    if (generated.status !== "generated") {
      throw new Error(
        generated.status === "unknown"
          ? "ecr001_legacy_generation_unknown"
          : `ecr001_legacy_generation_${generated.reason}`,
      );
    }
    return generated.value;
  };
}
