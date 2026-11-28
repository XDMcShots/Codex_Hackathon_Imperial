import { createHmac } from "node:crypto";

import { zodTextFormat } from "openai/helpers/zod";
import type { ResponseCreateParamsNonStreaming } from "openai/resources/responses/responses";
import { z } from "zod";

import type {
  ModelAdapter,
  ModelProviderCompletedResponseMetadata,
  ModelProviderResult,
  ModelTokenUsage,
} from "@/server/ai/adapter/model-adapter";
import {
  type ModelInvocationOptions,
  resolveModelInvocationOptions,
} from "@/server/ai/contracts/model-invocation";
import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import type { ModelTaskId } from "@/server/ai/contracts/task-registry";
import {
  normalizeOpenAIModelTaskOutput,
  openAIModelTaskOutputSchemas,
  privateCurrentTurnOpenAISchema,
} from "@/server/ai/openai/openai-output-schemas";
import {
  createHardenedOpenAIResponsesBoundary,
  type HardenedOpenAIResponsesBoundary,
} from "@/server/ai/openai/hardened-openai-responses-boundary";
import { classifyOpenAIResponsesFailure } from "@/server/ai/provider-control/openai-responses-transport";
import { modelTaskPromptFor } from "@/server/ai/prompts/model-task-prompts";
import {
  openAIPrivateConversationReasoningEffort,
  type OpenAIEnvironment,
} from "@/server/config/openai-environment";

type AdapterOptions = Readonly<{
  configuration: OpenAIEnvironment;
  boundary: HardenedOpenAIResponsesBoundary;
  now?: () => number;
}>;

type ConfiguredAdapterOptions = Readonly<{
  configuration: OpenAIEnvironment;
  environment: Readonly<Record<string, string | undefined>>;
  fetch?: typeof globalThis.fetch;
  now?: () => number;
}>;

function isPrivateTask(taskId: ModelTaskId): boolean {
  return taskId.startsWith("AI-PRI-");
}

export function openAIReasoningEffortForTask(
  taskId: ModelTaskId,
  configuration: OpenAIEnvironment,
): "low" | "medium" | "high" {
  if (taskId === "AI-PRI-CONVERSE-001") {
    return openAIPrivateConversationReasoningEffort(configuration);
  }
  return isPrivateTask(taskId)
    ? configuration.OPENAI_REASONING_EFFORT
    : "medium";
}

function schemaName(taskId: ModelTaskId): string {
  return taskId.toLowerCase().replaceAll("-", "_");
}

export function deriveOpenAISafetyIdentifier(
  principalScope: string,
  secret: string,
): string {
  return createHmac("sha256", secret)
    .update("emorapy:openai-safety-identifier:v1\0")
    .update(principalScope)
    .digest("hex");
}

export function deriveOpenAIClientRequestId(
  operationId: string,
  attemptNumber: number,
): string {
  return `emorapy-model:${operationId}:attempt:${attemptNumber}`;
}

function allowedModelInput(request: ModelTaskRequest) {
  const manifest = new Map(
    request.sourceManifest.map((source) => [source.sourceId, source]),
  );

  return {
    taskId: request.taskId,
    purpose: request.purpose,
    locale: request.locale,
    ...(request.privateTurnContext
      ? { privateTurnContext: request.privateTurnContext }
      : {}),
    ...(request.conversationContext
      ? { conversationContext: request.conversationContext }
      : {}),
    sources: request.content.map((content) => ({
      sourceId: content.sourceId,
      authority: manifest.get(content.sourceId)?.authority,
      text: content.text,
    })),
    ...(request.deliveryPolicy
      ? { deliveryPolicy: request.deliveryPolicy }
      : {}),
    ...(request.personalSupportContext
      ? { personalSupportContext: request.personalSupportContext }
      : {}),
    ...(request.relationshipSupportContext
      ? { relationshipSupportContext: request.relationshipSupportContext }
      : {}),
    ...(request.requestedEffect
      ? { requestedEffect: request.requestedEffect }
      : {}),
    ...(request.requestedIntervention
      ? { requestedIntervention: request.requestedIntervention }
      : {}),
    ...(request.requestedLearningEffect
      ? { requestedLearningEffect: request.requestedLearningEffect }
      : {}),
    ...(request.requestedLivingMemoryEffect
      ? { requestedLivingMemoryEffect: request.requestedLivingMemoryEffect }
      : {}),
    ...(request.currentState.charterMode
      ? { charterMode: request.currentState.charterMode }
      : {}),
    constraints: request.constraints,
  };
}

export function buildOpenAIResponseRequest(
  request: ModelTaskRequest,
  configuration: OpenAIEnvironment,
  invocationOptions?: ModelInvocationOptions,
): ResponseCreateParamsNonStreaming {
  const invocation = resolveModelInvocationOptions(request, invocationOptions);

  return {
    model: isPrivateTask(request.taskId)
      ? configuration.OPENAI_MODEL_PRIVATE
      : configuration.OPENAI_MODEL_SHARED,
    instructions: modelTaskPromptFor(
      request.taskId,
      request.promptVersion,
      request.privateTurnContext?.version,
    ),
    input: JSON.stringify(allowedModelInput(request)),
    max_output_tokens: invocation.maxOutputTokens,
    reasoning: {
      effort: openAIReasoningEffortForTask(request.taskId, configuration),
    },
    safety_identifier: deriveOpenAISafetyIdentifier(
      request.principalScope,
      configuration.OPENAI_SAFETY_IDENTIFIER_SECRET,
    ),
    store: configuration.OPENAI_STORE,
    text: {
      format: zodTextFormat(
        request.taskId === "AI-PRI-CONVERSE-001" && request.privateTurnContext
          ? privateCurrentTurnOpenAISchema
          : openAIModelTaskOutputSchemas[request.taskId],
        schemaName(request.taskId),
      ),
    },
  };
}

const nonnegativeTokenCount = z.number().int().nonnegative();
const tokenUsageSchema = z
  .object({
    input_tokens: nonnegativeTokenCount,
    input_tokens_details: z
      .object({
        cached_tokens: nonnegativeTokenCount,
        cache_write_tokens: nonnegativeTokenCount.optional(),
      })
      .passthrough(),
    output_tokens: nonnegativeTokenCount,
    output_tokens_details: z
      .object({ reasoning_tokens: nonnegativeTokenCount })
      .passthrough(),
    total_tokens: nonnegativeTokenCount,
  })
  .passthrough();

const completedResponseMetadataSchema = z
  .object({
    returnedModel: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/),
    providerRequestId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/),
    usage: z
      .object({
        inputTokens: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
        cachedInputTokens: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
        cacheWriteTokens: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
        outputTokens: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
        reasoningTokens: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
        totalTokens: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
      })
      .strict(),
  })
  .strict();

export class OpenAICompletedResponseRejectedError extends Error {
  readonly completedResponseMetadata:
    ModelProviderCompletedResponseMetadata | undefined;

  constructor(completedResponseMetadata?: unknown) {
    super("The completed provider response failed semantic validation.");
    this.name = "OpenAICompletedResponseRejectedError";
    const parsed = completedResponseMetadataSchema.safeParse(
      completedResponseMetadata,
    );
    this.completedResponseMetadata = parsed.success ? parsed.data : undefined;
  }
}

function tokenUsage(usage: unknown): ModelTokenUsage | undefined {
  const parsed = tokenUsageSchema.safeParse(usage);
  if (!parsed.success) return undefined;
  const value = parsed.data;
  return {
    inputTokens: value.input_tokens,
    cachedInputTokens: value.input_tokens_details.cached_tokens,
    cacheWriteTokens: value.input_tokens_details.cache_write_tokens ?? 0,
    outputTokens: value.output_tokens,
    reasoningTokens: value.output_tokens_details.reasoning_tokens,
    totalTokens: value.total_tokens,
  };
}

function containsRefusal(
  output: ReadonlyArray<
    Readonly<{
      type: string;
      content?: ReadonlyArray<Readonly<{ type: string }>>;
    }>
  >,
): boolean {
  return output.some(
    (item) =>
      item.type === "message" &&
      item.content?.some((content) => content.type === "refusal"),
  );
}

function providerFailureResult(
  error: unknown,
  now: () => number,
): ModelProviderResult {
  if (error instanceof OpenAICompletedResponseRejectedError) {
    return {
      kind: "provider_error",
      reasonCode: "provider_invalid_response",
      retryable: false,
      ...(error.completedResponseMetadata
        ? {
            providerRequestId:
              error.completedResponseMetadata.providerRequestId,
            completedResponseMetadata: error.completedResponseMetadata,
          }
        : {}),
    };
  }
  const failure = classifyOpenAIResponsesFailure(error, now);
  if (
    failure.kind === "failed" &&
    failure.failureClass === "provider_rate_limit"
  ) {
    return {
      kind: "rate_limited",
      retryAfterMs: Math.min(failure.metadata?.retryAfterMs ?? 1_000, 60_000),
      ...(failure.providerRequestId
        ? { providerRequestId: failure.providerRequestId }
        : {}),
    };
  }
  return {
    kind: "provider_error",
    reasonCode: failure.failureClass,
    retryable: false,
    ...(failure.kind === "failed" && failure.providerRequestId
      ? { providerRequestId: failure.providerRequestId }
      : {}),
  };
}

function invalidProviderResponse(
  providerRequestId?: string,
): ModelProviderResult {
  return {
    kind: "provider_error",
    reasonCode: "provider_invalid_response",
    retryable: false,
    ...(providerRequestId ? { providerRequestId } : {}),
  };
}

export function createOpenAIModelAdapter(
  options: AdapterOptions,
): ModelAdapter {
  const now = options.now ?? Date.now;

  return {
    async invoke(
      request,
      abortSignal,
      invocationOptions,
    ): Promise<ModelProviderResult> {
      const startedAt = now();
      const invocation = resolveModelInvocationOptions(
        request,
        invocationOptions,
      );
      let execution: Awaited<
        ReturnType<HardenedOpenAIResponsesBoundary["execute"]>
      >;
      try {
        execution = await options.boundary.execute(
          buildOpenAIResponseRequest(
            request,
            options.configuration,
            invocation,
          ),
          {
            clientRequestId: deriveOpenAIClientRequestId(
              request.operationId,
              invocation.attemptNumber,
            ),
            abortSignal,
          },
        );
      } catch (error) {
        return providerFailureResult(error, now);
      }

      const response = execution.data;
      const providerRequestId = execution.requestId;

      if (
        !providerRequestId ||
        !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(providerRequestId)
      ) {
        return invalidProviderResponse();
      }

      try {
        if (containsRefusal(response.output)) {
          return {
            kind: "refusal",
            reasonCode: "provider_refusal",
            providerRequestId,
          };
        }

        if (response.status === "incomplete") {
          return {
            kind: "incomplete",
            reasonCode: response.incomplete_details?.reason ?? "unknown",
            providerRequestId,
          };
        }

        if (response.status !== "completed") {
          return invalidProviderResponse(providerRequestId);
        }

        const requestedModel = isPrivateTask(request.taskId)
          ? options.configuration.OPENAI_MODEL_PRIVATE
          : options.configuration.OPENAI_MODEL_SHARED;
        if (response.model !== requestedModel) {
          return invalidProviderResponse(providerRequestId);
        }

        const parsedOutput: unknown = JSON.parse(response.output_text);

        const usage = tokenUsage(response.usage);
        if (!usage) return invalidProviderResponse(providerRequestId);
        const completedResult = {
          kind: "completed",
          output: normalizeOpenAIModelTaskOutput(request.taskId, parsedOutput),
          returnedModel: requestedModel,
          latencyMs: Math.max(0, now() - startedAt),
          providerRequestId,
        } as const;

        return { ...completedResult, usage };
      } catch {
        return invalidProviderResponse(providerRequestId);
      }
    },
  };
}

export function createConfiguredOpenAIModelAdapter(
  options: ConfiguredAdapterOptions,
): ModelAdapter {
  const configuration = options.configuration;
  const boundary = createHardenedOpenAIResponsesBoundary({
    environment: options.environment,
    profile: {
      credentialProfileKey: configuration.OPENAI_CREDENTIAL_PROFILE_KEY,
      apiKey: configuration.OPENAI_API_KEY,
      organization: configuration.OPENAI_ATTESTED_ORGANIZATION,
      project: configuration.OPENAI_ATTESTED_PROJECT,
      timeoutMs: configuration.MODEL_TIMEOUT_MS,
    },
    fetch: options.fetch ?? globalThis.fetch,
  });
  return createOpenAIModelAdapter({
    configuration,
    boundary,
    ...(options.now ? { now: options.now } : {}),
  });
}
