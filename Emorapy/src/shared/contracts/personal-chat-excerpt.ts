import { z } from "zod";

export const personalChatExcerptLimit = 800;
export const personalChatExcerptTextSchema = z
  .string()
  .min(1)
  .max(personalChatExcerptLimit)
  .refine(
    (text) =>
      text === text.trim() && !text.includes("\0") && text.isWellFormed(),
  );

export const personalChatDocumentRevisionSchema = z
  .string()
  .regex(/^[a-f0-9]{64}$/);
export const personalChatGrantRevisionSchema = z.union([
  z.literal("missing"),
  z.uuidv4(),
]);

export const personalChatExcerptStartSchema = z.number().int().nonnegative();
export const personalChatExcerptLengthSchema = z
  .number()
  .int()
  .min(1)
  .max(personalChatExcerptLimit);
