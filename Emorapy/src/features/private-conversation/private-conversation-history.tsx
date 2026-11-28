"use client";

import type { RefObject } from "react";

import type {
  PrivateRunHistoryReadModel,
  PrivateThreadListReadModel,
  PrivateThreadReadModel,
  PrivateThreadSummaryReadModel,
} from "@/shared/contracts/private-conversation";

import { LocalDate, MessageTime } from "@/features/time/viewer-time";

import styles from "./private-conversation.module.css";
import type { PrivateReadStatus } from "./use-private-conversation-readback";

type HistoryProps = Readonly<{
  hideList?: boolean;
  compact?: boolean;
  activeThread: PrivateThreadSummaryReadModel | undefined;
  conversationHeading: RefObject<HTMLHeadingElement | null>;
  mutationIdle: boolean;
  onLoadMoreThreads: () => void;
  onOpenThread: (threadId: string) => void;
  readStatus: PrivateReadStatus;
  thread: PrivateThreadReadModel | null;
  threadList: PrivateThreadListReadModel;
}>;

type PersonalHistoryProps = Pick<
  HistoryProps,
  "onLoadMoreThreads" | "onOpenThread" | "readStatus" | "thread" | "threadList"
> &
  Readonly<{ busy: boolean }>;

export function PersonalChatHistory({
  busy,
  onLoadMoreThreads,
  onOpenThread,
  readStatus,
  thread,
  threadList,
}: PersonalHistoryProps) {
  return (
    <nav aria-label="Chat history" className={styles.personalHistory}>
      {threadList.threads.length > 0 ? (
        <ul className={styles.threadList}>
          {threadList.threads.map((summary) => (
            <li key={summary.id}>
              <button
                type="button"
                data-thread-id={summary.id}
                aria-current={thread?.id === summary.id ? "page" : undefined}
                disabled={busy || thread?.id === summary.id}
                onClick={() => onOpenThread(summary.id)}
              >
                <span>
                  {summary.status === "active"
                    ? "Current chat"
                    : "Archived chat"}
                </span>
                <small>
                  <LocalDate value={summary.updatedAt} year="always" />
                </small>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p>No chats yet.</p>
      )}
      {threadList.olderCursor ? (
        <button
          className={styles.loadMore}
          type="button"
          disabled={busy}
          onClick={onLoadMoreThreads}
        >
          {readStatus === "threads"
            ? "Loading older chats…"
            : "Load older chats"}
        </button>
      ) : null}
    </nav>
  );
}

export function PrivateConversationHistory({
  hideList = false,
  compact = false,
  activeThread,
  conversationHeading,
  mutationIdle,
  onLoadMoreThreads,
  onOpenThread,
  readStatus,
  thread,
  threadList,
}: HistoryProps) {
  const controlsDisabled = readStatus !== "idle" || !mutationIdle;

  return (
    <>
      {!hideList && threadList.threads.length > 0 ? (
        <nav
          className={styles.conversationHistory}
          aria-label="Conversation history"
        >
          <div className={styles.historyTitle}>
            <h2>Conversation history</h2>
            <p>Private message previews are not shown in this list.</p>
          </div>
          <ul className={styles.threadList}>
            {threadList.threads.map((summary, index) => {
              const label =
                summary.status === "active" ? (
                  "Current conversation"
                ) : (
                  <>
                    Archived conversation {index + 1} ·{" "}
                    <LocalDate value={summary.updatedAt} year="always" />
                  </>
                );
              return (
                <li key={summary.id}>
                  <button
                    type="button"
                    data-thread-id={summary.id}
                    aria-current={
                      thread?.id === summary.id ? "page" : undefined
                    }
                    disabled={thread?.id === summary.id || controlsDisabled}
                    onClick={() => onOpenThread(summary.id)}
                  >
                    <span>{label}</span>
                    <small>
                      {summary.status === "active" ? "Active" : "Read-only"}
                    </small>
                  </button>
                </li>
              );
            })}
          </ul>
          {threadList.olderCursor ? (
            <button
              className={styles.loadMore}
              type="button"
              disabled={controlsDisabled}
              onClick={onLoadMoreThreads}
            >
              {readStatus === "threads"
                ? "Loading conversations…"
                : "Load older conversations"}
            </button>
          ) : null}
        </nav>
      ) : null}

      <div
        className={styles.selectedConversation}
        hidden={compact && thread?.status !== "archived"}
      >
        <div>
          <p className={styles.eyebrow}>
            {thread?.status === "archived"
              ? "Archived"
              : thread
                ? "Active"
                : "No active conversation"}
          </p>
          <h2 ref={compact ? undefined : conversationHeading} tabIndex={-1}>
            {compact
              ? "Read-only history"
              : thread?.status === "archived"
                ? "Archived conversation"
                : thread
                  ? "Current conversation"
                  : "Start or reopen a conversation"}
          </h2>
          <p>
            {thread?.status === "archived"
              ? "This history remains visible to you, but it cannot receive messages or start AI work. Archive is not deletion."
              : thread
                ? "The newest bounded page is shown first. Older messages remain available below."
                : "Choose archived history to inspect or reopen it, or write below to begin a new empty conversation."}
          </p>
        </div>
        {thread?.status === "archived" && activeThread ? (
          <button
            type="button"
            disabled={controlsDisabled}
            onClick={() => onOpenThread(activeThread.id)}
          >
            Return to current conversation
          </button>
        ) : null}
      </div>
    </>
  );
}

type ActivityProps = Readonly<{
  mutationIdle: boolean;
  onLoadRunHistory: () => void;
  readStatus: PrivateReadStatus;
  runHistory: PrivateRunHistoryReadModel | null;
}>;

export function PrivateAiActivity({
  mutationIdle,
  onLoadRunHistory,
  readStatus,
  runHistory,
}: ActivityProps) {
  const controlsDisabled = readStatus !== "idle" || !mutationIdle;

  return (
    <section className={styles.runHistory} aria-labelledby="ai-activity-title">
      <div className={styles.historyTitle}>
        <h3 id="ai-activity-title">Requests</h3>
        <p>Visible only to you.</p>
      </div>
      {runHistory ? (
        <>
          {runHistory.runs.length > 0 ? (
            <ul>
              {runHistory.runs.map((run) => (
                <li key={run.id}>
                  <span>
                    {run.taskId === "AI-PRI-REFLECT-001"
                      ? "Structured reflection"
                      : "Reply to your message"}
                  </span>
                  <strong
                    data-tone={
                      run.status === "validated" ? undefined : "attention"
                    }
                  >
                    {run.status === "validated"
                      ? "Response visible"
                      : "Response not shown"}
                  </strong>
                  {run.createdAt ? (
                    <span className={styles.runTime}>
                      <LocalDate value={run.createdAt} year="always" /> ·{" "}
                      <MessageTime value={run.createdAt} />
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p>No AI activity is recorded for this conversation.</p>
          )}
          {runHistory.olderCursor ? (
            <button
              className={styles.loadMore}
              type="button"
              disabled={controlsDisabled}
              onClick={onLoadRunHistory}
            >
              {readStatus === "runs"
                ? "Loading older activity…"
                : "Load older AI activity"}
            </button>
          ) : null}
        </>
      ) : (
        <button
          type="button"
          disabled={controlsDisabled}
          onClick={onLoadRunHistory}
        >
          {readStatus === "runs" ? "Loading AI activity…" : "Show AI activity"}
        </button>
      )}
    </section>
  );
}
