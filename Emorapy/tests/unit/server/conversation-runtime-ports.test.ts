import { describe, expect, it } from "vitest";

import {
  invalidationSchema,
  scopeRevalidationResultSchema,
} from "@/server/ai/conversation-runtime/contracts/invalidation";
import {
  readSourceArgumentsSchema,
  searchHistoryArgumentsSchema,
  toolResultSchema,
  type ScopedReadServerContext,
  type ScopedReadTools,
  type SearchHistoryArguments,
  type ToolResult,
} from "@/server/ai/conversation-runtime/contracts/read-tools";
import { toolCallSchema } from "@/server/ai/conversation-runtime/contracts/context";
import type {
  ScopeRevalidationInput,
  ScopeRevalidationPort,
  ScopeRevalidationResult,
} from "@/server/ai/conversation-runtime/contracts/invalidation";
import type { SourceRef } from "@/server/ai/conversation-runtime/contracts/turn";
import { personalWireInput } from "../../fixtures/conversation-runtime/wire";

const sourceRef = {
  threadId: "thread-1",
  sourceId: "source-1",
  revision: "12",
  seq: "99",
  author: { kind: "human", actorId: "person-1" },
  eligibilityRevision: "4",
} satisfies SourceRef;

function validToolResult() {
  return {
    callId: "call-1",
    status: "ok" as const,
    items: [
      {
        ref: sourceRef,
        text: "A bounded source excerpt.",
        isExcerpt: true,
        nextCursor: null,
      },
    ],
    nextCursor: null,
    truncated: false,
    reason: null,
  };
}

function validInvalidation() {
  return {
    schemaVersion: "invalidate/1",
    id: "invalidation-1",
    threadId: "thread-1",
    reason: "source_withdrawn",
    changedRefs: [sourceRef],
    oldRevision: "12",
    newRevision: "13",
    occurredAt: "2024-02-29T23:59:59.123Z",
  };
}

function typedReadToolsConsumer(
  tools: ScopedReadTools,
  arguments_: SearchHistoryArguments,
  server: ScopedReadServerContext,
): Promise<ToolResult> {
  const invoke: ScopedReadTools["searchHistory"] = tools.searchHistory;
  return invoke(arguments_, server);
}

function typedRevalidationConsumer(
  port: ScopeRevalidationPort,
  input: ScopeRevalidationInput,
): Promise<ScopeRevalidationResult> {
  return port.revalidate(input);
}

describe("conversation runtime C4 read-tool contracts", () => {
  it("requires a server-bound call id in the scoped read context", () => {
    const conversation = personalWireInput();
    const serverContext: ScopedReadServerContext = {
      turn: conversation.turn,
      scope: conversation.scope,
      attemptId: "attempt-1",
      callId: "call-1",
    };
    expect(serverContext.callId).toBe("call-1");
  });

  it("accepts only the wire-defined strict argument shapes", () => {
    expect(
      searchHistoryArgumentsSchema.safeParse({
        query: "earlier suggestion",
        cursor: null,
      }).success,
    ).toBe(true);
    expect(
      readSourceArgumentsSchema.safeParse({
        sourceId: "source-1",
        revision: "9007199254740993",
        cursor: "cursor-1",
      }).success,
    ).toBe(true);

    for (const value of [
      { query: "history", cursor: null, ownerId: "model-chosen-owner" },
      { query: "", cursor: null },
      { query: "history" },
    ]) {
      expect(searchHistoryArgumentsSchema.safeParse(value).success).toBe(false);
    }
    for (const value of [
      { sourceId: "source-1", revision: "01", cursor: null },
      { sourceId: "", revision: null, cursor: null },
      {
        sourceId: "source-1",
        revision: null,
        cursor: null,
        threadId: "room-1",
      },
      { sourceId: "source-1", revision: null },
    ]) {
      expect(readSourceArgumentsSchema.safeParse(value).success).toBe(false);
    }
  });

  it("reuses the context-owned ToolCall schema without widening its envelope", () => {
    const call = {
      callId: "call-1",
      operationId: "operation-1",
      attemptId: "attempt-1",
      name: "search_history",
      arguments: { query: "earlier suggestion", cursor: null },
      scopeDigest: "a".repeat(64),
    };
    expect(toolCallSchema.safeParse(call).success).toBe(true);
    expect(
      toolCallSchema.safeParse({ ...call, threadId: "model-selected-room" })
        .success,
    ).toBe(false);
  });

  it("accepts successful and empty results while retaining all C4 fields", () => {
    expect(toolResultSchema.safeParse(validToolResult()).success).toBe(true);
    expect(
      toolResultSchema.safeParse({
        callId: "call-1",
        status: "empty",
        items: [],
        nextCursor: null,
        truncated: false,
        reason: null,
      }).success,
    ).toBe(true);
    expect(
      toolResultSchema.safeParse({
        callId: "call-1",
        status: "not_available",
        items: [],
        nextCursor: null,
        truncated: false,
        reason: "source_unavailable",
      }).success,
    ).toBe(true);
  });

  it("rejects failed results that carry withdrawn text or lack a reason", () => {
    expect(
      toolResultSchema.safeParse({
        ...validToolResult(),
        status: "stale",
        reason: "source_changed",
      }).success,
    ).toBe(false);
    expect(
      toolResultSchema.safeParse({
        callId: "call-1",
        status: "error",
        items: [],
        nextCursor: null,
        truncated: false,
        reason: null,
      }).success,
    ).toBe(false);
    expect(
      toolResultSchema.safeParse({
        ...validToolResult(),
        privateDebugText: "must-not-be-a-contract-field",
      }).success,
    ).toBe(false);
  });

  it("requires truncation whenever a result or item exposes a next cursor", () => {
    expect(
      toolResultSchema.safeParse({
        ...validToolResult(),
        nextCursor: "cursor-2",
      }).success,
    ).toBe(false);
    expect(
      toolResultSchema.safeParse({
        ...validToolResult(),
        items: [{ ...validToolResult().items[0], nextCursor: "cursor-2" }],
      }).success,
    ).toBe(false);
    expect(
      toolResultSchema.safeParse({
        ...validToolResult(),
        nextCursor: "cursor-2",
        truncated: true,
      }).success,
    ).toBe(true);
  });
});

describe("conversation runtime C7 invalidation and revalidation contracts", () => {
  it("accepts the exact invalidation shape with canonical revisions and UTC time", () => {
    expect(invalidationSchema.safeParse(validInvalidation()).success).toBe(
      true,
    );
  });

  it("rejects unknown versions/reasons, noncanonical revisions, and invalid timestamps", () => {
    const base = validInvalidation();
    const candidates = [
      { ...base, schemaVersion: "invalidate/2" },
      { ...base, reason: "unknown_reason" },
      { ...base, oldRevision: "013" },
      { ...base, newRevision: "-1" },
      { ...base, occurredAt: "2025-02-29T10:00:00Z" },
      { ...base, occurredAt: "2024-02-29T10:00:00+00:00" },
      { ...base, extra: "not-in-contract" },
    ];
    for (const candidate of candidates) {
      expect(invalidationSchema.safeParse(candidate).success).toBe(false);
    }
  });

  it("accepts the three revalidation outcomes and requires a machine reason when unavailable", () => {
    expect(
      scopeRevalidationResultSchema.safeParse({
        status: "unchanged",
        scopeDigest: "b".repeat(64),
      }).success,
    ).toBe(true);
    expect(
      scopeRevalidationResultSchema.safeParse({
        status: "changed",
        invalidation: validInvalidation(),
      }).success,
    ).toBe(true);
    expect(
      scopeRevalidationResultSchema.safeParse({
        status: "unavailable",
        reason: "scope_store_unavailable",
      }).success,
    ).toBe(true);
    for (const value of [
      { status: "unavailable", reason: "The database is unavailable" },
      { status: "unavailable", reason: "" },
      {
        status: "unchanged",
        scopeDigest: "not-a-digest",
        commitTicket: "fake-cas",
      },
      { status: "changed", invalidation: validInvalidation(), extra: true },
    ]) {
      expect(scopeRevalidationResultSchema.safeParse(value).success).toBe(
        false,
      );
    }
  });

  it("exposes typed read and revalidation port signatures without an executor", () => {
    expect(typedReadToolsConsumer).toBeTypeOf("function");
    expect(typedRevalidationConsumer).toBeTypeOf("function");
  });
});
