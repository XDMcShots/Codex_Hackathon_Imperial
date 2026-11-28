import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

import {
  contextSnapshotSchema,
  type ContextSnapshot,
} from "@/server/ai/conversation-runtime/contracts/context";

type CanonicalMessage = ContextSnapshot["messages"][number];
type OpenClawMessageEntry = Extract<OpenClawSessionEntry, { type: "message" }>;

export type OpenClawTranscriptUserMessage = Readonly<{
  role: "user";
  content: string;
  timestamp: number;
  __openclaw: Readonly<{ senderId: string }>;
}>;

export type OpenClawTextContentBlock = Readonly<{
  type: "text";
  text: string;
}>;

export type OpenClawTranscriptAssistantMessage = Readonly<{
  role: "assistant";
  content: readonly OpenClawTextContentBlock[];
  api: "openai-responses";
  provider: "openclaw";
  model: "emorapy-canonical-transcript";
  usage: Readonly<{
    input: 0;
    output: 0;
    cacheRead: 0;
    cacheWrite: 0;
    totalTokens: 0;
    cost: Readonly<{
      input: 0;
      output: 0;
      cacheRead: 0;
      cacheWrite: 0;
      total: 0;
    }>;
    usageReport: Readonly<{ state: "unavailable" }>;
  }>;
  stopReason: "stop";
  timestamp: number;
}>;

export type OpenClawSessionMessage =
  | OpenClawTranscriptUserMessage
  | OpenClawTranscriptAssistantMessage
  | Readonly<{
      role: "compactionSummary";
      summary: string;
      tokensBefore: 0;
      timestamp: number;
    }>;

export type OpenClawSessionEntry =
  | Readonly<{
      id: string;
      parentId: string | null;
      type: "message";
      timestamp: string;
      message:
        OpenClawTranscriptUserMessage | OpenClawTranscriptAssistantMessage;
    }>
  | Readonly<{
      id: string;
      parentId: null;
      type: "compaction";
      timestamp: string;
      summary: string;
      tokensBefore: 0;
      firstKeptEntryId: string;
    }>;

export type OpenClawSessionProjection = Readonly<{
  entries: readonly OpenClawSessionEntry[];
  context: Readonly<{
    messages: readonly OpenClawSessionMessage[];
    thinkingLevel: "off";
    model: null;
  }>;
}>;

export class OpenClawSessionProjectionError extends Error {
  readonly code = "projection_failed" as const;

  constructor() {
    super("projection_failed");
    this.name = "OpenClawSessionProjectionError";
  }
}

const projectorInputSchema = z
  .object({
    checkpoint: contextSnapshotSchema.shape.checkpoint,
    messages: contextSnapshotSchema.shape.messages,
    assembledAt: z.string().datetime({ offset: false }),
  })
  .strict();

type BuildSessionContext = (
  entries: readonly OpenClawSessionEntry[],
) => unknown;

let buildSessionContextPromise: Promise<BuildSessionContext> | null = null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return value;
  }
  Object.freeze(value);
  if (Array.isArray(value)) {
    for (const child of value) deepFreeze(child);
  } else {
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
}

async function loadBuildSessionContext(): Promise<BuildSessionContext> {
  if (buildSessionContextPromise !== null) return buildSessionContextPromise;
  buildSessionContextPromise = (async () => {
    const moduleValue: unknown =
      await import("@/server/ai/conversation-runtime/upstream-v2/openclaw-core.mjs");
    if (
      !isRecord(moduleValue) ||
      typeof moduleValue.buildSessionContext !== "function"
    ) {
      throw new OpenClawSessionProjectionError();
    }
    return moduleValue.buildSessionContext as BuildSessionContext;
  })();
  return buildSessionContextPromise;
}

function fail(): never {
  throw new OpenClawSessionProjectionError();
}

function transcriptEntryId(
  kind: "checkpoint" | "message",
  identity: readonly string[],
): string {
  return `${kind}:${JSON.stringify(identity)}`;
}

function canonicalTailMessage(
  message: CanonicalMessage,
): OpenClawTranscriptUserMessage | OpenClawTranscriptAssistantMessage {
  const sourceRef = message.sourceRef;
  if (
    sourceRef === null ||
    message.id !== sourceRef.sourceId ||
    message.toolCalls.length !== 0 ||
    message.toolCallId !== null
  ) {
    return fail();
  }

  if (
    message.role === "user" &&
    sourceRef.author.kind === "human" &&
    typeof sourceRef.author.actorId === "string" &&
    message.speakerId === sourceRef.author.actorId
  ) {
    return {
      role: "user",
      content: message.content,
      timestamp: 0,
      __openclaw: { senderId: sourceRef.author.actorId },
    };
  }

  if (
    message.role === "assistant" &&
    sourceRef.author.kind === "assistant" &&
    sourceRef.author.actorId === null &&
    message.speakerId === null
  ) {
    return {
      role: "assistant",
      content: [{ type: "text", text: message.content }],
      api: "openai-responses",
      provider: "openclaw",
      model: "emorapy-canonical-transcript",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          total: 0,
        },
        usageReport: { state: "unavailable" },
      },
      stopReason: "stop",
      timestamp: 0,
    };
  }

  return fail();
}

function validateCanonicalInputs(
  checkpoint: ContextSnapshot["checkpoint"],
  messages: readonly CanonicalMessage[],
): void {
  if (messages.length === 0) return fail();
  if (
    checkpoint !== null &&
    (checkpoint.quality !== "complete" ||
      checkpoint.gaps.length !== 0 ||
      checkpoint.sourceRefs.length === 0)
  ) {
    return fail();
  }

  const checkpointRefs = checkpoint?.sourceRefs ?? [];
  const checkpointThrough =
    checkpoint === null ? null : BigInt(checkpoint.throughSeq);
  const allRefs = [
    ...checkpointRefs,
    ...messages.map((message) => message.sourceRef!),
  ];
  let previousSeq = -1n;
  const sourceIds = new Set<string>();

  for (const [index, sourceRef] of allRefs.entries()) {
    const seq = BigInt(sourceRef.seq);
    if (
      sourceRef.author.kind === "tool" ||
      sourceIds.has(sourceRef.sourceId) ||
      seq <= previousSeq ||
      (index < checkpointRefs.length &&
        checkpointThrough !== null &&
        seq > checkpointThrough) ||
      (index >= checkpointRefs.length &&
        checkpointThrough !== null &&
        seq <= checkpointThrough)
    ) {
      return fail();
    }
    sourceIds.add(sourceRef.sourceId);
    previousSeq = seq;
  }

  const threadId = allRefs[0]?.threadId;
  if (
    threadId === undefined ||
    allRefs.some((ref) => ref.threadId !== threadId)
  ) {
    return fail();
  }
}

function createEntries(
  checkpoint: ContextSnapshot["checkpoint"],
  messages: readonly CanonicalMessage[],
  assembledAt: string,
  timestampMs: number,
): readonly OpenClawSessionEntry[] {
  const projectedMessages = messages
    .map(canonicalTailMessage)
    .map((message) => ({
      ...message,
      timestamp: timestampMs,
    }));
  const messageEntries: OpenClawMessageEntry[] = [];
  let parentId: string | null = null;

  for (const [index, message] of messages.entries()) {
    const sourceRef = message.sourceRef!;
    const entryId = transcriptEntryId("message", [
      sourceRef.threadId,
      sourceRef.sourceId,
      sourceRef.revision,
      sourceRef.seq,
    ]);
    const entry: OpenClawSessionEntry = {
      id: entryId,
      parentId,
      type: "message",
      timestamp: assembledAt,
      message: projectedMessages[index]!,
    };
    messageEntries.push(entry);
    parentId = entryId;
  }

  if (checkpoint === null) return messageEntries;
  const firstMessage = messageEntries[0];
  if (firstMessage === undefined) return fail();
  const checkpointId = transcriptEntryId("checkpoint", [
    checkpoint.id,
    checkpoint.revision,
    checkpoint.throughSeq,
  ]);
  const checkpointEntry: OpenClawSessionEntry = {
    id: checkpointId,
    parentId: null,
    type: "compaction",
    timestamp: assembledAt,
    summary: checkpoint.summary,
    tokensBefore: 0,
    firstKeptEntryId: firstMessage.id,
  };
  const linkedMessages = messageEntries.map((entry, index) =>
    index === 0 ? { ...entry, parentId: checkpointId } : entry,
  );
  return [checkpointEntry, ...linkedMessages];
}

function expectedCoreMessages(
  checkpoint: ContextSnapshot["checkpoint"],
  entries: readonly OpenClawSessionEntry[],
): readonly OpenClawSessionMessage[] {
  const result: OpenClawSessionMessage[] = [];
  for (const entry of entries) {
    if (entry.type === "compaction") {
      result.push({
        role: "compactionSummary",
        summary: entry.summary,
        tokensBefore: 0,
        timestamp: Date.parse(entry.timestamp),
      });
    } else {
      result.push(entry.message);
    }
  }
  if (
    checkpoint === null &&
    result.some((message) => message.role === "compactionSummary")
  ) {
    return fail();
  }
  return result;
}

export async function projectOpenClawSession(
  untrustedInput: unknown,
): Promise<OpenClawSessionProjection> {
  let capturedInput: unknown;
  try {
    capturedInput = structuredClone(untrustedInput);
  } catch {
    return fail();
  }
  const parsed = projectorInputSchema.safeParse(capturedInput);
  if (!parsed.success) return fail();
  const input = parsed.data;
  try {
    validateCanonicalInputs(input.checkpoint, input.messages);
    const timestamp = Date.parse(input.assembledAt);
    if (!Number.isSafeInteger(timestamp) || timestamp < 0) return fail();

    const entries = createEntries(
      input.checkpoint,
      input.messages,
      input.assembledAt,
      timestamp,
    );
    const buildSessionContext = await loadBuildSessionContext();
    const projected: unknown = buildSessionContext(structuredClone(entries));
    const expectedMessages = expectedCoreMessages(input.checkpoint, entries);
    if (
      !isRecord(projected) ||
      !Array.isArray(projected.messages) ||
      projected.thinkingLevel !== "off" ||
      projected.model !== null ||
      !isDeepStrictEqual(projected.messages, expectedMessages)
    ) {
      return fail();
    }

    return deepFreeze(
      structuredClone({
        entries,
        context: {
          messages: projected.messages as OpenClawSessionMessage[],
          thinkingLevel: "off" as const,
          model: null,
        },
      }),
    );
  } catch {
    return fail();
  }
}
