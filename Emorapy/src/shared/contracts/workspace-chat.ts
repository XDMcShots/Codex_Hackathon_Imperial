import { z } from "zod";

import {
  personalChatDocumentRevisionSchema,
  personalChatExcerptStartSchema,
  personalChatExcerptTextSchema,
  personalChatGrantRevisionSchema,
} from "./personal-chat-excerpt";

export const longTermMemoryRefSchema = z.strictObject({
  kind: z.literal("memory"),
});
export const personalCaseRefSchema = z.strictObject({
  kind: z.literal("case"),
  id: z.uuidv4(),
});
export const workspaceChatRefSchema = z.discriminatedUnion("kind", [
  longTermMemoryRefSchema,
  personalCaseRefSchema,
]);

export const workspaceChatSelectionSchema = z.strictObject({
  ref: workspaceChatRefSchema,
  documentRevision: personalChatDocumentRevisionSchema,
  start: personalChatExcerptStartSchema,
  text: personalChatExcerptTextSchema,
});

export const workspaceChatChangeSchema = z.discriminatedUnion("operation", [
  z.strictObject({
    operation: z.literal("allow"),
    revision: personalChatGrantRevisionSchema,
    selection: workspaceChatSelectionSchema,
  }),
  z.strictObject({
    operation: z.literal("revoke"),
    revision: personalChatGrantRevisionSchema,
  }),
]);

export type WorkspaceChatRef = z.infer<typeof workspaceChatRefSchema>;
export type WorkspaceChatSelection = z.infer<
  typeof workspaceChatSelectionSchema
>;
export type WorkspaceChatChange = z.infer<typeof workspaceChatChangeSchema>;
export type WorkspaceChatPermission = Readonly<{
  revision: z.infer<typeof personalChatGrantRevisionSchema>;
  selection: (WorkspaceChatSelection & Readonly<{ title: string }>) | null;
}>;
export type WorkspaceChatSetting = WorkspaceChatPermission &
  Readonly<{ chatAvailable: boolean }>;

export const personalWorkspaceExcerptSchema = workspaceChatSelectionSchema
  .omit({ start: true })
  .extend({
    ownerId: z.uuid(),
    purpose: z.literal("personal_chat_background"),
    grantId: z.uuidv4(),
  });

export type PersonalWorkspaceExcerpt = z.infer<
  typeof personalWorkspaceExcerptSchema
>;

export function sameWorkspaceChatRef(
  left: WorkspaceChatRef,
  right: WorkspaceChatRef,
) {
  return left.kind === "memory"
    ? right.kind === "memory"
    : right.kind === "case" && left.id === right.id;
}
