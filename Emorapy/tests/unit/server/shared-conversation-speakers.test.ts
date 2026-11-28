import { describe, expect, it } from "vitest";
import { compileDirectMentionConversationCore } from "@/server/domain/room/decision-core-compiler";
import { buildSharedDirectMentionProviderRequest } from "@/server/ai/provider-control/shared-direct-mention-provider-profile";
import { modelTaskRequestSchema } from "@/server/ai/contracts/model-task-request";
import type { OpenAIEnvironment } from "@/server/config/openai-environment";
const a = "00000000-0000-4000-8000-000000000701";
const b = "00000000-0000-4000-8000-000000000702";
const config = {
  OPENAI_MODEL_SHARED: "gpt-5.6-sol",
  OPENAI_MODEL_PRIVATE: "gpt-5.6-luna",
  OPENAI_REASONING_EFFORT: "high",
  OPENAI_STORE: false,
  OPENAI_SAFETY_IDENTIFIER_SECRET: "fictional-speaker-contract-evaluation",
} as OpenAIEnvironment;
function fixture() {
  const authors = [a, a, b, null, b];
  const texts = [
    "I can talk Tuesday.",
    "Only for ten minutes.",
    "I can talk Thursday.",
    "Could you each name one available time?",
    "@Emorapy distinguish what I said from my partner and continue your previous question.",
  ];
  return {
    operationId: "00000000-0000-4000-8000-000000000710",
    caseId: "00000000-0000-4000-8000-000000000711",
    roomVersion: 8,
    charterVersion: 2,
    charterMode: "mention" as const,
    participantUserIds: [b, a],
    directMentionMessageId: "00000000-0000-4000-8000-000000000725",
    messages: texts.map((exactText, index) => ({
      messageId: `00000000-0000-4000-8000-00000000072${index + 1}`,
      messageVersion: 1,
      messageSequence: index + 1,
      roomVersion: index + 1,
      authorType:
        index === 3 ? ("shared_facilitator" as const) : ("human" as const),
      authorUserId: authors[index] ?? null,
      exactText,
      createdAt: new Date("2026-11-06T00:00:00Z"),
      facilitatorRequested: index === 4,
    })),
  };
}
function wire(input = fixture()) {
  return buildSharedDirectMentionProviderRequest(
    compileDirectMentionConversationCore(input).request,
    config,
  );
}
describe("Shared server-owned speaker context", () => {
  it("preserves repeated authors, AI identity and exact current speaker without exposing principal IDs", () => {
    const request = wire();
    const input = JSON.parse(String(request.input));
    expect(input.conversationContext).toEqual({
      version: "shared_speakers_v1",
      currentSpeaker: "participant_b",
      currentSourceId: "message:00000000-0000-4000-8000-000000000725:v1",
      sourceSpeakers: fixture().messages.map((m, i) => ({
        sourceId: `message:${m.messageId}:v1`,
        speaker: [
          "participant_a",
          "participant_a",
          "participant_b",
          "facilitator",
          "participant_b",
        ][i],
      })),
    });
    expect(String(request.input)).not.toContain(a);
    expect(String(request.input)).not.toContain(b);
    expect(input.sources[3].authority).toBe("shared_ai_message_context");
    expect(request.instructions).toContain(
      "include conversationContext.currentSourceId in sourceIds",
    );
  });
  it("changes wire when authors swap and remains stable when participant enumeration changes", () => {
    const input = fixture();
    const first = String(wire(input).input);
    expect(String(wire({ ...input, participantUserIds: [a, b] }).input)).toBe(
      first,
    );
    const swapped = {
      ...input,
      messages: input.messages.map((m) => ({
        ...m,
        authorUserId:
          m.authorUserId === a ? b : m.authorUserId === b ? a : null,
      })),
    };
    expect(String(wire(swapped).input)).not.toBe(first);
  });
  it("rejects missing, forged, incomplete or mismatched speaker metadata at the provider boundary", () => {
    const request = compileDirectMentionConversationCore(fixture()).request;
    const context = (
      request as unknown as { conversationContext: Record<string, unknown> }
    ).conversationContext;
    expect(modelTaskRequestSchema.safeParse(request).success).toBe(true);
    expect(context).toBeDefined();
    for (const conversationContext of [
      undefined,
      { ...context, currentSpeaker: "facilitator" },
      { ...context, currentSpeaker: "participant_a" },
      { ...context, currentSourceId: "message:foreign:v1" },
      { ...context, sourceSpeakers: [] },
    ])
      expect(() =>
        buildSharedDirectMentionProviderRequest(
          { ...request, conversationContext } as never,
          config,
        ),
      ).toThrow();
  });
  it("still rejects Human Only and foreign source authors", () => {
    expect(() =>
      compileDirectMentionConversationCore({
        ...fixture(),
        charterMode: "listen",
      }),
    ).toThrow();
    const input = fixture();
    input.messages[0]!.authorUserId = "00000000-0000-4000-8000-000000000799";
    expect(() => compileDirectMentionConversationCore(input)).toThrow();
  });
});
