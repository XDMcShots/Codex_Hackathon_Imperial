import { z } from "zod";
import type { ResponseCreateParamsNonStreaming } from "openai/resources/responses/responses";

import type { ProviderRequestPreview } from "@/server/ai/conversation-runtime/openai-conversation-replay";
import {
  assertConversationRuntimeRequestBinding,
  conversationRuntimeRequestBindingSchema,
  type ConversationRuntimeRequestBinding,
  type ConversationRuntimeRequestKind,
  type FrozenConversationRuntimeProviderProfile,
} from "@/server/ai/conversation-runtime/provider-request-binding";
import {
  type HardenedOpenAIResponsesRawBoundary,
  type HardenedOpenAIResponsesRawExecution,
} from "@/server/ai/openai/hardened-openai-responses-boundary";

const attemptBoundaryRequestKindSchema =
  conversationRuntimeRequestBindingSchema.shape.requestKind;
const attemptIdSchema = z.uuid();
const attemptBoundaryInputKeys = [
  "boundary",
  "profile",
  "requestKind",
  "preview",
  "binding",
  "attemptId",
  "clientRequestId",
] as const;

export type ConversationRuntimeAttemptBoundaryState = Readonly<{
  state: "ready" | "sealed" | "rejected" | "invoked" | "returned" | "threw";
  rawInvoked: boolean;
}>;

export type ConversationRuntimeAttemptBoundary = Readonly<{
  boundary: HardenedOpenAIResponsesRawBoundary;
  readState: () => ConversationRuntimeAttemptBoundaryState;
  seal: () => void;
}>;

export type ConversationRuntimeAttemptBoundaryErrorCode =
  | "invalid_input"
  | "request_mismatch"
  | "attempt_mismatch"
  | "already_consumed"
  | "pre_aborted";

export class ConversationRuntimeAttemptBoundaryError extends Error {
  readonly code: ConversationRuntimeAttemptBoundaryErrorCode;
  readonly rawInvoked: boolean;

  constructor(
    code: ConversationRuntimeAttemptBoundaryErrorCode,
    rawInvoked: boolean,
  ) {
    super(code);
    this.name = "ConversationRuntimeAttemptBoundaryError";
    this.code = code;
    this.rawInvoked = rawInvoked;
  }
}

type CapturedAttemptBoundaryInput = Readonly<{
  boundary: HardenedOpenAIResponsesRawBoundary;
  execute: HardenedOpenAIResponsesRawBoundary["execute"];
  profile: FrozenConversationRuntimeProviderProfile;
  requestKind: ConversationRuntimeRequestKind;
  preview: ProviderRequestPreview;
  binding: ConversationRuntimeRequestBinding;
  attemptId: string;
  clientRequestId: string;
  serializedRequest: string;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
): boolean {
  const keys = Object.keys(value);
  return (
    keys.length === expected.length &&
    keys.every((key) => expected.includes(key))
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

function reject(
  code: ConversationRuntimeAttemptBoundaryErrorCode,
  rawInvoked: boolean,
): never {
  throw new ConversationRuntimeAttemptBoundaryError(code, rawInvoked);
}

function captureInput(input: unknown): CapturedAttemptBoundaryInput | null {
  try {
    if (!isRecord(input) || !hasOnlyKeys(input, attemptBoundaryInputKeys)) {
      return null;
    }

    const boundary = input.boundary as HardenedOpenAIResponsesRawBoundary;
    if (!boundary || typeof boundary !== "object") return null;
    const execute = boundary.execute;
    if (typeof execute !== "function") return null;
    const capturedExecute = execute.bind(boundary);
    const profile = structuredClone(
      input.profile,
    ) as FrozenConversationRuntimeProviderProfile;
    const requestKindResult = attemptBoundaryRequestKindSchema.safeParse(
      input.requestKind,
    );
    if (!requestKindResult.success) return null;
    const requestKind = requestKindResult.data;
    const preview = structuredClone(input.preview) as ProviderRequestPreview;
    const binding = structuredClone(
      input.binding,
    ) as ConversationRuntimeRequestBinding;
    const attemptIdResult = attemptIdSchema.safeParse(input.attemptId);
    const clientRequestIdResult = attemptIdSchema.safeParse(
      input.clientRequestId,
    );
    if (!attemptIdResult.success || !clientRequestIdResult.success) return null;

    if (
      !isRecord(preview) ||
      preview.schemaVersion !== "provider_request_preview/1" ||
      typeof preview.serializedRequest !== "string"
    ) {
      return null;
    }

    const parsedRequest: unknown = JSON.parse(preview.serializedRequest);
    if (
      !isRecord(parsedRequest) ||
      JSON.stringify(parsedRequest) !== preview.serializedRequest
    ) {
      return null;
    }

    assertConversationRuntimeRequestBinding({
      profile,
      requestKind,
      preview,
      boundary,
      binding,
    });

    return {
      boundary,
      execute: capturedExecute,
      profile: deepFreeze(profile),
      requestKind,
      preview: deepFreeze(preview),
      binding: deepFreeze(binding),
      attemptId: attemptIdResult.data,
      clientRequestId: clientRequestIdResult.data,
      serializedRequest: preview.serializedRequest,
    };
  } catch {
    return null;
  }
}

export function createConversationRuntimeAttemptBoundary(
  input: Readonly<{
    boundary: HardenedOpenAIResponsesRawBoundary;
    profile: FrozenConversationRuntimeProviderProfile;
    requestKind: ConversationRuntimeRequestKind;
    preview: ProviderRequestPreview;
    binding: ConversationRuntimeRequestBinding;
    attemptId: string;
    clientRequestId: string;
  }>,
): ConversationRuntimeAttemptBoundary {
  const captured = captureInput(input);
  if (captured === null) reject("invalid_input", false);

  let consumed = false;
  let rawInvoked = false;
  let state: ConversationRuntimeAttemptBoundaryState["state"] = "ready";

  const execute = async (
    request: ResponseCreateParamsNonStreaming,
    executionOptions: Parameters<
      HardenedOpenAIResponsesRawBoundary["execute"]
    >[1],
  ): Promise<HardenedOpenAIResponsesRawExecution> => {
    if (consumed) {
      reject("already_consumed", rawInvoked);
    }
    consumed = true;
    state = "rejected";

    let incomingClientRequestId: unknown;
    let abortSignal: AbortSignal | undefined;
    try {
      const rawOptions: unknown = executionOptions;
      if (!isRecord(rawOptions)) reject("invalid_input", rawInvoked);
      incomingClientRequestId = rawOptions.clientRequestId;
      abortSignal = rawOptions.abortSignal as AbortSignal | undefined;
    } catch (error) {
      if (error instanceof ConversationRuntimeAttemptBoundaryError) throw error;
      reject("invalid_input", rawInvoked);
    }

    if (incomingClientRequestId !== captured.attemptId) {
      reject("attempt_mismatch", rawInvoked);
    }
    let isAborted = false;
    try {
      isAborted = abortSignal?.aborted ?? false;
    } catch {
      reject("invalid_input", rawInvoked);
    }
    if (isAborted) reject("pre_aborted", rawInvoked);

    let serializedIncoming: string | undefined;
    try {
      serializedIncoming = JSON.stringify(request);
    } catch {
      reject("request_mismatch", rawInvoked);
    }
    if (serializedIncoming !== captured.serializedRequest) {
      reject("request_mismatch", rawInvoked);
    }

    let isolatedRequest: ResponseCreateParamsNonStreaming;
    try {
      isolatedRequest = JSON.parse(
        captured.serializedRequest,
      ) as ResponseCreateParamsNonStreaming;
    } catch {
      reject("invalid_input", rawInvoked);
    }

    state = "invoked";
    rawInvoked = true;
    try {
      const execution = await captured.execute(isolatedRequest, {
        clientRequestId: captured.clientRequestId,
        ...(abortSignal ? { abortSignal } : {}),
      });
      state = "returned";
      return execution;
    } catch (error) {
      state = "threw";
      throw error;
    }
  };

  let wrappedBoundary: HardenedOpenAIResponsesRawBoundary;
  try {
    const boundaryDescriptors = Object.getOwnPropertyDescriptors(
      captured.boundary,
    ) as Record<PropertyKey, PropertyDescriptor>;
    boundaryDescriptors.execute = {
      value: execute,
      configurable: true,
      enumerable: true,
      writable: true,
    };
    wrappedBoundary = Object.create(
      Object.getPrototypeOf(captured.boundary),
      boundaryDescriptors,
    ) as HardenedOpenAIResponsesRawBoundary;
    Object.defineProperty(wrappedBoundary, "execute", {
      configurable: true,
      enumerable: true,
      writable: true,
      value: execute,
    });
    Object.freeze(wrappedBoundary);
  } catch {
    reject("invalid_input", false);
  }

  const seal = () => {
    if (!consumed) {
      consumed = true;
      state = "sealed";
    }
  };

  return Object.freeze({
    boundary: wrappedBoundary,
    readState: () => Object.freeze({ state, rawInvoked }),
    seal,
  });
}
