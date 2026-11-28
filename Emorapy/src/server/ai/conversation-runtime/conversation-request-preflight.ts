import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { InputTokenCountParams } from "openai/resources/responses/input-tokens";
import { z } from "zod";

import {
  attemptObservationSchema,
  type AttemptObservation,
} from "@/server/ai/conversation-runtime/contracts/outcome";
import {
  isPrivateProductOutputFormat,
  privateProductOutputTextFormat,
} from "@/server/ai/conversation-runtime/private-product-output";
import {
  conversationProductOutputTextFormat,
  sharedProductOutputFormatName,
} from "@/server/ai/conversation-runtime/conversation-product-output";
import {
  sharedCaseBriefMaintenanceIssueGroupModelInputSchema,
  sharedCaseBriefMaintenanceIssueIndexModelInputSchema,
  sharedCaseBriefMaintenanceModelInputSchema,
} from "@/server/ai/conversation-runtime/shared-case-brief-maintenance-proposal";
import {
  selectSharedCaseBriefMaintenanceInstructions,
  sharedCaseBriefMaintenanceTextFormat,
} from "@/server/ai/conversation-runtime/shared-case-brief-maintenance-wire";

export type ProviderRequestPreview = Readonly<{
  schemaVersion: "provider_request_preview/1";
  serializedRequest: string;
  priorObservations: readonly AttemptObservation[];
}>;

export const providerRequestPreviewSchema = z
  .object({
    schemaVersion: z.literal("provider_request_preview/1"),
    serializedRequest: z.string().min(1),
    priorObservations: z.array(attemptObservationSchema),
  })
  .strict();

const ecrModelInputKeys = [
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

const outputOnlyKeys = [
  "max_output_tokens",
  "service_tier",
  "safety_identifier",
  "store",
  "background",
  "stream",
  "include",
] as const;

const allowedRequestKeys = new Set<string>([
  ...ecrModelInputKeys,
  ...outputOnlyKeys,
]);

const reasoningEfforts = new Set([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
]);
const serviceTiers = new Set(["auto", "default", "flex", "priority"]);
const textVerbosity = new Set(["low", "medium", "high"]);
const requiredRequestKeys = [...ecrModelInputKeys, ...outputOnlyKeys];
const summaryRequestKeys = [
  ...ecrModelInputKeys,
  "max_output_tokens",
  "service_tier",
  "safety_identifier",
  "store",
  "background",
  "stream",
] as const;

const sharedCaseBriefMaintenanceAnyModelInputSchema = z.discriminatedUnion(
  "schemaVersion",
  [
    sharedCaseBriefMaintenanceModelInputSchema,
    sharedCaseBriefMaintenanceIssueIndexModelInputSchema,
    sharedCaseBriefMaintenanceIssueGroupModelInputSchema,
  ],
);

type ToolFreeRequest = Record<string, unknown> &
  Readonly<{
    instructions: string;
    input: readonly [
      Readonly<{
        role: "user";
        content: readonly [Readonly<{ type: "input_text"; text: string }>];
      }>,
    ];
  }>;

type ToolFreePreview = Readonly<{
  serializedRequest: string;
  request: unknown;
}>;

export type ConversationRequestPreflightErrorCode =
  "invalid_preview" | "invalid_request" | "unsupported_request_field";

export class ConversationRequestPreflightError extends Error {
  readonly code: ConversationRequestPreflightErrorCode;

  constructor(code: ConversationRequestPreflightErrorCode) {
    super(code);
    this.name = "ConversationRequestPreflightError";
    this.code = code;
  }
}

export type ConversationInputCountProjection = Readonly<{
  schemaVersion: "ecr_input_count_projection/1";
  requestDigest: string;
  projectionDigest: string;
  request: Readonly<InputTokenCountParams>;
}>;

const countProjectionDigestSchema = /^[a-f0-9]{64}$/;

function reject(code: ConversationRequestPreflightErrorCode): never {
  throw new ConversationRequestPreflightError(code);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type FunctionCallOutputPairing = "empty" | "paired" | "invalid";

export function functionCallOutputPairing(
  input: unknown,
): FunctionCallOutputPairing {
  if (!Array.isArray(input)) return "invalid";
  const calls = new Map<string, number>();
  const outputs = new Map<string, number>();
  for (const [index, item] of input.entries()) {
    if (!isRecord(item)) continue;
    if (item.type === "function_call") {
      if (
        typeof item.call_id !== "string" ||
        item.call_id.length === 0 ||
        typeof item.name !== "string" ||
        item.name.length === 0 ||
        typeof item.arguments !== "string" ||
        calls.has(item.call_id)
      ) {
        return "invalid";
      }
      calls.set(item.call_id, index);
    } else if (item.type === "function_call_output") {
      if (
        typeof item.call_id !== "string" ||
        item.call_id.length === 0 ||
        typeof item.output !== "string" ||
        outputs.has(item.call_id)
      ) {
        return "invalid";
      }
      outputs.set(item.call_id, index);
    }
  }
  if (calls.size === 0 && outputs.size === 0) return "empty";
  if (
    calls.size === 0 ||
    calls.size !== outputs.size ||
    ![...calls].every(
      ([callId, callIndex]) =>
        outputs.has(callId) && outputs.get(callId)! > callIndex,
    )
  ) {
    return "invalid";
  }
  return "paired";
}

export function hasMatchedFunctionCallOutputs(input: unknown): boolean {
  return functionCallOutputPairing(input) === "paired";
}

export function hasValidFunctionCallExchange(input: unknown): boolean {
  return functionCallOutputPairing(input) !== "invalid";
}

function hasOnlyKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
): boolean {
  const allowedSet = new Set(allowed);
  return Object.keys(value).every((key) => allowedSet.has(key));
}

function hasAllKeys(value: Record<string, unknown>): boolean {
  return requiredRequestKeys.every((key) => Object.hasOwn(value, key));
}

function sha256Utf8(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

function validateRequest(
  request: unknown,
): asserts request is Record<string, unknown> {
  if (!isRecord(request)) reject("invalid_request");
  if (Object.keys(request).some((key) => !allowedRequestKeys.has(key))) {
    reject("unsupported_request_field");
  }
  if (!hasAllKeys(request)) reject("invalid_request");

  if (
    typeof request.model !== "string" ||
    request.model.trim().length === 0 ||
    typeof request.instructions !== "string" ||
    !Array.isArray(request.input) ||
    request.input.length === 0 ||
    !request.input.every(isRecord)
  ) {
    reject("invalid_request");
  }

  if (
    !isRecord(request.reasoning) ||
    !hasOnlyKeys(request.reasoning, ["effort"]) ||
    typeof request.reasoning.effort !== "string" ||
    !reasoningEfforts.has(request.reasoning.effort)
  ) {
    reject("invalid_request");
  }

  if (
    !isRecord(request.text) ||
    !hasOnlyKeys(request.text, ["format", "verbosity"])
  ) {
    reject("invalid_request");
  }
  const plainTextFormat =
    isRecord(request.text.format) &&
    hasOnlyKeys(request.text.format, ["type"]) &&
    Object.keys(request.text.format).length === 1 &&
    request.text.format.type === "text";
  const formatName = isRecord(request.text.format)
    ? request.text.format.name
    : undefined;
  const privateProductFormat =
    isPrivateProductOutputFormat(formatName) &&
    isDeepStrictEqual(
      request.text.format,
      privateProductOutputTextFormat(formatName),
    );
  const sharedProductFormat = isDeepStrictEqual(
    request.text.format,
    conversationProductOutputTextFormat(sharedProductOutputFormatName),
  );
  if (
    (!plainTextFormat && !privateProductFormat && !sharedProductFormat) ||
    typeof request.text.verbosity !== "string" ||
    !textVerbosity.has(request.text.verbosity)
  ) {
    reject("invalid_request");
  }

  if (
    !Array.isArray(request.tools) ||
    !request.tools.every(isRecord) ||
    (request.tool_choice !== "auto" &&
      (request.tool_choice !== "none" ||
        !hasValidFunctionCallExchange(request.input))) ||
    request.parallel_tool_calls !== false ||
    request.truncation !== "disabled"
  ) {
    reject("invalid_request");
  }

  if (
    !Number.isSafeInteger(request.max_output_tokens) ||
    (request.max_output_tokens as number) <= 0 ||
    typeof request.service_tier !== "string" ||
    !serviceTiers.has(request.service_tier) ||
    typeof request.safety_identifier !== "string" ||
    request.safety_identifier.trim().length === 0 ||
    request.store !== false ||
    request.background !== false ||
    request.stream !== false ||
    !Array.isArray(request.include) ||
    request.include.length !== 1 ||
    request.include[0] !== "reasoning.encrypted_content"
  ) {
    reject("invalid_request");
  }
}

function parseToolFreePreview(
  preview: ProviderRequestPreview,
): ToolFreePreview {
  let parsedPreview: z.infer<typeof providerRequestPreviewSchema>;
  try {
    parsedPreview = providerRequestPreviewSchema.parse(preview);
  } catch {
    return reject("invalid_preview");
  }
  if (parsedPreview.priorObservations.length !== 0) {
    return reject("invalid_preview");
  }

  let request: unknown;
  try {
    request = JSON.parse(parsedPreview.serializedRequest) as unknown;
  } catch {
    return reject("invalid_preview");
  }
  return { serializedRequest: parsedPreview.serializedRequest, request };
}

function validateToolFreeRequest(
  request: unknown,
  isExpectedFormat: (format: unknown) => boolean,
): Readonly<{ request: ToolFreeRequest; inputText: string }> {
  if (!isRecord(request)) reject("invalid_request");
  if (!hasOnlyKeys(request, summaryRequestKeys)) {
    reject("unsupported_request_field");
  }
  if (
    Object.keys(request).length !== summaryRequestKeys.length ||
    !summaryRequestKeys.every((key) => Object.hasOwn(request, key))
  ) {
    reject("invalid_request");
  }

  if (
    typeof request.model !== "string" ||
    request.model.trim().length === 0 ||
    typeof request.instructions !== "string" ||
    request.instructions.length === 0 ||
    !Array.isArray(request.input) ||
    request.input.length !== 1
  ) {
    reject("invalid_request");
  }

  const userMessage = request.input[0];
  if (
    !isRecord(userMessage) ||
    !hasOnlyKeys(userMessage, ["role", "content"]) ||
    Object.keys(userMessage).length !== 2 ||
    userMessage.role !== "user" ||
    !Array.isArray(userMessage.content) ||
    userMessage.content.length !== 1
  ) {
    reject("invalid_request");
  }
  const textBlock = userMessage.content[0];
  if (
    !isRecord(textBlock) ||
    !hasOnlyKeys(textBlock, ["type", "text"]) ||
    Object.keys(textBlock).length !== 2 ||
    textBlock.type !== "input_text" ||
    typeof textBlock.text !== "string"
  ) {
    reject("invalid_request");
  }

  if (
    !isRecord(request.reasoning) ||
    !hasOnlyKeys(request.reasoning, ["effort"]) ||
    typeof request.reasoning.effort !== "string" ||
    !reasoningEfforts.has(request.reasoning.effort)
  ) {
    reject("invalid_request");
  }
  if (
    !isRecord(request.text) ||
    !hasOnlyKeys(request.text, ["format", "verbosity"]) ||
    !isExpectedFormat(request.text.format) ||
    typeof request.text.verbosity !== "string" ||
    !textVerbosity.has(request.text.verbosity)
  ) {
    reject("invalid_request");
  }
  if (
    !Array.isArray(request.tools) ||
    request.tools.length !== 0 ||
    request.tool_choice !== "none" ||
    request.parallel_tool_calls !== false ||
    request.truncation !== "disabled"
  ) {
    reject("invalid_request");
  }
  if (
    !Number.isSafeInteger(request.max_output_tokens) ||
    (request.max_output_tokens as number) <= 0 ||
    typeof request.service_tier !== "string" ||
    !serviceTiers.has(request.service_tier) ||
    typeof request.safety_identifier !== "string" ||
    request.safety_identifier.trim().length === 0 ||
    request.store !== false ||
    request.background !== false ||
    request.stream !== false
  ) {
    reject("invalid_request");
  }
  return {
    request: request as ToolFreeRequest,
    inputText: textBlock.text,
  };
}

function validateCaseBriefMaintenanceRequest(
  request: unknown,
): Readonly<{ request: ToolFreeRequest; inputText: string }> {
  const validated = validateToolFreeRequest(request, (format) =>
    isDeepStrictEqual(format, sharedCaseBriefMaintenanceTextFormat()),
  );
  let modelInput: unknown;
  try {
    modelInput = JSON.parse(validated.inputText) as unknown;
  } catch {
    reject("invalid_request");
  }
  const parsedModelInput =
    sharedCaseBriefMaintenanceAnyModelInputSchema.safeParse(modelInput);
  if (!parsedModelInput.success) reject("invalid_request");
  const expectedInstructions = selectSharedCaseBriefMaintenanceInstructions(
    parsedModelInput.data,
  );
  if (
    expectedInstructions === null ||
    validated.request.instructions !== expectedInstructions
  ) {
    reject("invalid_request");
  }
  return validated;
}

function projectCountRequest(
  serializedRequest: string,
  parsedRequest: Record<string, unknown>,
): ConversationInputCountProjection {
  const request: InputTokenCountParams = {
    model: parsedRequest.model as string,
    input: parsedRequest.input as NonNullable<InputTokenCountParams["input"]>,
    instructions: parsedRequest.instructions as string,
    reasoning: parsedRequest.reasoning as NonNullable<
      InputTokenCountParams["reasoning"]
    >,
    text: parsedRequest.text as NonNullable<InputTokenCountParams["text"]>,
    tools: parsedRequest.tools as NonNullable<InputTokenCountParams["tools"]>,
    tool_choice: parsedRequest.tool_choice as NonNullable<
      InputTokenCountParams["tool_choice"]
    >,
    parallel_tool_calls: parsedRequest.parallel_tool_calls as boolean,
    truncation: parsedRequest.truncation as NonNullable<
      InputTokenCountParams["truncation"]
    >,
  };
  const requestDigest = sha256Utf8(serializedRequest);
  const projectionDigest = sha256Utf8(JSON.stringify(request));

  return deepFreeze({
    schemaVersion: "ecr_input_count_projection/1",
    requestDigest,
    projectionDigest,
    request,
  });
}

export function buildConversationInputCountProjection(
  preview: ProviderRequestPreview,
): ConversationInputCountProjection {
  let parsedPreview: z.infer<typeof providerRequestPreviewSchema>;
  try {
    parsedPreview = providerRequestPreviewSchema.parse(preview);
  } catch {
    return reject("invalid_preview");
  }

  let parsedRequest: unknown;
  try {
    parsedRequest = JSON.parse(parsedPreview.serializedRequest) as unknown;
  } catch {
    return reject("invalid_preview");
  }
  validateRequest(parsedRequest);
  return projectCountRequest(parsedPreview.serializedRequest, parsedRequest);
}

/** Projects only the named, single-user-text summary posture into the token-count request. */
export function buildSummaryInputCountProjection(
  preview: ProviderRequestPreview,
): ConversationInputCountProjection {
  const parsed = parseToolFreePreview(preview);
  const validated = validateToolFreeRequest(
    parsed.request,
    (format) =>
      isRecord(format) &&
      hasOnlyKeys(format, ["type"]) &&
      format.type === "text",
  );
  return projectCountRequest(parsed.serializedRequest, validated.request);
}

/** Projects only the exact, tool-free CaseBrief maintenance request into token counting. */
export function buildCaseBriefMaintenanceInputCountProjection(
  preview: ProviderRequestPreview,
): ConversationInputCountProjection {
  const parsed = parseToolFreePreview(preview);
  const validated = validateCaseBriefMaintenanceRequest(parsed.request);
  return projectCountRequest(parsed.serializedRequest, validated.request);
}

/** Captures the already-projected model input without rebuilding its source digest. */
export function captureConversationInputCountProjection(
  untrustedProjection: unknown,
): ConversationInputCountProjection | null {
  let captured: unknown;
  try {
    captured = structuredClone(untrustedProjection);
  } catch {
    return null;
  }

  if (!isRecord(captured)) return null;
  const requestDigest = captured.requestDigest;
  const projectionDigest = captured.projectionDigest;
  const request = captured.request;
  if (
    !hasOnlyKeys(captured, [
      "schemaVersion",
      "requestDigest",
      "projectionDigest",
      "request",
    ]) ||
    Object.keys(captured).length !== 4 ||
    captured.schemaVersion !== "ecr_input_count_projection/1" ||
    typeof requestDigest !== "string" ||
    !countProjectionDigestSchema.test(requestDigest) ||
    typeof projectionDigest !== "string" ||
    !countProjectionDigestSchema.test(projectionDigest) ||
    !isRecord(request)
  ) {
    return null;
  }
  if (
    Object.keys(request).length !== ecrModelInputKeys.length ||
    !hasOnlyKeys(request, ecrModelInputKeys) ||
    !ecrModelInputKeys.every((key) => Object.hasOwn(request, key)) ||
    typeof request.model !== "string" ||
    request.model.trim().length === 0
  ) {
    return null;
  }

  let serializedRequest: string;
  try {
    serializedRequest = JSON.stringify(request);
  } catch {
    return null;
  }
  if (
    serializedRequest === undefined ||
    sha256Utf8(serializedRequest) !== projectionDigest
  ) {
    return null;
  }

  return deepFreeze(captured as unknown as ConversationInputCountProjection);
}
