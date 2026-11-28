import { describe, expect, it } from "vitest";
import { executeModelTask } from "@/server/ai/pipeline/execute-model-task";
import { buildOpenAIResponseRequest } from "@/server/ai/openai/openai-model-adapter";
import {
  modelTaskRequestSchema,
  type ModelTaskRequest,
} from "@/server/ai/contracts/model-task-request";
import { validOutputFor } from "@/server/ai/fake/valid-output-fixtures";
import type { OpenAIEnvironment } from "@/server/config/openai-environment";
import { modelTaskRequestFixture } from "../../fixtures/model-task-request";
const currentId = "00000000-0000-4000-8000-000000000801";
const currentSourceId = `private_message:${currentId}:v3`;
const oldSourceId = "private_message:00000000-0000-4000-8000-000000000802:v1";
const context = {
  version: "private_current_turn_v1",
  currentSourceId,
  sourceVersion: 3,
};
function fixture(): ModelTaskRequest {
  return {
    ...modelTaskRequestFixture("AI-PRI-CONVERSE-001"),
    sourceManifest: [
      {
        sourceId: currentSourceId,
        sourceVersion: 3,
        authority: "owner_private",
      },
      { sourceId: oldSourceId, sourceVersion: 1, authority: "owner_private" },
    ],
    content: [
      { sourceId: currentSourceId, text: "Help me draft one calm sentence." },
      {
        sourceId: oldSourceId,
        text: "Earlier fictional turn; not the current request.",
      },
    ],
  };
}
async function run(request: unknown = fixture()) {
  const captured: ModelTaskRequest[] = [];
  const result = await executeModelTask({
    admission: { mode: "disabled" },
    request,
    privateConversationCurrentSource: {
      messageId: currentId,
      messageVersion: 3,
    },
    forbiddenOutputCanaries: [],
    readCurrentAuthority: () => ({
      authorityVersion: fixture().currentState.authorityVersion,
      contextStatus: "active",
    }),
    adapter: {
      invoke: async (r) => {
        captured.push(r);
        return {
          kind: "completed",
          returnedModel: "fictional",
          latencyMs: 1,
          output: { ...validOutputFor(r), sourceIds: [currentSourceId] },
        };
      },
    },
  });
  return { captured, result };
}
describe("Private current-turn provider contract", () => {
  it("binds the server current source before provider dispatch without using source order", async () => {
    const { captured, result } = await run();
    expect(result.status).toBe("validated");
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({ privateTurnContext: context });
    const wire = buildOpenAIResponseRequest(captured[0]!, {
      OPENAI_MODEL_PRIVATE: "gpt-5.6-luna",
      OPENAI_MODEL_SHARED: "gpt-5.6-sol",
      OPENAI_REASONING_EFFORT: "high",
      OPENAI_STORE: false,
      OPENAI_SAFETY_IDENTIFIER_SECRET: "fictional-current-turn-secret",
    } as OpenAIEnvironment);
    expect(JSON.parse(String(wire.input)).privateTurnContext).toEqual(context);
    expect(wire.instructions).toContain(
      "include privateTurnContext.currentSourceId in sourceIds",
    );
    expect(JSON.stringify(wire.text?.format)).toContain("current human source");
  });
  it("rejects a selected but forged current anchor before invoking the provider", async () => {
    const { captured, result } = await run({
      ...fixture(),
      privateTurnContext: {
        ...context,
        currentSourceId: oldSourceId,
        sourceVersion: 1,
      },
    });
    expect(result).toMatchObject({
      status: "withheld",
      failureKind: "private_source_anchor_invalid",
    });
    expect(captured).toHaveLength(0);
  });
  it("rejects version mismatch, missing content, memory and foreign-task anchors", () => {
    const f = fixture();
    for (const value of [
      { ...f, privateTurnContext: { ...context, sourceVersion: 2 } },
      { ...f, privateTurnContext: context, content: f.content.slice(1) },
      {
        ...f,
        privateTurnContext: context,
        sourceManifest: f.sourceManifest.map((s) => ({
          ...s,
          authority: "owner_private_memory",
        })),
      },
      {
        ...modelTaskRequestFixture("AI-SHR-CONVERSE-001"),
        privateTurnContext: context,
      },
    ])
      expect(modelTaskRequestSchema.safeParse(value).success).toBe(false);
  });
});
