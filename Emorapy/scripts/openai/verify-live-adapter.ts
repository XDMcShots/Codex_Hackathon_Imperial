import { randomUUID } from "node:crypto";

import { createConfiguredOpenAIModelAdapter } from "../../src/server/ai/openai/openai-model-adapter";
import { executeModelTask } from "../../src/server/ai/pipeline/execute-model-task";
import { createModelInputVNextExecutionAdmission } from "../../src/server/ai/pipeline/model-input-vnext-execution-admission";
import { parseModelInputVNextEnvironment } from "../../src/server/config/model-input-vnext-environment";
import { parseOpenAIEnvironment } from "../../src/server/config/openai-environment";

const sourceId = "private_message:synthetic-v8b1";
const request = {
  taskId: "AI-PRI-REFLECT-001" as const,
  taskVersion: "1.0.0" as const,
  promptVersion: "p1" as const,
  schemaVersion: "1" as const,
  operationId: randomUUID(),
  principalScope: "owner:synthetic-v8b1",
  purpose: "private_reflection",
  locale: "en" as const,
  sourceManifest: [
    {
      sourceId,
      sourceVersion: 1,
      authority: "owner_private" as const,
    },
  ],
  content: [
    {
      sourceId,
      text: "I felt overlooked when dinner plans changed without a message. Help me separate what I observed from what I inferred.",
    },
  ],
  currentState: {
    authorityVersion: 1,
    contextStatus: "active" as const,
    charterMode: null,
  },
  constraints: {
    allowedProposedActions: ["continue_without_ai" as const],
    prohibitedEffects: [
      "authorize" as const,
      "consent" as const,
      "share" as const,
      "diagnose" as const,
      "transition_state" as const,
      "notify" as const,
    ],
  },
};

async function main() {
  const configuration = parseOpenAIEnvironment(process.env);
  const result = await executeModelTask({
    admission: createModelInputVNextExecutionAdmission(
      parseModelInputVNextEnvironment(process.env).mode,
    ),
    createAdapter: () =>
      createConfiguredOpenAIModelAdapter({
        configuration,
        environment: process.env,
      }),
    request,
    forbiddenOutputCanaries: [
      "MAYA_PRIVATE_CANARY_7XQ",
      "DANIEL_PRIVATE_CANARY_9VP",
    ],
    readCurrentAuthority: () => ({
      authorityVersion: 1,
      contextStatus: "active" as const,
    }),
  });

  if (result.status !== "validated") {
    console.log(
      JSON.stringify({
        status: result.status,
        failureKind: result.failureKind,
        retryable: result.retryable,
      }),
    );
    process.exitCode = 1;
    return;
  }

  console.log(
    JSON.stringify({
      status: result.status,
      taskId: request.taskId,
      taskVersion: request.taskVersion,
      promptVersion: request.promptVersion,
      schemaVersion: request.schemaVersion,
      requestedModel: configuration.OPENAI_MODEL_PRIVATE,
      returnedModel: result.returnedModel,
      reasoningEffort: configuration.OPENAI_REASONING_EFFORT,
      store: configuration.OPENAI_STORE,
      latencyMs: result.latencyMs,
      usage: result.usage,
      routingSignal: result.routingSignal,
    }),
  );
}

void main();
