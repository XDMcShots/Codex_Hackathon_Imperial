import type { ConversationIndexItem } from "@/shared/contracts/conversation-index";

const quietStatuses = new Set([
  "Room active",
  "With your companion",
  "Read-only",
]);

// A row shows a status only when it tells the person something new.
export function conversationRowStatus(item: ConversationIndexItem) {
  const status = quietStatuses.has(item.status) ? null : item.status;
  if (!item.archived) return status;
  return status ? `${status} · Archived` : "Archived";
}
