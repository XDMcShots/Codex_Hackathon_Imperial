import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";

export const privateProductOutputFormatName = "emorapy_private_result_v1";
export const sharedProductOutputFormatName = "emorapy_shared_result_v1";

export const conversationProductOutputSchema = z
  .object({
    userVisibleText: z.string().min(1).max(1500),
    safetyCheckRequested: z.boolean(),
  })
  .strict();

export type ConversationProductOutput = z.infer<
  typeof conversationProductOutputSchema
>;

export function conversationProductOutputTextFormat(
  formatName:
    | typeof privateProductOutputFormatName
    | typeof sharedProductOutputFormatName,
) {
  const format = zodTextFormat(conversationProductOutputSchema, formatName);
  return {
    type: format.type,
    name: format.name,
    strict: true,
    schema: format.schema,
  };
}

export function parseConversationProductOutputText(
  input: string,
): ConversationProductOutput | null {
  let value: unknown;
  try {
    value = JSON.parse(input) as unknown;
  } catch {
    return null;
  }

  const result = conversationProductOutputSchema.safeParse(value);
  return result.success ? result.data : null;
}
