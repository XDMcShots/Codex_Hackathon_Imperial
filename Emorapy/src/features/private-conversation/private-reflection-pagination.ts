import type {
  PrivateRunHistoryReadModel,
  PrivateThreadReadModel,
} from "@/shared/contracts/private-conversation";
import { personalChatModules } from "@/shared/contracts/personal-chat-module";

export function applyReflectionReadback(
  current: PrivateThreadReadModel | null,
  original: PrivateThreadReadModel,
  refreshed: PrivateThreadReadModel,
) {
  return current === original ? refreshed : current;
}

export function clearReflectionHistory(
  current: PrivateRunHistoryReadModel | null,
  original: PrivateRunHistoryReadModel | null,
) {
  return current === original ? null : current;
}

type RestoreResult =
  | Readonly<{ kind: "restored" | "partial"; thread: PrivateThreadReadModel }>
  | Readonly<{ kind: "denied"; status: 401 | 403 | 404 | null }>;

type PageRead =
  | Readonly<{ kind: "ok"; page: PrivateThreadReadModel }>
  | Readonly<{ kind: "denied"; status: 401 | 403 | 404 }>
  | Readonly<{ kind: "stale" }>
  | Readonly<{ kind: "unavailable" }>;

export function createActorBoundReflectionRequest(
  actorUserId: string,
  request: (url: string, options: RequestInit) => Promise<Response> = fetch,
) {
  if (!actorUserId) throw new Error("A mounted principal is required.");
  return (url: string, options: RequestInit) => {
    const headers = new Headers(options.headers);
    headers.set("X-Emorapy-Expected-Principal", actorUserId);
    return request(url, { ...options, headers });
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isRun(value: unknown) {
  if (value === null) return true;
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.sourceMessageId === "string" &&
    (value.taskId === "AI-PRI-CONVERSE-001" ||
      value.taskId === "AI-PRI-REFLECT-001") &&
    (value.status === "validated" || value.status === "withheld") &&
    (value.failureKind === null || typeof value.failureKind === "string") &&
    typeof value.retryable === "boolean" &&
    (value.pendingClaimed === undefined ||
      typeof value.pendingClaimed === "boolean")
  );
}

export function isPrivateThreadReadModel(
  value: unknown,
): value is PrivateThreadReadModel {
  if (
    !isRecord(value) ||
    !Array.isArray(value.messages) ||
    !isRecord(value.lifecycleCapabilities)
  )
    return false;
  if (
    typeof value.id !== "string" ||
    value.purpose !== "daily_reflection" ||
    (value.status !== "active" && value.status !== "archived") ||
    !Number.isSafeInteger(value.version) ||
    !Number.isSafeInteger(value.continuityEpoch) ||
    !Number.isSafeInteger(value.eligibilityEpoch) ||
    typeof value.currentContextSegmentId !== "string" ||
    (value.contextMode !== "ordinary" &&
      value.contextMode !== "current_segment_only") ||
    !Number.isSafeInteger(value.contextModeVersion) ||
    !(
      value.transcriptAsOfMessageSequence === undefined ||
      value.transcriptAsOfMessageSequence === null ||
      (Number.isSafeInteger(value.transcriptAsOfMessageSequence) &&
        Number(value.transcriptAsOfMessageSequence) > 0)
    ) ||
    !(
      value.olderMessagesCursor === undefined ||
      value.olderMessagesCursor === null ||
      (typeof value.olderMessagesCursor === "string" &&
        value.olderMessagesCursor.length > 0)
    ) ||
    (typeof value.olderMessagesCursor === "string" &&
      !(
        Number.isSafeInteger(value.transcriptAsOfMessageSequence) &&
        Number(value.transcriptAsOfMessageSequence) > 0
      )) ||
    !("latestRun" in value) ||
    !isRun(value.latestRun) ||
    (value.conversationStatusRun !== undefined &&
      !isRun(value.conversationStatusRun)) ||
    ![
      "canStartNewConversation",
      "canArchive",
      "canReopen",
      "canResetContinuity",
      "canEnterCurrentSegmentOnly",
    ].every(
      (key) =>
        typeof (value.lifecycleCapabilities as Record<string, unknown>)[key] ===
        "boolean",
    )
  )
    return false;
  return value.messages.every(
    (item) =>
      isRecord(item) &&
      typeof item.id === "string" &&
      Number.isSafeInteger(item.version) &&
      (item.authorType === "human" || item.authorType === "private_ai") &&
      typeof item.content === "string" &&
      (item.personalChatModule === undefined ||
        (item.authorType === "private_ai" &&
          personalChatModules.some(
            (module) => module === item.personalChatModule,
          ))) &&
      typeof item.createdAt === "string" &&
      Array.isArray(item.rememberedContext) &&
      item.rememberedContext.every(
        (memory) =>
          isRecord(memory) &&
          typeof memory.itemId === "string" &&
          Number.isSafeInteger(memory.itemVersion) &&
          typeof memory.exactText === "string" &&
          typeof memory.claimType === "string",
      ) &&
      [
        "eligible",
        "withdrawn",
        "deleted_or_ineligible",
        "legacy_unknown",
      ].includes(String(item.futureModelUseState)) &&
      Number.isSafeInteger(item.futureModelUseVersion) &&
      typeof item.canStructure === "boolean" &&
      typeof item.canWithdrawFutureUse === "boolean",
  );
}

function sameSnapshot(
  head: PrivateThreadReadModel,
  page: PrivateThreadReadModel,
) {
  return (
    head.id === page.id &&
    head.status === page.status &&
    head.version === page.version &&
    head.continuityEpoch === page.continuityEpoch &&
    head.eligibilityEpoch === page.eligibilityEpoch &&
    head.currentContextSegmentId === page.currentContextSegmentId &&
    head.contextMode === page.contextMode &&
    head.contextModeVersion === page.contextModeVersion &&
    head.transcriptAsOfMessageSequence === page.transcriptAsOfMessageSequence
  );
}

async function readPrivatePage(
  url: string,
  request: (url: string, options: RequestInit) => Promise<Response>,
): Promise<PageRead> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);
  try {
    const response = await request(url, {
      cache: "no-store",
      signal: controller.signal,
    });
    if (
      response.status === 401 ||
      response.status === 403 ||
      response.status === 404
    )
      return { kind: "denied", status: response.status };
    if (response.status === 409) return { kind: "stale" };
    if (!response.ok) return { kind: "unavailable" };
    const envelope: unknown = await response.json();
    if (!isRecord(envelope) || !isPrivateThreadReadModel(envelope.data))
      return { kind: "stale" };
    return { kind: "ok", page: envelope.data };
  } catch {
    return { kind: "unavailable" };
  } finally {
    clearTimeout(timeout);
  }
}

export async function checkPrivateReflectionMessages(
  threadId: string,
  oldestMessageId: string | undefined,
  request: (url: string, options: RequestInit) => Promise<Response> = fetch,
): Promise<RestoreResult | Readonly<{ kind: "failed" }>> {
  const head = await readPrivatePage(
    `/api/private/threads/${encodeURIComponent(threadId)}`,
    request,
  );
  if (head.kind === "denied") return head;
  if (head.kind !== "ok" || head.page.id !== threadId)
    return { kind: "failed" };
  return restorePrivateReflectionRange(head.page, oldestMessageId, request);
}

export async function restorePrivateReflectionRange(
  head: PrivateThreadReadModel,
  oldestMessageId: string | undefined,
  request: (url: string, options: RequestInit) => Promise<Response> = fetch,
): Promise<RestoreResult> {
  const baseUrl = `/api/private/threads/${encodeURIComponent(head.id)}`;
  const read = (url: string) => readPrivatePage(url, request);
  const currentHead = async (): Promise<RestoreResult> => {
    const refreshed = await read(baseUrl);
    if (refreshed.kind === "denied") return refreshed;
    if (refreshed.kind !== "ok" || refreshed.page.id !== head.id)
      return { kind: "denied", status: null };
    return { kind: "partial", thread: refreshed.page };
  };

  if (!isPrivateThreadReadModel(head)) return currentHead();
  if (
    !oldestMessageId ||
    head.messages.some((item) => item.id === oldestMessageId)
  )
    return { kind: "restored", thread: head };
  let cursor = head.olderMessagesCursor ?? null;
  let messages = head.messages;
  const visited = new Set<string>();
  const ids = new Set(messages.map((item) => item.id));
  if (ids.size !== messages.length) return currentHead();
  for (let count = 0; count < 3 && cursor; count += 1) {
    if (visited.has(cursor)) return currentHead();
    visited.add(cursor);
    const older = await read(`${baseUrl}?cursor=${encodeURIComponent(cursor)}`);
    if (older.kind === "denied") return older;
    if (older.kind === "stale") return currentHead();
    if (older.kind === "unavailable") return { kind: "partial", thread: head };
    if (
      !sameSnapshot(head, older.page) ||
      older.page.messages.some((item) => ids.has(item.id)) ||
      new Set(older.page.messages.map((item) => item.id)).size !==
        older.page.messages.length ||
      (older.page.olderMessagesCursor &&
        visited.has(older.page.olderMessagesCursor))
    )
      return currentHead();
    for (const item of older.page.messages) ids.add(item.id);
    messages = [...older.page.messages, ...messages];
    cursor = older.page.olderMessagesCursor ?? null;
    if (older.page.messages.some((item) => item.id === oldestMessageId)) {
      return {
        kind: "restored",
        thread: { ...head, messages, olderMessagesCursor: cursor },
      };
    }
  }
  return { kind: "partial", thread: head };
}
