import {
  conversationProductOutputSchema,
  conversationProductOutputTextFormat,
  parseConversationProductOutputText,
  privateProductOutputFormatName,
  type ConversationProductOutput,
} from "@/server/ai/conversation-runtime/conversation-product-output";

export { privateProductOutputFormatName };
export const privateProductOutputSchema = conversationProductOutputSchema;

export type PrivateProductOutput = ConversationProductOutput;

export function privateProductOutputTextFormat() {
  return conversationProductOutputTextFormat(privateProductOutputFormatName);
}

export function parsePrivateProductOutputText(
  input: string,
): PrivateProductOutput | null {
  const result = parseConversationProductOutputText(input);
  if (!result || result.userVisibleText.trim().length === 0) {
    return null;
  }
  return result;
}
