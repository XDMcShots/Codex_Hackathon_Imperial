import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import type { ModelInvocationOptions } from "@/server/ai/contracts/model-invocation";

export type ModelTokenUsage = Readonly<{
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  totalTokens: number;
}>;

export type ModelProviderCompletedResponseMetadata = Readonly<{
  returnedModel: string;
  providerRequestId: string;
  usage: ModelTokenUsage;
}>;

export type ModelProviderResult =
  | Readonly<{
      kind: "completed";
      output: unknown;
      returnedModel: string;
      latencyMs: number;
      usage?: ModelTokenUsage;
      providerRequestId?: string;
    }>
  | Readonly<{
      kind: "refusal";
      reasonCode: "provider_refusal";
      providerRequestId?: string;
    }>
  | Readonly<{
      kind: "incomplete";
      reasonCode: "max_output_tokens" | "content_filter" | "unknown";
      providerRequestId?: string;
    }>
  | Readonly<{
      kind: "timeout";
    }>
  | Readonly<{
      kind: "rate_limited";
      retryAfterMs: number;
      providerRequestId?: string;
    }>
  | Readonly<{
      kind: "provider_error";
      reasonCode: string;
      retryable: false;
      providerRequestId?: string;
      completedResponseMetadata?: ModelProviderCompletedResponseMetadata;
    }>;

export interface ModelAdapter {
  invoke(
    request: ModelTaskRequest,
    abortSignal: AbortSignal,
    options?: ModelInvocationOptions,
  ): Promise<ModelProviderResult>;
}
