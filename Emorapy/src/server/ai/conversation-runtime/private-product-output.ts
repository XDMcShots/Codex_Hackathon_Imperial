import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";

import {
  conversationProductOutputSchema,
  conversationProductOutputTextFormat,
  parseConversationProductOutputText,
  privateProductOutputFormatName,
  type ConversationProductOutput,
} from "@/server/ai/conversation-runtime/conversation-product-output";

export { privateProductOutputFormatName };
export const privateProductOutputSchema = conversationProductOutputSchema;
export const personalCompanionOutputFormatName = "emorapy_private_result_v2";
const personalCompanionOutputSchema = privateProductOutputSchema
  .extend({ offerHumanSupport: z.boolean() })
  .strict();

export type PrivateProductOutput = ConversationProductOutput & {
  offerHumanSupport?: boolean;
};

type PrivateProductOutputFormat =
  | typeof privateProductOutputFormatName
  | typeof personalCompanionOutputFormatName;

export function isPrivateProductOutputFormat(
  format: unknown,
): format is PrivateProductOutputFormat {
  return (
    format === privateProductOutputFormatName ||
    format === personalCompanionOutputFormatName
  );
}

export function privateProductOutputTextFormat(
  formatName: PrivateProductOutputFormat = privateProductOutputFormatName,
) {
  if (formatName === personalCompanionOutputFormatName) {
    const format = zodTextFormat(personalCompanionOutputSchema, formatName);
    return {
      type: format.type,
      name: format.name,
      strict: true,
      schema: format.schema,
    };
  }
  return conversationProductOutputTextFormat(privateProductOutputFormatName);
}

export function parsePrivateProductOutputText(
  input: string,
  formatName: PrivateProductOutputFormat = privateProductOutputFormatName,
): PrivateProductOutput | null {
  if (formatName === personalCompanionOutputFormatName) {
    try {
      const result = personalCompanionOutputSchema.safeParse(JSON.parse(input));
      return result.success && result.data.userVisibleText.trim().length > 0
        ? result.data
        : null;
    } catch {
      return null;
    }
  }
  const result = parseConversationProductOutputText(input);
  if (!result || result.userVisibleText.trim().length === 0) {
    return null;
  }
  return result;
}
