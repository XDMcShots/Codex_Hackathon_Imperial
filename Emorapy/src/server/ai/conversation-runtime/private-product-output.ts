import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";

import {
  personalTodoCandidateSchema,
  type PersonalTodoCandidate,
} from "@/shared/contracts/personal-chat-todo";

import {
  conversationProductOutputSchema,
  conversationProductOutputTextFormat,
  parseConversationProductOutputText,
  privateProductOutputFormatName,
  type ConversationProductOutput,
} from "@/server/ai/conversation-runtime/conversation-product-output";

import {
  parsePersonalInterviewOutput,
  personalInterviewOutputFormatName,
  personalInterviewTextFormat,
} from "./personal-interview-output";

export { privateProductOutputFormatName };
export const privateProductOutputSchema = conversationProductOutputSchema;
export const personalCompanionOutputFormatName = "emorapy_private_result_v2";
export const personalTodoOutputFormatName = "emorapy_private_result_v3";
const personalCompanionOutputSchema = privateProductOutputSchema
  .extend({ offerHumanSupport: z.boolean() })
  .strict();
const personalTodoOutputSchema = personalCompanionOutputSchema.extend({
  todoAction: personalTodoCandidateSchema.nullable(),
});

export type PrivateProductOutput = ConversationProductOutput & {
  offerHumanSupport?: boolean;
  todoAction?: PersonalTodoCandidate | null;
};

type PrivateProductOutputFormat =
  | typeof privateProductOutputFormatName
  | typeof personalCompanionOutputFormatName
  | typeof personalTodoOutputFormatName
  | typeof personalInterviewOutputFormatName;

export function isPrivateProductOutputFormat(
  format: unknown,
): format is PrivateProductOutputFormat {
  return (
    format === privateProductOutputFormatName ||
    format === personalCompanionOutputFormatName ||
    format === personalTodoOutputFormatName ||
    format === personalInterviewOutputFormatName
  );
}

export function privateProductOutputTextFormat(
  formatName: PrivateProductOutputFormat = privateProductOutputFormatName,
) {
  if (formatName === personalInterviewOutputFormatName)
    return personalInterviewTextFormat();
  if (formatName !== privateProductOutputFormatName) {
    const schema =
      formatName === personalTodoOutputFormatName
        ? personalTodoOutputSchema
        : personalCompanionOutputSchema;
    const format = zodTextFormat(schema, formatName);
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
  if (formatName !== privateProductOutputFormatName) {
    try {
      if (formatName === personalInterviewOutputFormatName)
        return parsePersonalInterviewOutput(input);
      const schema =
        formatName === personalTodoOutputFormatName
          ? personalTodoOutputSchema
          : personalCompanionOutputSchema;
      const result = schema.safeParse(JSON.parse(input));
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
