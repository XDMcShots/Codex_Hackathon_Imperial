import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import { personalWireInput } from "../../fixtures/conversation-runtime/wire";
import { buildConversationResponseRequest } from "@/server/ai/conversation-runtime/openai-wire";
import { buildOpenAISummaryResponseRequest } from "@/server/ai/conversation-runtime/openai-summary-wire";
import {
  createInitialConversationRequestPreview,
  createOpenAIConversationReplay,
} from "@/server/ai/conversation-runtime/openai-conversation-replay";
import { bindConversationRuntimeRequest } from "@/server/ai/conversation-runtime/provider-request-binding";
import { createConversationRuntimeAttemptBoundary } from "@/server/ai/conversation-runtime/attempt-boundary";
import {
  executeOpenAIConversation,
  executeOpenAISummary,
} from "@/server/ai/conversation-runtime/openai-provider";
import {
  createHardenedOpenAIResponsesRawBoundary,
  hardenedOpenAISDKVersion,
  type HardenedOpenAIResponsesRawBoundary,
} from "@/server/ai/openai/hardened-openai-responses-boundary";
import { freezeConversationRuntimeProviderProfile } from "@/server/ai/conversation-runtime/provider-request-binding";

const syntheticApiKey = "synthetic-attempt-boundary-canary-key";
const observedAt = () => "2026-11-09T10:00:00.000Z";

type CapturedRequest = Readonly<{
  url: string;
  body: string;
  clientRequestId: string | null;
}>;

function responseBody() {
  return {
    id: "resp_attempt_boundary",
    object: "response",
    status: "completed",
    model: "gpt-5.6-sol",
    output: [
      {
        id: "msg_attempt_boundary",
        type: "message",
        role: "assistant",
        status: "completed",
        content: [
          { type: "output_text", text: "A concise answer.", annotations: [] },
        ],
      },
    ],
    usage: {
      input_tokens: 21,
      input_tokens_details: { cached_tokens: 5, cache_write_tokens: 0 },
      output_tokens: 8,
      output_tokens_details: { reasoning_tokens: 2 },
      total_tokens: 29,
    },
  };
}

function createFetchHarness(
  options: Readonly<{ transportFailure?: boolean }> = {},
) {
  const captured: CapturedRequest[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    let body = typeof init?.body === "string" ? init.body : "";
    if (body.length === 0 && input instanceof Request) {
      body = await input.clone().text();
    }
    const headers = new Headers(init?.headers);
    captured.push({
      url: input instanceof Request ? input.url : String(input),
      body,
      clientRequestId: headers.get("x-client-request-id"),
    });
    if (options.transportFailure) {
      throw new Error("synthetic-transport-canary");
    }
    return new Response(JSON.stringify(responseBody()), {
      status: 200,
      headers: {
        "content-type": "application/json",
        "x-request-id": "req_attempt_boundary",
      },
    });
  });
  return { fetch, captured };
}

function createConversationFixture(
  options: Readonly<{
    freezeRawBoundary?: boolean;
    accessorRawExecute?: boolean;
    transportFailure?: boolean;
  }> = {},
) {
  const wire = personalWireInput();
  const { fetch, captured } = createFetchHarness(options);
  const boundary = createHardenedOpenAIResponsesRawBoundary({
    environment: {},
    profile: {
      credentialProfileKey: "openai_primary_v1",
      apiKey: syntheticApiKey,
      organization: null,
      project: null,
      timeoutMs: 5_000,
    },
    fetch,
  });
  if (options.accessorRawExecute) {
    const capturedRawExecute = boundary.execute;
    Object.defineProperty(boundary, "execute", {
      configurable: true,
      enumerable: true,
      get: () => capturedRawExecute,
    });
  }
  if (options.freezeRawBoundary) Object.freeze(boundary);
  const profile = freezeConversationRuntimeProviderProfile({
    schemaVersion: "ecr_provider_profile/1",
    credentialProfileKey: boundary.credentialProfileKey,
    projectKeyDigest: boundary.projectKeyDigest,
    sdkVersion: hardenedOpenAISDKVersion,
    boundaryVersion: boundary.version,
    modelProfile: wire.profile,
    allowedReturnedModels: [wire.profile.requestedModel],
    costPolicyRef: {
      revision: "synthetic-attempt-cost-policy-v1",
      digest: "d".repeat(64),
    },
  });
  const nativeRequest = buildConversationResponseRequest(wire);
  const preview = createInitialConversationRequestPreview(nativeRequest);
  const binding = bindConversationRuntimeRequest({
    profile,
    requestKind: "conversation",
    preview,
    boundary,
  });
  const attemptId = randomUUID();
  const clientRequestId = randomUUID();
  const attemptBoundary = createConversationRuntimeAttemptBoundary({
    boundary,
    profile,
    requestKind: "conversation",
    preview,
    binding,
    attemptId,
    clientRequestId,
  });

  return {
    wire,
    boundary,
    profile,
    nativeRequest,
    preview,
    binding,
    attemptId,
    clientRequestId,
    attemptBoundary,
    fetch,
    captured,
  };
}

function createSummaryFixture() {
  const wire = personalWireInput();
  const { fetch, captured } = createFetchHarness();
  const boundary = createHardenedOpenAIResponsesRawBoundary({
    environment: {},
    profile: {
      credentialProfileKey: "openai_primary_v1",
      apiKey: syntheticApiKey,
      organization: null,
      project: null,
      timeoutMs: 5_000,
    },
    fetch,
  });
  const profile = freezeConversationRuntimeProviderProfile({
    schemaVersion: "ecr_provider_profile/1",
    credentialProfileKey: boundary.credentialProfileKey,
    projectKeyDigest: boundary.projectKeyDigest,
    sdkVersion: hardenedOpenAISDKVersion,
    boundaryVersion: boundary.version,
    modelProfile: wire.profile,
    allowedReturnedModels: [wire.profile.requestedModel],
    costPolicyRef: {
      revision: "synthetic-attempt-cost-policy-v1",
      digest: "d".repeat(64),
    },
  });
  const context = {
    systemPrompt: "Summarize only the supplied text.",
    messages: [
      {
        role: "user" as const,
        content: [
          { type: "text" as const, text: "A short source to summarize." },
        ],
        timestamp: 1,
      },
    ],
  };
  const nativeRequest = buildOpenAISummaryResponseRequest(
    context,
    wire.profile,
    12,
    "synthetic-summary-safety-id",
  );
  const preview = {
    schemaVersion: "provider_request_preview/1" as const,
    serializedRequest: JSON.stringify(nativeRequest),
    priorObservations: [],
  };
  const binding = bindConversationRuntimeRequest({
    profile,
    requestKind: "summary",
    preview,
    boundary,
  });
  const attemptId = randomUUID();
  const clientRequestId = randomUUID();
  const attemptBoundary = createConversationRuntimeAttemptBoundary({
    boundary,
    profile,
    requestKind: "summary",
    preview,
    binding,
    attemptId,
    clientRequestId,
  });

  return {
    wire,
    context,
    boundary,
    profile,
    nativeRequest,
    preview,
    binding,
    attemptId,
    clientRequestId,
    attemptBoundary,
    fetch,
    captured,
  };
}

type ConversationFixture = ReturnType<typeof createConversationFixture>;

function executeConversationFixture(
  fixture: ConversationFixture,
  options: Readonly<{
    wire?: ConversationFixture["wire"];
    attemptId?: string;
    abortSignal?: AbortSignal;
    boundary?: HardenedOpenAIResponsesRawBoundary;
  }> = {},
) {
  const wire = options.wire ?? fixture.wire;
  return executeOpenAIConversation({
    ...wire,
    attempt: {
      attemptId: options.attemptId ?? fixture.attemptId,
      ordinal: 1,
      purpose: "reply",
    },
    allowedReturnedModels: [wire.profile.requestedModel],
    boundary: options.boundary ?? fixture.attemptBoundary.boundary,
    observedAt,
    ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}),
  });
}

describe("conversation runtime attempt boundary", () => {
  it("sends the captured Personal replay payload through a frozen raw boundary", async () => {
    const fixture = createConversationFixture({
      accessorRawExecute: true,
      freezeRawBoundary: true,
    });
    const capturedPreview = fixture.preview.serializedRequest;
    Object.defineProperty(fixture.preview, "serializedRequest", {
      configurable: true,
      value: "preview-mutation-canary",
    });
    const replay = createOpenAIConversationReplay(
      fixture.attemptBoundary.boundary,
    );
    const outcome = await executeConversationFixture(fixture, {
      boundary: replay.boundary,
    });

    expect(outcome).toMatchObject({
      kind: "reply",
      observation: {
        attemptId: fixture.attemptId,
        sendState: "sent",
        outcome: "completed",
      },
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    expect(fixture.captured).toEqual([
      {
        url: "https://api.openai.com/v1/responses",
        body: capturedPreview,
        clientRequestId: fixture.clientRequestId,
      },
    ]);
    expect(Object.getOwnPropertySymbols(replay.boundary)).toEqual(
      Object.getOwnPropertySymbols(fixture.boundary),
    );
    expect(fixture.attemptBoundary.readState()).toEqual({
      state: "returned",
      rawInvoked: true,
    });
    expect(Object.isFrozen(fixture.attemptBoundary.readState())).toBe(true);
  });

  it("keeps a function-returning execute accessor compatible with C6 replay", async () => {
    const fixture = createConversationFixture();
    const capturedRawExecute = fixture.boundary.execute;
    Object.defineProperty(fixture.boundary, "execute", {
      configurable: true,
      enumerable: true,
      get: () => capturedRawExecute,
    });
    const replay = createOpenAIConversationReplay(fixture.boundary);
    const outcome = await executeConversationFixture(fixture, {
      boundary: replay.boundary,
    });

    expect(outcome.kind).toBe("reply");
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    expect(fixture.captured[0]?.body).toBe(fixture.preview.serializedRequest);
  });

  it("sends Summary through the same boundary with its bound output ceiling", async () => {
    const fixture = createSummaryFixture();
    const outcome = await executeOpenAISummary({
      context: fixture.context,
      source: {
        operationId: "operation-summary-attempt",
        snapshotId: "snapshot-summary-attempt",
      },
      attempt: {
        attemptId: fixture.attemptId,
        ordinal: 1,
        purpose: "compaction",
        modelProfileRevision: fixture.wire.profile.revision,
      },
      profile: fixture.wire.profile,
      maxOutputTokens: 12,
      safetyIdentifier: "synthetic-summary-safety-id",
      allowedReturnedModels: [fixture.wire.profile.requestedModel],
      boundary: fixture.attemptBoundary.boundary,
      observedAt,
    });

    expect(outcome).toMatchObject({
      kind: "summary",
      text: "A concise answer.",
      observation: {
        attemptId: fixture.attemptId,
        purpose: "compaction",
        sendState: "sent",
        outcome: "completed",
      },
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    expect(fixture.captured).toEqual([
      {
        url: "https://api.openai.com/v1/responses",
        body: fixture.preview.serializedRequest,
        clientRequestId: fixture.clientRequestId,
      },
    ]);
  });

  it("rejects changed request text and a wrong attempt before raw invocation", async () => {
    const changedFixture = createConversationFixture();
    const changedReplay = createOpenAIConversationReplay(
      changedFixture.attemptBoundary.boundary,
    );
    const requestCanary = "request-body-canary";
    const changedWire = {
      ...changedFixture.wire,
      policy: {
        ...changedFixture.wire.policy,
        instructions: requestCanary,
      },
    };
    const changedOutcome = await executeConversationFixture(changedFixture, {
      wire: changedWire,
      boundary: changedReplay.boundary,
    });

    expect(changedOutcome).toMatchObject({
      kind: "not_sent",
      reason: "invalid_contract",
      observation: {
        sendState: "not_sent",
        outcome: "failed_known",
      },
    });
    expect(changedFixture.fetch).not.toHaveBeenCalled();
    expect(changedFixture.attemptBoundary.readState()).toEqual({
      state: "rejected",
      rawInvoked: false,
    });
    expect(JSON.stringify(changedOutcome)).not.toContain(requestCanary);

    const attemptFixture = createConversationFixture();
    const attemptReplay = createOpenAIConversationReplay(
      attemptFixture.attemptBoundary.boundary,
    );
    const wrongAttemptId = randomUUID();
    const wrongAttemptOutcome = await executeConversationFixture(
      attemptFixture,
      { attemptId: wrongAttemptId, boundary: attemptReplay.boundary },
    );

    expect(wrongAttemptOutcome).toMatchObject({
      kind: "not_sent",
      reason: "invalid_contract",
      observation: {
        attemptId: wrongAttemptId,
        sendState: "not_sent",
        outcome: "failed_known",
      },
    });
    expect(attemptFixture.fetch).not.toHaveBeenCalled();
    expect(attemptFixture.attemptBoundary.readState()).toEqual({
      state: "rejected",
      rawInvoked: false,
    });
  });

  it("consumes one attempt across concurrent duplicate executions", async () => {
    const fixture = createConversationFixture();
    const execute = fixture.attemptBoundary.boundary.execute;
    const options = { clientRequestId: fixture.attemptId };
    const actualRequest = JSON.parse(fixture.preview.serializedRequest);
    const [first, second] = await Promise.allSettled([
      execute(actualRequest, options),
      execute(actualRequest, options),
    ]);

    expect(first.status).toBe("fulfilled");
    expect(second.status).toBe("rejected");
    if (second.status !== "rejected") {
      throw new Error("expected duplicate attempt to be rejected");
    }
    expect(second.reason).toMatchObject({
      name: "ConversationRuntimeAttemptBoundaryError",
      code: "already_consumed",
      rawInvoked: true,
    });
    let sequentialDuplicateError: unknown;
    try {
      await execute(actualRequest, options);
    } catch (error) {
      sequentialDuplicateError = error;
    }
    expect(sequentialDuplicateError).toMatchObject({
      name: "ConversationRuntimeAttemptBoundaryError",
      code: "already_consumed",
      rawInvoked: true,
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    expect(fixture.attemptBoundary.readState()).toEqual({
      state: "returned",
      rawInvoked: true,
    });
    fixture.attemptBoundary.seal();
    expect(fixture.attemptBoundary.readState()).toEqual({
      state: "returned",
      rawInvoked: true,
    });
  });

  it("seals an unused attempt without invoking the raw boundary", async () => {
    const fixture = createConversationFixture();
    fixture.attemptBoundary.seal();

    expect(fixture.attemptBoundary.readState()).toEqual({
      state: "sealed",
      rawInvoked: false,
    });
    await expect(
      fixture.attemptBoundary.boundary.execute(fixture.nativeRequest, {
        clientRequestId: fixture.attemptId,
      }),
    ).rejects.toMatchObject({
      name: "ConversationRuntimeAttemptBoundaryError",
      code: "already_consumed",
      rawInvoked: false,
    });
    expect(fixture.fetch).not.toHaveBeenCalled();
    expect(fixture.attemptBoundary.readState()).toEqual({
      state: "sealed",
      rawInvoked: false,
    });
  });

  it("keeps raw transport throws unknown and never retries", async () => {
    const fixture = createConversationFixture({ transportFailure: true });
    const replay = createOpenAIConversationReplay(
      fixture.attemptBoundary.boundary,
    );
    const outcome = await executeConversationFixture(fixture, {
      boundary: replay.boundary,
    });

    expect(outcome).toMatchObject({
      kind: "outcome_unknown",
      observation: {
        attemptId: fixture.attemptId,
        sendState: "unknown",
        outcome: "outcome_unknown",
      },
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    expect(fixture.attemptBoundary.readState()).toEqual({
      state: "threw",
      rawInvoked: true,
    });
    fixture.attemptBoundary.seal();
    expect(fixture.attemptBoundary.readState()).toEqual({
      state: "threw",
      rawInvoked: true,
    });
    expect(JSON.stringify(outcome)).not.toContain("synthetic-transport-canary");
  });

  it("sanitizes a throwing abort-state getter before raw invocation", async () => {
    const fixture = createConversationFixture();
    const abortSignal = Object.defineProperty({}, "aborted", {
      get() {
        throw new Error("abort-state-canary");
      },
    }) as AbortSignal;
    let caught: unknown;
    try {
      await fixture.attemptBoundary.boundary.execute(fixture.nativeRequest, {
        clientRequestId: fixture.attemptId,
        abortSignal,
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toMatchObject({
      name: "ConversationRuntimeAttemptBoundaryError",
      code: "invalid_input",
      rawInvoked: false,
    });
    expect(String(caught)).not.toContain("abort-state-canary");
    expect(fixture.fetch).not.toHaveBeenCalled();
    expect(fixture.attemptBoundary.readState()).toEqual({
      state: "rejected",
      rawInvoked: false,
    });
  });

  it("uses the captured raw execute after the original boundary is changed", async () => {
    const fixture = createConversationFixture();
    const replacement = vi.fn(async () => {
      throw new Error("replacement-execute-canary");
    });
    Object.defineProperty(fixture.boundary, "execute", {
      configurable: true,
      writable: true,
      value: replacement,
    });
    const replay = createOpenAIConversationReplay(
      fixture.attemptBoundary.boundary,
    );
    const outcome = await executeConversationFixture(fixture, {
      boundary: replay.boundary,
    });

    expect(outcome.kind).toBe("reply");
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    expect(replacement).not.toHaveBeenCalled();
  });
});
