import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import type { InputTokenCountParams } from "openai/resources/responses/input-tokens";
import { zodTextFormat } from "openai/helpers/zod";

import {
  buildConversationInputCountProjection,
  buildSummaryInputCountProjection,
  type ConversationInputCountProjection,
  type ProviderRequestPreview,
} from "@/server/ai/conversation-runtime/conversation-request-preflight";
import { modelTaskRegistry } from "@/server/ai/contracts/task-registry";
import { ConversationRequestPreflightError } from "@/server/ai/conversation-runtime/conversation-request-preflight";
import {
  openAIModelTaskOutputSchemas,
  privateCurrentTurnOpenAISchema,
} from "@/server/ai/openai/openai-output-schemas";

export type Ecr001Wp15WireLane =
  | "personal_legacy"
  | "personal_ecr"
  | "shared_legacy"
  | "shared_ecr"
  | "shared_long_history";

export type Ecr001Wp15WireKind =
  | "legacy_personal_reply"
  | "legacy_shared_reply"
  | "native_reply"
  | "native_summary";

export type Ecr001Wp15WireRejectionReason =
  | "invalid_generation_json"
  | "invalid_generation_request"
  | "invalid_model_input"
  | "unsupported_model_input_field"
  | "unsupported_native_tool"
  | "unsupported_request_field"
  | "wrong_lane_model";

export type Ecr001Wp15WireProjection =
  | Readonly<{
      status: "projected";
      schemaVersion: "ecr001_wp15_wire_projection/1";
      lane: Ecr001Wp15WireLane;
      kind: Ecr001Wp15WireKind;
      requestDigest: string;
      projectionDigest: string;
      countRequest: Readonly<InputTokenCountParams>;
      model: "gpt-5.6-luna" | "gpt-5.6-sol";
      outputTokenLimit: number;
      serviceTier: "default";
    }>
  | Readonly<{
      status: "rejected";
      lane: Ecr001Wp15WireLane;
      reason: Ecr001Wp15WireRejectionReason;
    }>;

export type Ecr001Wp15WireProjectionInput = Readonly<{
  lane: Ecr001Wp15WireLane;
  serializedRequest: string;
}>;

const digestPattern = /^[a-f0-9]{64}$/;
const localToolNames = new Set(["search_history", "read_source"]);
const countRequestFields = [
  "model",
  "input",
  "instructions",
  "reasoning",
  "text",
  "tools",
  "tool_choice",
  "parallel_tool_calls",
  "truncation",
] as const;
const personalLegacyRequestKeys = [
  "model",
  "instructions",
  "input",
  "max_output_tokens",
  "reasoning",
  "safety_identifier",
  "store",
  "text",
] as const;
const sharedLegacyRequestKeys = [
  ...personalLegacyRequestKeys,
  "truncation",
  "service_tier",
  "background",
  "tools",
  "tool_choice",
  "parallel_tool_calls",
  "include",
  "prompt_cache_options",
] as const;
const legacyModelInputKeys = [
  "taskId",
  "purpose",
  "locale",
  "privateTurnContext",
  "conversationContext",
  "sources",
  "deliveryPolicy",
  "personalSupportContext",
  "relationshipSupportContext",
  "requestedEffect",
  "requestedIntervention",
  "requestedLearningEffect",
  "requestedLivingMemoryEffect",
  "charterMode",
  "constraints",
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(
  value: Record<string, unknown>,
  allowedKeys: readonly string[],
): boolean {
  const allowed = new Set(allowedKeys);
  return Object.keys(value).every((key) => allowed.has(key));
}

function hasExactKeys(
  value: Record<string, unknown>,
  expectedKeys: readonly string[],
): boolean {
  return (
    Object.keys(value).length === expectedKeys.length &&
    expectedKeys.every((key) => Object.hasOwn(value, key))
  );
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value as Record<string, unknown>)) {
      deepFreeze(nested);
    }
    Object.freeze(value);
  }
  return value;
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function rejected(
  lane: Ecr001Wp15WireLane,
  reason: Ecr001Wp15WireRejectionReason,
): Ecr001Wp15WireProjection {
  return Object.freeze({ status: "rejected", lane, reason });
}

function expectedModelForLane(
  lane: Ecr001Wp15WireLane,
): "gpt-5.6-luna" | "gpt-5.6-sol" {
  return lane === "personal_legacy" || lane === "personal_ecr"
    ? "gpt-5.6-luna"
    : "gpt-5.6-sol";
}

function outputLimitForTask(
  taskId: "AI-PRI-CONVERSE-001" | "AI-SHR-CONVERSE-001",
) {
  return modelTaskRegistry[taskId].maxOutputTokens;
}

function expectedLegacyFormat(
  taskId: "AI-PRI-CONVERSE-001" | "AI-SHR-CONVERSE-001",
  privateCurrentTurn = false,
): unknown {
  const format = zodTextFormat(
    privateCurrentTurn
      ? privateCurrentTurnOpenAISchema
      : openAIModelTaskOutputSchemas[taskId],
    taskId.toLowerCase().replaceAll("-", "_"),
  );
  return JSON.parse(JSON.stringify(format)) as unknown;
}

function isNonemptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function parseModelInput(
  input: unknown,
  taskId: "AI-PRI-CONVERSE-001" | "AI-SHR-CONVERSE-001",
):
  | Readonly<{ status: "parsed"; value: Record<string, unknown> }>
  | Readonly<{
      status: "rejected";
      reason: "invalid_model_input" | "unsupported_model_input_field";
    }> {
  if (typeof input !== "string") {
    return { status: "rejected", reason: "invalid_model_input" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(input) as unknown;
  } catch {
    return { status: "rejected", reason: "invalid_model_input" };
  }
  if (!isRecord(parsed)) {
    return { status: "rejected", reason: "invalid_model_input" };
  }
  if (!hasOnlyKeys(parsed, legacyModelInputKeys)) {
    return { status: "rejected", reason: "unsupported_model_input_field" };
  }
  if (
    parsed.taskId !== taskId ||
    parsed.purpose !==
      (taskId === "AI-PRI-CONVERSE-001"
        ? "private_conversation"
        : "shared_conversation") ||
    parsed.locale !== "en"
  ) {
    return { status: "rejected", reason: "invalid_model_input" };
  }
  return { status: "parsed", value: parsed };
}

function validLegacyRequest(
  lane: "personal_legacy" | "shared_legacy",
  request: Record<string, unknown>,
): Ecr001Wp15WireRejectionReason | null {
  const taskId =
    lane === "personal_legacy" ? "AI-PRI-CONVERSE-001" : "AI-SHR-CONVERSE-001";
  const keys =
    lane === "personal_legacy"
      ? personalLegacyRequestKeys
      : sharedLegacyRequestKeys;
  if (!hasExactKeys(request, keys)) return "unsupported_request_field";
  if (
    !isSafeOutputLimit(request.max_output_tokens) ||
    request.max_output_tokens > outputLimitForTask(taskId)
  ) {
    return "invalid_generation_request";
  }
  const parsedInput = parseModelInput(request.input, taskId);
  if (parsedInput.status === "rejected") return parsedInput.reason;
  if (
    !isNonemptyString(request.instructions) ||
    !isNonemptyString(request.safety_identifier) ||
    !digestPattern.test(request.safety_identifier) ||
    request.store !== false
  ) {
    return "invalid_generation_request";
  }
  if (!isRecord(request.reasoning)) return "invalid_generation_request";

  if (lane === "personal_legacy") {
    if (
      !hasExactKeys(request.reasoning, ["effort"]) ||
      !["low", "medium", "high"].includes(String(request.reasoning.effort)) ||
      !isRecord(request.text) ||
      !hasExactKeys(request.text, ["format"]) ||
      !isDeepStrictEqual(
        request.text.format,
        expectedLegacyFormat(
          "AI-PRI-CONVERSE-001",
          Object.hasOwn(parsedInput.value, "privateTurnContext"),
        ),
      )
    ) {
      return "invalid_generation_request";
    }
  } else {
    if (
      !isDeepStrictEqual(request.reasoning, {
        context: "current_turn",
        mode: "standard",
        effort: "medium",
        summary: null,
      }) ||
      !isRecord(request.text) ||
      !hasExactKeys(request.text, ["format", "verbosity"]) ||
      request.text.verbosity !== "medium" ||
      !isDeepStrictEqual(
        request.text.format,
        expectedLegacyFormat("AI-SHR-CONVERSE-001"),
      ) ||
      request.truncation !== "disabled" ||
      request.service_tier !== "default" ||
      request.background !== false ||
      !Array.isArray(request.tools) ||
      request.tools.length !== 0 ||
      request.tool_choice !== "none" ||
      request.parallel_tool_calls !== false ||
      !Array.isArray(request.include) ||
      request.include.length !== 0 ||
      !isRecord(request.prompt_cache_options) ||
      !hasExactKeys(request.prompt_cache_options, ["mode"]) ||
      request.prompt_cache_options.mode !== "explicit"
    ) {
      return "invalid_generation_request";
    }
  }
  return null;
}

function isSafeOutputLimit(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0;
}

function projectLegacy(
  lane: "personal_legacy" | "shared_legacy",
  serializedRequest: string,
  request: Record<string, unknown>,
): Ecr001Wp15WireProjection {
  const failure = validLegacyRequest(lane, request);
  if (failure !== null) return rejected(lane, failure);

  const countRequest: Record<string, unknown> = {};
  for (const key of countRequestFields) {
    if (Object.hasOwn(request, key)) countRequest[key] = request[key];
  }
  const frozenCountRequest = deepFreeze(
    countRequest,
  ) as Readonly<InputTokenCountParams>;
  return Object.freeze({
    status: "projected",
    schemaVersion: "ecr001_wp15_wire_projection/1",
    lane,
    kind:
      lane === "personal_legacy"
        ? "legacy_personal_reply"
        : "legacy_shared_reply",
    requestDigest: sha256(serializedRequest),
    projectionDigest: sha256(JSON.stringify(frozenCountRequest)),
    countRequest: frozenCountRequest,
    model: request.model as "gpt-5.6-luna" | "gpt-5.6-sol",
    outputTokenLimit: request.max_output_tokens as number,
    serviceTier: "default",
  });
}

export function validLocalFunctionTools(value: unknown): boolean {
  if (!Array.isArray(value) || value.length > localToolNames.size) return false;
  const seen = new Set<string>();
  for (const tool of value) {
    if (
      !isRecord(tool) ||
      !hasExactKeys(tool, [
        "type",
        "name",
        "description",
        "parameters",
        "strict",
      ]) ||
      tool.type !== "function" ||
      typeof tool.name !== "string" ||
      !localToolNames.has(tool.name) ||
      seen.has(tool.name) ||
      !isNonemptyString(tool.description) ||
      tool.strict !== true ||
      !isRecord(tool.parameters)
    ) {
      return false;
    }
    seen.add(tool.name);
  }
  return true;
}

function nativePreview(serializedRequest: string): ProviderRequestPreview {
  return {
    schemaVersion: "provider_request_preview/1",
    serializedRequest,
    priorObservations: [],
  };
}

function projectNative(
  lane: "personal_ecr" | "shared_ecr" | "shared_long_history",
  serializedRequest: string,
  request: Record<string, unknown>,
): Ecr001Wp15WireProjection {
  if (request.service_tier !== "default" || request.store !== false) {
    return rejected(lane, "invalid_generation_request");
  }

  const isReply = Object.hasOwn(request, "include");
  if (isReply && !validLocalFunctionTools(request.tools)) {
    return rejected(lane, "unsupported_native_tool");
  }

  let projection: ConversationInputCountProjection;
  try {
    projection = isReply
      ? buildConversationInputCountProjection(nativePreview(serializedRequest))
      : buildSummaryInputCountProjection(nativePreview(serializedRequest));
  } catch (error) {
    if (
      error instanceof ConversationRequestPreflightError &&
      error.code === "unsupported_request_field"
    ) {
      return rejected(lane, "unsupported_request_field");
    }
    return rejected(lane, "invalid_generation_request");
  }

  if (
    !isSafeOutputLimit(request.max_output_tokens) ||
    !isNonemptyString(request.model)
  ) {
    return rejected(lane, "invalid_generation_request");
  }
  const countRequest = projection.request;
  return Object.freeze({
    status: "projected",
    schemaVersion: "ecr001_wp15_wire_projection/1",
    lane,
    kind: isReply ? "native_reply" : "native_summary",
    requestDigest: projection.requestDigest,
    projectionDigest: projection.projectionDigest,
    countRequest: countRequest as Readonly<InputTokenCountParams>,
    model: request.model as "gpt-5.6-luna" | "gpt-5.6-sol",
    outputTokenLimit: request.max_output_tokens,
    serviceTier: "default",
  });
}

export function projectEcr001Wp15GenerationRequest(
  input: Ecr001Wp15WireProjectionInput,
): Ecr001Wp15WireProjection {
  let request: unknown;
  try {
    request = JSON.parse(input.serializedRequest) as unknown;
  } catch {
    return rejected(input.lane, "invalid_generation_json");
  }
  if (!isRecord(request)) {
    return rejected(input.lane, "invalid_generation_request");
  }
  if (request.model !== expectedModelForLane(input.lane)) {
    return rejected(input.lane, "wrong_lane_model");
  }

  if (input.lane === "personal_legacy" || input.lane === "shared_legacy") {
    return projectLegacy(input.lane, input.serializedRequest, request);
  }
  return projectNative(input.lane, input.serializedRequest, request);
}
