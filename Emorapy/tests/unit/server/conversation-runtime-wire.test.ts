import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { createHardenedOpenAIResponsesBoundary } from "@/server/ai/openai/hardened-openai-responses-boundary";
import type { CaseBrief } from "@/server/ai/conversation-runtime/contracts/case";
import type { ToolResult } from "@/server/ai/conversation-runtime/contracts/read-tools";
import {
  scopeProjectionSchema,
  type SharedCaseMemoryProjection,
  type PrivateMemoryProjection,
} from "@/server/ai/conversation-runtime/contracts/context";
import {
  buildConversationResponseRequest,
  conversationWireRevision,
  type ConversationRequestInput,
} from "@/server/ai/conversation-runtime/openai-wire";
import {
  buildConversationInputCountProjection,
  ConversationRequestPreflightError,
} from "@/server/ai/conversation-runtime/conversation-request-preflight";
import { createInitialConversationRequestPreview } from "@/server/ai/conversation-runtime/openai-conversation-replay";
import { caseBriefFor } from "../../fixtures/conversation-runtime/case";
import {
  personalWireInput,
  sharedWireInput,
  wireInputWithCaseBrief,
} from "../../fixtures/conversation-runtime/wire";

const syntheticApiKey = "synthetic-openai-wire-canary-key";
const responsesUrl = "https://api.openai.com/v1/responses";

type CapturedFetch = Readonly<{
  url: string;
  body: string;
}>;

function fakeFetch(captured: CapturedFetch[]) {
  return vi.fn<typeof globalThis.fetch>(async (input, init) => {
    let body = typeof init?.body === "string" ? init.body : "";
    if (body.length === 0 && input instanceof Request) {
      body = await input.clone().text();
    }
    captured.push({
      url: input instanceof Request ? input.url : String(input),
      body,
    });
    return new Response(
      JSON.stringify({
        id: "resp_synthetic_wire",
        object: "response",
        status: "completed",
        model: "gpt-5.6-sol",
        output: [],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  });
}

function privateMemoryProjection(
  ownerId: string,
  exactText = "Fictional owner-approved continuity detail.",
): PrivateMemoryProjection {
  return {
    schemaVersion: "private_memory/1",
    id: "memory-private-1",
    version: 3,
    ownerId,
    purpose: "future_private_support",
    claimType: "observation",
    exactText,
    contentHash: createHash("sha256").update(exactText, "utf8").digest("hex"),
    sharingPolicyRef: "private_memory_owner_only_v1",
    status: "owner_approved",
  };
}

function sharedCaseMemoryProjection(
  input: ConversationRequestInput,
  itemId: string,
  authorUserId: string,
  exactText: string,
): SharedCaseMemoryProjection {
  const relationshipId = input.scope.relationshipId;
  if (relationshipId === null) {
    throw new Error("Expected a Shared relationship.");
  }
  return {
    schemaVersion: "shared_case_memory/1",
    itemId,
    itemVersion: 987_654_321,
    approvalReceiptId: `approval-receipt-${itemId}`,
    caseId: "case-approved-perspectives-1",
    relationshipId,
    authorUserId,
    expiresAt: "2026-12-01T00:00:00.000Z",
    exactText,
    contentHash: createHash("sha256").update(exactText, "utf8").digest("hex"),
    purpose: "repair_conversation",
  };
}

function withSharedCaseMemory(
  input: ConversationRequestInput,
  projections: readonly SharedCaseMemoryProjection[],
): ConversationRequestInput {
  return {
    ...input,
    scope: { ...input.scope, sharedCaseMemory: [...projections] },
    snapshot: {
      ...input.snapshot,
      blocks: {
        ...input.snapshot.blocks,
        sharedCaseMemory: [...projections],
      },
    },
    policy: {
      ...input.policy,
      sharedCaseMemoryProjection: "case_approved_perspectives_v1",
    },
  };
}

function withMemoryEntries(
  input: ConversationRequestInput,
  scopeMemories: readonly unknown[],
  snapshotMemories: readonly unknown[] = scopeMemories,
): unknown {
  return {
    ...input,
    scope: { ...input.scope, memoryProjections: scopeMemories },
    snapshot: {
      ...input.snapshot,
      blocks: { ...input.snapshot.blocks, memories: snapshotMemories },
    },
  };
}

function sharedSpeakerProjectionInput(): ConversationRequestInput {
  const input = sharedWireInput();
  const profileProjections: typeof input.scope.profileProjections = [];
  return {
    ...input,
    scope: {
      ...input.scope,
      authorityRevisions: {
        ...input.scope.authorityRevisions,
        profilePolicies: [],
      },
      profileProjections,
      memoryProjections: [],
    },
    snapshot: {
      ...input.snapshot,
      blocks: {
        ...input.snapshot.blocks,
        profiles: profileProjections,
        memories: [],
        caseBrief: null,
      },
    },
    policy: {
      ...input.policy,
      sharedSpeakerProjection: "room_participant_v1",
    },
  };
}

function sharedSpeakerToolInput(): ConversationRequestInput {
  const input = sharedSpeakerProjectionInput();
  const humanSource = input.snapshot.messages.find(
    (message) => message.role === "user",
  )?.sourceRef;
  const assistantSource = input.snapshot.messages.find(
    (message) => message.role === "assistant",
  )?.sourceRef;
  if (
    humanSource === null ||
    humanSource === undefined ||
    assistantSource === null ||
    assistantSource === undefined
  ) {
    throw new Error("Expected canonical Shared human and assistant sources.");
  }

  const callId = "call_shared_search_history_1";
  const result: ToolResult = {
    callId,
    status: "ok",
    items: [
      {
        ref: humanSource,
        text: "A human-authored source excerpt.",
        isExcerpt: true,
        nextCursor: "cursor-shared-tool-next",
      },
      {
        ref: assistantSource,
        text: "An earlier assistant reply.",
        isExcerpt: false,
        nextCursor: null,
      },
    ],
    nextCursor: "cursor-shared-tool-next",
    truncated: true,
    reason: null,
  };
  const callMessage: ConversationRequestInput["snapshot"]["messages"][number] =
    {
      id: "shared-tool-call-assistant",
      role: "assistant",
      sourceRef: null,
      speakerId: null,
      content: "",
      toolCalls: [
        {
          callId,
          operationId: input.turn.operationId,
          attemptId: "attempt-shared-tool-1",
          name: "search_history",
          arguments: { query: "earlier context", cursor: null },
          scopeDigest: input.scope.scopeDigest,
        },
      ],
      toolCallId: null,
    };
  const resultMessage: ConversationRequestInput["snapshot"]["messages"][number] =
    {
      id: "shared-tool-result-1",
      role: "tool",
      sourceRef: null,
      speakerId: null,
      content: JSON.stringify(result),
      toolCalls: [],
      toolCallId: callId,
    };

  return {
    ...input,
    scope: {
      ...input.scope,
      dependencyRefs: [
        ...input.scope.dependencyRefs,
        humanSource,
        assistantSource,
      ],
    },
    snapshot: {
      ...input.snapshot,
      messages: [...input.snapshot.messages, callMessage, resultMessage],
    },
  };
}

function parseMessageContent(item: Record<string, unknown>) {
  return JSON.parse(String(item.content)) as Record<string, unknown>;
}

function captureWireError(input: unknown): unknown {
  try {
    buildConversationResponseRequest(input as ConversationRequestInput);
  } catch (error) {
    return error;
  }
  return undefined;
}

function expectWireFailure(
  input: unknown,
  code: string,
  privateCanary?: string,
) {
  const error = captureWireError(input);
  expect(error).toMatchObject({
    name: "ConversationRuntimeWireError",
    code,
  });
  const paths = (error as { paths?: unknown }).paths;
  expect(Array.isArray(paths)).toBe(true);
  for (const path of paths as unknown[]) {
    expect(Array.isArray(path)).toBe(true);
    for (const segment of path as unknown[]) {
      expect(["string", "number"]).toContain(typeof segment);
    }
  }
  if (privateCanary) {
    expect(JSON.stringify(error)).not.toContain(privateCanary);
  }
  return error;
}

function withPersonalSnapshot(
  update: (snapshot: ConversationRequestInput["snapshot"]) => unknown,
) {
  const input = personalWireInput();
  return { ...input, snapshot: update(input.snapshot) };
}

function withPersonalScope(
  update: (scope: ConversationRequestInput["scope"]) => unknown,
) {
  const input = personalWireInput();
  return { ...input, scope: update(input.scope) };
}

function withPersonalCaseBrief(update: (caseBrief: CaseBrief) => CaseBrief) {
  const input = personalWireInput();
  return wireInputWithCaseBrief(input, update(caseBriefFor(input)));
}

function personalInputWithCheckpointPrefix(
  prefixCount: number,
): ConversationRequestInput {
  const base = personalWireInput();
  const checkpoint = base.snapshot.checkpoint;
  const prefixTemplate = checkpoint?.sourceRefs[0];
  if (!checkpoint || !prefixTemplate) {
    throw new Error("Expected the Personal checkpoint source fixture.");
  }

  const prefixRefs = Array.from({ length: 1_000 }, (_, index) => ({
    ...prefixTemplate,
    sourceId: `checkpoint-prefix-${String(index + 1).padStart(4, "0")}`,
    seq: String(index + 1),
  }));
  const seqBySourceId = new Map([
    ["message-3", "1001"],
    ["message-4", "1002"],
    ["message-trigger", "1003"],
    ["message-6", "1004"],
  ]);
  const tailRefs = base.snapshot.messages.flatMap((message) => {
    if (message.sourceRef === null) return [];
    const seq = seqBySourceId.get(message.id);
    if (!seq) throw new Error("Expected a post-checkpoint source message.");
    return [{ ...message.sourceRef, seq }];
  });
  const tailRefBySourceId = new Map(
    tailRefs.map((sourceRef) => [sourceRef.sourceId, sourceRef]),
  );
  const messages = base.snapshot.messages.map((message) => {
    if (message.sourceRef === null) return message;
    const sourceRef = tailRefBySourceId.get(message.id);
    if (!sourceRef) throw new Error("Expected a mapped tail source reference.");
    return { ...message, sourceRef };
  });
  const triggerSource = tailRefBySourceId.get("message-trigger");
  if (!triggerSource) throw new Error("Expected the canonical trigger source.");
  const dependencies = [...prefixRefs, ...tailRefs];

  return {
    ...base,
    turn: {
      ...base.turn,
      readThroughSeq: "1004",
      trigger: { ...base.turn.trigger, source: triggerSource },
    },
    scope: { ...base.scope, dependencyRefs: dependencies },
    snapshot: {
      ...base.snapshot,
      readThroughSeq: "1004",
      checkpoint: {
        ...checkpoint,
        throughSeq: "1000",
        sourceRefs: prefixRefs.slice(0, prefixCount),
      },
      messages,
      dependencies,
    },
  };
}

describe("conversation runtime OpenAI wire", () => {
  it("keeps absent and explicit empty Memory projections wire-compatible", () => {
    const absentInput = personalWireInput();
    const parsedAbsentScope = scopeProjectionSchema.parse(absentInput.scope);
    expect(parsedAbsentScope).toEqual(absentInput.scope);
    expect(Object.hasOwn(parsedAbsentScope, "memoryProjections")).toBe(false);

    const explicitEmptyInput: ConversationRequestInput = {
      ...absentInput,
      scope: { ...absentInput.scope, memoryProjections: [] },
    };
    expect(
      scopeProjectionSchema.parse(explicitEmptyInput.scope).memoryProjections,
    ).toEqual([]);

    const absentRequest = buildConversationResponseRequest(absentInput);
    const explicitEmptyRequest =
      buildConversationResponseRequest(explicitEmptyInput);
    expect(explicitEmptyRequest).toEqual(absentRequest);
    const absentItems = absentRequest.input as unknown as Array<
      Record<string, unknown>
    >;
    const absentEnvelope = parseMessageContent(absentItems[0]!);
    expect(
      Object.hasOwn(absentEnvelope.blocks as object, "sharedCaseMemory"),
    ).toBe(false);

    const absentProjection = buildConversationInputCountProjection(
      createInitialConversationRequestPreview(absentRequest),
    );
    const explicitEmptyProjection = buildConversationInputCountProjection(
      createInitialConversationRequestPreview(explicitEmptyRequest),
    );
    expect(explicitEmptyProjection).toEqual(absentProjection);
    expect(explicitEmptyProjection.requestDigest).toBe(
      absentProjection.requestDigest,
    );
    expect(explicitEmptyProjection.projectionDigest).toBe(
      absentProjection.projectionDigest,
    );
  });

  it("carries a typed Personal Memory identically through the wire and count projection", () => {
    const base = personalWireInput();
    const actorId = base.turn.actorId;
    if (actorId === null) throw new Error("Expected a Personal actor.");
    const memory = privateMemoryProjection(actorId);
    const input: ConversationRequestInput = {
      ...base,
      scope: {
        ...base.scope,
        memoryProjections: [memory],
      },
      snapshot: {
        ...base.snapshot,
        blocks: {
          ...base.snapshot.blocks,
          memories: [memory],
        },
      },
    };

    const request = buildConversationResponseRequest(input);
    expect(request.instructions).toBe(base.policy.instructions);
    const requestItems = request.input as unknown as Array<
      Record<string, unknown>
    >;
    const requestEnvelope = parseMessageContent(requestItems[0]!);
    expect(
      (requestEnvelope.blocks as Record<string, unknown>).memories,
    ).toEqual([memory]);

    const projection = buildConversationInputCountProjection(
      createInitialConversationRequestPreview(request),
    );
    const countItems = projection.request.input as unknown as Array<
      Record<string, unknown>
    >;
    const countEnvelope = parseMessageContent(countItems[0]!);
    expect((countEnvelope.blocks as Record<string, unknown>).memories).toEqual([
      memory,
    ]);
    expect(countItems[0]).toEqual(requestItems[0]);
  });

  it.each([
    [
      "scope and snapshot payloads differ",
      (memory: PrivateMemoryProjection) => {
        const changedText = "A different fictional detail.";
        return withMemoryEntries(
          personalWireInput(),
          [memory],
          [
            {
              ...memory,
              exactText: changedText,
              contentHash: createHash("sha256")
                .update(changedText, "utf8")
                .digest("hex"),
            },
          ],
        );
      },
    ],
    [
      "snapshot Memory without a scope declaration",
      (memory: PrivateMemoryProjection) => {
        const base = personalWireInput();
        const populated = withMemoryEntries(base, [memory]) as {
          snapshot: ConversationRequestInput["snapshot"];
        };
        return { ...base, snapshot: populated.snapshot };
      },
    ],
    [
      "another owner's Memory",
      (memory: PrivateMemoryProjection) => {
        const base = personalWireInput();
        return withMemoryEntries(base, [{ ...memory, ownerId: "person-2" }]);
      },
    ],
    [
      "Memory in Shared",
      (memory: PrivateMemoryProjection) => {
        const base = sharedWireInput();
        return withMemoryEntries(base, [
          { ...memory, ownerId: base.turn.actorId ?? "person-2" },
        ]);
      },
    ],
    [
      "duplicate Memory ids across versions",
      (memory: PrivateMemoryProjection) =>
        withMemoryEntries(personalWireInput(), [
          memory,
          { ...memory, version: 4 },
        ]),
    ],
    [
      "wrong Memory content hash",
      (memory: PrivateMemoryProjection) =>
        withMemoryEntries(personalWireInput(), [
          { ...memory, contentHash: "0".repeat(64) },
        ]),
    ],
    [
      "invalid recognized Memory shape",
      (memory: PrivateMemoryProjection) =>
        withMemoryEntries(personalWireInput(), [{ ...memory, version: 0 }]),
    ],
    [
      "unknown Memory schema version without echoing text",
      (memory: PrivateMemoryProjection) =>
        withMemoryEntries(personalWireInput(), [
          {
            ...memory,
            schemaVersion: "private_memory/2",
            exactText: "memory-canary",
          },
        ]),
    ],
    [
      "missing Memory schema version in scope",
      (memory: PrivateMemoryProjection) => {
        const { schemaVersion, ...unversioned } = memory;
        void schemaVersion;
        return withMemoryEntries(personalWireInput(), [unversioned]);
      },
    ],
  ] as const)("rejects %s before building a request", (name, makeInput) => {
    const base = personalWireInput();
    const actorId = base.turn.actorId;
    if (actorId === null) throw new Error("Expected a Personal actor.");
    const error = expectWireFailure(
      makeInput(privateMemoryProjection(actorId)),
      name.includes("unknown Memory") || name.includes("missing Memory")
        ? "unsupported_memory"
        : "invalid_contract",
      name.includes("unknown Memory") ? "memory-canary" : undefined,
    );
    expect(JSON.stringify(error)).not.toContain("Fictional owner-approved");
  });

  it("uses the app-owned typed result format for an explicit Personal profile", () => {
    const input = personalWireInput();
    const typedInput = {
      ...input,
      profile: {
        ...input.profile,
        responseFormat: "emorapy_private_result_v1" as const,
      },
    };
    const request = buildConversationResponseRequest(typedInput);

    expect(request.text).toMatchObject({
      format: {
        type: "json_schema",
        name: "emorapy_private_result_v1",
        strict: true,
        schema: {
          type: "object",
          properties: {
            userVisibleText: {
              type: "string",
              minLength: 1,
              maxLength: 1500,
            },
            safetyCheckRequested: { type: "boolean" },
          },
          required: ["userVisibleText", "safetyCheckRequested"],
          additionalProperties: false,
        },
      },
    });
    expect(Object.getOwnPropertyNames(request.text?.format as object)).toEqual([
      "type",
      "name",
      "strict",
      "schema",
    ]);
    const projection = buildConversationInputCountProjection(
      createInitialConversationRequestPreview(request),
    );
    expect(projection.request.text).toEqual(request.text);

    const preview = createInitialConversationRequestPreview(request);
    const malformedRequest = JSON.parse(preview.serializedRequest) as Record<
      string,
      unknown
    >;
    const malformedText = malformedRequest.text as Record<string, unknown>;
    const malformedFormat = malformedText.format as Record<string, unknown>;
    malformedFormat.name = "caller_schema_canary";
    expect(() =>
      buildConversationInputCountProjection({
        ...preview,
        serializedRequest: JSON.stringify(malformedRequest),
      }),
    ).toThrow(ConversationRequestPreflightError);
  });

  it("rejects the Personal typed result format for Shared conversations", () => {
    const input = sharedWireInput();
    expectWireFailure(
      {
        ...input,
        profile: {
          ...input.profile,
          responseFormat: "emorapy_private_result_v1",
        },
      },
      "invalid_contract",
    );
  });

  it("captures a Personal snapshot through the hardened SDK with roles and provenance intact", async () => {
    const input = personalWireInput();
    const request = buildConversationResponseRequest(input);
    const captured: CapturedFetch[] = [];
    const fetch = fakeFetch(captured);
    const boundary = createHardenedOpenAIResponsesBoundary({
      environment: {},
      profile: {
        credentialProfileKey: "openai_primary_v1",
        apiKey: syntheticApiKey,
        organization: null,
        project: null,
        timeoutMs: 5_000,
      },
      fetch,
    });

    await boundary.execute(request, { clientRequestId: "synthetic-wire-1" });

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(captured).toHaveLength(1);
    expect(captured[0]?.url).toBe(responsesUrl);
    const body = JSON.parse(captured[0]!.body) as Record<string, unknown>;
    expect(captured[0]?.body).not.toContain("raw-thinking-canary-not-for-wire");
    expect(body.instructions).toBe(input.policy.instructions);
    expect(body).toMatchObject({
      model: input.profile.requestedModel,
      max_output_tokens: input.profile.maxOutputTokens,
      service_tier: input.profile.serviceTier,
      reasoning: { effort: input.profile.reasoningEffort },
      text: { format: { type: "text" }, verbosity: input.profile.verbosity },
      safety_identifier: input.safetyIdentifier,
      store: false,
      background: false,
      stream: false,
      truncation: "disabled",
      parallel_tool_calls: false,
      tool_choice: "auto",
    });
    expect(body).not.toHaveProperty("conversation");
    expect(body).not.toHaveProperty("previous_response_id");
    const tools = body.tools as Array<{
      name: string;
      parameters: { properties: Record<string, unknown> };
    }>;
    expect(tools.map(({ name }) => name)).toEqual([
      "search_history",
      "read_source",
    ]);
    expect(Object.keys(tools[0]!.parameters.properties)).toEqual([
      "query",
      "cursor",
    ]);
    expect(Object.keys(tools[1]!.parameters.properties)).toEqual([
      "sourceId",
      "revision",
      "cursor",
    ]);

    const items = body.input as Array<Record<string, unknown>>;
    const firstEnvelope = parseMessageContent(items[0]!);
    expect(items[0]).toMatchObject({ type: "message", role: "user" });
    expect(firstEnvelope).toMatchObject({
      kind: "runtime_context",
      schemaVersion: "runtime_context/2",
      checkpoint: {
        summary: "The first suggestion was a gentle walk.",
      },
      replyToTrigger: { sourceId: "message-trigger" },
    });
    expect(firstEnvelope).not.toHaveProperty("sourceRef");
    expect(firstEnvelope).not.toHaveProperty("speakerId");

    expect(items[1]).toMatchObject({ type: "message", role: "user" });
    expect(parseMessageContent(items[1]!)).toEqual({
      kind: "human_message",
      sourceId: "message-3",
      speakerId: "person-1",
      text: "I already tried the first suggestion.",
    });
    expect(items[2]).toMatchObject({
      type: "function_call",
      call_id: "tool-call-1",
      name: "search_history",
      arguments: JSON.stringify({
        query: "second suggestion",
        cursor: null,
        ownerId: "historical-invalid-argument",
      }),
    });
    expect(items[3]).toMatchObject({
      type: "function_call_output",
      call_id: "tool-call-1",
      output: input.snapshot.messages[2]?.content,
    });
    expect(JSON.parse(String(items[3]?.output))).toMatchObject({
      callId: "tool-call-1",
      status: "error",
      reason: "invalid_arguments",
    });
    expect(items[4]).toMatchObject({ type: "message", role: "assistant" });
    expect(parseMessageContent(items[4]!)).toEqual({
      kind: "assistant_message",
      sourceId: "message-4",
      speakerId: "assistant-1",
      text: "A previous answer before this request.",
    });
    expect(items[5]).toMatchObject({ type: "message", role: "user" });
    expect(parseMessageContent(items[5]!)).toEqual({
      kind: "human_message",
      sourceId: "message-trigger",
      speakerId: "person-1",
      text: "What was the second suggestion?",
    });
    expect(items[6]).toMatchObject({ type: "message", role: "assistant" });
    expect(parseMessageContent(items[6]!)).toEqual({
      kind: "assistant_message",
      sourceId: "message-6",
      speakerId: "assistant-1",
      text: "A queued answer after the trigger.",
    });
    const triggerOccurrences = items
      .filter((item) => item.type === "message")
      .map(parseMessageContent)
      .filter((content) => content.sourceId === "message-trigger");
    expect(triggerOccurrences).toHaveLength(1);
  });

  it("captures a Shared snapshot using only the two participants' projected text profiles", async () => {
    const input = sharedWireInput();
    const request = buildConversationResponseRequest(input);
    const captured: CapturedFetch[] = [];
    const fetch = fakeFetch(captured);
    const boundary = createHardenedOpenAIResponsesBoundary({
      environment: {},
      profile: {
        credentialProfileKey: "openai_primary_v1",
        apiKey: syntheticApiKey,
        organization: null,
        project: null,
        timeoutMs: 5_000,
      },
      fetch,
    });

    await boundary.execute(request, { clientRequestId: "synthetic-wire-2" });

    expect(fetch).toHaveBeenCalledTimes(1);
    const body = JSON.parse(captured[0]!.body) as Record<string, unknown>;
    const items = body.input as Array<Record<string, unknown>>;
    const envelope = parseMessageContent(items[0]!);
    const blocks = envelope.blocks as {
      profiles: Array<{ ownerId: string; entries: Array<{ value: string }> }>;
    };

    expect(blocks.profiles.map(({ ownerId }) => ownerId)).toEqual([
      "person-1",
      "person-2",
    ]);
    expect(
      blocks.profiles.flatMap(({ entries }) =>
        entries.map(({ value }) => value),
      ),
    ).toEqual([
      "Prefers short, concrete examples.",
      "Likes to compare options before deciding.",
    ]);
    expect(envelope).toMatchObject({
      schemaVersion: "runtime_context/2",
      checkpoint: null,
    });
    expect(items[1]).toMatchObject({ type: "message", role: "user" });
    expect(parseMessageContent(items[1]!)).toMatchObject({
      sourceId: "shared-message-1",
      speakerId: "person-1",
    });
    expect(items[2]).toMatchObject({ type: "message", role: "user" });
    expect(parseMessageContent(items[2]!)).toEqual({
      kind: "human_message",
      sourceId: "shared-message-trigger",
      speakerId: "person-2",
      text: "Can you give us a concise comparison?",
    });
    expect(items[3]).toMatchObject({ type: "message", role: "assistant" });
    expect(parseMessageContent(items[3]!)).toEqual({
      kind: "assistant_message",
      sourceId: "shared-message-12",
      speakerId: "assistant-1",
      text: "A later queued answer.",
    });
    expect(captured[0]?.body).not.toContain("owner-only-canary-not-projected");
  });

  it("projects stable Shared participant labels in reply and count input", () => {
    const input = sharedSpeakerProjectionInput();
    const request = buildConversationResponseRequest(input);
    const items = request.input as unknown as Array<Record<string, unknown>>;
    const envelope = parseMessageContent(items[0]!);
    const firstHuman = parseMessageContent(items[1]!);
    const secondHuman = parseMessageContent(items[2]!);
    const assistant = parseMessageContent(items[3]!);

    expect(envelope).toMatchObject({
      replyToTrigger: { sourceId: input.turn.trigger.source.sourceId },
      blocks: { profiles: [], memories: [], caseBrief: null },
    });
    expect(Object.hasOwn(envelope.blocks as object, "sharedCaseMemory")).toBe(
      false,
    );
    expect(firstHuman).toEqual({
      kind: "human_message",
      sourceId: "shared-message-1",
      speakerId: "participant_a",
      text: "Let's compare a couple of options.",
    });
    expect(secondHuman).toEqual({
      kind: "human_message",
      sourceId: "shared-message-trigger",
      speakerId: "participant_b",
      text: "Can you give us a concise comparison?",
    });
    expect(assistant).toEqual({
      kind: "assistant_message",
      sourceId: "shared-message-12",
      speakerId: null,
      text: "A later queued answer.",
    });
    expect(JSON.stringify(request)).not.toContain("person-1");
    expect(JSON.stringify(request)).not.toContain("person-2");
    expect(JSON.stringify(request)).not.toContain("profile-evidence-");

    const projection = buildConversationInputCountProjection(
      createInitialConversationRequestPreview(request),
    );
    expect(projection.request.input).toEqual(request.input);
    const countItems = projection.request.input as unknown as Array<
      Record<string, unknown>
    >;
    const countEnvelope = parseMessageContent(countItems[0]!);
    expect(
      Object.hasOwn(countEnvelope.blocks as object, "sharedCaseMemory"),
    ).toBe(false);

    const firstSource = input.snapshot.messages[0]?.sourceRef;
    const triggerMessage = input.snapshot.messages[1];
    const triggerSource = triggerMessage?.sourceRef;
    if (firstSource === null || firstSource === undefined) {
      throw new Error("Expected the first Shared human source.");
    }
    if (
      triggerMessage === undefined ||
      triggerSource === null ||
      triggerSource === undefined
    ) {
      throw new Error("Expected the Shared trigger source.");
    }
    const swappedFirstSource = {
      ...firstSource,
      author: { kind: "human" as const, actorId: "person-2" },
    };
    const swappedTriggerSource = {
      ...triggerSource,
      author: { kind: "human" as const, actorId: "person-1" },
    };
    const replacementBySourceId = new Map([
      [swappedFirstSource.sourceId, swappedFirstSource],
      [swappedTriggerSource.sourceId, swappedTriggerSource],
    ]);
    const swappedInput: ConversationRequestInput = {
      ...input,
      turn: {
        ...input.turn,
        actorId: "person-1",
        participants: ["person-1", "person-2"],
        trigger: { ...input.turn.trigger, source: swappedTriggerSource },
      },
      snapshot: {
        ...input.snapshot,
        messages: input.snapshot.messages.map((message) => {
          const sourceRef = replacementBySourceId.get(message.id);
          return sourceRef === undefined
            ? message
            : {
                ...message,
                sourceRef,
                speakerId: sourceRef.author.actorId,
              };
        }),
        dependencies: input.snapshot.dependencies.map(
          (sourceRef) =>
            replacementBySourceId.get(sourceRef.sourceId) ?? sourceRef,
        ),
      },
    };
    const swappedRequest = buildConversationResponseRequest(swappedInput);
    const swappedItems = swappedRequest.input as unknown as Array<
      Record<string, unknown>
    >;
    expect(parseMessageContent(swappedItems[1]!)).toMatchObject({
      sourceId: "shared-message-1",
      speakerId: "participant_b",
      text: "Let's compare a couple of options.",
    });
    expect(parseMessageContent(swappedItems[2]!)).toMatchObject({
      sourceId: "shared-message-trigger",
      speakerId: "participant_a",
      text: "Can you give us a concise comparison?",
    });
    expect(parseMessageContent(swappedItems[0]!)).toMatchObject({
      replyToTrigger: { sourceId: "shared-message-trigger" },
    });
    expect(
      buildConversationInputCountProjection(
        createInitialConversationRequestPreview(swappedRequest),
      ).request.input,
    ).toEqual(swappedRequest.input);
  });

  it("projects approved Shared Case Memory as author labels and text for reply and count", () => {
    const base = sharedSpeakerProjectionInput();
    const firstMemory = sharedCaseMemoryProjection(
      base,
      "shared-case-memory-1",
      "person-1",
      "A fictional approved perspective from participant A.",
    );
    const secondMemory = sharedCaseMemoryProjection(
      base,
      "shared-case-memory-2",
      "person-2",
      "A fictional approved perspective from participant B.",
    );
    const input = withSharedCaseMemory(base, [firstMemory, secondMemory]);
    const request = buildConversationResponseRequest(input);
    const requestItems = request.input as unknown as Array<
      Record<string, unknown>
    >;
    const requestEnvelope = parseMessageContent(requestItems[0]!);
    const expectedProjection = [
      {
        speakerId: "participant_a",
        purpose: "repair_conversation",
        text: firstMemory.exactText,
      },
      {
        speakerId: "participant_b",
        purpose: "repair_conversation",
        text: secondMemory.exactText,
      },
    ];

    expect(requestEnvelope.scopeDigest).toBe(input.scope.scopeDigest);
    expect(
      (requestEnvelope.blocks as Record<string, unknown>).sharedCaseMemory,
    ).toEqual(expectedProjection);
    const serializedRequest = JSON.stringify(request);
    for (const proof of [
      firstMemory.itemId,
      String(firstMemory.itemVersion),
      firstMemory.approvalReceiptId,
      firstMemory.caseId,
      firstMemory.relationshipId,
      firstMemory.authorUserId,
      firstMemory.expiresAt,
      firstMemory.contentHash,
      secondMemory.itemId,
      String(secondMemory.itemVersion),
      secondMemory.approvalReceiptId,
      secondMemory.caseId,
      secondMemory.relationshipId,
      secondMemory.authorUserId,
      secondMemory.expiresAt,
      secondMemory.contentHash,
    ]) {
      expect(serializedRequest).not.toContain(proof);
    }

    const countProjection = buildConversationInputCountProjection(
      createInitialConversationRequestPreview(request),
    );
    const countItems = countProjection.request.input as unknown as Array<
      Record<string, unknown>
    >;
    const countEnvelope = parseMessageContent(countItems[0]!);
    expect(countItems[0]).toEqual(requestItems[0]);
    expect(
      (countEnvelope.blocks as Record<string, unknown>).sharedCaseMemory,
    ).toEqual(expectedProjection);
    expect(JSON.stringify(countProjection.request)).not.toContain(
      firstMemory.approvalReceiptId,
    );
  });

  it("rejects Shared Case Memory without the exact approved scope and policy pair", () => {
    const base = sharedSpeakerProjectionInput();
    const memory = sharedCaseMemoryProjection(
      base,
      "shared-case-memory-1",
      "person-1",
      "A fictional approved perspective.",
    );
    const valid = withSharedCaseMemory(base, [memory]);

    expectWireFailure(
      {
        ...valid,
        policy: { ...valid.policy, sharedCaseMemoryProjection: undefined },
      },
      "invalid_contract",
    );
    expectWireFailure(
      {
        ...valid,
        policy: { ...valid.policy, sharedSpeakerProjection: undefined },
      },
      "invalid_contract",
    );
    expectWireFailure(
      {
        ...valid,
        snapshot: {
          ...valid.snapshot,
          blocks: {
            ...valid.snapshot.blocks,
            sharedCaseMemory: [{ ...memory, itemVersion: 4 }],
          },
        },
      },
      "invalid_contract",
    );
    expectWireFailure(
      withSharedCaseMemory(base, [
        { ...memory, relationshipId: "another-relationship" },
      ]),
      "invalid_contract",
    );
    expectWireFailure(
      withSharedCaseMemory(base, [{ ...memory, authorUserId: "person-3" }]),
      "invalid_contract",
    );
    expectWireFailure(
      withSharedCaseMemory(base, [{ ...memory, contentHash: "0".repeat(64) }]),
      "invalid_contract",
    );
    const oversizedText = "x".repeat(1_501);
    expectWireFailure(
      withSharedCaseMemory(base, [
        {
          ...memory,
          exactText: oversizedText,
          contentHash: createHash("sha256")
            .update(oversizedText, "utf8")
            .digest("hex"),
        },
      ]),
      "invalid_contract",
    );
    expectWireFailure(
      withSharedCaseMemory(base, [memory, memory]),
      "invalid_contract",
    );
  });

  it("projects canonical Shared tool sources without exposing native refs", () => {
    const input = sharedSpeakerToolInput();
    const request = buildConversationResponseRequest(input);
    const items = request.input as unknown as Array<Record<string, unknown>>;
    const toolOutput = items.find(
      (item) => item.type === "function_call_output",
    );
    if (typeof toolOutput?.output !== "string") {
      throw new Error("Expected a serialized Shared function result.");
    }

    const result = JSON.parse(toolOutput.output) as Record<string, unknown>;
    expect(result).toEqual({
      callId: "call_shared_search_history_1",
      status: "ok",
      items: [
        {
          ref: {
            sourceId: "shared-message-1",
            revision: "1",
            author: { kind: "human", actorId: "participant_a" },
          },
          text: "A human-authored source excerpt.",
          isExcerpt: true,
          nextCursor: "cursor-shared-tool-next",
        },
        {
          ref: {
            sourceId: "shared-message-12",
            revision: "1",
            author: { kind: "assistant", actorId: null },
          },
          text: "An earlier assistant reply.",
          isExcerpt: false,
          nextCursor: null,
        },
      ],
      nextCursor: "cursor-shared-tool-next",
      truncated: true,
      reason: null,
    });
    expect(toolOutput).toMatchObject({
      type: "function_call_output",
      call_id: "call_shared_search_history_1",
    });
    expect(toolOutput.output).not.toContain("person-1");
    expect(toolOutput.output).not.toContain("person-2");
    expect(toolOutput.output).not.toContain("room-shared-1");
    expect(toolOutput.output).not.toContain("eligibilityRevision");
    expect(toolOutput.output).not.toContain("seq");

    const count = buildConversationInputCountProjection(
      createInitialConversationRequestPreview(request),
    );
    expect(count.request.input).toEqual(request.input);
    expect(input.snapshot.messages.at(-1)?.content).toBe(
      JSON.stringify({
        callId: "call_shared_search_history_1",
        status: "ok",
        items: [
          {
            ref: input.snapshot.messages[0]?.sourceRef,
            text: "A human-authored source excerpt.",
            isExcerpt: true,
            nextCursor: "cursor-shared-tool-next",
          },
          {
            ref: input.snapshot.messages[2]?.sourceRef,
            text: "An earlier assistant reply.",
            isExcerpt: false,
            nextCursor: null,
          },
        ],
        nextCursor: "cursor-shared-tool-next",
        truncated: true,
        reason: null,
      }),
    );
  });

  it("rejects Shared tool results outside the exact Room dependency proof", () => {
    const validInput = sharedSpeakerToolInput();
    const canonicalResult = JSON.parse(
      validInput.snapshot.messages.at(-1)!.content,
    ) as ToolResult;
    const humanRef = canonicalResult.items[0]!.ref;

    const foreignRoomRef = {
      ...humanRef,
      threadId: "foreign-room-tool-source",
      sourceId: "foreign-room-tool-source-message",
    };
    const foreignRoomResult: ToolResult = {
      ...canonicalResult,
      items: [{ ...canonicalResult.items[0]!, ref: foreignRoomRef }],
    };
    const withForeignRoomRef: ConversationRequestInput = {
      ...validInput,
      scope: {
        ...validInput.scope,
        dependencyRefs: [...validInput.scope.dependencyRefs, foreignRoomRef],
      },
      snapshot: {
        ...validInput.snapshot,
        messages: validInput.snapshot.messages.map((message, index) =>
          index === validInput.snapshot.messages.length - 1
            ? { ...message, content: JSON.stringify(foreignRoomResult) }
            : message,
        ),
      },
    };
    expectWireFailure(withForeignRoomRef, "invalid_contract");

    const withoutDependency: ConversationRequestInput = {
      ...validInput,
      scope: {
        ...validInput.scope,
        dependencyRefs: validInput.scope.dependencyRefs.filter(
          (ref) => ref.sourceId !== humanRef.sourceId,
        ),
      },
    };
    expectWireFailure(withoutDependency, "invalid_contract");

    const outsiderRef = {
      ...humanRef,
      sourceId: "same-room-outsider-tool-source",
      author: { kind: "human" as const, actorId: "outside-participant" },
    };
    const outsiderResult: ToolResult = {
      ...canonicalResult,
      items: [{ ...canonicalResult.items[0]!, ref: outsiderRef }],
    };
    const withOutsider: ConversationRequestInput = {
      ...validInput,
      scope: {
        ...validInput.scope,
        dependencyRefs: [...validInput.scope.dependencyRefs, outsiderRef],
      },
      snapshot: {
        ...validInput.snapshot,
        messages: validInput.snapshot.messages.map((message, index) =>
          index === validInput.snapshot.messages.length - 1
            ? { ...message, content: JSON.stringify(outsiderResult) }
            : message,
        ),
      },
    };
    expectWireFailure(withOutsider, "invalid_contract");
  });

  it("rejects Shared projection for Personal, populated blocks, and invalid tool provenance", () => {
    const personal = personalWireInput();
    expectWireFailure(
      {
        ...personal,
        policy: {
          ...personal.policy,
          sharedSpeakerProjection: "room_participant_v1",
        },
      },
      "invalid_contract",
    );

    const projectedShared = sharedSpeakerProjectionInput();
    expectWireFailure(
      {
        ...sharedWireInput(),
        policy: {
          ...sharedWireInput().policy,
          sharedSpeakerProjection: "room_participant_v1",
        },
      },
      "invalid_contract",
    );
    expectWireFailure(
      wireInputWithCaseBrief(projectedShared, caseBriefFor(projectedShared)),
      "invalid_contract",
    );
    expectWireFailure(
      withMemoryEntries(projectedShared, [
        privateMemoryProjection(projectedShared.turn.actorId),
      ]),
      "invalid_contract",
    );

    const toolCallId = "shared-projected-tool-call";
    const toolInput: ConversationRequestInput = {
      ...projectedShared,
      snapshot: {
        ...projectedShared.snapshot,
        messages: [
          ...projectedShared.snapshot.messages,
          {
            id: "shared-projected-tool-assistant",
            role: "assistant",
            sourceRef: null,
            speakerId: null,
            content: "",
            toolCalls: [
              {
                callId: toolCallId,
                operationId: projectedShared.turn.operationId,
                attemptId: "shared-projected-tool-attempt",
                name: "search_history",
                arguments: { query: "earlier detail", cursor: null },
                scopeDigest: projectedShared.scope.scopeDigest,
              },
            ],
            toolCallId: null,
          },
          {
            id: "shared-projected-tool-result",
            role: "tool",
            sourceRef: null,
            speakerId: null,
            content: JSON.stringify({ status: "ok", items: [] }),
            toolCalls: [],
            toolCallId,
          },
        ],
      },
    };
    expectWireFailure(toolInput, "invalid_contract");
  });

  it("preserves legacy decimal and accepts only tagged sha256 Profile revisions", () => {
    const legacyInput = sharedWireInput();
    const legacyRequest = buildConversationResponseRequest(legacyInput);
    const legacyItems = Array.isArray(legacyRequest.input)
      ? (legacyRequest.input as unknown as Array<Record<string, unknown>>)
      : [];
    const legacyEnvelope = parseMessageContent(legacyItems[0]!);
    const legacyBlocks = legacyEnvelope.blocks as {
      profiles: Array<{ profileRevision: string }>;
    };
    expect(legacyBlocks.profiles[0]?.profileRevision).toBe("10");

    const input = sharedWireInput();
    const [first, second] = input.scope.profileProjections;
    const profileRevision = `sha256:${"b".repeat(64)}`;
    const profiles = [{ ...first!, profileRevision }, second!];
    const taggedInput = {
      ...input,
      scope: { ...input.scope, profileProjections: profiles },
      snapshot: {
        ...input.snapshot,
        blocks: { ...input.snapshot.blocks, profiles },
      },
    };
    const taggedRequest = buildConversationResponseRequest(taggedInput);
    const taggedItems = Array.isArray(taggedRequest.input)
      ? (taggedRequest.input as unknown as Array<Record<string, unknown>>)
      : [];
    const taggedEnvelope = parseMessageContent(taggedItems[0]!);
    const taggedBlocks = taggedEnvelope.blocks as {
      profiles: Array<{ profileRevision: string }>;
    };
    expect(taggedBlocks.profiles[0]?.profileRevision).toBe(profileRevision);

    const malformedRevision = `sha256:${"b".repeat(63)}`;
    const malformedProfiles = [
      { ...first!, profileRevision: malformedRevision },
      second!,
    ];
    expectWireFailure(
      {
        ...input,
        scope: { ...input.scope, profileProjections: malformedProfiles },
        snapshot: {
          ...input.snapshot,
          blocks: { ...input.snapshot.blocks, profiles: malformedProfiles },
        },
      },
      "invalid_contract",
    );
  });

  it("projects a large checkpoint prefix out of SDK and count input while preserving the full source snapshot", () => {
    const compactInput = personalInputWithCheckpointPrefix(8);
    const largeInput = personalInputWithCheckpointPrefix(1_000);
    const compactOriginal = structuredClone(compactInput);
    const largeOriginal = structuredClone(largeInput);

    const compactRequest = buildConversationResponseRequest(compactInput);
    const largeRequest = buildConversationResponseRequest(largeInput);
    const compactPreview =
      createInitialConversationRequestPreview(compactRequest);
    const largePreview = createInitialConversationRequestPreview(largeRequest);
    const compactProjection =
      buildConversationInputCountProjection(compactPreview);
    const largeProjection = buildConversationInputCountProjection(largePreview);

    const sdkItems = largeRequest.input as unknown as Array<
      Record<string, unknown>
    >;
    const sdkEnvelope = parseMessageContent(sdkItems[0]!);
    const countItems = largeProjection.request.input;
    if (!Array.isArray(countItems)) {
      throw new Error("Expected the conversation count input array.");
    }
    const countEnvelope = parseMessageContent(
      countItems[0] as unknown as Record<string, unknown>,
    );
    const largePrefixCanary =
      largeInput.snapshot.checkpoint!.sourceRefs.at(-1)!.sourceId;
    const expectedCheckpoint = {
      id: largeInput.snapshot.checkpoint!.id,
      revision: largeInput.snapshot.checkpoint!.revision,
      throughSeq: largeInput.snapshot.checkpoint!.throughSeq,
      summary: largeInput.snapshot.checkpoint!.summary,
    };

    expect(largePreview.serializedRequest.includes(largePrefixCanary)).toBe(
      false,
    );
    expect(
      JSON.stringify(largeProjection.request).includes(largePrefixCanary),
    ).toBe(false);
    expect(sdkEnvelope.checkpoint).toEqual(expectedCheckpoint);
    expect(countEnvelope.checkpoint).toEqual(sdkEnvelope.checkpoint);
    expect(largePreview.serializedRequest.length).toBe(
      compactPreview.serializedRequest.length,
    );
    expect(JSON.stringify(largeProjection.request).length).toBe(
      JSON.stringify(compactProjection.request).length,
    );

    expect(compactInput.snapshot.checkpoint!.sourceRefs).toHaveLength(8);
    expect(largeInput.snapshot.checkpoint!.sourceRefs).toHaveLength(1_000);
    expect(largeInput.snapshot.dependencies).toHaveLength(1_004);
    expect(largeInput.scope.dependencyRefs).toHaveLength(1_004);
    expect(compactInput).toEqual(compactOriginal);
    expect(largeInput).toEqual(largeOriginal);
  });

  const rejectionCases: Array<
    readonly [string, () => unknown, string, string?]
  > = [
    [
      "unknown C1 schema version",
      () => {
        const input = personalWireInput();
        return {
          ...input,
          turn: { ...input.turn, schemaVersion: "turn/2" },
        };
      },
      "unsupported_version",
    ],
    [
      "unknown C2 schema version",
      () =>
        withPersonalScope((scope) => ({ ...scope, schemaVersion: "scope/2" })),
      "unsupported_version",
    ],
    [
      "unknown C3 schema version",
      () =>
        withPersonalSnapshot((snapshot) => ({
          ...snapshot,
          schemaVersion: "context/2",
        })),
      "unsupported_version",
    ],
    [
      "extra raw Profile fields without echoing values",
      () => {
        const input = sharedWireInput();
        const [first, second] = input.scope.profileProjections;
        return {
          ...input,
          scope: {
            ...input.scope,
            profileProjections: [
              { ...first!, rawProfile: "raw-profile-private-canary" },
              second!,
            ],
          },
        };
      },
      "invalid_contract",
      "raw-profile-private-canary",
    ],
    [
      "non-conversation C2 purposes",
      () => withPersonalScope((scope) => ({ ...scope, purpose: "retrieval" })),
      "unsupported_purpose",
    ],
    [
      "denied scope without returning its private reason",
      () =>
        withPersonalScope((scope) => ({
          ...scope,
          result: "denied",
          reason: "scope-private-reason-canary",
        })),
      "scope_denied",
      "scope-private-reason-canary",
    ],
    [
      "unavailable scope",
      () =>
        withPersonalScope((scope) => ({
          ...scope,
          result: "unavailable",
          reason: "temporarily unavailable",
        })),
      "scope_unavailable",
    ],
    [
      "C2 membership revision drift",
      () =>
        withPersonalScope((scope) => ({
          ...scope,
          authorityRevisions: {
            ...scope.authorityRevisions,
            membership: "8",
          },
        })),
      "invalid_contract",
    ],
    [
      "C2 eligibility revision drift",
      () =>
        withPersonalScope((scope) => ({
          ...scope,
          authorityRevisions: {
            ...scope.authorityRevisions,
            eligibility: "4",
          },
        })),
      "invalid_contract",
    ],
    [
      "thread identity mismatch",
      () =>
        withPersonalScope((scope) => ({ ...scope, threadId: "other-thread" })),
      "invalid_contract",
    ],
    [
      "epoch mismatch",
      () => withPersonalSnapshot((snapshot) => ({ ...snapshot, epoch: "9" })),
      "invalid_contract",
    ],
    [
      "operation identity mismatch",
      () =>
        withPersonalSnapshot((snapshot) => ({
          ...snapshot,
          operationId: "other-operation",
        })),
      "invalid_contract",
    ],
    [
      "scope digest mismatch",
      () =>
        withPersonalSnapshot((snapshot) => ({
          ...snapshot,
          scopeDigest: "9".repeat(64),
        })),
      "invalid_contract",
    ],
    [
      "policy revision mismatch",
      () => {
        const input = personalWireInput();
        return {
          ...input,
          policy: { ...input.policy, revision: "other-policy" },
        };
      },
      "invalid_contract",
    ],
    [
      "profile policy revision not bound to its unique owner revision",
      () => {
        const input = sharedWireInput();
        const [first, second] = input.scope.profileProjections;
        const profiles = [{ ...first!, policyRevision: "99" }, second!];
        return {
          ...input,
          scope: { ...input.scope, profileProjections: profiles },
          snapshot: {
            ...input.snapshot,
            blocks: { ...input.snapshot.blocks, profiles },
          },
        };
      },
      "invalid_contract",
      "person-1",
    ],
    [
      "profile owners outside current participants",
      () => {
        const input = sharedWireInput();
        const [first, second] = input.scope.profileProjections;
        const profiles = [{ ...first!, ownerId: "person-3" }, second!];
        const profilePolicies =
          input.scope.authorityRevisions.profilePolicies.map((revision) =>
            revision.ownerId === "person-1"
              ? { ...revision, ownerId: "person-3" }
              : revision,
          );
        return {
          ...input,
          scope: {
            ...input.scope,
            profileProjections: profiles,
            authorityRevisions: {
              ...input.scope.authorityRevisions,
              profilePolicies,
            },
          },
          snapshot: {
            ...input.snapshot,
            blocks: { ...input.snapshot.blocks, profiles },
          },
        };
      },
      "invalid_contract",
    ],
    [
      "profile block body changed under an unchanged scope digest",
      () => {
        const input = sharedWireInput();
        const profiles = input.snapshot.blocks.profiles.map(
          (projection, index) =>
            index === 0
              ? {
                  ...projection,
                  entries: projection.entries.map((entry) => ({
                    ...entry,
                    value: "different private profile text",
                  })),
                }
              : projection,
        );
        return {
          ...input,
          snapshot: {
            ...input.snapshot,
            blocks: { ...input.snapshot.blocks, profiles },
          },
        };
      },
      "invalid_contract",
      "different private profile text",
    ],
    [
      "Shared turns without a relationship id",
      () => {
        const input = sharedWireInput();
        return { ...input, scope: { ...input.scope, relationshipId: null } };
      },
      "invalid_contract",
    ],
    [
      "audience that is not the participant set",
      () => {
        const input = sharedWireInput();
        return {
          ...input,
          scope: { ...input.scope, audience: ["person-1"] },
        };
      },
      "invalid_contract",
    ],
    [
      "unsorted C2 audience ids",
      () => {
        const input = sharedWireInput();
        return {
          ...input,
          scope: {
            ...input.scope,
            audience: [...input.scope.audience].reverse(),
          },
        };
      },
      "invalid_contract",
    ],
    [
      "human messages whose speaker is not a participant",
      () => {
        const input = sharedWireInput();
        const [first, ...rest] = input.snapshot.messages;
        return {
          ...input,
          snapshot: {
            ...input.snapshot,
            messages: [{ ...first!, speakerId: "person-3" }, ...rest],
          },
        };
      },
      "invalid_contract",
    ],
    [
      "human messages with a non-human source author",
      () => {
        const input = personalWireInput();
        const [first, ...rest] = input.snapshot.messages;
        return {
          ...input,
          snapshot: {
            ...input.snapshot,
            messages: [
              {
                ...first!,
                sourceRef: {
                  ...first!.sourceRef!,
                  author: { kind: "assistant", actorId: null },
                },
              },
              ...rest,
            ],
          },
        };
      },
      "invalid_contract",
    ],
    [
      "unpublished ordinary assistant messages",
      () => {
        const input = personalWireInput();
        const messages = input.snapshot.messages.map((message) =>
          message.id === "message-4"
            ? { ...message, sourceRef: null, speakerId: null }
            : message,
        );
        return { ...input, snapshot: { ...input.snapshot, messages } };
      },
      "invalid_contract",
    ],
    [
      "trigger source changes even if trigger id is unchanged",
      () => {
        const input = personalWireInput();
        const messages = input.snapshot.messages.map((message) =>
          message.id === "message-trigger"
            ? {
                ...message,
                sourceRef: { ...message.sourceRef!, revision: "2" },
              }
            : message,
        );
        return { ...input, snapshot: { ...input.snapshot, messages } };
      },
      "invalid_contract",
    ],
    [
      "canonical messages above readThroughSeq",
      () => {
        const input = personalWireInput();
        const messages = input.snapshot.messages.map((message) =>
          message.id === "message-3"
            ? { ...message, sourceRef: { ...message.sourceRef!, seq: "7" } }
            : message,
        );
        return { ...input, snapshot: { ...input.snapshot, messages } };
      },
      "invalid_contract",
    ],
    [
      "non-increasing canonical message sequences",
      () => {
        const input = personalWireInput();
        const messages = input.snapshot.messages.map((message) =>
          message.id === "message-4"
            ? { ...message, sourceRef: { ...message.sourceRef!, seq: "3" } }
            : message,
        );
        return { ...input, snapshot: { ...input.snapshot, messages } };
      },
      "invalid_contract",
    ],
    [
      "checkpoint coverage that reaches the current trigger",
      () =>
        withPersonalSnapshot((snapshot) => ({
          ...snapshot,
          checkpoint: { ...snapshot.checkpoint!, throughSeq: "5" },
        })),
      "invalid_contract",
    ],
    [
      "checkpoint source references from another thread",
      () =>
        withPersonalSnapshot((snapshot) => ({
          ...snapshot,
          checkpoint: {
            ...snapshot.checkpoint!,
            sourceRefs: snapshot.checkpoint!.sourceRefs.map(
              (sourceRef, index) =>
                index === 0
                  ? { ...sourceRef, threadId: "foreign-thread" }
                  : sourceRef,
            ),
          },
        })),
      "invalid_contract",
    ],
    [
      "checkpoint source references beyond the checkpoint watermark",
      () =>
        withPersonalSnapshot((snapshot) => ({
          ...snapshot,
          checkpoint: {
            ...snapshot.checkpoint!,
            sourceRefs: snapshot.checkpoint!.sourceRefs.map(
              (sourceRef, index) =>
                index === 0 ? { ...sourceRef, seq: "3" } : sourceRef,
            ),
          },
        })),
      "invalid_contract",
    ],
    [
      "orphan tool results",
      () => {
        const input = personalWireInput();
        const messages = input.snapshot.messages.map((message) =>
          message.role === "tool"
            ? { ...message, toolCallId: "unknown-call" }
            : message,
        );
        return { ...input, snapshot: { ...input.snapshot, messages } };
      },
      "invalid_contract",
    ],
    [
      "tool calls from a different operation",
      () => {
        const input = personalWireInput();
        const messages = input.snapshot.messages.map((message) =>
          message.role === "assistant" && message.toolCalls.length > 0
            ? {
                ...message,
                toolCalls: message.toolCalls.map((call) => ({
                  ...call,
                  operationId: "different-operation",
                })),
              }
            : message,
        );
        return { ...input, snapshot: { ...input.snapshot, messages } };
      },
      "invalid_contract",
    ],
    [
      "tool calls from a different scope",
      () => {
        const input = personalWireInput();
        const messages = input.snapshot.messages.map((message) =>
          message.role === "assistant" && message.toolCalls.length > 0
            ? {
                ...message,
                toolCalls: message.toolCalls.map((call) => ({
                  ...call,
                  scopeDigest: "9".repeat(64),
                })),
              }
            : message,
        );
        return { ...input, snapshot: { ...input.snapshot, messages } };
      },
      "invalid_contract",
    ],
    [
      "unfinished tool call groups",
      () => {
        const input = personalWireInput();
        const messages = input.snapshot.messages.filter(
          (message) => message.id !== "tool-result-1",
        );
        return { ...input, snapshot: { ...input.snapshot, messages } };
      },
      "invalid_contract",
    ],
    [
      "tool call groups interrupted by a new ordinary message",
      () => {
        const input = personalWireInput();
        const messages = input.snapshot.messages;
        const ordinaryMessage = messages.find(
          (message) => message.id === "message-trigger",
        )!;
        return {
          ...input,
          snapshot: {
            ...input.snapshot,
            messages: [
              ...messages.slice(0, 2),
              ordinaryMessage,
              ...messages.slice(2),
            ],
          },
        };
      },
      "invalid_contract",
    ],
    [
      "duplicate tool call ids",
      () => {
        const input = personalWireInput();
        const messages = input.snapshot.messages.map((message) =>
          message.role === "assistant" && message.toolCalls.length > 0
            ? {
                ...message,
                toolCalls: [...message.toolCalls, message.toolCalls[0]!],
              }
            : message,
        );
        return { ...input, snapshot: { ...input.snapshot, messages } };
      },
      "invalid_contract",
    ],
    [
      "nonempty unsupported Memory data",
      () =>
        withPersonalSnapshot((snapshot) => ({
          ...snapshot,
          blocks: {
            ...snapshot.blocks,
            memories: [{ private: "memory-canary" }],
          },
        })),
      "unsupported_memory",
      "memory-canary",
    ],
    [
      "degraded snapshots",
      () =>
        withPersonalSnapshot((snapshot) => ({
          ...snapshot,
          availability: "degraded",
        })),
      "snapshot_degraded",
    ],
    [
      "blocked snapshots",
      () =>
        withPersonalSnapshot((snapshot) => ({
          ...snapshot,
          availability: "blocked",
        })),
      "snapshot_blocked",
    ],
    [
      "degraded checkpoints",
      () =>
        withPersonalSnapshot((snapshot) => ({
          ...snapshot,
          checkpoint: { ...snapshot.checkpoint!, quality: "degraded" },
        })),
      "checkpoint_degraded",
    ],
    [
      "output reserve below injected max output tokens",
      () =>
        withPersonalSnapshot((snapshot) => ({
          ...snapshot,
          budget: { ...snapshot.budget, outputReserve: 20 },
        })),
      "invalid_contract",
    ],
    [
      "budget arithmetic above the model window",
      () =>
        withPersonalSnapshot((snapshot) => ({
          ...snapshot,
          budget: { ...snapshot.budget, window: 300 },
        })),
      "invalid_contract",
    ],
    [
      "segments exceeding the input estimate",
      () =>
        withPersonalSnapshot((snapshot) => ({
          ...snapshot,
          budget: { ...snapshot.budget, inputEstimate: 100 },
        })),
      "invalid_contract",
    ],
    [
      "non-integer budget segments without throwing",
      () =>
        withPersonalSnapshot((snapshot) => ({
          ...snapshot,
          budget: {
            ...snapshot.budget,
            segments: snapshot.budget.segments.map((segment, index) =>
              index === 0 ? { ...segment, tokens: 1.5 } : segment,
            ),
          },
        })),
      "invalid_contract",
    ],
    [
      "complete snapshots with gaps",
      () =>
        withPersonalSnapshot((snapshot) => ({
          ...snapshot,
          availability: "complete",
          gaps: [
            {
              kind: "withdrawn",
              sourceIds: ["withdrawn-source"],
              disposition: "stop",
            },
          ],
        })),
      "invalid_contract",
    ],
    [
      "complete checkpoints with gaps",
      () =>
        withPersonalSnapshot((snapshot) => ({
          ...snapshot,
          checkpoint: {
            ...snapshot.checkpoint!,
            quality: "complete",
            gaps: [
              {
                kind: "withdrawn",
                sourceIds: ["withdrawn-source"],
                disposition: "rebuild_required",
              },
            ],
          },
        })),
      "invalid_contract",
    ],
    [
      "zero max output tokens",
      () => {
        const input = personalWireInput();
        return {
          ...input,
          profile: { ...input.profile, maxOutputTokens: 0 },
        };
      },
      "invalid_contract",
    ],
  ];

  for (const [name, makeInput, code, privateCanary] of rejectionCases) {
    it(`rejects ${name} with a typed paths-only error`, () => {
      expectWireFailure(makeInput(), code, privateCanary);
    });
  }
});

describe("conversation runtime CASE wire", () => {
  it.each([
    ["Personal", personalWireInput],
    ["Shared", sharedWireInput],
  ] as const)(
    "carries a typed %s CaseBrief only inside runtime context",
    (_name, makeInput) => {
      const base = makeInput();
      const caseBrief = caseBriefFor(base);
      const request = buildConversationResponseRequest(
        wireInputWithCaseBrief(base, caseBrief),
      );
      const items = request.input as unknown as Array<Record<string, unknown>>;
      const envelope = JSON.parse(String(items[0]?.content)) as Record<
        string,
        unknown
      >;

      expect(conversationWireRevision).toBe("openai_conversation_wire/2");
      expect(request).not.toHaveProperty("conversationWireRevision");
      expect(envelope.kind).toBe("runtime_context");
      expect((envelope.blocks as Record<string, unknown>).caseBrief).toEqual(
        caseBrief,
      );
      expect((envelope.blocks as Record<string, unknown>).memories).toEqual([]);
      expect(request.instructions).not.toContain("case-");
    },
  );

  it("projects opted-in Shared CaseBrief into participant-safe runtime context for count and reply", () => {
    const base = sharedSpeakerProjectionInput();
    const firstHuman = base.snapshot.messages.find(
      (message) => message.role === "user" && message.speakerId === "person-1",
    );
    const secondHuman = base.snapshot.messages.find(
      (message) => message.role === "user" && message.speakerId === "person-2",
    );
    if (
      firstHuman === undefined ||
      firstHuman.sourceRef === null ||
      secondHuman === undefined ||
      secondHuman.sourceRef === null
    ) {
      throw new Error("Expected two participant-authored Shared sources.");
    }
    const firstSourceRef = firstHuman.sourceRef;
    const secondSourceRef = secondHuman.sourceRef;
    const roomSourceRefs = base.snapshot.messages.flatMap((message) =>
      message.sourceRef === null ? [] : [message.sourceRef],
    );
    const scopedBase: ConversationRequestInput = {
      ...base,
      scope: {
        ...base.scope,
        dependencyRefs: roomSourceRefs,
      },
      snapshot: {
        ...base.snapshot,
        dependencies: roomSourceRefs,
      },
    };

    const fixtureBrief = caseBriefFor(scopedBase);
    const fixtureIssue = fixtureBrief.issues[0];
    const fixtureQuestion = fixtureBrief.openQuestions[0];
    const fixtureProgress = fixtureBrief.progress[0];
    const fixtureHypothesis = fixtureIssue?.hypotheses[0];
    if (
      fixtureIssue === undefined ||
      fixtureQuestion === undefined ||
      fixtureProgress === undefined ||
      fixtureHypothesis === undefined
    ) {
      throw new Error("Expected the typed Shared CaseBrief fixture.");
    }

    const brief: CaseBrief = {
      ...fixtureBrief,
      issues: [
        {
          ...fixtureIssue,
          sourceRefs: [firstSourceRef, secondSourceRef],
          perspectives: [
            {
              actorId: "person-1",
              statement: "Quiet seating matters to me.",
              sourceRefs: [firstSourceRef],
            },
            {
              actorId: "person-2",
              statement: "Room to move matters to me.",
              sourceRefs: [secondSourceRef],
            },
          ],
          hypotheses: [
            {
              ...fixtureHypothesis,
              statement: "The room choice may be the main constraint.",
              uncertainty: "tentative",
              sourceRefs: [firstSourceRef, secondSourceRef],
            },
            {
              ...fixtureHypothesis,
              id: "hypothesis-without-evidence",
              statement: "An ungrounded possibility stays server-side.",
              sourceRefs: [],
            },
          ],
        },
      ],
      openQuestions: [
        {
          ...fixtureQuestion,
          text: "Which room works for both participants?",
          sourceRefs: [secondSourceRef],
        },
        {
          ...fixtureQuestion,
          id: "question-without-evidence",
          text: "An ungrounded question stays server-side.",
          sourceRefs: [],
        },
      ],
      progress: [
        {
          ...fixtureProgress,
          description: "Both preferences are recorded; no choice is confirmed.",
          sourceRefs: [firstSourceRef, secondSourceRef],
        },
        {
          ...fixtureProgress,
          id: "progress-without-evidence",
          description: "Ungrounded progress stays server-side.",
          sourceRefs: [],
        },
      ],
    };
    const withoutCaseCapability = wireInputWithCaseBrief(scopedBase, brief);
    const withCaseCapability = (
      input: ConversationRequestInput,
    ): ConversationRequestInput => ({
      ...input,
      policy: {
        ...input.policy,
        sharedCaseBriefProjection: "case_brief_room_participants_v1",
      },
    });
    const optedIn = withCaseCapability(withoutCaseCapability);

    const request = buildConversationResponseRequest(optedIn);
    const requestItems = request.input as unknown as Array<
      Record<string, unknown>
    >;
    const replyEnvelope = parseMessageContent(requestItems[0]!);
    const replyBlocks = replyEnvelope.blocks as Record<string, unknown>;
    const replyCase = replyBlocks.caseBrief;
    const firstRef = {
      sourceId: firstSourceRef.sourceId,
      revision: firstSourceRef.revision,
    };
    const secondRef = {
      sourceId: secondSourceRef.sourceId,
      revision: secondSourceRef.revision,
    };
    const expectedCase = {
      revision: "8",
      issues: [
        {
          id: "issue-1",
          summary: "case-summary-canary",
          status: "open",
          perspectives: [
            {
              speakerId: "participant_a",
              text: "Quiet seating matters to me.",
              sourceRefs: [firstRef],
            },
            {
              speakerId: "participant_b",
              text: "Room to move matters to me.",
              sourceRefs: [secondRef],
            },
          ],
          hypotheses: [
            {
              id: "hypothesis-1",
              statement: "The room choice may be the main constraint.",
              uncertainty: "tentative",
              sourceRefs: [firstRef, secondRef],
            },
          ],
          sourceRefs: [firstRef, secondRef],
          supersedes: [],
        },
      ],
      openQuestions: [
        {
          id: "question-1",
          text: "Which room works for both participants?",
          askedBy: "assistant",
          sourceRefs: [secondRef],
          status: "unanswered",
        },
      ],
      progress: [
        {
          id: "progress-1",
          description: "Both preferences are recorded; no choice is confirmed.",
          sourceRefs: [firstRef, secondRef],
          status: "proposed",
        },
      ],
    };

    expect(replyCase).toEqual(expectedCase);
    const serializedCase = JSON.stringify(replyCase);
    for (const privateIdentity of [
      "person-1",
      "person-2",
      base.turn.threadId,
      base.scope.relationshipId,
      base.scope.scopeDigest,
      "actorId",
      "threadId",
      "epoch",
      "throughSeq",
      "relationshipId",
      "eligibilityRevision",
      "scopeDigest",
      '"author"',
    ]) {
      expect(serializedCase).not.toContain(privateIdentity);
    }

    const countRequest = buildConversationInputCountProjection(
      createInitialConversationRequestPreview(request),
    ).request;
    expect(countRequest.input).toEqual(request.input);
    const countItems = countRequest.input as unknown as Array<
      Record<string, unknown>
    >;
    const countEnvelope = parseMessageContent(countItems[0]!);
    expect((countEnvelope.blocks as Record<string, unknown>).caseBrief).toEqual(
      expectedCase,
    );

    expectWireFailure(withoutCaseCapability, "invalid_contract");
    expectWireFailure(
      {
        ...optedIn,
        policy: { ...optedIn.policy, sharedSpeakerProjection: undefined },
      },
      "invalid_contract",
    );

    const wrongAuthorBrief: CaseBrief = {
      ...brief,
      issues: brief.issues.map((issue) => ({
        ...issue,
        perspectives: issue.perspectives.map((perspective) =>
          perspective.actorId === "person-1"
            ? { ...perspective, sourceRefs: [secondSourceRef] }
            : perspective,
        ),
      })),
    };
    const wrongAuthorError = expectWireFailure(
      withCaseCapability(wireInputWithCaseBrief(scopedBase, wrongAuthorBrief)),
      "invalid_contract",
    );
    expect(wrongAuthorError).toMatchObject({
      paths: [
        [
          "snapshot",
          "blocks",
          "caseBrief",
          "issues",
          0,
          "perspectives",
          0,
          "sourceRefs",
          0,
        ],
      ],
    });

    const assistantSource = base.snapshot.messages.find(
      (message) => message.role === "assistant" && message.sourceRef !== null,
    )?.sourceRef;
    if (assistantSource === null || assistantSource === undefined) {
      throw new Error("Expected a nonhuman Shared source for rejection.");
    }
    const nonhumanBrief: CaseBrief = {
      ...brief,
      progress: brief.progress.map((progress) => ({
        ...progress,
        sourceRefs: [assistantSource],
      })),
    };
    const nonhumanError = expectWireFailure(
      withCaseCapability(wireInputWithCaseBrief(scopedBase, nonhumanBrief)),
      "invalid_contract",
    );
    expect(nonhumanError).toMatchObject({
      paths: [
        ["snapshot", "blocks", "caseBrief", "progress", 0, "sourceRefs", 0],
      ],
    });

    const crossRoomSource = {
      ...firstSourceRef,
      threadId: "another-room-thread",
      sourceId: "another-room-source",
    };
    const crossRoomBrief: CaseBrief = {
      ...brief,
      progress: brief.progress.map((progress) => ({
        ...progress,
        sourceRefs: [crossRoomSource],
      })),
    };
    const scopeWithCrossRoomDependency = {
      ...scopedBase,
      scope: {
        ...scopedBase.scope,
        dependencyRefs: [...scopedBase.scope.dependencyRefs, crossRoomSource],
      },
    };
    const crossRoomError = expectWireFailure(
      withCaseCapability(
        wireInputWithCaseBrief(scopeWithCrossRoomDependency, crossRoomBrief),
      ),
      "invalid_contract",
    );
    expect(crossRoomError).toMatchObject({
      paths: [
        ["snapshot", "blocks", "caseBrief", "progress", 0, "sourceRefs", 0],
      ],
    });

    const personal = personalWireInput();
    const personalBriefInput = wireInputWithCaseBrief(
      personal,
      caseBriefFor(personal),
    );
    expectWireFailure(
      withCaseCapability(personalBriefInput),
      "invalid_contract",
    );
  });

  it("allows an empty CaseBrief without inventing issue data", () => {
    const base = personalWireInput();
    const caseBrief = {
      ...caseBriefFor(base),
      issues: [],
      openQuestions: [],
      progress: [],
    };
    const request = buildConversationResponseRequest(
      wireInputWithCaseBrief(base, caseBrief),
    );
    const items = request.input as unknown as Array<Record<string, unknown>>;
    const envelope = JSON.parse(String(items[0]?.content)) as Record<
      string,
      unknown
    >;
    expect((envelope.blocks as Record<string, unknown>).caseBrief).toEqual(
      caseBrief,
    );
  });

  it.each([
    [
      "wrong thread",
      (caseBrief: CaseBrief) => ({ ...caseBrief, threadId: "another-thread" }),
    ],
    ["wrong epoch", (caseBrief: CaseBrief) => ({ ...caseBrief, epoch: "3" })],
    [
      "watermark beyond the read",
      (caseBrief: CaseBrief) => ({ ...caseBrief, throughSeq: "7" }),
    ],
    [
      "same-thread source newer than its CASE watermark",
      (caseBrief: CaseBrief) => ({ ...caseBrief, throughSeq: "0" }),
    ],
    [
      "perspective from a nonparticipant",
      (caseBrief: CaseBrief) => ({
        ...caseBrief,
        issues: [
          {
            ...caseBrief.issues[0]!,
            perspectives: [
              {
                ...caseBrief.issues[0]!.perspectives[0]!,
                actorId: "person-outside-turn",
              },
            ],
          },
        ],
      }),
    ],
    [
      "source with the same id but unknown revision",
      (caseBrief: CaseBrief) => ({
        ...caseBrief,
        issues: [
          {
            ...caseBrief.issues[0]!,
            sourceRefs: [
              { ...caseBrief.issues[0]!.sourceRefs[0]!, revision: "2" },
            ],
          },
        ],
      }),
    ],
  ] as const)("rejects CASE with %s", (_name, update) => {
    expectWireFailure(withPersonalCaseBrief(update), "invalid_contract");
  });

  it("keeps Memory empty and reports an unsupported CASE schema version by path", () => {
    const base = personalWireInput();
    const caseBrief = {
      ...caseBriefFor(base),
      schemaVersion: "case/2",
    } as unknown as CaseBrief;
    const input = wireInputWithCaseBrief(base, caseBrief);
    expectWireFailure(input, "unsupported_version");
  });

  it("does not compare a scope-approved cross-thread source sequence to the CASE watermark", () => {
    const base = personalWireInput();
    const currentSource = base.snapshot.messages.find(
      (message) => message.sourceRef !== null,
    )?.sourceRef;
    if (!currentSource)
      throw new Error("Wire fixture requires a source reference.");
    const crossThreadSource = {
      ...currentSource,
      threadId: "evidence-thread-2",
      sourceId: "evidence-source-2",
      seq: "9007199254740993",
    };
    const caseBrief = {
      ...caseBriefFor(base),
      throughSeq: "0",
      issues: [],
      openQuestions: [
        {
          id: "question-cross-thread",
          text: "A separately scoped evidence source.",
          askedBy: "assistant" as const,
          sourceRefs: [crossThreadSource],
          status: "unanswered" as const,
        },
      ],
      progress: [],
    };
    const scopedInput = {
      ...base,
      scope: {
        ...base.scope,
        dependencyRefs: [...base.scope.dependencyRefs, crossThreadSource],
      },
    };
    const request = buildConversationResponseRequest(
      wireInputWithCaseBrief(scopedInput, caseBrief),
    );
    const items = request.input as unknown as Array<Record<string, unknown>>;
    const envelope = JSON.parse(String(items[0]?.content)) as Record<
      string,
      unknown
    >;
    const carriedCase = (envelope.blocks as Record<string, unknown>)
      .caseBrief as CaseBrief;
    expect(carriedCase.openQuestions[0]?.sourceRefs).toEqual([
      crossThreadSource,
    ]);
  });
});
