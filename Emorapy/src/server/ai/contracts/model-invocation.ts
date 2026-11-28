import { z } from "zod";

import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import { modelTaskRegistry } from "@/server/ai/contracts/task-registry";

const modelInvocationOptionsSchema = z
  .object({
    attemptNumber: z.number().int().min(1).max(2),
    maxOutputTokens: z.number().int().min(1).max(10_000),
  })
  .strict();

export type ModelInvocationOptions = z.infer<
  typeof modelInvocationOptionsSchema
>;

export function resolveModelInvocationOptions(
  request: Pick<ModelTaskRequest, "taskId">,
  value?: ModelInvocationOptions,
): ModelInvocationOptions {
  const task = modelTaskRegistry[request.taskId];
  const parsed = modelInvocationOptionsSchema.parse(
    value ?? {
      attemptNumber: 1,
      maxOutputTokens: task.maxOutputTokens,
    },
  );
  const isInitial =
    parsed.attemptNumber === 1 &&
    parsed.maxOutputTokens === task.maxOutputTokens;
  const isRegisteredRetry =
    parsed.attemptNumber === task.outputTokenRetry?.maxAttempts &&
    parsed.maxOutputTokens === task.outputTokenRetry.maxOutputTokens;

  if (!isInitial && !isRegisteredRetry) {
    throw new Error("Model invocation options are not registered.");
  }

  return parsed;
}
