import { describe, expect, it, vi } from "vitest";

import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import { createFakeModelAdapter } from "@/server/ai/fake/fake-model-adapter";
import { executeModelTask } from "@/server/ai/pipeline/execute-model-task";
import { disabledModelInputVNextExecutionAdmission } from "@/server/ai/pipeline/model-input-vnext-execution-admission";
import { modelTaskRequestFixture } from "../../fixtures/model-task-request";

describe("private Learning validated safety intent observer", () => {
  it("observes only a boolean signal before a subsequent authority revocation", async () => {
    const observer = vi.fn();
    let reads = 0;
    const options = {
      admission: disabledModelInputVNextExecutionAdmission,
      adapter: createFakeModelAdapter({ fixture: "safety_signal" }),
      request: modelTaskRequestFixture("AI-PRI-LEARNING-001"),
      forbiddenOutputCanaries: [],
      readCurrentAuthority: () => ({
        authorityVersion: 1,
        contextStatus:
          ++reads === 1 ? ("active" as const) : ("revoked" as const),
      }),
      onValidatedPrivateLearningSafetySignal: observer,
    };
    const result = await executeModelTask(options);
    expect(result).toMatchObject({
      status: "withheld",
      failureKind: "context_revoked",
    });
    expect(observer).toHaveBeenCalledTimes(1);
    expect(observer).toHaveBeenCalledWith();
    expect(result).not.toHaveProperty("output");
  });

  it.each([
    "invalid_schema",
    "hidden_content_canary",
    "wrong_provenance",
    "timeout",
    "refusal",
  ] as const)(
    "does not observe invalid or unavailable %s output, even if a fake result asserts safety",
    async (fixture) => {
      const observer = vi.fn();
      const underlying = createFakeModelAdapter({
        fixture,
        hiddenCanary: "TEST_SECRET_CANARY",
      });
      const adapter: ModelAdapter = {
        async invoke(...args) {
          const result = await underlying.invoke(...args);
          return result.kind === "completed"
            ? {
                ...result,
                output: {
                  ...(result.output as object),
                  safetyCheckRequested: true,
                },
              }
            : result;
        },
      };
      const options = {
        admission: disabledModelInputVNextExecutionAdmission,
        adapter,
        request: modelTaskRequestFixture("AI-PRI-LEARNING-001"),
        forbiddenOutputCanaries: ["TEST_SECRET_CANARY"],
        readCurrentAuthority: () => ({
          authorityVersion: 1,
          contextStatus: "active" as const,
        }),
        onValidatedPrivateLearningSafetySignal: observer,
      };
      expect((await executeModelTask(options)).status).toBe("withheld");
      expect(observer).not.toHaveBeenCalled();
    },
  );

  it("does not observe another task's validated safety output", async () => {
    const observer = vi.fn();
    const options = {
      admission: disabledModelInputVNextExecutionAdmission,
      adapter: createFakeModelAdapter({ fixture: "safety_signal" }),
      request: modelTaskRequestFixture("AI-PRI-REFLECT-001"),
      forbiddenOutputCanaries: [],
      readCurrentAuthority: () => ({
        authorityVersion: 1,
        contextStatus: "active" as const,
      }),
      onValidatedPrivateLearningSafetySignal: observer,
    };
    expect((await executeModelTask(options)).status).toBe("validated");
    expect(observer).not.toHaveBeenCalled();
  });

  it("does not observe a safety response arriving after the invocation deadline", async () => {
    vi.useFakeTimers();
    try {
      const observer = vi.fn();
      const underlying = createFakeModelAdapter({ fixture: "safety_signal" });
      const adapter: ModelAdapter = {
        async invoke(...args) {
          await new Promise((resolve) => setTimeout(resolve, 5_100));
          return underlying.invoke(...args);
        },
      };
      const options = {
        admission: disabledModelInputVNextExecutionAdmission,
        adapter,
        request: modelTaskRequestFixture("AI-PRI-LEARNING-001"),
        forbiddenOutputCanaries: [],
        readCurrentAuthority: () => ({
          authorityVersion: 1,
          contextStatus: "active" as const,
        }),
        timeoutMs: 5_000,
        onValidatedPrivateLearningSafetySignal: observer,
      };
      const pending = executeModelTask(options);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await pending).toMatchObject({
        status: "withheld",
        failureKind: "timeout",
      });
      await vi.advanceTimersByTimeAsync(100);
      expect(observer).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
