import { z } from "zod";

import {
  toolCallSchema,
  type ScopeProjection,
} from "@/server/ai/conversation-runtime/contracts/context";
import {
  sourceRefSchema,
  type SourceRef,
  type TurnIdentity,
} from "@/server/ai/conversation-runtime/contracts/turn";
import { taskTitleSchema } from "@/server/domain/support-workspace/contracts";

const idSchema = z.string().min(1);
const decimalStringSchema = z.string().regex(/^(0|[1-9][0-9]*)$/);

export const searchHistoryArgumentsSchema = z
  .object({
    query: z.string().min(1),
    cursor: idSchema.nullable(),
  })
  .strict();

export const readSourceArgumentsSchema = z
  .object({
    sourceId: idSchema,
    revision: decimalStringSchema.nullable(),
    cursor: idSchema.nullable(),
  })
  .strict();

export const toolArgumentsSchemas = {
  search_history: searchHistoryArgumentsSchema,
  read_source: readSourceArgumentsSchema,
  read_todo: z.strictObject({}),
} as const;

export const personalTodoResultLimit = 20;
export const personalTodoToolResultSchema = z
  .strictObject({
    kind: z.literal("personal_todo"),
    callId: idSchema,
    status: z.enum(["ok", "empty", "not_available"]),
    tasks: z
      .array(z.strictObject({ title: taskTitleSchema, completed: z.boolean() }))
      .max(personalTodoResultLimit),
    truncated: z.boolean(),
  })
  .refine(({ status, tasks, truncated }) =>
    status === "ok" ? tasks.length > 0 : tasks.length === 0 && !truncated,
  );

const toolResultItemSchema = z
  .object({
    ref: sourceRefSchema,
    text: z.string(),
    isExcerpt: z.boolean(),
    nextCursor: idSchema.nullable(),
  })
  .strict();

export const toolResultSchema = z
  .object({
    callId: idSchema,
    status: z.enum([
      "ok",
      "empty",
      "not_available",
      "stale",
      "budget_exhausted",
      "error",
    ]),
    items: z.array(toolResultItemSchema),
    nextCursor: idSchema.nullable(),
    truncated: z.boolean(),
    reason: idSchema.nullable(),
  })
  .strict()
  .superRefine((result, context) => {
    if (result.status !== "ok" && result.items.length > 0) {
      context.addIssue({
        code: "custom",
        path: ["items"],
        message: "Unsuccessful tool results cannot contain source text.",
      });
    }
    if (
      result.status !== "ok" &&
      result.status !== "empty" &&
      result.reason === null
    ) {
      context.addIssue({
        code: "custom",
        path: ["reason"],
        message: "Non-success tool results require a reason code.",
      });
    }
    if (
      result.nextCursor !== null ||
      result.items.some((item) => item.nextCursor !== null)
    ) {
      if (!result.truncated) {
        context.addIssue({
          code: "custom",
          path: ["truncated"],
          message: "A result with a next cursor must be marked truncated.",
        });
      }
    }
  });

export type SearchHistoryArguments = z.infer<
  typeof searchHistoryArgumentsSchema
>;
export type ReadSourceArguments = z.infer<typeof readSourceArgumentsSchema>;
export type ToolResult = z.infer<typeof toolResultSchema>;
export type PersonalTodoToolResult = z.infer<
  typeof personalTodoToolResultSchema
>;
export type ToolResultItem = z.infer<typeof toolResultItemSchema>;

/** C4 ToolCall schema remains owned by context.ts. */
export type ConversationRuntimeToolCall = z.infer<typeof toolCallSchema>;

export type ScopedReadServerContext = Readonly<{
  turn: TurnIdentity;
  scope: ScopeProjection;
  attemptId: string;
  callId: string;
}>;

/** Typed host port only; it deliberately supplies no executor or authorization policy. */
export interface ScopedReadTools {
  searchHistory(
    arguments_: SearchHistoryArguments,
    server: ScopedReadServerContext,
  ): Promise<ToolResult>;
  readSource(
    arguments_: ReadSourceArguments,
    server: ScopedReadServerContext,
  ): Promise<ToolResult>;
  readTodo?(server: ScopedReadServerContext): Promise<PersonalTodoToolResult>;
}

export type { SourceRef };
