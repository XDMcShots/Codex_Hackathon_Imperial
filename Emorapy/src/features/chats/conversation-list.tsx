"use client";

import Link from "next/link";
import { useState } from "react";

import {
  RoomArchiveButton,
  useRoomArchiveController,
} from "@/features/room/room-archive-button";
import {
  conversationIndexItems,
  filterConversationItems,
} from "@/shared/contracts/conversation-index";
import type {
  ConversationFilter,
  ConversationIndex,
  ConversationIndexItem,
} from "@/shared/contracts/conversation-index";
import type { PrivateThreadListReadModel } from "@/shared/contracts/private-conversation";

import { LocalDate } from "@/features/time/viewer-time";

import { emptyConversationMessage } from "./conversation-empty-state";
import { conversationRowStatus } from "./conversation-row-status";
import { useConversationSessionDenial } from "./conversation-workspace";

import styles from "./chats.module.css";

type Props = Readonly<{
  index: ConversationIndex;
  actorUserId?: string | null;
  archiveReloadRisk?: "room" | "private" | "none";
  compact?: boolean;
  selectedRoomId?: string;
  collapsibleOnNarrow?: boolean;
  privatePage?: PrivateThreadListReadModel;
  selectedThreadId?: string | undefined;
  controlsDisabled?: boolean;
  privateThreadSelectionDisabled?: boolean;
  onOpenThread?: (id: string) => void;
  onLoadMore?: () => void;
}>;

export function ConversationList({
  index,
  actorUserId = null,
  archiveReloadRisk = "none",
  compact = false,
  selectedRoomId,
  collapsibleOnNarrow = false,
  privatePage,
  selectedThreadId,
  controlsDisabled = false,
  privateThreadSelectionDisabled = false,
  onOpenThread,
  onLoadMore,
}: Props) {
  const denySession = useConversationSessionDenial();
  const archive = useRoomArchiveController(
    actorUserId,
    index.cases,
    denySession ?? undefined,
  );
  const [expanded, setExpanded] = useState(false);
  const [filter, setFilter] = useState<ConversationFilter>("all");
  const [loadedPage, setLoadedPage] = useState(index.privatePage);
  const [loading, setLoading] = useState(false);
  const [readError, setReadError] = useState(false);
  const page = privatePage ?? loadedPage;
  const items = filterConversationItems(
    conversationIndexItems(page, index.cases),
    filter,
  );

  async function loadMore() {
    if (!actorUserId) {
      setReadError(true);
      return;
    }
    if (onLoadMore) {
      onLoadMore();
      return;
    }
    if (!page.olderCursor || loading) return;
    setLoading(true);
    setReadError(false);
    try {
      const response = await fetch(
        `/api/private/threads?status=all&cursor=${encodeURIComponent(page.olderCursor)}`,
        {
          cache: "no-store",
          headers: { "X-Emorapy-Expected-Principal": actorUserId },
        },
      );
      if (response.status === 401 && denySession) {
        denySession();
        return;
      }
      if (!response.ok) throw new Error("Unavailable");
      const next = (
        (await response.json()) as { data: PrivateThreadListReadModel }
      ).data;
      setLoadedPage((current) => ({
        threads: [
          ...current.threads,
          ...next.threads.filter(
            (thread) =>
              !current.threads.some((existing) => existing.id === thread.id),
          ),
        ],
        olderCursor: next.olderCursor,
      }));
    } catch {
      setReadError(true);
    } finally {
      setLoading(false);
    }
  }

  const newChat = (
    <Link
      className={styles.newChat}
      href="/private#new-conversation"
      prefetch={false}
    >
      New chat
    </Link>
  );

  return (
    <div
      className={styles.localHistory}
      data-collapsible={collapsibleOnNarrow}
      data-compact={compact}
      data-expanded={expanded}
    >
      {collapsibleOnNarrow ? (
        <button
          className={styles.historyToggle}
          type="button"
          aria-expanded={expanded}
          aria-controls="conversation-history"
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? "Hide chats" : "Show chats"}
        </button>
      ) : null}
      <nav
        id="conversation-history"
        className={styles.list}
        aria-label="Conversation history"
      >
        {compact ? (
          <div className={styles.headingRow}>
            <h2>Chats</h2>
            {newChat}
          </div>
        ) : null}
        {compact ? (
          <label className={styles.compactFilter}>
            <span>Show</span>
            <select
              aria-label="Filter conversations"
              value={filter}
              onChange={(event) =>
                setFilter(event.target.value as ConversationFilter)
              }
            >
              <option value="all">All</option>
              <option value="private">Only you</option>
              <option value="shared">Shared</option>
              <option value="archived">Archived</option>
            </select>
          </label>
        ) : (
          <div className={styles.toolbar}>
            <div className={styles.filters} aria-label="Filter conversations">
              {(
                [
                  ["all", "All"],
                  ["private", "Only you"],
                  ["shared", "Shared"],
                  ["archived", "Archived"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={filter === value}
                  onClick={() => setFilter(value)}
                >
                  {label}
                </button>
              ))}
            </div>
            {newChat}
          </div>
        )}
        {index.privateUnavailable ? (
          <p role="status">
            Private conversations couldn&apos;t load right now.{" "}
            <a href="/chats">Try again</a>
          </p>
        ) : null}
        {index.sharedUnavailable ? (
          <p role="status">
            Shared conversations couldn&apos;t load right now.{" "}
            <a href="/chats">Try again</a>
          </p>
        ) : null}
        <ul className={styles.rows}>
          {items.map((item) => (
            <li className={styles.row} key={item.key}>
              {item.kind === "private_thread" && onOpenThread ? (
                <button
                  className={styles.item}
                  type="button"
                  data-thread-id={item.id}
                  aria-current={
                    selectedThreadId === item.id ? "page" : undefined
                  }
                  disabled={
                    controlsDisabled ||
                    privateThreadSelectionDisabled ||
                    selectedThreadId === item.id
                  }
                  onClick={() => onOpenThread(item.id)}
                >
                  <ConversationRowText item={item} />
                </button>
              ) : (
                <Link
                  className={styles.item}
                  data-thread-id={
                    item.kind === "private_thread" ? item.id : undefined
                  }
                  href={item.href}
                  prefetch={false}
                  aria-current={
                    selectedRoomId === item.id && item.kind === "shared_room"
                      ? "page"
                      : undefined
                  }
                >
                  <ConversationRowText item={item} />
                </Link>
              )}
              {item.kind === "shared_room" && item.caseSummary?.roomId ? (
                <details className={styles.rowActions}>
                  <summary aria-label={`Actions for ${item.title}`}>
                    More
                  </summary>
                  <RoomArchiveButton
                    archived={item.archived}
                    actorUserId={actorUserId}
                    reloadRisk={archiveReloadRisk}
                    state={archive.stateFor(item.caseSummary.roomId)}
                    onChange={() => {
                      const summary = item.caseSummary;
                      if (summary?.roomId) {
                        void archive.changeArchivePreference(
                          summary.roomId,
                          item.archived,
                          summary.archiveVersion,
                        );
                      }
                    }}
                  />
                  <p className={styles.rowActionHint}>
                    Only your list changes.
                  </p>
                </details>
              ) : null}
            </li>
          ))}
        </ul>
        {items.length === 0 ? (
          <p className={styles.empty} role="status">
            {emptyConversationMessage(filter)}
          </p>
        ) : null}
        {items.length === 0 && filter === "shared" ? (
          <Link className={styles.emptyAction} href="/home" prefetch={false}>
            Start one from Home
          </Link>
        ) : null}
        {page.olderCursor && filter !== "shared" ? (
          <button
            className={styles.loadMore}
            type="button"
            disabled={loading || controlsDisabled}
            onClick={() => void loadMore()}
          >
            {loading ? "Loading conversations…" : "Load older conversations"}
          </button>
        ) : null}
        {readError ? (
          <p role="alert">
            Older private conversations could not be loaded. Your current list
            remains available.
          </p>
        ) : null}
        <div className={styles.listUtilities}>
          {index.relationship?.lifecycle?.status === "linked" ? (
            <Link href="/cases/new" prefetch={false}>
              Start a Room
            </Link>
          ) : (
            <Link href="/relationship" prefetch={false}>
              Connect with your partner
            </Link>
          )}
        </div>
      </nav>
    </div>
  );
}

function ConversationRowText({
  item,
}: Readonly<{ item: ConversationIndexItem }>) {
  const status = conversationRowStatus(item);
  return (
    <>
      <strong>{item.title}</strong>
      <span>
        {item.audience} · <LocalDate value={item.updatedAt} />
      </span>
      {status ? <small>{status}</small> : null}
    </>
  );
}
