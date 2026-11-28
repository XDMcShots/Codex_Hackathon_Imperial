import { z } from "zod";

import { companionPets } from "@/shared/contracts/companion";
import { workspaceTodoRevisionSchema } from "@/shared/contracts/personal-chat-todo";
import {
  longTermMemoryRefSchema,
  personalCaseRefSchema,
} from "@/shared/contracts/workspace-chat";

export const companionPetSchema = z.enum(companionPets);
export const companionChangeSchema = z.strictObject({
  pet: companionPetSchema,
});

export const taskTitleLimit = 160;
export const taskDescriptionLimit = 750;
export const caseTitleLimit = 120;
export const memoryCharacterLimit = 8_192;

const idSchema = z.uuidv4();
const revisionSchema = workspaceTodoRevisionSchema;

function singleLine(limit: number) {
  return z
    .string()
    .trim()
    .min(1)
    .max(limit)
    .refine(
      (value) => !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value) && value.isWellFormed(),
    );
}

export const memoryRefSchema = z.discriminatedUnion("kind", [
  longTermMemoryRefSchema,
  z.strictObject({ kind: z.literal("profile") }),
  personalCaseRefSchema,
]);

export const taskTitleSchema = singleLine(taskTitleLimit);
const caseTitleSchema = singleLine(caseTitleLimit);

export const taskDetailsSchema = z.strictObject({
  description: z
    .string()
    .max(taskDescriptionLimit)
    .refine(
      (value) =>
        value.isWellFormed() && !/\p{Cc}/u.test(value.replace(/[\t\r\n]/g, "")),
    )
    .optional(),
  date: z.iso
    .date()
    .refine((value) => !value.startsWith("0000-"))
    .optional(),
  time: z
    .string()
    .length(5)
    .regex(/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/)
    .optional(),
});

const editableTaskFields = {
  title: taskTitleSchema,
  ...taskDetailsSchema.shape,
};

export const taskSchema = z.strictObject({
  id: idSchema,
  ...editableTaskFields,
  completed: z.boolean(),
});

export const todoChangeSchema = z.discriminatedUnion("operation", [
  z.strictObject({
    operation: z.literal("add"),
    ...editableTaskFields,
    revision: revisionSchema,
  }),
  z.strictObject({
    operation: z.literal("edit"),
    id: idSchema,
    ...editableTaskFields,
    revision: revisionSchema,
  }),
  z.strictObject({
    operation: z.literal("complete"),
    id: idSchema,
    completed: z.boolean(),
    revision: revisionSchema,
  }),
  z.strictObject({
    operation: z.literal("delete"),
    id: idSchema,
    revision: revisionSchema,
  }),
]);

export const memoryChangeSchema = z.discriminatedUnion("operation", [
  z.strictObject({
    operation: z.literal("save"),
    ref: memoryRefSchema,
    revision: revisionSchema,
    markdown: z
      .string()
      .max(memoryCharacterLimit)
      .refine((value) => !value.includes("\0") && value.isWellFormed()),
  }),
  z.strictObject({
    operation: z.literal("create_case"),
    title: caseTitleSchema,
    revision: revisionSchema,
  }),
]);

export function caseTitleFromMarkdown(markdown: string) {
  const heading = /^# ([^\r\n]+)(?:\r?\n|$)/.exec(markdown);
  const title = caseTitleSchema.safeParse(heading?.[1]);
  return title.success ? title.data : null;
}

export type MemoryRef = z.infer<typeof memoryRefSchema>;
export type MemoryChange = z.infer<typeof memoryChangeSchema>;
export type TodoChange = z.infer<typeof todoChangeSchema>;
export type SupportTask = z.infer<typeof taskSchema>;

export type TodoSnapshot = Readonly<{
  items: readonly SupportTask[];
  revision: string;
}>;

export type MemoryDocument = Readonly<{
  ref: MemoryRef;
  title: string;
  markdown: string;
  revision: string;
}>;

export type MemoryCatalog = Readonly<{
  cases: ReadonlyArray<Readonly<{ id: string; title: string }>>;
  revision: string;
}>;

export type MemoryMutation = Readonly<{
  document: MemoryDocument;
  catalog?: MemoryCatalog;
}>;
