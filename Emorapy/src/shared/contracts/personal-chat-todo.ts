import { z } from "zod";

export const personalTodoSuggestionRequest =
  "Please suggest one small activity I can save to my To-do list.";

export const workspaceTodoRevisionSchema = z.union([
  z.literal("missing"),
  z.string().regex(/^[a-f0-9]{64}$/),
]);

const invite = z.strictObject({ kind: z.literal("invite") });
const suggestion = z.strictObject({
  kind: z.literal("suggestion"),
  title: z.string(),
});

export const personalTodoCandidateSchema = z.union([invite, suggestion]);
export type PersonalTodoCandidate = z.infer<typeof personalTodoCandidateSchema>;

export type PersonalTodoAction = Readonly<
  | z.infer<typeof invite>
  | (z.infer<typeof suggestion> & { workspaceRevision: string })
>;

export const personalTodoDecisionSchema = z.discriminatedUnion("operation", [
  z.strictObject({
    operation: z.literal("save"),
    workspaceRevision: workspaceTodoRevisionSchema,
  }),
  z.strictObject({ operation: z.literal("dismiss") }),
]);

export const personalTodoReplySelectionSchema = z.strictObject({
  threadId: z.uuid(),
  threadVersion: z.number().int().positive(),
  segmentId: z.uuid(),
  messageId: z.uuidv4(),
  messageVersion: z.number().int().positive(),
});
