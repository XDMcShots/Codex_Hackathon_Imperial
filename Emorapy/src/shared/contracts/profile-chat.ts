import { z } from "zod";

export const profileChatNoteLimit = 800;

export const profileChatNoteTextSchema = z
  .string()
  .min(1)
  .max(profileChatNoteLimit)
  .refine(
    (text) =>
      text === text.trim() && !text.includes("\0") && text.isWellFormed(),
  );

export const profileChatRevisionSchema = z.string().regex(/^[a-f0-9]{64}$/);

export const profileChatSelectionSchema = z.strictObject({
  profileRevision: profileChatRevisionSchema,
  start: z.number().int().nonnegative(),
  text: profileChatNoteTextSchema,
});

const permissionRevisionSchema = z.union([z.literal("missing"), z.uuidv4()]);

export const profileChatChangeSchema = z.discriminatedUnion("operation", [
  z.strictObject({
    operation: z.literal("allow"),
    revision: permissionRevisionSchema,
    selection: profileChatSelectionSchema,
  }),
  z.strictObject({
    operation: z.literal("revoke"),
    revision: permissionRevisionSchema,
  }),
]);

export type ProfileChatSelection = z.infer<typeof profileChatSelectionSchema>;
export type ProfileChatChange = z.infer<typeof profileChatChangeSchema>;

export type ProfileChatPermission = Readonly<{
  revision: z.infer<typeof permissionRevisionSchema>;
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
