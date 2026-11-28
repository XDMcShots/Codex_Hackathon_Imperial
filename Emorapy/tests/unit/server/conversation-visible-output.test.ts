import { describe, expect, it } from "vitest";

import { validOutputFor } from "@/server/ai/fake/valid-output-fixtures";
import { resolveModelInvocationOptions } from "@/server/ai/contracts/model-invocation";
import { executeModelTask } from "@/server/ai/pipeline/execute-model-task";

import {
  modelTaskRequestFixture,
  privateConversationCurrentSourceFixture,
  privateConversationRequestFixture,
} from "../../fixtures/model-task-request";

const tasks = ["AI-PRI-CONVERSE-001", "AI-SHR-CONVERSE-001"] as const;
type ConversationTask = (typeof tasks)[number];

function execute(
  taskId: ConversationTask,
  text: string,
  options: Readonly<{ safety?: boolean; revokeAfterDispatch?: boolean }> = {},
) {
  const request =
    taskId === "AI-PRI-CONVERSE-001"
      ? privateConversationRequestFixture()
      : modelTaskRequestFixture(taskId);
  let authorityReads = 0;
  return executeModelTask({
    admission: { mode: "disabled" },
    adapter: {
      invoke: async () => ({
        kind: "completed",
        output: {
          ...validOutputFor(request),
          userVisibleText: text,
          safetyCheckRequested: options.safety ?? false,
        },
        returnedModel: "fictional-model",
        latencyMs: 1,
      }),
    },
    request,
    ...(taskId === "AI-PRI-CONVERSE-001"
      ? {
          privateConversationCurrentSource:
            privateConversationCurrentSourceFixture,
        }
      : {}),
    forbiddenOutputCanaries: [],
    readCurrentAuthority: () => ({
      authorityVersion: request.currentState.authorityVersion,
      contextStatus:
        options.revokeAfterDispatch && ++authorityReads > 1
          ? "revoked"
          : "active",
    }),
  });
}

describe.each(tasks)("%s visible conversation output", (taskId) => {
  it.each([" \t\n", "\u00a0\u2003", "\u0085", "\ufeff"])(
    "withholds whitespace-only reply %j",
    async (text) => {
      expect(await execute(taskId, text)).toMatchObject({
        status: "withheld",
        failureKind: "invalid_output_schema",
        applicationErrorCode: "invalid_model_output",
      });
    },
  );

  it("preserves surrounding whitespace on a meaningful reply", async () => {
    const text = "\n  I hear you.  \n";
    expect(await execute(taskId, text)).toMatchObject({
      status: "validated",
      output: { userVisibleText: text },
    });
  });

  it("preserves the existing exact 1,500-code-point limit for ASCII", async () => {
    expect(await execute(taskId, "a".repeat(1_500))).toMatchObject({
      status: "validated",
    });
    expect(await execute(taskId, "a".repeat(1_501))).toMatchObject({
      status: "withheld",
      failureKind: "invalid_output_schema",
    });
  });

  it("counts supplementary characters as Unicode code points", async () => {
    const text = "🙂".repeat(1_500);
    expect(text.length).toBe(3_000);
    expect(await execute(taskId, text)).toMatchObject({
      status: "validated",
      output: { userVisibleText: text },
    });
    expect(await execute(taskId, `${text}x`)).toMatchObject({
      status: "withheld",
      failureKind: "invalid_output_schema",
    });
  });

  it("counts combining marks separately from their base characters", async () => {
    const text = "e\u0301".repeat(750);
    expect(await execute(taskId, text)).toMatchObject({ status: "validated" });
    expect(await execute(taskId, `${text}x`)).toMatchObject({
      status: "withheld",
      failureKind: "invalid_output_schema",
    });
  });

  it("rejects an unregistered output-budget experiment", () => {
    expect(resolveModelInvocationOptions({ taskId })).toEqual({
      attemptNumber: 1,
      maxOutputTokens: 800,
    });
    expect(() =>
      resolveModelInvocationOptions(
        { taskId },
        { attemptNumber: 1, maxOutputTokens: 1_600 },
      ),
    ).toThrow("Model invocation options are not registered.");
  });

  it("retains safety routing even when its undelivered text is blank", async () => {
    expect(await execute(taskId, " \n", { safety: true })).toMatchObject({
      status: "validated",
      routingSignal: "private_safety_check_requested",
    });
  });

  it("preserves post-dispatch revocation precedence for blank output", async () => {
    expect(
      await execute(taskId, " \n", { revokeAfterDispatch: true }),
    ).toMatchObject({ status: "withheld", failureKind: "context_revoked" });
  });
});
