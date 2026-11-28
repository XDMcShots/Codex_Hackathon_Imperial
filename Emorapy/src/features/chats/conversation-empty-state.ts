import type { ConversationFilter } from "@/shared/contracts/conversation-index";

const emptyMessages: Record<ConversationFilter, string> = {
  all: "No conversations yet.",
  private: "No private conversations yet.",
  shared: "No shared Rooms yet.",
  archived: "Nothing archived.",
};

export function emptyConversationMessage(filter: ConversationFilter) {
  return emptyMessages[filter];
}
