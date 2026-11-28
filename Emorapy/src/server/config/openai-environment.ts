import { z } from "zod";

import { EnvironmentConfigurationError } from "@/server/config/environment";

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

const openAIEnvironmentSchema = z
  .object({
    OPENAI_API_KEY: z.string().min(1),
    OPENAI_CREDENTIAL_PROFILE_KEY: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9]+(?:_[a-z0-9]+)*$/),
    OPENAI_ATTESTED_ORGANIZATION: z
      .string()
      .max(128)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/)
      .nullable(),
    OPENAI_ATTESTED_PROJECT: z
      .string()
      .max(128)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/)
      .nullable(),
    OPENAI_SAFETY_IDENTIFIER_SECRET: z.string().min(32).max(512),
    OPENAI_MODEL_PRIVATE: z.enum(["gpt-5.6-luna", "gpt-5.6-sol"]),
    OPENAI_MODEL_SHARED: z.literal("gpt-5.6-sol"),
    OPENAI_REASONING_EFFORT: z.enum(["low", "medium", "high"]),
    OPENAI_REASONING_EFFORT_PRIVATE_CONVERSATION: z
      .enum(["low", "medium", "high"])
      .optional(),
    OPENAI_REASONING_EFFORT_SHARED_CONVERSATION: z
      .enum(["low", "medium", "high"])
      .optional(),
    OPENAI_STORE: z.literal("false").transform(() => false as const),
    MODEL_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(120_000),
  })
  .readonly();

export type OpenAIEnvironment = z.infer<typeof openAIEnvironmentSchema>;
export type OpenAIReasoningEffort =
  OpenAIEnvironment["OPENAI_REASONING_EFFORT"];

export function openAIPrivateConversationReasoningEffort(
  configuration: Pick<
    OpenAIEnvironment,
    "OPENAI_REASONING_EFFORT" | "OPENAI_REASONING_EFFORT_PRIVATE_CONVERSATION"
  >,
): OpenAIReasoningEffort {
  return (
    configuration.OPENAI_REASONING_EFFORT_PRIVATE_CONVERSATION ??
    configuration.OPENAI_REASONING_EFFORT
  );
}

export function openAISharedConversationReasoningEffort(
  configuration: Pick<
    OpenAIEnvironment,
    "OPENAI_REASONING_EFFORT" | "OPENAI_REASONING_EFFORT_SHARED_CONVERSATION"
  >,
  unsetFallback: OpenAIReasoningEffort = configuration.OPENAI_REASONING_EFFORT,
): OpenAIReasoningEffort {
  return (
    configuration.OPENAI_REASONING_EFFORT_SHARED_CONVERSATION ?? unsetFallback
  );
}

function ownedOpenAIValues(source: EnvironmentSource) {
  return {
    OPENAI_API_KEY: source.OPENAI_API_KEY,
    OPENAI_CREDENTIAL_PROFILE_KEY: source.OPENAI_CREDENTIAL_PROFILE_KEY,
    OPENAI_ATTESTED_ORGANIZATION:
      source.OPENAI_ATTESTED_ORGANIZATION?.trim() || null,
    OPENAI_ATTESTED_PROJECT: source.OPENAI_ATTESTED_PROJECT?.trim() || null,
    OPENAI_SAFETY_IDENTIFIER_SECRET: source.OPENAI_SAFETY_IDENTIFIER_SECRET,
    OPENAI_MODEL_PRIVATE: source.OPENAI_MODEL_PRIVATE,
    OPENAI_MODEL_SHARED: source.OPENAI_MODEL_SHARED,
    OPENAI_REASONING_EFFORT: source.OPENAI_REASONING_EFFORT,
    ...(source.OPENAI_REASONING_EFFORT_PRIVATE_CONVERSATION === undefined
      ? {}
      : {
          OPENAI_REASONING_EFFORT_PRIVATE_CONVERSATION:
            source.OPENAI_REASONING_EFFORT_PRIVATE_CONVERSATION,
        }),
    ...(source.OPENAI_REASONING_EFFORT_SHARED_CONVERSATION === undefined
      ? {}
      : {
          OPENAI_REASONING_EFFORT_SHARED_CONVERSATION:
            source.OPENAI_REASONING_EFFORT_SHARED_CONVERSATION,
        }),
    OPENAI_STORE: source.OPENAI_STORE,
    MODEL_TIMEOUT_MS: source.MODEL_TIMEOUT_MS,
  };
}

export function parseOpenAIEnvironment(
  source: EnvironmentSource,
): OpenAIEnvironment {
  const result = openAIEnvironmentSchema.safeParse(ownedOpenAIValues(source));

  if (!result.success) {
    const invalidVariables = [
      ...new Set(
        result.error.issues.map((issue) =>
          String(issue.path[0] ?? "openai_environment"),
        ),
      ),
    ].sort();

    throw new EnvironmentConfigurationError(invalidVariables);
  }

  return result.data;
}

let openAIEnvironment: OpenAIEnvironment | undefined;

export function getOpenAIEnvironment(): OpenAIEnvironment {
  openAIEnvironment ??= parseOpenAIEnvironment(process.env);
  return openAIEnvironment;
}
