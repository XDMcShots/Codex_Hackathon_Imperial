import { describe, expect, it } from "vitest";

import { EnvironmentConfigurationError } from "@/server/config/environment";
import { parseOpenAIEnvironment } from "@/server/config/openai-environment";

const validEnvironment = {
  OPENAI_API_KEY: "synthetic-test-key",
  OPENAI_CREDENTIAL_PROFILE_KEY: "openai_primary_v1",
  OPENAI_ATTESTED_ORGANIZATION: "org_synthetic",
  OPENAI_ATTESTED_PROJECT: "proj_synthetic",
  OPENAI_SAFETY_IDENTIFIER_SECRET:
    "synthetic-safety-identifier-secret-32-characters",
  OPENAI_MODEL_PRIVATE: "gpt-5.6-luna",
  OPENAI_MODEL_SHARED: "gpt-5.6-sol",
  OPENAI_REASONING_EFFORT: "high",
  OPENAI_STORE: "false",
  MODEL_TIMEOUT_MS: "30000",
  UNRELATED_SECRET: "must-not-be-read",
};

describe("parseOpenAIEnvironment", () => {
  it("[EMO-CTX-EVAL-062] returns only the validated Luna-High server configuration", () => {
    expect(parseOpenAIEnvironment(validEnvironment)).toEqual({
      OPENAI_API_KEY: "synthetic-test-key",
      OPENAI_CREDENTIAL_PROFILE_KEY: "openai_primary_v1",
      OPENAI_ATTESTED_ORGANIZATION: "org_synthetic",
      OPENAI_ATTESTED_PROJECT: "proj_synthetic",
      OPENAI_SAFETY_IDENTIFIER_SECRET:
        "synthetic-safety-identifier-secret-32-characters",
      OPENAI_MODEL_PRIVATE: "gpt-5.6-luna",
      OPENAI_MODEL_SHARED: "gpt-5.6-sol",
      OPENAI_REASONING_EFFORT: "high",
      OPENAI_STORE: false,
      MODEL_TIMEOUT_MS: 30_000,
    });
  });

  it("[EMO-CTX-EVAL-063] retains Sol as an explicit Private rollback model", () => {
    expect(
      parseOpenAIEnvironment({
        ...validEnvironment,
        OPENAI_MODEL_PRIVATE: "gpt-5.6-sol",
      }).OPENAI_MODEL_PRIVATE,
    ).toBe("gpt-5.6-sol");
  });

  it.each(["low", "medium", "high"] as const)(
    "accepts %s as a conversation-only reasoning override",
    (effort) => {
      expect(
        parseOpenAIEnvironment({
          ...validEnvironment,
          OPENAI_REASONING_EFFORT_PRIVATE_CONVERSATION: effort,
          OPENAI_REASONING_EFFORT_SHARED_CONVERSATION: effort,
        }),
      ).toMatchObject({
        OPENAI_REASONING_EFFORT_PRIVATE_CONVERSATION: effort,
        OPENAI_REASONING_EFFORT_SHARED_CONVERSATION: effort,
      });
    },
  );

  it.each([
    ["missing API key", { OPENAI_API_KEY: undefined }],
    [
      "missing credential profile",
      { OPENAI_CREDENTIAL_PROFILE_KEY: undefined },
    ],
    [
      "short safety identifier secret",
      { OPENAI_SAFETY_IDENTIFIER_SECRET: "too-short" },
    ],
    ["unsupported private model", { OPENAI_MODEL_PRIVATE: "gpt-5.6-pro" }],
    ["implicit storage posture", { OPENAI_STORE: undefined }],
    ["enabled provider storage", { OPENAI_STORE: "true" }],
    ["unsupported effort", { OPENAI_REASONING_EFFORT: "xhigh" }],
    [
      "unsupported Private conversation effort",
      { OPENAI_REASONING_EFFORT_PRIVATE_CONVERSATION: "xhigh" },
    ],
    [
      "unsupported Shared conversation effort",
      { OPENAI_REASONING_EFFORT_SHARED_CONVERSATION: "none" },
    ],
    ["short timeout", { MODEL_TIMEOUT_MS: "4999" }],
  ])("fails closed for %s without exposing values", (_, override) => {
    const source = { ...validEnvironment, ...override };

    expect(() => parseOpenAIEnvironment(source)).toThrow(
      EnvironmentConfigurationError,
    );

    try {
      parseOpenAIEnvironment(source);
    } catch (error) {
      const message = (error as Error).message;
      expect(message).not.toContain(validEnvironment.OPENAI_API_KEY);
      expect(message).not.toContain(validEnvironment.UNRELATED_SECRET);
      for (const value of Object.values(override)) {
        if (value) expect(message).not.toContain(value);
      }
    }
  });
});
