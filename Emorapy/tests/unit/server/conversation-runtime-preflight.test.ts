import { createHash } from "node:crypto";
import type { InputTokenCountParams } from "openai/resources/responses/input-tokens";
import type { ResponseCreateParamsNonStreaming } from "openai/resources/responses/responses";
import { describe, expect, it } from "vitest";

import { personalWireInput } from "../../fixtures/conversation-runtime/wire";
import { buildConversationResponseRequest } from "@/server/ai/conversation-runtime/openai-wire";
import {
  createInitialConversationRequestPreview,
  createOpenAIConversationReplay,
  type ProviderRequestPreview,
} from "@/server/ai/conversation-runtime/openai-conversation-replay";
import {
  buildConversationInputCountProjection,
  ConversationRequestPreflightError,
} from "@/server/ai/conversation-runtime/conversation-request-preflight";
import type { HardenedOpenAIResponsesRawBoundary } from "@/server/ai/openai/hardened-openai-responses-boundary";

const opaqueCanary = "opaque-encrypted-reasoning-canary";
const secretCanary = "must-not-appear-in-error";

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function createPreviewWithReplayItems(): ProviderRequestPreview {
  const nativeRequest = buildConversationResponseRequest(personalWireInput());
  const initial = createInitialConversationRequestPreview(nativeRequest);
  const actual = JSON.parse(initial.serializedRequest) as Record<
    string,
    unknown
  >;
  const input = actual.input as Record<string, unknown>[];
  input.push(
    {
      id: "rs_preflight_synthetic",
      type: "reasoning",
      status: "completed",
      summary: [],
      encrypted_content: opaqueCanary,
    },
    {
      id: "fc_preflight_synthetic",
      type: "function_call",
      status: "completed",
      call_id: "call_preflight_synthetic",
      name: "read_source",
      arguments: '{"sourceId":"source-synthetic"}',
    },
    {
      type: "function_call_output",
      call_id: "call_preflight_synthetic",
      output: '{"status":"ok","items":[]}',
    },
  );
  return {
    ...initial,
    serializedRequest: JSON.stringify(actual),
  };
}

const priorObservations = [
  {
    schemaVersion: "attempt/1",
    operationId: "operation-preflight",
    attemptId: "attempt-preflight-only",
    purpose: "reply",
    ordinal: 1,
    snapshotId: "snapshot-preflight",
    provider: "openai",
    modelProfileRevision: "model-profile-preflight",
    returnedModel: "gpt-synthetic-model",
    providerRequestId: null,
    httpStatus: 200,
    sendState: "sent",
    outcome: "completed",
    usage: {
      inputTokens: 11,
      cachedInputTokens: null,
      outputTokens: 2,
      reasoningTokens: null,
      totalTokens: 13,
      final: true,
      tokenSemanticsRevision: "openai_responses_tokens/1",
      rateRevision: null,
    },
    observedAt: "2026-11-09T10:00:00.000Z",
  },
] satisfies ProviderRequestPreview["priorObservations"];

function expectPreflightError(
  callback: () => unknown,
  code: ConversationRequestPreflightError["code"],
  secret = secretCanary,
) {
  let caught: unknown;
  try {
    callback();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ConversationRequestPreflightError);
  expect((caught as ConversationRequestPreflightError).code).toBe(code);
  expect((caught as Error).message).toBe(code);
  expect((caught as Error).message).not.toContain(secret);
}

describe("conversation request preflight", () => {
  it("previews the exact first actual request produced by the replay wrapper", async () => {
    const nativeRequest = buildConversationResponseRequest(personalWireInput());
    const before = structuredClone(nativeRequest);
    const preview = createInitialConversationRequestPreview(nativeRequest);
    const captured: ResponseCreateParamsNonStreaming[] = [];
    const fakeBoundary = {
      version: "hardened_openai_responses_raw_boundary.v1",
      sdkVersion: "6.48.0",
      credentialProfileKey: "synthetic_profile",
      projectKeyDigest: "a".repeat(64),
      execute: async (request: ResponseCreateParamsNonStreaming) => {
        captured.push(structuredClone(request));
        return {
          data: {},
          response: new Response(null, { status: 200 }),
          requestId: null,
          bodyParseError: false,
        };
      },
    } as unknown as HardenedOpenAIResponsesRawBoundary;
    const replay = createOpenAIConversationReplay(fakeBoundary);

    await replay.boundary.execute(nativeRequest, {
      clientRequestId: "synthetic-preflight-request",
    });

    expect(captured).toHaveLength(1);
    expect(JSON.parse(preview.serializedRequest)).toEqual(captured[0]);
    expect(captured[0]?.include).toEqual(["reasoning.encrypted_content"]);
    expect(nativeRequest).toEqual(before);
    expect(Object.hasOwn(nativeRequest, "include")).toBe(false);
    expect(preview.priorObservations).toEqual([]);

    const preincludedRequest = {
      ...before,
      include: ["reasoning.encrypted_content"],
    } as ResponseCreateParamsNonStreaming;
    expect(() =>
      createInitialConversationRequestPreview(preincludedRequest),
    ).toThrow("OpenAI conversation replay is not supported.");

    const rejectedCapture: ResponseCreateParamsNonStreaming[] = [];
    const freshBoundary = {
      ...fakeBoundary,
      execute: async (request: ResponseCreateParamsNonStreaming) => {
        rejectedCapture.push(structuredClone(request));
        return {
          data: {},
          response: new Response(null, { status: 200 }),
          requestId: null,
          bodyParseError: false,
        };
      },
    } as unknown as HardenedOpenAIResponsesRawBoundary;
    const freshReplay = createOpenAIConversationReplay(freshBoundary);

    await expect(
      freshReplay.boundary.execute(preincludedRequest, {
        clientRequestId: "synthetic-preincluded-request",
      }),
    ).rejects.toThrow("OpenAI conversation replay is not supported.");
    expect(rejectedCapture).toEqual([]);
  });

  it("projects complete ECR model input and keeps separate raw and projected digests", () => {
    const preview = {
      ...createPreviewWithReplayItems(),
      priorObservations,
    } satisfies ProviderRequestPreview;
    const request = JSON.parse(preview.serializedRequest) as Record<
      string,
      unknown
    >;
    const projection = buildConversationInputCountProjection(preview);
    const expectedRequest = {
      model: request.model,
      input: request.input,
      instructions: request.instructions,
      reasoning: request.reasoning,
      text: request.text,
      tools: request.tools,
      tool_choice: request.tool_choice,
      parallel_tool_calls: request.parallel_tool_calls,
      truncation: request.truncation,
    } as InputTokenCountParams;

    expect(projection.schemaVersion).toBe("ecr_input_count_projection/1");
    expect(projection.requestDigest).toBe(sha256(preview.serializedRequest));
    expect(projection.request).toEqual(expectedRequest);
    expect(JSON.stringify(projection.request)).toBe(
      JSON.stringify(expectedRequest),
    );
    expect(JSON.stringify(projection.request)).toContain(opaqueCanary);
    expect(JSON.stringify(projection.request)).not.toContain(
      "attempt-preflight-only",
    );
    expect(projection.request).not.toHaveProperty("include");
    expect(projection.request).not.toHaveProperty("max_output_tokens");
    expect(projection.request).not.toHaveProperty("service_tier");
    expect(projection.request).not.toHaveProperty("safety_identifier");
    expect(projection.projectionDigest).toBe(
      sha256(JSON.stringify(expectedRequest)),
    );

    const outputOnlyChanged = structuredClone(request);
    outputOnlyChanged.max_output_tokens = 40;
    outputOnlyChanged.service_tier = "flex";
    outputOnlyChanged.safety_identifier = "b".repeat(64);
    const changedPreview = {
      ...preview,
      serializedRequest: JSON.stringify(outputOnlyChanged),
    };
    const changedProjection =
      buildConversationInputCountProjection(changedPreview);

    expect(changedProjection.request).toEqual(projection.request);
    expect(changedProjection.projectionDigest).toBe(
      projection.projectionDigest,
    );
    expect(changedProjection.requestDigest).not.toBe(projection.requestDigest);
  });

  it("accepts final-only input or matched completed tool calls and outputs", () => {
    const nativeRequest = buildConversationResponseRequest(personalWireInput());
    const noExchangePreview = createInitialConversationRequestPreview(
      nativeRequest,
      "none",
    );
    expect(
      buildConversationInputCountProjection(noExchangePreview).request
        .tool_choice,
    ).toBe("none");

    const preview = createPreviewWithReplayItems();
    const request = JSON.parse(preview.serializedRequest) as Record<
      string,
      unknown
    > & { input: Record<string, unknown>[] };
    request.tool_choice = "none";

    const projection = buildConversationInputCountProjection({
      ...preview,
      serializedRequest: JSON.stringify(request),
    });
    expect(projection.request.tool_choice).toBe("none");

    const missingOutput = structuredClone(request);
    missingOutput.input = missingOutput.input.filter(
      (item) => item.type !== "function_call_output",
    );
    expectPreflightError(
      () =>
        buildConversationInputCountProjection({
          ...preview,
          serializedRequest: JSON.stringify(missingOutput),
        }),
      "invalid_request",
    );
  });

  it("rejects malformed previews, unsupported fields, and non-ECR posture without exposing payloads", () => {
    const validPreview = createPreviewWithReplayItems();
    const validRequest = JSON.parse(validPreview.serializedRequest) as Record<
      string,
      unknown
    >;

    expectPreflightError(
      () =>
        buildConversationInputCountProjection({
          ...validPreview,
          serializedRequest: `${secretCanary}{`,
        }),
      "invalid_preview",
    );
    expectPreflightError(
      () =>
        buildConversationInputCountProjection({
          ...validPreview,
          unexpected: secretCanary,
        } as ProviderRequestPreview),
      "invalid_preview",
    );
    expectPreflightError(
      () =>
        buildConversationInputCountProjection({
          ...validPreview,
          priorObservations: [{ attemptId: secretCanary }],
        } as unknown as ProviderRequestPreview),
      "invalid_preview",
    );

    const unknownField = structuredClone(validRequest);
    unknownField.new_model_input_option = secretCanary;
    expectPreflightError(
      () =>
        buildConversationInputCountProjection({
          ...validPreview,
          serializedRequest: JSON.stringify(unknownField),
        }),
      "unsupported_request_field",
    );

    const nonStateless = structuredClone(validRequest);
    nonStateless.previous_response_id = "response-synthetic";
    expectPreflightError(
      () =>
        buildConversationInputCountProjection({
          ...validPreview,
          serializedRequest: JSON.stringify(nonStateless),
        }),
      "unsupported_request_field",
    );

    const invalidPosture = structuredClone(validRequest);
    invalidPosture.store = true;
    expectPreflightError(
      () =>
        buildConversationInputCountProjection({
          ...validPreview,
          serializedRequest: JSON.stringify(invalidPosture),
        }),
      "invalid_request",
    );

    const malformedInput = structuredClone(validRequest);
    malformedInput.input = "not-an-object-item-array";
    expectPreflightError(
      () =>
        buildConversationInputCountProjection({
          ...validPreview,
          serializedRequest: JSON.stringify(malformedInput),
        }),
      "invalid_request",
    );
  });
});
