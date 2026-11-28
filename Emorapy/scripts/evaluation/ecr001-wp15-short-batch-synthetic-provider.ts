import { randomUUID } from "node:crypto";

export const ecr001Wp15ShortBatchModels = Object.freeze({
  personal: "gpt-5.6-luna",
  shared: "gpt-5.6-sol",
} as const);

export type Ecr001Wp15ShortBatchModel =
  (typeof ecr001Wp15ShortBatchModels)[keyof typeof ecr001Wp15ShortBatchModels];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function responseJson(value: unknown, url: string): Response {
  const response = new Response(JSON.stringify(value), {
    status: 200,
    headers: {
      "content-type": "application/json",
      "x-request-id": `req_${randomUUID()}`,
    },
  });
  Object.defineProperty(response, "url", { configurable: true, value: url });
  return response;
}

function currentSourceFromLegacyInput(value: unknown): string | null {
  if (!isRecord(value)) return null;
  for (const key of ["privateTurnContext", "conversationContext"] as const) {
    const context = value[key];
    if (isRecord(context) && typeof context.currentSourceId === "string") {
      return context.currentSourceId;
    }
  }
  return null;
}

function sharedLegacyResponseBody(
  request: Record<string, unknown>,
  outputText: string,
  generationIndex: number,
): Readonly<Record<string, unknown>> {
  if (
    !isRecord(request.text) ||
    !isRecord(request.text.format) ||
    !isRecord(request.text.format.schema) ||
    !isRecord(request.prompt_cache_options)
  ) {
    throw new Error("ecr001_wp15_short_batch_shared_response_posture_missing");
  }

  const text = JSON.parse(JSON.stringify(request.text)) as Record<
    string,
    unknown
  >;
  const format = text.format;
  if (!isRecord(format) || !isRecord(format.schema)) {
    throw new Error("ecr001_wp15_short_batch_shared_response_format_invalid");
  }
  const schema = { ...format.schema };
  delete schema.$schema;
  text.format = { ...format, schema, description: null };

  const inputTokens = 120;
  const outputTokens = 40;
  return Object.freeze({
    id: `resp_wp15_short_batch_${generationIndex}`,
    object: "response",
    created_at: 1,
    status: "completed",
    error: null,
    incomplete_details: null,
    instructions: null,
    max_output_tokens: request.max_output_tokens,
    model: ecr001Wp15ShortBatchModels.shared,
    output: [
      {
        id: `msg_wp15_short_batch_${generationIndex}`,
        type: "message",
        status: "completed",
        role: "assistant",
        content: [{ type: "output_text", text: outputText, annotations: [] }],
      },
    ],
    parallel_tool_calls: false,
    temperature: 1,
    previous_response_id: null,
    service_tier: "default",
    background: false,
    reasoning: request.reasoning,
    store: false,
    text,
    prompt_cache_options: { ...request.prompt_cache_options, ttl: "30m" },
    prompt_cache_retention: "24h",
    tool_choice: "none",
    tools: [],
    top_p: 0.98,
    truncation: "disabled",
    usage: {
      input_tokens: inputTokens,
      input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
      output_tokens: outputTokens,
      output_tokens_details: { reasoning_tokens: 4 },
      total_tokens: inputTokens + outputTokens,
    },
    metadata: {},
  });
}

function inputTokensForModel(model: Ecr001Wp15ShortBatchModel): number {
  return model === ecr001Wp15ShortBatchModels.personal ? 73 : 120;
}

export function createEcr001Wp15ShortBatchCountResponse(
  model: Ecr001Wp15ShortBatchModel,
  url: string,
): Response {
  return responseJson(
    {
      object: "response.input_tokens",
      input_tokens: inputTokensForModel(model),
    },
    url,
  );
}

export function createEcr001Wp15ShortBatchGenerationResponse(
  request: Record<string, unknown>,
  generationIndex: number,
  url: string,
  options?: Readonly<{ replyText?: string }>,
): Response {
  const model = request.model;
  if (
    model !== ecr001Wp15ShortBatchModels.personal &&
    model !== ecr001Wp15ShortBatchModels.shared
  ) {
    throw new Error("ecr001_wp15_short_batch_generation_model_invalid");
  }
  const replyText = options?.replyText ?? `合成短回覆 ${generationIndex}`;
  if (!replyText.trim()) {
    throw new Error("ecr001_wp15_short_batch_generation_reply_text_invalid");
  }
  let outputText: string;
  let isSharedLegacy = false;

  if (typeof request.input === "string") {
    let legacyInput: unknown;
    try {
      legacyInput = JSON.parse(request.input) as unknown;
    } catch {
      throw new Error("ecr001_wp15_short_batch_legacy_input_invalid");
    }
    const sourceId = currentSourceFromLegacyInput(legacyInput);
    if (!sourceId) {
      throw new Error("ecr001_wp15_short_batch_source_missing");
    }
    const isShared =
      isRecord(legacyInput) && legacyInput.taskId === "AI-SHR-CONVERSE-001";
    isSharedLegacy = isShared;
    outputText = JSON.stringify(
      isShared
        ? {
            schemaVersion: "1",
            outputType: "shared_conversation",
            userVisibleText: replyText,
            sourceIds: [sourceId],
            uncertainties: [],
            safetyCheckRequested: false,
            proposedActions: null,
            replyToSourceId: sourceId,
            responseKind: "reflection",
          }
        : {
            schemaVersion: "1",
            outputType: "private_conversation",
            userVisibleText: replyText,
            responseKind: "draft",
            sourceIds: [sourceId],
            uncertainties: [],
            proposedActions: null,
            safetyCheckRequested: false,
          },
    );
  } else {
    outputText = JSON.stringify({
      userVisibleText: replyText,
      safetyCheckRequested: false,
    });
  }

  if (isSharedLegacy) {
    return responseJson(
      sharedLegacyResponseBody(request, outputText, generationIndex),
      url,
    );
  }

  const inputTokens = inputTokensForModel(model);
  const outputTokens = 40;
  return responseJson(
    {
      id: `resp_wp15_short_batch_${generationIndex}`,
      object: "response",
      status: "completed",
      model,
      output: [
        {
          id: `msg_wp15_short_batch_${generationIndex}`,
          type: "message",
          status: "completed",
          role: "assistant",
          content: [{ type: "output_text", text: outputText, annotations: [] }],
        },
      ],
      usage: {
        input_tokens: inputTokens,
        input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
        output_tokens: outputTokens,
        output_tokens_details: { reasoning_tokens: 4 },
        total_tokens: inputTokens + outputTokens,
      },
    },
    url,
  );
}
