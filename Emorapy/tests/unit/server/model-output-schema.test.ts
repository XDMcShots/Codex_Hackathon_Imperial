import { describe, expect, it } from "vitest";

import { parseModelTaskOutput } from "@/server/ai/contracts/output";
import { modelTaskIds } from "@/server/ai/contracts/task-registry";
import { validOutputFor } from "@/server/ai/fake/valid-output-fixtures";
import { modelTaskRequestFixture } from "../../fixtures/model-task-request";

describe.each(modelTaskIds)("%s output schema", (taskId) => {
  it("accepts its deterministic valid fixture", () => {
    const request = modelTaskRequestFixture(taskId);

    expect(parseModelTaskOutput(taskId, validOutputFor(request)).success).toBe(
      true,
    );
  });

  it("rejects an unknown effect-bearing field", () => {
    const request = modelTaskRequestFixture(taskId);

    expect(
      parseModelTaskOutput(taskId, {
        ...validOutputFor(request),
        approved: true,
      }).success,
    ).toBe(false);
  });
});

describe("conversational output schemas", () => {
  it("keeps Private Conversation concise and strictly typed", () => {
    const request = modelTaskRequestFixture("AI-PRI-CONVERSE-001");
    const valid = validOutputFor(request);

    expect(valid).toMatchObject({
      outputType: "private_conversation",
      responseKind: expect.any(String),
    });
    expect(
      parseModelTaskOutput(request.taskId, {
        ...valid,
        responseKind: "diagnosis",
      }).success,
    ).toBe(false);
  });

  it("requires Shared Conversation to anchor its reply to one source", () => {
    const request = modelTaskRequestFixture("AI-SHR-CONVERSE-001");
    const valid = validOutputFor(request);

    expect(valid).toMatchObject({
      outputType: "shared_conversation",
      replyToSourceId: expect.any(String),
      responseKind: expect.any(String),
    });
    expect(
      parseModelTaskOutput(request.taskId, {
        ...valid,
        replyToSourceId: undefined,
      }).success,
    ).toBe(false);
    expect(
      parseModelTaskOutput(request.taskId, {
        ...valid,
        intervention: { approved: true },
      }).success,
    ).toBe(false);
  });
});

describe("AI-SHR-FRAME-001 provenance-bearing uncertainty", () => {
  const request = modelTaskRequestFixture("AI-SHR-FRAME-001");
  const valid = validOutputFor(request);

  it("uses schema v2 with sourced unknowns and fixed neutral question IDs", () => {
    expect(valid).toMatchObject({
      schemaVersion: "2",
      unknowns: [
        {
          sourceIds: [request.sourceManifest[0]!.sourceId],
          attribution: expect.any(String),
          text: expect.any(String),
        },
      ],
      representationQuestions: ["check_each_perspective"],
    });
    expect(parseModelTaskOutput(request.taskId, valid).success).toBe(true);
  });

  it("rejects legacy unknown strings and arbitrary source-free question text", () => {
    expect(
      parseModelTaskOutput(request.taskId, {
        ...valid,
        unknowns: ["Daniel never intended to arrive."],
      }).success,
    ).toBe(false);
    expect(
      parseModelTaskOutput(request.taskId, {
        ...valid,
        representationQuestions: ["Did Daniel lie about the plan?"],
      }).success,
    ).toBe(false);
  });
});
