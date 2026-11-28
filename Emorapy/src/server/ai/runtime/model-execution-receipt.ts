import { randomUUID } from "node:crypto";

import { z } from "zod";

import type {
  ModelAdapter,
  ModelProviderResult,
} from "@/server/ai/adapter/model-adapter";
import {
  resolveModelInvocationOptions,
  type ModelInvocationOptions,
} from "@/server/ai/contracts/model-invocation";
import { modelTaskIds } from "@/server/ai/contracts/task-registry";

export const modelExecutionReceiptSchema = z
  .object({
    receiptId: z.uuid(),
    operationId: z.uuid(),
    taskId: z.enum(modelTaskIds),
    taskVersion: z.enum(["1.0.0", "2.0.0", "3.0.0"]),
    promptVersion: z.enum(["p1", "p2"]),
    schemaVersion: z.enum(["1", "2"]),
    provider: z.enum(["fake", "openai"]),
    requestedModel: z.string().min(1).max(128),
    returnedModel: z.string().min(1).max(128).nullable(),
    reasoningEffort: z.enum(["none", "low", "medium", "high"]),
    store: z.literal(false),
    attemptNumber: z.number().int().min(1).max(2),
    maxOutputTokens: z.number().int().min(1).max(10_000),
    resultClass: z.enum([
      "completed",
      "refusal",
      "incomplete",
      "timeout",
      "rate_limited",
      "provider_error",
    ]),
    failureKind: z.string().min(1).max(64).nullable(),
    latencyMs: z.number().int().nonnegative(),
    retryAfterMs: z.number().int().nonnegative().nullable(),
    providerRequestId: z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/)
      .nullable(),
    inputTokens: z.number().int().nonnegative().nullable(),
    cachedInputTokens: z.number().int().nonnegative().nullable(),
    cacheWriteTokens: z.number().int().nonnegative().nullable(),
    outputTokens: z.number().int().nonnegative().nullable(),
    reasoningTokens: z.number().int().nonnegative().nullable(),
    totalTokens: z.number().int().nonnegative().nullable(),
    createdAt: z.date(),
    fixtureNamespace: z.string().min(1).max(128),
  })
  .strict()
  .superRefine((receipt, context) => {
    const completed = receipt.resultClass === "completed";
    if (
      (completed &&
        (receipt.returnedModel === null || receipt.failureKind !== null)) ||
      (!completed &&
        (receipt.returnedModel !== null || receipt.failureKind === null))
    ) {
      context.addIssue({
        code: "custom",
        message: "Receipt result shape is invalid.",
      });
    }
    if (
      (receipt.resultClass === "rate_limited") !==
      (receipt.retryAfterMs !== null)
    ) {
      context.addIssue({
        code: "custom",
        message: "Receipt retry shape is invalid.",
      });
    }
    const tokens = [
      receipt.inputTokens,
      receipt.cachedInputTokens,
      receipt.cacheWriteTokens,
      receipt.outputTokens,
      receipt.reasoningTokens,
      receipt.totalTokens,
    ];
    if (!tokens.every((token) => token === null) && tokens.includes(null)) {
      context.addIssue({
        code: "custom",
        message: "Receipt token group is incomplete.",
      });
    }
  });

export type ModelExecutionReceipt = z.infer<typeof modelExecutionReceiptSchema>;

export type ModelExecutionProfile = Readonly<{
  provider: "fake" | "openai";
  requestedModelForTask: (taskId: (typeof modelTaskIds)[number]) => string;
  reasoningEffortForTask: (
    taskId: (typeof modelTaskIds)[number],
  ) => "none" | "low" | "medium" | "high";
  store: false;
}>;

export type ModelExecutionReceiptWriter = Readonly<{
  write: (receipt: ModelExecutionReceipt) => Promise<void>;
}>;

type RecordedAdapterOptions = Readonly<{
  adapter: ModelAdapter;
  profile: ModelExecutionProfile;
  fixtureNamespace: string;
  writer: ModelExecutionReceiptWriter;
  now?: () => Date;
}>;

function resultMetadata(result: ModelProviderResult) {
  switch (result.kind) {
    case "completed":
      return {
        resultClass: "completed" as const,
        failureKind: null,
        returnedModel: result.returnedModel,
        retryAfterMs: null,
        providerRequestId: result.providerRequestId ?? null,
        usage: result.usage ?? null,
      };
    case "refusal":
      return {
        resultClass: "refusal" as const,
        failureKind: result.reasonCode,
        returnedModel: null,
        retryAfterMs: null,
        providerRequestId: result.providerRequestId ?? null,
        usage: null,
      };
    case "incomplete":
      return {
        resultClass: "incomplete" as const,
        failureKind: result.reasonCode,
        returnedModel: null,
        retryAfterMs: null,
        providerRequestId: result.providerRequestId ?? null,
        usage: null,
      };
    case "timeout":
      return {
        resultClass: "timeout" as const,
        failureKind: "timeout",
        returnedModel: null,
        retryAfterMs: null,
        providerRequestId: null,
        usage: null,
      };
    case "rate_limited":
      return {
        resultClass: "rate_limited" as const,
        failureKind: "rate_limited",
        returnedModel: null,
        retryAfterMs: result.retryAfterMs,
        providerRequestId: result.providerRequestId ?? null,
        usage: null,
      };
    case "provider_error":
      if (result.completedResponseMetadata) {
        return {
          resultClass: "completed" as const,
          failureKind: null,
          returnedModel: result.completedResponseMetadata.returnedModel,
          retryAfterMs: null,
          providerRequestId: result.completedResponseMetadata.providerRequestId,
          usage: result.completedResponseMetadata.usage,
        };
      }
      return {
        resultClass: "provider_error" as const,
        failureKind: result.reasonCode,
        returnedModel: null,
        retryAfterMs: null,
        providerRequestId: result.providerRequestId ?? null,
        usage: null,
      };
  }
}

function contentSafeReceipt(
  options: RecordedAdapterOptions,
  request: Parameters<ModelAdapter["invoke"]>[0],
  startedAt: Date,
  metadata: ReturnType<typeof resultMetadata>,
  invocationOptions: ModelInvocationOptions,
): ModelExecutionReceipt {
  const createdAt = options.now?.() ?? new Date();
  const usage = metadata.usage;
  return modelExecutionReceiptSchema.parse({
    receiptId: randomUUID(),
    operationId: request.operationId,
    taskId: request.taskId,
    taskVersion: request.taskVersion,
    promptVersion: request.promptVersion,
    schemaVersion: request.schemaVersion,
    provider: options.profile.provider,
    requestedModel: options.profile.requestedModelForTask(request.taskId),
    reasoningEffort: options.profile.reasoningEffortForTask(request.taskId),
    store: options.profile.store,
    attemptNumber: invocationOptions.attemptNumber,
    maxOutputTokens: invocationOptions.maxOutputTokens,
    resultClass: metadata.resultClass,
    failureKind: metadata.failureKind,
    returnedModel: metadata.returnedModel,
    latencyMs: Math.max(0, createdAt.getTime() - startedAt.getTime()),
    retryAfterMs: metadata.retryAfterMs,
    providerRequestId: metadata.providerRequestId,
    inputTokens: usage?.inputTokens ?? null,
    cachedInputTokens: usage?.cachedInputTokens ?? null,
    cacheWriteTokens: usage?.cacheWriteTokens ?? null,
    outputTokens: usage?.outputTokens ?? null,
    reasoningTokens: usage?.reasoningTokens ?? null,
    totalTokens: usage?.totalTokens ?? null,
    createdAt,
    fixtureNamespace: options.fixtureNamespace,
  });
}

export function createRecordedModelAdapter(
  options: RecordedAdapterOptions,
): ModelAdapter {
  return {
    async invoke(request, abortSignal, rawInvocationOptions) {
      const startedAt = options.now?.() ?? new Date();
      const invocationOptions = resolveModelInvocationOptions(
        request,
        rawInvocationOptions,
      );
      let result: ModelProviderResult;

      try {
        result = await options.adapter.invoke(
          request,
          abortSignal,
          invocationOptions,
        );
      } catch {
        const createdAt = options.now?.() ?? new Date();
        const receipt = modelExecutionReceiptSchema.parse({
          receiptId: randomUUID(),
          operationId: request.operationId,
          taskId: request.taskId,
          taskVersion: request.taskVersion,
          promptVersion: request.promptVersion,
          schemaVersion: request.schemaVersion,
          provider: options.profile.provider,
          requestedModel: options.profile.requestedModelForTask(request.taskId),
          reasoningEffort: options.profile.reasoningEffortForTask(
            request.taskId,
          ),
          store: options.profile.store,
          attemptNumber: invocationOptions.attemptNumber,
          maxOutputTokens: invocationOptions.maxOutputTokens,
          resultClass: "provider_error",
          failureKind: "provider_error",
          returnedModel: null,
          latencyMs: Math.max(0, createdAt.getTime() - startedAt.getTime()),
          retryAfterMs: null,
          providerRequestId: null,
          inputTokens: null,
          cachedInputTokens: null,
          cacheWriteTokens: null,
          outputTokens: null,
          reasoningTokens: null,
          totalTokens: null,
          createdAt,
          fixtureNamespace: options.fixtureNamespace,
        });
        await options.writer.write(receipt).catch(() => undefined);
        throw new Error("Model provider request failed.");
      }

      try {
        await options.writer.write(
          contentSafeReceipt(
            options,
            request,
            startedAt,
            resultMetadata(result),
            invocationOptions,
          ),
        );
      } catch {
        throw new Error("Model execution receipt could not be persisted.");
      }

      return result;
    },
  };
}
