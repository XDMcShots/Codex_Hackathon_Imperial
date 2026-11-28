import type { ResponseCreateParamsNonStreaming } from "openai/resources/responses/responses";
import { z } from "zod";

import {
  conversationModelProfileSchema,
  type ConversationModelProfile,
} from "@/server/ai/conversation-runtime/contracts/context";

const summaryTextBlockSchema = z
  .object({ type: z.literal("text"), text: z.string() })
  .strict();
const summaryUserMessageSchema = z
  .object({
    role: z.literal("user"),
    content: z.tuple([summaryTextBlockSchema]),
    timestamp: z.number().int().nonnegative().refine(Number.isSafeInteger),
  })
  .strict();
const summaryContextSchema = z
  .object({
    systemPrompt: z.string().min(1),
    messages: z.tuple([summaryUserMessageSchema]),
  })
  .strict();
const safetyIdentifierSchema = z
  .string()
  .refine((value) => value.trim().length > 0);
const positiveSafeIntegerSchema = z
  .number()
  .int()
  .positive()
  .refine(Number.isSafeInteger);

export type OpenAISummaryWireErrorCode =
  | "invalid_context"
  | "invalid_profile"
  | "invalid_output_limit"
  | "invalid_safety_identifier";

export class OpenAISummaryWireError extends Error {
  readonly code: OpenAISummaryWireErrorCode;

  constructor(code: OpenAISummaryWireErrorCode) {
    super(code);
    this.name = "OpenAISummaryWireError";
    this.code = code;
  }
}

function reject(code: OpenAISummaryWireErrorCode): never {
  throw new OpenAISummaryWireError(code);
}

/** Builds the single-turn, tool-free Responses request used for a summary. */
export function buildOpenAISummaryResponseRequest(
  untrustedContext: unknown,
  untrustedProfile: ConversationModelProfile,
  maxOutputTokens: number,
  safetyIdentifier: string,
): ResponseCreateParamsNonStreaming {
  let capturedContext: unknown;
  try {
    capturedContext = structuredClone(untrustedContext);
  } catch {
    return reject("invalid_context");
  }
  const contextResult = summaryContextSchema.safeParse(capturedContext);
  if (!contextResult.success) return reject("invalid_context");

  const profileResult =
    conversationModelProfileSchema.safeParse(untrustedProfile);
  if (!profileResult.success) return reject("invalid_profile");
  const profile = profileResult.data;
  if (
    profile.responseFormat !== undefined &&
    profile.responseFormat !== "plain_text"
  ) {
    return reject("invalid_profile");
  }

  const parsedOutputLimit =
    positiveSafeIntegerSchema.safeParse(maxOutputTokens);
  if (
    !parsedOutputLimit.success ||
    parsedOutputLimit.data > profile.maxOutputTokens
  ) {
    return reject("invalid_output_limit");
  }

  const parsedSafetyIdentifier =
    safetyIdentifierSchema.safeParse(safetyIdentifier);
  if (!parsedSafetyIdentifier.success)
    return reject("invalid_safety_identifier");

  const context = contextResult.data;
  const text = context.messages[0].content[0].text;
  return {
    model: profile.requestedModel,
    instructions: context.systemPrompt,
    input: [
      {
        role: "user",
        content: [{ type: "input_text", text }],
      },
    ],
    max_output_tokens: parsedOutputLimit.data,
    reasoning: { effort: profile.reasoningEffort },
    service_tier: profile.serviceTier,
    text: { format: { type: "text" }, verbosity: profile.verbosity },
    safety_identifier: parsedSafetyIdentifier.data,
    store: false,
    background: false,
    stream: false,
    truncation: "disabled",
    parallel_tool_calls: false,
    tool_choice: "none",
    tools: [],
  };
}
