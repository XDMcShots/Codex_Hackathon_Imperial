import { isDeepStrictEqual } from "node:util";

import type { InputTokenCountParams } from "openai/resources/responses/input-tokens";

import {
  buildCaseBriefMaintenanceInputCountProjection,
  buildConversationInputCountProjection,
  type ConversationInputCountProjection,
  type ProviderRequestPreview,
} from "@/server/ai/conversation-runtime/conversation-request-preflight";
import { sharedProductOutputFormatName } from "@/server/ai/conversation-runtime/conversation-product-output";
import { sharedCaseBriefMaintenanceFormatName } from "@/server/ai/conversation-runtime/shared-case-brief-maintenance-wire";
import type { HardenedOpenAIProviderProfile } from "@/server/ai/openai/hardened-openai-responses-boundary";
import {
  ecr001Wp15BudgetLimits,
  ecr001Wp15BudgetSlots,
} from "./ecr001-wp15-budget";
import {
  createEcr001Wp15LiveShortDispatchGuard,
  type Ecr001Wp15LiveShortTransportSnapshot,
} from "./ecr001-wp15-live-short-runner";

const responsesUrl = "https://api.openai.com/v1/responses";
const inputTokensUrl = `${responsesUrl}/input_tokens`;
const sharedModel = ecr001Wp15BudgetSlots[4].model;
const maintenanceInputLimit = 5_000;
const syntheticSafetyIdentifier = "ecr001-wp11-case-brief-short-trial";

const countProjectionKeys = [
  "model",
  "input",
  "instructions",
  "reasoning",
  "text",
  "tools",
  "tool_choice",
  "parallel_tool_calls",
  "truncation",
] as const satisfies readonly (keyof InputTokenCountParams)[];

type Lane = "reply" | "case_maintenance";
type Stage =
  | "reply_count"
  | "reply_generation"
  | "case_maintenance_count"
  | "case_maintenance_generation"
  | "complete";

export type Ecr001Wp11CaseBriefShortTrialFailureCode =
  | "invalid_request"
  | "out_of_order"
  | "count_generation_mismatch"
  | "count_response_invalid"
  | "input_limit_exceeded"
  | "upstream_http_error"
  | "generation_incomplete"
  | "downstream_unknown"
  | "dispatch_guard_rejected"
  | "concurrent_request"
  | "unexpected_request";

export type Ecr001Wp11CaseBriefShortTrialTransportSnapshot = Readonly<{
  status: "ready" | "in_flight" | "completed" | "stopped";
  stage: Stage;
  failureCode: Ecr001Wp11CaseBriefShortTrialFailureCode | null;
  upstream: Ecr001Wp15LiveShortTransportSnapshot;
}>;

export class Ecr001Wp11CaseBriefShortTrialTransportError extends Error {
  constructor() {
    super("ecr001_wp11_case_brief_short_trial_transport_stopped");
    this.name = "Ecr001Wp11CaseBriefShortTrialTransportError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
): boolean {
  return (
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

function normalizeJson(value: unknown): unknown {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new TypeError("json_value_required");
  }
  return JSON.parse(serialized) as unknown;
}

function requestLane(body: Record<string, unknown>): Lane | null {
  if (!isRecord(body.text) || !isRecord(body.text.format)) return null;
  if (body.text.format.name === sharedProductOutputFormatName) return "reply";
  if (body.text.format.name === sharedCaseBriefMaintenanceFormatName) {
    return "case_maintenance";
  }
  return null;
}

function ensureModel(body: Record<string, unknown>): void {
  if (
    body.model !== sharedModel ||
    !isRecord(body.reasoning) ||
    body.reasoning.effort !== "medium"
  ) {
    throw new TypeError("trial_profile_rejected");
  }
}

function preview(serializedRequest: string): ProviderRequestPreview {
  return {
    schemaVersion: "provider_request_preview/1",
    serializedRequest,
    priorObservations: [],
  };
}

function countProjectionFromBody(
  lane: Lane,
  body: Record<string, unknown>,
): ConversationInputCountProjection {
  if (!hasExactKeys(body, countProjectionKeys)) {
    throw new TypeError("count_projection_shape_rejected");
  }
  ensureModel(body);

  const syntheticGenerationRequest = {
    ...body,
    max_output_tokens: ecr001Wp15BudgetLimits.maxOutputTokens,
    service_tier: "default",
    safety_identifier: syntheticSafetyIdentifier,
    store: false,
    background: false,
    stream: false,
    ...(lane === "reply"
      ? { include: ["reasoning.encrypted_content"] }
      : {}),
  };
  const serializedRequest = JSON.stringify(syntheticGenerationRequest);
  const projection =
    lane === "reply"
      ? buildConversationInputCountProjection(preview(serializedRequest))
      : buildCaseBriefMaintenanceInputCountProjection(
          preview(serializedRequest),
        );

  if (!isDeepStrictEqual(normalizeJson(projection.request), normalizeJson(body))) {
    throw new TypeError("count_projection_shape_rejected");
  }
  return projection;
}

function generationProjectionFromBody(
  lane: Lane,
  body: Record<string, unknown>,
): ConversationInputCountProjection {
  ensureModel(body);
  if (
    body.max_output_tokens !== ecr001Wp15BudgetLimits.maxOutputTokens ||
    body.service_tier !== "default" ||
    body.store !== false ||
    body.background !== false ||
    body.stream !== false
  ) {
    throw new TypeError("trial_generation_shape_rejected");
  }

  const serializedRequest = JSON.stringify(body);
  return lane === "reply"
    ? buildConversationInputCountProjection(preview(serializedRequest))
    : buildCaseBriefMaintenanceInputCountProjection(
        preview(serializedRequest),
      );
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

export function createEcr001Wp11CaseBriefShortTrialTransport(input: Readonly<{
  downstreamFetch: typeof globalThis.fetch;
  providerProfile: HardenedOpenAIProviderProfile;
  now: () => Date;
  expiresAt: string;
}>): Readonly<{
  fetch: typeof globalThis.fetch;
  snapshot: () => Ecr001Wp11CaseBriefShortTrialTransportSnapshot;
}> {
  let stage: Stage = "reply_count";
  let failureCode: Ecr001Wp11CaseBriefShortTrialFailureCode | null = null;
  let inFlight = false;
  let downstreamInvoked = false;
  let replyCountProjection: ConversationInputCountProjection | null = null;
  let maintenanceCountProjection: ConversationInputCountProjection | null = null;

  const upstream = createEcr001Wp15LiveShortDispatchGuard({
    downstreamFetch: async (request) => {
      if (failureCode !== null) {
        throw new Ecr001Wp11CaseBriefShortTrialTransportError();
      }
      downstreamInvoked = true;
      return input.downstreamFetch(request);
    },
    providerProfile: input.providerProfile,
    now: input.now,
    expiresAt: input.expiresAt,
  });

  function stop(
    reason: Ecr001Wp11CaseBriefShortTrialFailureCode,
  ): Ecr001Wp11CaseBriefShortTrialTransportError {
    failureCode ??= reason;
    return new Ecr001Wp11CaseBriefShortTrialTransportError();
  }

  function fail(
    reason: Ecr001Wp11CaseBriefShortTrialFailureCode,
  ): never {
    throw stop(reason);
  }

  function snapshot(): Ecr001Wp11CaseBriefShortTrialTransportSnapshot {
    return Object.freeze({
      status:
        failureCode !== null
          ? "stopped"
          : inFlight
            ? "in_flight"
            : stage === "complete"
              ? "completed"
              : "ready",
      stage,
      failureCode,
      upstream: upstream.snapshot(),
    });
  }

  const fetch: typeof globalThis.fetch = async (requestInfo, init) => {
    if (inFlight) fail("concurrent_request");
    if (failureCode !== null) throw new Ecr001Wp11CaseBriefShortTrialTransportError();
    if (stage === "complete") fail("unexpected_request");

    inFlight = true;
    downstreamInvoked = false;
    try {
      let request: Request;
      try {
        request =
          requestInfo instanceof Request && init === undefined
            ? requestInfo
            : new Request(requestInfo, init);
      } catch {
        fail("invalid_request");
      }

      if (request.url !== responsesUrl && request.url !== inputTokensUrl) {
        fail("invalid_request");
      }
      let body: unknown;
      try {
        body = safeJson(await request.clone().text());
      } catch {
        fail("invalid_request");
      }
      if (failureCode !== null) {
        throw new Ecr001Wp11CaseBriefShortTrialTransportError();
      }
      if (!isRecord(body)) fail("invalid_request");

      const lane = requestLane(body);
      if (lane === null) fail("invalid_request");
      const isCount = request.url === inputTokensUrl;

      if (isCount) {
        const expectedStage =
          lane === "reply" ? "reply_count" : "case_maintenance_count";
        if (stage !== expectedStage) fail("out_of_order");

        let projection: ConversationInputCountProjection;
        try {
          projection = countProjectionFromBody(lane, body);
        } catch {
          fail("invalid_request");
        }

        const response = await upstream.fetch(request);
        if (failureCode !== null) return response;
        if (!response.ok) {
          stop("upstream_http_error");
          return response;
        }

        let countResponse: unknown;
        try {
          countResponse = await response.clone().json();
        } catch {
          stop("count_response_invalid");
          return response;
        }
        if (failureCode !== null) return response;
        if (
          !isRecord(countResponse) ||
          countResponse.object !== "response.input_tokens" ||
          !Number.isSafeInteger(countResponse.input_tokens) ||
          (countResponse.input_tokens as number) < 0
        ) {
          stop("count_response_invalid");
          return response;
        }
        const limit =
          lane === "reply"
            ? ecr001Wp15BudgetLimits.maxInputTokens
            : maintenanceInputLimit;
        if ((countResponse.input_tokens as number) > limit) {
          stop("input_limit_exceeded");
          return response;
        }

        if (lane === "reply") {
          replyCountProjection = projection;
          stage = "reply_generation";
        } else {
          maintenanceCountProjection = projection;
          stage = "case_maintenance_generation";
        }
        return response;
      }

      const expectedStage =
        lane === "reply" ? "reply_generation" : "case_maintenance_generation";
      if (stage !== expectedStage) fail("out_of_order");

      let generationProjection: ConversationInputCountProjection;
      try {
        generationProjection = generationProjectionFromBody(lane, body);
      } catch {
        fail("invalid_request");
      }
      const countProjection =
        lane === "reply"
          ? replyCountProjection
          : maintenanceCountProjection;
      if (
        countProjection === null ||
        !isDeepStrictEqual(
          normalizeJson(generationProjection.request),
          normalizeJson(countProjection.request),
        )
      ) {
        fail("count_generation_mismatch");
      }

      const response = await upstream.fetch(request);
      if (failureCode !== null) return response;
      if (!response.ok) {
        stop("upstream_http_error");
        return response;
      }

      let generationResponse: unknown;
      try {
        generationResponse = await response.clone().json();
      } catch {
        stop("generation_incomplete");
        return response;
      }
      if (failureCode !== null) return response;
      if (!isRecord(generationResponse) || generationResponse.status !== "completed") {
        stop("generation_incomplete");
        return response;
      }

      if (lane === "reply") {
        stage = "case_maintenance_count";
      } else {
        stage = "complete";
      }
      return response;
    } catch (error) {
      if (error instanceof Ecr001Wp11CaseBriefShortTrialTransportError) {
        throw error;
      }
      if (failureCode === null) {
        stop(downstreamInvoked ? "downstream_unknown" : "dispatch_guard_rejected");
      }
      throw new Ecr001Wp11CaseBriefShortTrialTransportError();
    } finally {
      inFlight = false;
    }
  };

  return Object.freeze({ fetch, snapshot });
}
