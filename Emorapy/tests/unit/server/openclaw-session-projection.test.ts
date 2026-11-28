import { describe, expect, it } from "vitest";

import type { ContextSnapshot } from "@/server/ai/conversation-runtime/contracts/context";
import {
  OpenClawSessionProjectionError,
  projectOpenClawSession,
} from "@/server/ai/conversation-runtime/openclaw-session-projection";
import { personalWireInput } from "../../fixtures/conversation-runtime/wire";

function canonicalTailMessages(): ContextSnapshot["messages"] {
  return personalWireInput()
    .snapshot.messages.filter((message) => message.sourceRef !== null)
    .map((message) => {
      if (message.role === "assistant") {
        return {
          ...message,
          speakerId: null,
          toolCalls: [],
          toolCallId: null,
        };
      }
      return message;
    });
}

const assembledAt = "2026-11-09T12:34:56.789Z";

describe("OpenClaw session projection", () => {
  it("projects a complete checkpoint once, followed by canonical tail messages", async () => {
    const snapshot = personalWireInput().snapshot;
    const input = {
      checkpoint: snapshot.checkpoint,
      messages: canonicalTailMessages(),
      assembledAt,
    };
    const original = structuredClone(input);
    const result = projectOpenClawSession(input);
    input.messages[0]!.content = "caller mutation after invocation";
    const projection = await result;
    const timestamp = Date.parse(assembledAt);
    const firstAssistantText = original.messages.find(
      (message) => message.role === "assistant",
    )?.content;

    expect(input.checkpoint).toEqual(original.checkpoint);
    expect(projection.entries.map((entry) => entry.type)).toEqual([
      "compaction",
      "message",
      "message",
      "message",
      "message",
    ]);
    expect(new Set(projection.entries.map((entry) => entry.id)).size).toBe(
      projection.entries.length,
    );
    expect(projection.entries[0]).toMatchObject({
      type: "compaction",
      parentId: null,
      summary: snapshot.checkpoint?.summary,
      tokensBefore: 0,
      timestamp: assembledAt,
      firstKeptEntryId: projection.entries[1]?.id,
    });
    expect(projection.entries.slice(1).map((entry) => entry.timestamp)).toEqual(
      Array(4).fill(assembledAt),
    );
    expect(
      projection.entries
        .filter((entry) => entry.type === "message")
        .map((entry) => entry.message.timestamp),
    ).toEqual(Array(4).fill(timestamp));
    expect(projection.entries.slice(1).map((entry) => entry.parentId)).toEqual(
      projection.entries.slice(0, -1).map((entry) => entry.id),
    );
    expect(projection.context.messages).toHaveLength(5);
    expect(projection.context.messages[0]).toMatchObject({
      role: "compactionSummary",
      summary: snapshot.checkpoint?.summary,
      tokensBefore: 0,
      timestamp,
    });
    expect(
      projection.context.messages.slice(1).map((message) => message.role),
    ).toEqual(input.messages.map((message) => message.role));
    expect(projection.context.messages.slice(1)).toEqual(
      projection.entries
        .filter((entry) => entry.type === "message")
        .map((entry) => entry.message),
    );
    expect(projection.context.messages).toContainEqual(
      expect.objectContaining({
        role: "user",
        __openclaw: { senderId: input.messages[0]?.speakerId },
      }),
    );

    const assistantEntry = projection.entries.find(
      (entry) => entry.type === "message" && entry.message.role === "assistant",
    );
    expect(assistantEntry).toMatchObject({
      message: {
        role: "assistant",
        content: [{ type: "text", text: firstAssistantText }],
        provider: "openclaw",
        model: "emorapy-canonical-transcript",
        api: "openai-responses",
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          usageReport: { state: "unavailable" },
        },
      },
    });
    expect(projection.context.model).toBeNull();
    expect(projection.context.thinkingLevel).toBe("off");
    expect(Object.isFrozen(projection.entries)).toBe(true);
    expect(Object.isFrozen(projection.context.messages)).toBe(true);
  });

  it("keeps legal sequence gaps and canonical order without inventing a checkpoint", async () => {
    const messages = canonicalTailMessages().filter(
      (message) => message.sourceRef?.seq !== "4",
    );
    const input = { checkpoint: null, messages, assembledAt };
    const projection = await projectOpenClawSession(input);

    expect(projection.entries.map((entry) => entry.type)).toEqual([
      "message",
      "message",
      "message",
    ]);
    expect(projection.entries[0]?.parentId).toBeNull();
    expect(projection.entries.slice(1).map((entry) => entry.parentId)).toEqual(
      projection.entries.slice(0, -1).map((entry) => entry.id),
    );
    expect(projection.context.messages.map((message) => message.role)).toEqual(
      messages.map((message) => message.role),
    );
    expect(projection.context.model).toBeNull();
  });

  it("rejects noncanonical tool, speaker, and checkpoint projection input", async () => {
    const snapshot = personalWireInput().snapshot;
    const messages = canonicalTailMessages();
    const toolMessages = structuredClone(messages);
    toolMessages[1] = {
      ...toolMessages[1]!,
      toolCalls: [
        {
          callId: "call-synthetic",
          operationId: snapshot.operationId,
          attemptId: "attempt-synthetic",
          name: "read_source",
          arguments: {
            sourceId: "source-synthetic",
            revision: null,
            cursor: null,
          },
          scopeDigest: snapshot.scopeDigest,
        },
      ],
    };
    const wrongSpeaker = structuredClone(messages);
    wrongSpeaker[0] = { ...wrongSpeaker[0]!, speakerId: "someone-else" };

    await expect(
      projectOpenClawSession({
        checkpoint: snapshot.checkpoint,
        messages: toolMessages,
        assembledAt,
      }),
    ).rejects.toBeInstanceOf(OpenClawSessionProjectionError);
    await expect(
      projectOpenClawSession({
        checkpoint: snapshot.checkpoint,
        messages: wrongSpeaker,
        assembledAt,
      }),
    ).rejects.toBeInstanceOf(OpenClawSessionProjectionError);
    await expect(
      projectOpenClawSession({
        checkpoint: {
          ...snapshot.checkpoint!,
          quality: "degraded",
        },
        messages,
        assembledAt,
      }),
    ).rejects.toBeInstanceOf(OpenClawSessionProjectionError);
  });
});
