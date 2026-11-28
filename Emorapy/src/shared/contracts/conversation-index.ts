import type { PrivateCaseSummary } from "./private-case";
import type { PrivateThreadListReadModel } from "./private-conversation";
import type { RelationshipOverview } from "./relationship";

export type ConversationFilter = "all" | "private" | "shared" | "archived";

export type ConversationIndex = Readonly<{
  privatePage: PrivateThreadListReadModel;
  cases: readonly PrivateCaseSummary[];
  relationship: RelationshipOverview | null;
  privateUnavailable: boolean;
  sharedUnavailable: boolean;
}>;

export type ConversationIndexItem = Readonly<{
  key: string;
  id: string;
  scope: "private" | "shared";
  kind: "private_thread" | "preparation" | "shared_room";
  title: string;
  audience: string;
  status: string;
  updatedAt: string;
  archived: boolean;
  href:
    | `/private?thread=${string}`
    | `/cases/${string}/prepare`
    | `/rooms/${string}`;
  caseSummary?: PrivateCaseSummary;
}>;

export function conversationIndexItems(
  privatePage: PrivateThreadListReadModel,
  cases: readonly PrivateCaseSummary[],
): readonly ConversationIndexItem[] {
  const items: ConversationIndexItem[] = privatePage.threads.map((thread) => ({
    key: `private:${thread.id}`,
    id: thread.id,
    scope: "private",
    kind: "private_thread",
    title:
      thread.status === "active"
        ? "Private conversation"
        : "Archived conversation",
    audience: "Only you",
    status: thread.status === "active" ? "With your companion" : "Read-only",
    updatedAt: thread.updatedAt,
    archived: thread.status === "archived",
    href: `/private?thread=${thread.id}`,
  }));
  for (const summary of cases) {
    const shared =
      summary.nextAction === "Open Room" && summary.roomId !== null;
    items.push({
      key: `case:${summary.id}`,
      id: shared ? summary.roomId! : summary.id,
      scope: shared ? "shared" : "private",
      kind: shared ? "shared_room" : "preparation",
      title: summary.neutralTopic,
      audience: shared
        ? `Shared · ${summary.participantNames?.join(" & ") || "Room participants"}`
        : "Only you · Room preparation",
      status: summary.publicStage,
      updatedAt: summary.updatedAt,
      archived: summary.archivedAt !== null,
      href: shared
        ? `/rooms/${summary.roomId}`
        : `/cases/${summary.id}/prepare`,
      caseSummary: summary,
    });
  }
  return items.sort(
    (a, b) =>
      b.updatedAt.localeCompare(a.updatedAt) || a.key.localeCompare(b.key),
  );
}

export function filterConversationItems(
  items: readonly ConversationIndexItem[],
  filter: ConversationFilter,
) {
  return items.filter((item) =>
    filter === "archived"
      ? item.archived
      : !item.archived && (filter === "all" || item.scope === filter),
  );
}
