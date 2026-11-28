"use client";

import { useRef, useState } from "react";

import type {
  PrivateRunHistoryReadModel,
  PrivateThreadListReadModel,
  PrivateThreadReadModel,
} from "@/shared/contracts/private-conversation";

type QueryEnvelope<T> = Readonly<{ data: T }>;
type ErrorEnvelope = Readonly<{
  error?: Readonly<{ code?: string; message?: string }>;
}>;

export type PrivateReadStatus =
  "idle" | "thread" | "threads" | "messages" | "runs";

export class PrivateReadUnauthenticatedError extends Error {}

async function readQuery<T>(
  url: string,
  onUnauthenticated: () => void,
  expectedPrincipalId: string,
  signal?: AbortSignal,
  require200 = false,
  denyRedirect = false,
) {
  const response = await fetch(url, {
    cache: "no-store",
    headers: { "X-Emorapy-Expected-Principal": expectedPrincipalId },
    ...(signal ? { signal } : {}),
  });
  if (response.status === 401 || (denyRedirect && response.redirected)) {
    onUnauthenticated();
    throw new PrivateReadUnauthenticatedError(
      "Verify your session to continue.",
    );
  }
  if (!response.ok || (require200 && response.status !== 200)) {
    const payload = (await response.json().catch(() => ({}))) as ErrorEnvelope;
    const message =
      payload.error?.message ?? "Private history could not be loaded.";
    throw new Error(message);
  }
  return ((await response.json()) as QueryEnvelope<T>).data;
}

function mergeById<T extends Readonly<{ id: string }>>(
  first: readonly T[],
  second: readonly T[],
) {
  const seen = new Set<string>();
  return [...first, ...second].filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

export function usePrivateConversationReadback(
  initialThread: PrivateThreadReadModel | null,
  initialThreadList: PrivateThreadListReadModel,
  onUnauthenticated: (snapshot: PrivateThreadReadModel | null) => void,
  actorUserId: string,
) {
  const [thread, setThread] = useState(initialThread);
  const [threadList, setThreadList] = useState(initialThreadList);
  const [runHistory, setRunHistory] =
    useState<PrivateRunHistoryReadModel | null>(null);
  const [readStatus, setReadStatus] = useState<PrivateReadStatus>("idle");
  const [readError, setReadError] = useState<string | null>(null);
  const readInFlight = useRef(false);

  const activeThread = threadList.threads.find(
    (candidate) => candidate.status === "active",
  );

  async function readScopedQuery<T>(
    url: string,
    snapshot: PrivateThreadReadModel | null = thread,
    options?: Readonly<{
      signal?: AbortSignal;
      isCurrent: () => boolean;
      onUnauthenticated?: () => void;
      require200?: boolean;
      denyRedirect?: boolean;
    }>,
  ) {
    if (!actorUserId) {
      onUnauthenticated(snapshot);
      throw new PrivateReadUnauthenticatedError(
        "Verify your session to continue.",
      );
    }
    return readQuery<T>(
      url,
      () => {
        if (!options || options.isCurrent()) {
          if (options?.onUnauthenticated) options.onUnauthenticated();
          else onUnauthenticated(snapshot);
        }
      },
      actorUserId,
      options?.signal,
      options?.require200,
      options?.denyRedirect,
    );
  }

  async function refreshThreadList(
    snapshot: PrivateThreadReadModel | null = thread,
    options?: Readonly<{
      signal?: AbortSignal;
      isCurrent: () => boolean;
      isDataCurrent?: () => boolean;
      onUnauthenticated?: () => void;
      require200?: boolean;
      denyRedirect?: boolean;
      validateData?: (value: unknown) => boolean;
    }>,
  ) {
    const next = await readScopedQuery<PrivateThreadListReadModel>(
      "/api/private/threads?status=all",
      snapshot,
      options,
    );
    if (
      options &&
      (options.signal?.aborted ||
        !options.isCurrent() ||
        (options.isDataCurrent && !options.isDataCurrent()) ||
        (options.validateData && !options.validateData(next)))
    ) {
      throw new Error("Private history read is no longer current.");
    }
    setThreadList(next);
    return next;
  }

  async function openThread(threadId: string, onlyIfUnchanged = false) {
    if (readInFlight.current || readStatus !== "idle") return null;
    const threadAtStart = thread;
    if (onlyIfUnchanged && threadAtStart?.id !== threadId) return null;
    readInFlight.current = true;
    setReadError(null);
    setReadStatus("thread");
    try {
      const selected = await readScopedQuery<PrivateThreadReadModel>(
        `/api/private/threads/${threadId}`,
      );
      setThread((current) =>
        onlyIfUnchanged && current !== threadAtStart ? current : selected,
      );
      setRunHistory(null);
      return selected;
    } catch (error) {
      setReadError(
        error instanceof Error
          ? error.message
          : "The conversation could not be opened.",
      );
      return null;
    } finally {
      readInFlight.current = false;
      setReadStatus("idle");
    }
  }

  async function loadMoreThreads() {
    if (
      !threadList.olderCursor ||
      readInFlight.current ||
      readStatus !== "idle"
    )
      return;
    readInFlight.current = true;
    setReadError(null);
    setReadStatus("threads");
    try {
      const next = await readScopedQuery<PrivateThreadListReadModel>(
        `/api/private/threads?status=all&cursor=${encodeURIComponent(threadList.olderCursor)}`,
        thread,
      );
      setThreadList((current) => ({
        threads: mergeById(current.threads, next.threads),
        olderCursor: next.olderCursor,
      }));
    } catch (error) {
      setReadError(
        error instanceof Error
          ? error.message
          : "Older conversations could not be loaded.",
      );
    } finally {
      readInFlight.current = false;
      setReadStatus("idle");
    }
  }

  async function loadOlderMessages() {
    if (
      !thread?.olderMessagesCursor ||
      readInFlight.current ||
      readStatus !== "idle"
    )
      return;
    const selectedThreadId = thread.id;
    readInFlight.current = true;
    setReadError(null);
    setReadStatus("messages");
    try {
      const older = await readScopedQuery<PrivateThreadReadModel>(
        `/api/private/threads/${selectedThreadId}?cursor=${encodeURIComponent(thread.olderMessagesCursor)}`,
      );
      setThread((current) =>
        current?.id === selectedThreadId
          ? {
              ...older,
              messages: mergeById(older.messages, current.messages),
              latestRun: current.latestRun,
              ...(current.conversationStatusRun === undefined
                ? {}
                : { conversationStatusRun: current.conversationStatusRun }),
            }
          : current,
      );
    } catch (error) {
      setReadError(
        error instanceof Error
          ? error.message
          : "Older messages could not be loaded.",
      );
    } finally {
      readInFlight.current = false;
      setReadStatus("idle");
    }
  }

  async function loadRunHistory() {
    if (!thread || readInFlight.current || readStatus !== "idle") return;
    const selectedThreadId = thread.id;
    const cursor = runHistory?.olderCursor;
    readInFlight.current = true;
    setReadError(null);
    setReadStatus("runs");
    try {
      const next = await readScopedQuery<PrivateRunHistoryReadModel>(
        `/api/private/threads/${selectedThreadId}/runs${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
      );
      setRunHistory((current) =>
        current && cursor
          ? {
              runs: mergeById(current.runs, next.runs),
              olderCursor: next.olderCursor,
            }
          : next,
      );
    } catch (error) {
      setReadError(
        error instanceof Error
          ? error.message
          : "AI activity could not be loaded.",
      );
    } finally {
      readInFlight.current = false;
      setReadStatus("idle");
    }
  }

  return {
    activeThread,
    clearReadError: () => setReadError(null),
    loadMoreThreads,
    loadOlderMessages,
    loadRunHistory,
    openThread,
    readError,
    readStatus,
    refreshThreadList,
    runHistory,
    setRunHistory,
    setThread,
    thread,
    threadList,
  } as const;
}
