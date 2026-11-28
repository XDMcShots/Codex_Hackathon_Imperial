import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import { assessCanonicalSourceView } from "@/server/ai/conversation-runtime/canonical-source-reader";
import {
  readSourceArgumentsSchema,
  searchHistoryArgumentsSchema,
  toolResultSchema,
  type ReadSourceArguments,
  type ScopedReadTools,
  type SearchHistoryArguments,
  type ToolResult,
  type ToolResultItem,
} from "@/server/ai/conversation-runtime/contracts/read-tools";
import {
  scopeProjectionSchema,
  type ScopeProjection,
} from "@/server/ai/conversation-runtime/contracts/context";
import {
  canonicalSourceInspectResultSchema,
  canonicalSourceReadContentsResultSchema,
  type CanonicalSourceReadPort,
} from "@/server/ai/conversation-runtime/contracts/source-access";
import {
  turnIdentitySchema,
  type SourceRef,
  type TurnIdentity,
} from "@/server/ai/conversation-runtime/contracts/turn";

const idSchema = z.string().refine((value) => value.trim().length > 0);
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const positiveSafeIntegerSchema = z
  .number()
  .int()
  .positive()
  .refine(Number.isSafeInteger);
const nonnegativeSafeIntegerSchema = z
  .number()
  .int()
  .nonnegative()
  .refine(Number.isSafeInteger);

const readStampSchema = z
  .object({
    viewDigest: digestSchema,
    readThroughSeq: z.string().regex(/^(0|[1-9][0-9]*)$/),
  })
  .strict();

const limitsSchema = z
  .object({
    scanPageSources: positiveSafeIntegerSchema,
    maxSearchResults: positiveSafeIntegerSchema,
    excerptCodePoints: positiveSafeIntegerSchema,
    readPageCodePoints: positiveSafeIntegerSchema,
    maxQueryCodePoints: positiveSafeIntegerSchema,
    maxCursorBytes: positiveSafeIntegerSchema,
  })
  .strict();

const serverContextSchema = z
  .object({
    turn: turnIdentitySchema,
    scope: scopeProjectionSchema,
    attemptId: idSchema,
    callId: idSchema,
  })
  .strict();

const readCursorSchema = z
  .object({
    version: z.literal(1),
    kind: z.literal("read"),
    binding: digestSchema,
    source: digestSchema,
    offset: nonnegativeSafeIntegerSchema,
  })
  .strict();

const searchCursorSchema = z
  .object({
    version: z.literal(1),
    kind: z.literal("search"),
    binding: digestSchema,
    query: digestSchema,
    index: nonnegativeSafeIntegerSchema,
  })
  .strict();

const cursorSchema = z.discriminatedUnion("kind", [
  readCursorSchema,
  searchCursorSchema,
]);

type Cursor = z.infer<typeof cursorSchema>;

export type ScopedConversationReadToolLimits = z.infer<typeof limitsSchema>;

export type CreateScopedConversationReadToolsOptions = Readonly<{
  sourcePort: CanonicalSourceReadPort;
  principalId: string;
  turn: TurnIdentity;
  scope: ScopeProjection;
  readStamp: Readonly<{ viewDigest: string; readThroughSeq: string }>;
  limits: ScopedConversationReadToolLimits;
}>;

export class ScopedReadToolsConfigurationError extends Error {
  constructor() {
    super("Invalid scoped conversation read tools configuration.");
    this.name = "ScopedReadToolsConfigurationError";
  }
}

type Failure = Readonly<{
  status: Extract<
    ToolResult["status"],
    "not_available" | "stale" | "budget_exhausted" | "error"
  >;
  reason: string;
}>;

type FreshView =
  Readonly<{ status: "ready"; refs: readonly SourceRef[] }> | Failure;

type DecodedCursor = Readonly<{ status: "ready"; value: Cursor }> | Failure;

function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value;
  if (!Object.isFrozen(value)) Object.freeze(value);
  if (Array.isArray(value)) {
    for (const child of value) deepFreeze(child);
  } else {
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function canonicalJson(value: unknown): string {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Invalid canonical number.");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  throw new Error("Invalid canonical value.");
}

function digest(value: unknown): string {
  return createHash("sha256")
    .update(canonicalJson(value), "utf8")
    .digest("hex");
}

function scopeForCursorBinding(scope: ScopeProjection): unknown {
  return Object.fromEntries(
    Object.entries(scope).filter(([key]) => key !== "scopeId"),
  );
}

function fail(status: Failure["status"], reason: string): Failure {
  return Object.freeze({ status, reason });
}

function result(
  callId: string,
  status: ToolResult["status"],
  items: readonly ToolResultItem[] = [],
  nextCursor: string | null = null,
  truncated = false,
  reason: string | null = null,
): ToolResult {
  const parsed = toolResultSchema.safeParse({
    callId,
    status,
    items: [...items],
    nextCursor,
    truncated,
    reason,
  });
  if (parsed.success) return deepFreeze(parsed.data);
  return deepFreeze({
    callId,
    status: "error",
    items: [],
    nextCursor: null,
    truncated: false,
    reason: "invalid_result",
  });
}

function failureResult(callId: string, failure: Failure): ToolResult {
  return result(callId, failure.status, [], null, false, failure.reason);
}

function validFactoryScope(
  principalId: string,
  turn: TurnIdentity,
  scope: ScopeProjection,
  readStamp: z.infer<typeof readStampSchema>,
): boolean {
  const participants = [...turn.participants].sort();
  return (
    principalId === turn.actorId &&
    readStamp.readThroughSeq === turn.readThroughSeq &&
    scope.result === "allowed" &&
    scope.purpose === "conversation" &&
    scope.threadId === turn.threadId &&
    scope.epoch === turn.epoch &&
    (turn.mode === "personal"
      ? scope.relationshipId === null
      : scope.relationshipId !== null) &&
    isDeepStrictEqual(scope.audience, participants) &&
    scope.authorityRevisions.membership === turn.authority.membershipRevision &&
    scope.authorityRevisions.eligibility ===
      turn.authority.eligibilityRevision &&
    scope.dependencyRefs.some((ref) =>
      isDeepStrictEqual(ref, turn.trigger.source),
    ) &&
    scope.dependencyRefs.every((ref) => ref.threadId === turn.threadId)
  );
}

function captureServerContext(
  untrusted: unknown,
  capturedTurn: TurnIdentity,
  capturedScope: ScopeProjection,
  callIdFallback = "invalid-call",
):
  | Readonly<{ status: "ready"; callId: string }>
  | Readonly<{ status: "invalid"; callId: string }> {
  let captured: unknown;
  try {
    captured = structuredClone(untrusted);
  } catch {
    return { status: "invalid", callId: callIdFallback };
  }
  let parsed: ReturnType<typeof serverContextSchema.safeParse>;
  try {
    parsed = serverContextSchema.safeParse(captured);
  } catch {
    return { status: "invalid", callId: callIdFallback };
  }
  if (!parsed.success) {
    const candidateCallId = isRecord(captured) ? captured.callId : undefined;
    return {
      status: "invalid",
      callId:
        typeof candidateCallId === "string" && candidateCallId.trim().length > 0
          ? candidateCallId
          : callIdFallback,
    };
  }
  if (
    !isDeepStrictEqual(parsed.data.turn, capturedTurn) ||
    !isDeepStrictEqual(parsed.data.scope, capturedScope)
  ) {
    return { status: "invalid", callId: parsed.data.callId };
  }
  return { status: "ready", callId: parsed.data.callId };
}

function capturedArguments<T>(
  untrusted: unknown,
  schema: z.ZodType<T>,
): { success: true; data: T } | { success: false } {
  let captured: unknown;
  try {
    captured = structuredClone(untrusted);
  } catch {
    return { success: false };
  }
  try {
    const parsed = schema.safeParse(captured);
    return parsed.success
      ? { success: true, data: parsed.data }
      : { success: false };
  } catch {
    return { success: false };
  }
}

function encodeCursor(
  cursor: Cursor,
  maxCursorBytes: number,
): Readonly<{ status: "ready"; value: string }> | Failure {
  try {
    const encoded = Buffer.from(JSON.stringify(cursor), "utf8").toString(
      "base64url",
    );
    if (Buffer.byteLength(encoded, "utf8") > maxCursorBytes) {
      return fail("budget_exhausted", "cursor_capacity");
    }
    return { status: "ready", value: encoded };
  } catch {
    return fail("error", "cursor_encoding_failed");
  }
}

function decodeCursor(token: string, maxCursorBytes: number): DecodedCursor {
  if (Buffer.byteLength(token, "utf8") > maxCursorBytes) {
    return fail("budget_exhausted", "cursor_capacity");
  }
  if (!/^[A-Za-z0-9_-]+$/.test(token)) {
    return fail("error", "invalid_cursor");
  }
  try {
    const bytes = Buffer.from(token, "base64url");
    if (bytes.toString("base64url") !== token) {
      return fail("error", "invalid_cursor");
    }
    const raw: unknown = JSON.parse(bytes.toString("utf8"));
    const parsed = cursorSchema.safeParse(raw);
    if (!parsed.success) return fail("error", "invalid_cursor");
    return { status: "ready", value: parsed.data };
  } catch {
    return fail("error", "invalid_cursor");
  }
}

function sourceReadFailure(reason: string): Failure {
  if (reason === "authority_changed" || reason === "source_changed") {
    return fail("stale", "source_changed");
  }
  if (reason === "incomplete_view") return fail("error", "incomplete_view");
  return fail("error", "source_read_failed");
}

function sourceInspectFailure(reason: string): Failure {
  if (reason === "authority_changed") return fail("stale", "source_changed");
  if (reason === "incomplete_view") return fail("error", "incomplete_view");
  return fail("error", "source_unavailable");
}

function exactReadItems(
  refs: readonly SourceRef[],
  untrustedItems: readonly Readonly<{ ref: SourceRef; content: string }>[],
): readonly Readonly<{ ref: SourceRef; content: string }>[] | null {
  if (untrustedItems.length !== refs.length) return null;
  const itemById = new Map<string, (typeof untrustedItems)[number]>();
  for (const item of untrustedItems) {
    if (itemById.has(item.ref.sourceId)) return null;
    itemById.set(item.ref.sourceId, item);
  }
  if (itemById.size !== refs.length) return null;
  const ordered: { ref: SourceRef; content: string }[] = [];
  for (const ref of refs) {
    const item = itemById.get(ref.sourceId);
    if (item === undefined || !isDeepStrictEqual(item.ref, ref)) return null;
    ordered.push({ ref: structuredClone(ref), content: item.content });
  }
  return ordered;
}

function foldedTextWithPositions(text: string): Readonly<{
  folded: string;
  starts: readonly number[];
  ends: readonly number[];
}> {
  const points = Array.from(text);
  const starts: number[] = [];
  const ends: number[] = [];
  let folded = "";
  for (const [pointIndex, point] of points.entries()) {
    const lowered = point.toLowerCase();
    folded += lowered;
    for (let unitIndex = 0; unitIndex < lowered.length; unitIndex += 1) {
      starts.push(pointIndex);
      ends.push(pointIndex + 1);
    }
  }
  return { folded, starts, ends };
}

function findFirstMatch(
  content: string,
  foldedQuery: string,
): Readonly<{ start: number; end: number }> | null {
  const foldedContent = foldedTextWithPositions(content);
  const matchIndex = foldedContent.folded.indexOf(foldedQuery);
  if (matchIndex < 0) return null;
  const endUnit = matchIndex + foldedQuery.length - 1;
  const start = foldedContent.starts[matchIndex];
  const end = foldedContent.ends[endUnit];
  if (start === undefined || end === undefined || end <= start) return null;
  return { start, end };
}

function searchExcerpt(
  content: string,
  match: Readonly<{ start: number; end: number }>,
  maxCodePoints: number,
): Readonly<{ status: "ready"; text: string; isExcerpt: boolean }> | Failure {
  const points = Array.from(content);
  const matchLength = match.end - match.start;
  if (matchLength > maxCodePoints) {
    return fail("budget_exhausted", "query_exceeds_excerpt_capacity");
  }
  const excerptLength = Math.min(points.length, maxCodePoints);
  const centeredStart =
    match.start - Math.floor((excerptLength - matchLength) / 2);
  const start = Math.max(
    0,
    Math.min(centeredStart, points.length - excerptLength),
  );
  const end = Math.min(points.length, start + excerptLength);
  return {
    status: "ready",
    text: points.slice(start, end).join(""),
    isExcerpt: start > 0 || end < points.length,
  };
}

function validateFreshView(
  principalId: string,
  turn: TurnIdentity,
  scope: ScopeProjection,
  readStamp: z.infer<typeof readStampSchema>,
  sourcePortInspect: CanonicalSourceReadPort["inspect"],
): Promise<FreshView> {
  return (async () => {
    let inspectedRaw: unknown;
    try {
      inspectedRaw = await sourcePortInspect({
        principalId,
        turn: structuredClone(turn),
      });
    } catch {
      return fail("error", "source_unavailable");
    }

    let inspected: ReturnType<
      typeof canonicalSourceInspectResultSchema.safeParse
    >;
    try {
      inspected = canonicalSourceInspectResultSchema.safeParse(inspectedRaw);
    } catch {
      return fail("error", "invalid_source_view");
    }
    if (!inspected.success) return fail("error", "invalid_source_view");
    if (inspected.data.status === "denied") {
      return fail("not_available", "scope_not_available");
    }
    if (inspected.data.status === "unavailable") {
      return sourceInspectFailure(inspected.data.reason);
    }

    const assessment = assessCanonicalSourceView(
      { principalId, turn },
      inspected.data.view,
    );
    if (assessment.status === "denied") {
      return fail("not_available", "scope_not_available");
    }
    if (assessment.status === "unavailable") {
      return sourceInspectFailure(assessment.reason);
    }
    if (assessment.viewDigest !== readStamp.viewDigest) {
      return fail("stale", "source_changed");
    }
    if (scope.relationshipId !== inspected.data.view.relationshipId) {
      return fail("stale", "scope_changed");
    }
    if (!isDeepStrictEqual(scope.dependencyRefs, assessment.eligibleRefs)) {
      return fail("stale", "scope_changed");
    }
    if (
      assessment.eligibleRefs.some(
        (ref) => BigInt(ref.seq) > BigInt(turn.readThroughSeq),
      )
    ) {
      return fail("error", "invalid_source_view");
    }
    return { status: "ready", refs: assessment.eligibleRefs };
  })();
}

function readContentsFailure(
  untrusted: unknown,
  refs: readonly SourceRef[],
  expectedViewDigest: string,
):
  | Readonly<{
      status: "ready";
      items: readonly Readonly<{ ref: SourceRef; content: string }>[];
    }>
  | Failure {
  let parsed: ReturnType<
    typeof canonicalSourceReadContentsResultSchema.safeParse
  >;
  try {
    parsed = canonicalSourceReadContentsResultSchema.safeParse(untrusted);
  } catch {
    return fail("error", "invalid_source_read");
  }
  if (!parsed.success) return fail("error", "invalid_source_read");
  if (parsed.data.status === "denied") {
    return fail("not_available", "scope_not_available");
  }
  if (parsed.data.status === "changed") return fail("stale", "source_changed");
  if (parsed.data.status === "unavailable") {
    return sourceReadFailure(parsed.data.reason);
  }
  if (parsed.data.viewDigest !== expectedViewDigest) {
    return fail("stale", "source_changed");
  }
  const items = exactReadItems(refs, parsed.data.items);
  if (items === null) return fail("error", "invalid_source_read");
  return { status: "ready", items };
}

export function createScopedConversationReadTools(
  options: CreateScopedConversationReadToolsOptions,
): ScopedReadTools {
  let captured: {
    principalId: string;
    turn: TurnIdentity;
    scope: ScopeProjection;
    readStamp: z.infer<typeof readStampSchema>;
    limits: ScopedConversationReadToolLimits;
    inspect: CanonicalSourceReadPort["inspect"];
    readContents: CanonicalSourceReadPort["readContents"];
  };
  try {
    const turnClone = structuredClone(options.turn);
    const scopeClone = structuredClone(options.scope);
    const readStampClone = structuredClone(options.readStamp);
    const limitsClone = structuredClone(options.limits);
    const turnParsed = turnIdentitySchema.safeParse(turnClone);
    const scopeParsed = scopeProjectionSchema.safeParse(scopeClone);
    const stampParsed = readStampSchema.safeParse(readStampClone);
    const limitsParsed = limitsSchema.safeParse(limitsClone);
    const principalParsed = idSchema.safeParse(options.principalId);
    const inspect = options.sourcePort?.inspect;
    const readContents = options.sourcePort?.readContents;
    if (
      !turnParsed.success ||
      !scopeParsed.success ||
      !stampParsed.success ||
      !limitsParsed.success ||
      !principalParsed.success ||
      typeof inspect !== "function" ||
      typeof readContents !== "function"
    ) {
      throw new ScopedReadToolsConfigurationError();
    }
    if (
      !validFactoryScope(
        principalParsed.data,
        turnParsed.data,
        scopeParsed.data,
        stampParsed.data,
      )
    ) {
      throw new ScopedReadToolsConfigurationError();
    }
    captured = {
      principalId: principalParsed.data,
      turn: deepFreeze(turnParsed.data),
      scope: deepFreeze(scopeParsed.data),
      readStamp: deepFreeze(stampParsed.data),
      limits: deepFreeze(limitsParsed.data),
      inspect: inspect.bind(options.sourcePort),
      readContents: readContents.bind(options.sourcePort),
    };
  } catch (error) {
    if (error instanceof ScopedReadToolsConfigurationError) throw error;
    throw new ScopedReadToolsConfigurationError();
  }

  const binding = digest({
    principalId: captured.principalId,
    turn: captured.turn,
    scope: scopeForCursorBinding(captured.scope),
    readStamp: captured.readStamp,
  });

  async function readSource(
    untrustedArguments: ReadSourceArguments,
    untrustedServer: Parameters<ScopedReadTools["readSource"]>[1],
  ): Promise<ToolResult> {
    const server = captureServerContext(
      untrustedServer,
      captured.turn,
      captured.scope,
    );
    const parsedArguments = capturedArguments(
      untrustedArguments,
      readSourceArgumentsSchema,
    );
    const callId = server.callId;
    if (server.status !== "ready") {
      return failureResult(callId, fail("error", "invalid_server_context"));
    }
    if (!parsedArguments.success) {
      return failureResult(callId, fail("error", "invalid_arguments"));
    }
    const arguments_ = parsedArguments.data;
    const decoded =
      arguments_.cursor === null
        ? null
        : decodeCursor(arguments_.cursor, captured.limits.maxCursorBytes);
    if (decoded !== null && decoded.status !== "ready") {
      return failureResult(callId, decoded);
    }
    if (decoded?.status === "ready") {
      if (decoded.value.kind !== "read") {
        return failureResult(callId, fail("error", "cursor_kind_mismatch"));
      }
      if (decoded.value.binding !== binding) {
        return failureResult(callId, fail("error", "cursor_scope_mismatch"));
      }
    }
    const readCursor =
      decoded?.status === "ready" && decoded.value.kind === "read"
        ? decoded.value
        : null;

    const fresh = await validateFreshView(
      captured.principalId,
      captured.turn,
      captured.scope,
      captured.readStamp,
      captured.inspect,
    );
    if (fresh.status !== "ready") return failureResult(callId, fresh);

    const ref = fresh.refs.find(
      ({ sourceId }) => sourceId === arguments_.sourceId,
    );
    if (ref === undefined) {
      return failureResult(
        callId,
        fail("not_available", "source_not_available"),
      );
    }
    if (arguments_.revision !== null && arguments_.revision !== ref.revision) {
      return failureResult(
        callId,
        fail("not_available", "source_not_available"),
      );
    }
    const sourceDigest = digest(ref);
    const offset = readCursor?.offset ?? 0;
    if (readCursor !== null && readCursor.source !== sourceDigest) {
      return failureResult(callId, fail("error", "cursor_source_mismatch"));
    }

    let readRaw: unknown;
    try {
      readRaw = await captured.readContents({
        principalId: captured.principalId,
        turn: structuredClone(captured.turn),
        expectedViewDigest: captured.readStamp.viewDigest,
        refs: [structuredClone(ref)],
      });
    } catch {
      return failureResult(callId, fail("error", "source_read_failed"));
    }
    const read = readContentsFailure(
      readRaw,
      [ref],
      captured.readStamp.viewDigest,
    );
    if (read.status !== "ready") return failureResult(callId, read);
    const source = read.items[0];
    if (source === undefined) {
      return failureResult(callId, fail("error", "invalid_source_read"));
    }
    const codePoints = Array.from(source.content);
    if (offset >= codePoints.length && offset !== 0) {
      return failureResult(callId, fail("error", "invalid_cursor_offset"));
    }
    const end = Math.min(
      codePoints.length,
      offset + captured.limits.readPageCodePoints,
    );
    const text = codePoints.slice(offset, end).join("");
    const hasNext = end < codePoints.length;
    let nextCursor: string | null = null;
    if (hasNext) {
      const encoded = encodeCursor(
        {
          version: 1,
          kind: "read",
          binding,
          source: sourceDigest,
          offset: end,
        },
        captured.limits.maxCursorBytes,
      );
      if (encoded.status !== "ready") return failureResult(callId, encoded);
      nextCursor = encoded.value;
    }
    const isExcerpt = offset > 0 || hasNext;
    const item: ToolResultItem = {
      ref: structuredClone(ref),
      text,
      isExcerpt,
      nextCursor,
    };
    return result(callId, "ok", [item], nextCursor, isExcerpt, null);
  }

  async function searchHistory(
    untrustedArguments: SearchHistoryArguments,
    untrustedServer: Parameters<ScopedReadTools["searchHistory"]>[1],
  ): Promise<ToolResult> {
    const server = captureServerContext(
      untrustedServer,
      captured.turn,
      captured.scope,
    );
    const parsedArguments = capturedArguments(
      untrustedArguments,
      searchHistoryArgumentsSchema,
    );
    const callId = server.callId;
    if (server.status !== "ready") {
      return failureResult(callId, fail("error", "invalid_server_context"));
    }
    if (!parsedArguments.success) {
      return failureResult(callId, fail("error", "invalid_arguments"));
    }
    const query = parsedArguments.data.query.trim();
    if (query.length === 0) {
      return failureResult(callId, fail("error", "invalid_query"));
    }
    if (Array.from(query).length > captured.limits.maxQueryCodePoints) {
      return failureResult(callId, fail("budget_exhausted", "query_capacity"));
    }
    const foldedQuery = foldedTextWithPositions(query).folded;
    if (foldedQuery.length === 0) {
      return failureResult(callId, fail("error", "invalid_query"));
    }
    const queryDigest = digest(query);
    const cursor =
      parsedArguments.data.cursor === null
        ? null
        : decodeCursor(
            parsedArguments.data.cursor,
            captured.limits.maxCursorBytes,
          );
    if (cursor !== null && cursor.status !== "ready") {
      return failureResult(callId, cursor);
    }
    if (cursor?.status === "ready") {
      if (cursor.value.kind !== "search") {
        return failureResult(callId, fail("error", "cursor_kind_mismatch"));
      }
      if (cursor.value.binding !== binding) {
        return failureResult(callId, fail("error", "cursor_scope_mismatch"));
      }
      if (cursor.value.query !== queryDigest) {
        return failureResult(callId, fail("error", "cursor_query_mismatch"));
      }
    }
    const searchCursor =
      cursor?.status === "ready" && cursor.value.kind === "search"
        ? cursor.value
        : null;

    const fresh = await validateFreshView(
      captured.principalId,
      captured.turn,
      captured.scope,
      captured.readStamp,
      captured.inspect,
    );
    if (fresh.status !== "ready") return failureResult(callId, fresh);
    const startIndex = searchCursor?.index ?? 0;
    if (startIndex > fresh.refs.length) {
      return failureResult(callId, fail("error", "invalid_cursor_offset"));
    }
    if (startIndex === fresh.refs.length) {
      return result(callId, "empty", [], null, false, null);
    }

    const scanRefs = fresh.refs.slice(
      startIndex,
      startIndex + captured.limits.scanPageSources,
    );
    let readRaw: unknown;
    try {
      readRaw = await captured.readContents({
        principalId: captured.principalId,
        turn: structuredClone(captured.turn),
        expectedViewDigest: captured.readStamp.viewDigest,
        refs: scanRefs.map((ref) => structuredClone(ref)),
      });
    } catch {
      return failureResult(callId, fail("error", "source_read_failed"));
    }
    const read = readContentsFailure(
      readRaw,
      scanRefs,
      captured.readStamp.viewDigest,
    );
    if (read.status !== "ready") return failureResult(callId, read);

    const items: ToolResultItem[] = [];
    let processed = 0;
    for (const source of read.items) {
      processed += 1;
      const match = findFirstMatch(source.content, foldedQuery);
      if (match === null) continue;
      const excerpt = searchExcerpt(
        source.content,
        match,
        captured.limits.excerptCodePoints,
      );
      if (excerpt.status !== "ready") return failureResult(callId, excerpt);
      items.push({
        ref: structuredClone(source.ref),
        text: excerpt.text,
        isExcerpt: excerpt.isExcerpt,
        nextCursor: null,
      });
      if (items.length >= captured.limits.maxSearchResults) break;
    }

    const nextIndex = startIndex + processed;
    const hasNext = nextIndex < fresh.refs.length;
    let nextCursor: string | null = null;
    if (hasNext) {
      const encoded = encodeCursor(
        {
          version: 1,
          kind: "search",
          binding,
          query: queryDigest,
          index: nextIndex,
        },
        captured.limits.maxCursorBytes,
      );
      if (encoded.status !== "ready") return failureResult(callId, encoded);
      nextCursor = encoded.value;
    }
    if (items.length === 0) {
      return result(callId, "empty", [], nextCursor, hasNext, null);
    }
    const truncated = hasNext || items.some((item) => item.isExcerpt);
    return result(callId, "ok", items, nextCursor, truncated, null);
  }

  return Object.freeze({ searchHistory, readSource });
}
