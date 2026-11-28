import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import type { ModelInvocationOptions } from "@/server/ai/contracts/model-invocation";

export async function invokeWithDeadline(
  adapter: ModelAdapter,
  request: Parameters<ModelAdapter["invoke"]>[0],
  timeoutMs: number,
  invocationOptions: ModelInvocationOptions,
) {
  const abortController = new AbortController();
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  const deadlineResult = new Promise<
    Awaited<ReturnType<ModelAdapter["invoke"]>>
  >((resolve) => {
    timeoutHandle = setTimeout(() => {
      abortController.abort();
      resolve({ kind: "timeout" });
    }, timeoutMs);
  });

  try {
    return await Promise.race([
      adapter.invoke(request, abortController.signal, invocationOptions),
      deadlineResult,
    ]);
  } finally {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
    }
  }
}
