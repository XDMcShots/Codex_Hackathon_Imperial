import { z } from "zod";

import {
  personalChatDocumentRevisionSchema as profileChatRevisionSchema,
  personalChatExcerptLimit as profileChatNoteLimit,
  personalChatExcerptStartSchema,
  personalChatExcerptTextSchema as profileChatNoteTextSchema,
  personalChatGrantRevisionSchema,
} from "./personal-chat-excerpt";

export {
  profileChatNoteLimit,
  profileChatNoteTextSchema,
  profileChatRevisionSchema,
};

export const profileChatSelectionSchema = z.strictObject({
  profileRevision: profileChatRevisionSchema,
  start: personalChatExcerptStartSchema,
  text: profileChatNoteTextSchema,
});

export const profileChatChangeSchema = z.discriminatedUnion("operation", [
  z.strictObject({
    operation: z.literal("allow"),
    revision: personalChatGrantRevisionSchema,
    selection: profileChatSelectionSchema,
  }),
  z.strictObject({
    operation: z.literal("revoke"),
    revision: personalChatGrantRevisionSchema,
  }),
]);

export type ProfileChatSelection = z.infer<typeof profileChatSelectionSchema>;
export type ProfileChatChange = z.infer<typeof profileChatChangeSchema>;

export type ProfileChatPermission = Readonly<{
  revision: z.infer<typeof personalChatGrantRevisionSchema>;
  profileRevision: string;
  selection: ProfileChatSelection | null;
}>;

export type ProfileChatSetting = ProfileChatPermission &
  Readonly<{ chatAvailable: boolean }>;

export const personalProfileNoteSchema = z.strictObject({
  ownerId: z.uuid(),
  purpose: z.literal("personal_chat_background"),
  source: z.literal("saved_profile_note"),
  profileRevision: profileChatRevisionSchema,
  grantId: z.uuidv4(),
  text: profileChatNoteTextSchema,
});

export type PersonalProfileNote = z.infer<typeof personalProfileNoteSchema>;
