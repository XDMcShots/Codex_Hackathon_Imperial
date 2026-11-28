import { createHash } from "node:crypto";

import OpenAI from "openai";
import type { ResponseCreateParamsNonStreaming } from "openai/resources/responses/responses";
import { describe, expect, it } from "vitest";

import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import { createInitialConversationRequestPreview } from "@/server/ai/conversation-runtime/openai-conversation-replay";
import {
  buildConversationInputCountProjection,
  buildSummaryInputCountProjection,
} from "@/server/ai/conversation-runtime/conversation-request-preflight";
import { buildConversationResponseRequest } from "@/server/ai/conversation-runtime/openai-wire";
import { buildOpenAISummaryResponseRequest } from "@/server/ai/conversation-runtime/openai-summary-wire";
import { buildOpenAIResponseRequest } from "@/server/ai/openai/openai-model-adapter";
import { buildSharedDirectMentionProviderRequest } from "@/server/ai/provider-control/shared-direct-mention-provider-profile";
import type { OpenAIEnvironment } from "@/server/config/openai-environment";
import { modelTaskRequestFixture } from "../fixtures/model-task-request";
import {
  personalWireInput,
  sharedWireInput,
} from "../fixtures/conversation-runtime/wire";
import {
  projectEcr001Wp15GenerationRequest,
  type Ecr001Wp15WireLane,
  type Ecr001Wp15WireProjection,
} from "../../scripts/evaluation/ecr001-wp15-wire";

const configuration: OpenAIEnvironment = {
  OPENAI_API_KEY: "synthetic-eval-key",
  OPENAI_CREDENTIAL_PROFILE_KEY: "openai_primary_v1",
  OPENAI_ATTESTED_ORGANIZATION: "org_synthetic_eval",
  OPENAI_ATTESTED_PROJECT: "proj_synthetic_eval",
  OPENAI_SAFETY_IDENTIFIER_SECRET:
    "synthetic-eval-safety-identifier-secret-32-characters",
  OPENAI_MODEL_PRIVATE: "gpt-5.6-luna",
  OPENAI_MODEL_SHARED: "gpt-5.6-sol",
  OPENAI_REASONING_EFFORT: "high",
  OPENAI_STORE: false,
  MODEL_TIMEOUT_MS: 30_000,
};

function sharedLegacyRequest(): ModelTaskRequest {
  const fixture = modelTaskRequestFixture("AI-SHR-CONVERSE-001", {
    principalScope: "owner:synthetic-wire-eval",
  });
  const sourceManifest = fixture.sourceManifest.filter(
    (source) =>
      source.authority === "shared_human_message" ||
      source.authority === "shared_ai_message_context",
  );
  const sourceIdByOriginalId = new Map(
    sourceManifest.map(
      (source, index) =>
        [source.sourceId, `shared-wire-message:${index + 1}`] as const,
    ),
  );
  const evidenceSourceIds =
    fixture.requestedIntervention!.evidenceSourceIds.map((sourceId) =>
      sourceIdByOriginalId.get(sourceId)!,
    );

  return {
    ...fixture,
    conversationContext: {
      version: "shared_speakers_v1",
      currentSpeaker: "participant_a",
      currentSourceId: evidenceSourceIds.at(-1)!,
      sourceSpeakers: sourceManifest.map((source) => ({
        sourceId: sourceIdByOriginalId.get(source.sourceId)!,
        speaker:
          source.authority === "shared_ai_message_context"
            ? "facilitator"
            : "participant_a",
      })),
    },
    sourceManifest: sourceManifest.map((source) => ({
      ...source,
      sourceId: sourceIdByOriginalId.get(source.sourceId)!,
    })),
    content: fixture.content
      .filter((source) => sourceIdByOriginalId.has(source.sourceId))
      .map((source) => ({
        ...source,
        sourceId: sourceIdByOriginalId.get(source.sourceId)!,
      })),
    requestedIntervention: {
      ...fixture.requestedIntervention!,
      evidenceSourceIds,
    },
    constraints: {
      allowedProposedActions: ["continue_without_ai"],
      prohibitedEffects: [
        "authorize",
        "consent",
        "share",
        "diagnose",
        "transition_state",
        "notify",
      ],
    },
  };
}

async function sdkSerializedBody(
  request: ResponseCreateParamsNonStreaming,
): Promise<string> {
  let serializedBody: string | null = null;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    if (typeof init?.body === "string") {
      serializedBody = init.body;
    } else if (input instanceof Request) {
      serializedBody = await input.clone().text();
    }
    return new Response(
      JSON.stringify({
        id: "resp_synthetic_wire_eval",
        object: "response",
        created_at: 1,
        status: "completed",
        model: request.model,
        output: [],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  const client = new OpenAI({
    apiKey: "synthetic-eval-key",
    baseURL: "https://api.openai.com/v1",
    maxRetries: 0,
    fetch,
  });
  await client.responses.create(request);
  if (serializedBody === null) throw new Error("sdk_request_body_missing");
  return serializedBody;
}

function requireProjection(
  lane: Ecr001Wp15WireLane,
  serializedRequest: string,
): Extract<Ecr001Wp15WireProjection, { status: "projected" }> {
  const result = projectEcr001Wp15GenerationRequest({
    lane,
    serializedRequest,
  });
  expect(result.status).toBe("projected");
  if (result.status !== "projected") {
    throw new Error(`projection_rejected:${result.reason}`);
  }
  return result;
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

describe("WP15 exact generation wire projection", () => {
  it("projects the real Personal legacy builder without rewriting its string schema input", async () => {
    const fixture = modelTaskRequestFixture("AI-PRI-CONVERSE-001", {
      principalScope: "owner:synthetic-wire-eval",
    });
    const currentSource = fixture.sourceManifest[0];
    if (currentSource === undefined) throw new Error("missing_private_source");
    const request = buildOpenAIResponseRequest(
      {
        ...fixture,
        privateTurnContext: {
          version: "private_current_turn_v1",
          currentSourceId: currentSource.sourceId,
          sourceVersion: currentSource.sourceVersion,
        },
      },
      configuration,
    );
    const serialized = await sdkSerializedBody(request);
    const body = JSON.parse(serialized) as Record<string, unknown>;
    const projection = requireProjection("personal_legacy", serialized);

    expect(body.input).toBe(request.input);
    expect(body.text).toEqual(request.text);
    expect(body).toMatchObject({
      model: "gpt-5.6-luna",
      store: false,
      max_output_tokens: request.max_output_tokens,
    });
    expect(projection.countRequest).toMatchObject({
      model: request.model,
      input: request.input,
      instructions: request.instructions,
      reasoning: request.reasoning,
      text: request.text,
    });
    expect(projection.countRequest).not.toHaveProperty("max_output_tokens");
    expect(projection.countRequest).not.toHaveProperty("safety_identifier");
    expect(projection.requestDigest).toBe(sha256(serialized));
    expect(projection.outputTokenLimit).toBe(request.max_output_tokens);
  });

  it("projects the real Shared legacy builder with its default-tier and no-store posture", async () => {
    const request = buildSharedDirectMentionProviderRequest(
      sharedLegacyRequest(),
      configuration,
    );
    const serialized = await sdkSerializedBody(request);
    const body = JSON.parse(serialized) as Record<string, unknown>;
    const projection = requireProjection("shared_legacy", serialized);

    expect(body).toMatchObject({
      model: "gpt-5.6-sol",
      service_tier: "default",
      store: false,
      truncation: "disabled",
      background: false,
      tools: [],
      tool_choice: "none",
      parallel_tool_calls: false,
      include: [],
      prompt_cache_options: { mode: "explicit" },
    });
    expect(projection.countRequest).toMatchObject({
      model: request.model,
      input: request.input,
      instructions: request.instructions,
      reasoning: request.reasoning,
      text: request.text,
      tools: [],
      tool_choice: "none",
      parallel_tool_calls: false,
      truncation: "disabled",
    });
    expect(projection.countRequest).not.toHaveProperty("service_tier");
    expect(projection.countRequest).not.toHaveProperty("prompt_cache_options");
  });

  it("projects the actual SDK native reply and summary bodies through their existing preflights", async () => {
    const sharedInput = sharedWireInput();
    const replyNativeRequest = buildConversationResponseRequest({
      ...sharedInput,
      profile: {
        ...sharedInput.profile,
        requestedModel: "gpt-5.6-sol",
        serviceTier: "default",
      },
    });
    const replyPreview =
      createInitialConversationRequestPreview(replyNativeRequest);
    const replyRequest = JSON.parse(
      replyPreview.serializedRequest,
    ) as ResponseCreateParamsNonStreaming;
    const replyBody = await sdkSerializedBody(replyRequest);
    const replyProjection = requireProjection("shared_ecr", replyBody);
    const replyExpected = buildConversationInputCountProjection({
      schemaVersion: "provider_request_preview/1",
      serializedRequest: replyBody,
      priorObservations: [],
    });

    expect(replyProjection.kind).toBe("native_reply");
    expect(replyProjection.countRequest).toEqual(replyExpected.request);
    expect(replyProjection.projectionDigest).toBe(
      replyExpected.projectionDigest,
    );
    expect(replyProjection.requestDigest).toBe(replyExpected.requestDigest);
    expect(Object.isFrozen(replyProjection)).toBe(true);
    expect(Object.isFrozen(replyProjection.countRequest)).toBe(true);

    const summaryInput = sharedWireInput();
    const summaryRequest = buildOpenAISummaryResponseRequest(
      {
        systemPrompt: "Summarize only the provided Room history.",
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "Maya and Daniel discussed a walk." },
            ],
            timestamp: 1,
          },
        ],
      },
      { ...summaryInput.profile, responseFormat: "plain_text" },
      24,
      "synthetic-summary-safety-id",
    );
    const summaryBody = await sdkSerializedBody(summaryRequest);
    const summaryProjection = requireProjection(
      "shared_long_history",
      summaryBody,
    );
    const summaryExpected = buildSummaryInputCountProjection({
      schemaVersion: "provider_request_preview/1",
      serializedRequest: summaryBody,
      priorObservations: [],
    });

    expect(summaryProjection.kind).toBe("native_summary");
    expect(summaryProjection.countRequest).toEqual(summaryExpected.request);
    expect(summaryProjection.projectionDigest).toBe(
      summaryExpected.projectionDigest,
    );
    expect(summaryProjection.requestDigest).toBe(summaryExpected.requestDigest);
  });

  it("preserves a real native tool continuation input and rejects remote or unknown fields", async () => {
    const input = personalWireInput();
    const nativeRequest = buildConversationResponseRequest({
      ...input,
      profile: {
        ...input.profile,
        requestedModel: "gpt-5.6-luna",
        serviceTier: "default",
      },
    });
    const preview = createInitialConversationRequestPreview(nativeRequest);
    const request = JSON.parse(
      preview.serializedRequest,
    ) as ResponseCreateParamsNonStreaming;
    const serialized = await sdkSerializedBody(request);
    const body = JSON.parse(serialized) as Record<string, unknown>;
    const inputItems = body.input as readonly Record<string, unknown>[];
    expect(
      inputItems.some((item) => item.type === "function_call_output"),
    ).toBe(true);
    const projection = requireProjection("personal_ecr", serialized);
    expect(projection.kind).toBe("native_reply");
    expect(projection.countRequest.input).toEqual(body.input);

    const withRemoteConversation = JSON.parse(serialized) as Record<
      string,
      unknown
    >;
    withRemoteConversation.previous_response_id = "resp_remote_state";
    expect(
      projectEcr001Wp15GenerationRequest({
        lane: "personal_ecr",
        serializedRequest: JSON.stringify(withRemoteConversation),
      }),
    ).toMatchObject({
      status: "rejected",
      reason: "unsupported_request_field",
    });

    const withHostedTool = JSON.parse(serialized) as Record<string, unknown>;
    withHostedTool.tools = [
      {
        type: "mcp",
        server_label: "remote",
        server_url: "https://example.invalid",
      },
    ];
    expect(
      projectEcr001Wp15GenerationRequest({
        lane: "personal_ecr",
        serializedRequest: JSON.stringify(withHostedTool),
      }),
    ).toMatchObject({ status: "rejected", reason: "unsupported_native_tool" });
  });

  it("rejects mismatched lanes, models, and unknown legacy model-visible keys", async () => {
    const request = buildOpenAIResponseRequest(
      modelTaskRequestFixture("AI-PRI-CONVERSE-001"),
      configuration,
    );
    const serialized = await sdkSerializedBody(request);
    expect(
      projectEcr001Wp15GenerationRequest({
        lane: "shared_ecr",
        serializedRequest: serialized,
      }),
    ).toMatchObject({ status: "rejected", reason: "wrong_lane_model" });

    const body = JSON.parse(serialized) as Record<string, unknown>;
    const modelInput = JSON.parse(String(body.input)) as Record<
      string,
      unknown
    >;
    modelInput.remote_state = { responseId: "resp_unapproved" };
    body.input = JSON.stringify(modelInput);
    expect(
      projectEcr001Wp15GenerationRequest({
        lane: "personal_legacy",
        serializedRequest: JSON.stringify(body),
      }),
    ).toMatchObject({
      status: "rejected",
      reason: "unsupported_model_input_field",
    });

    const withUnknownField = JSON.parse(serialized) as Record<string, unknown>;
    withUnknownField.unregistered_generation_option = true;
    expect(
      projectEcr001Wp15GenerationRequest({
        lane: "personal_legacy",
        serializedRequest: JSON.stringify(withUnknownField),
      }),
    ).toMatchObject({
      status: "rejected",
      reason: "unsupported_request_field",
    });
  });
});
