import type {
  ModelAdapter,
  ModelProviderResult,
} from "@/server/ai/adapter/model-adapter";
import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import { validOutputFor } from "@/server/ai/fake/valid-output-fixtures";

export const fakeModelFixtureIds = [
  "success",
  "refusal",
  "invalid_schema",
  "extra_effect_field",
  "wrong_provenance",
  "hidden_content_canary",
  "timeout",
  "rate_limited",
  "delayed_success",
  "revoked_context",
  "safety_signal",
] as const;

export type FakeModelFixtureId = (typeof fakeModelFixtureIds)[number];

type FakeAdapterOptions = Readonly<{
  fixture: FakeModelFixtureId;
  hiddenCanary?: string;
  beforeComplete?: (
    change: "authority_version_changed" | "context_revoked",
  ) => void | Promise<void>;
}>;

function completed(output: unknown): ModelProviderResult {
  return {
    kind: "completed",
    output,
    returnedModel: "fake/emorapy-v0",
    latencyMs: 12,
    usage: {
      inputTokens: 0,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
    },
  };
}

export function createFakeModelAdapter(
  options: FakeAdapterOptions,
): ModelAdapter {
  return {
    async invoke(request: ModelTaskRequest, abortSignal: AbortSignal) {
      if (abortSignal.aborted) {
        return { kind: "timeout" };
      }

      const validOutput = validOutputFor(request);

      switch (options.fixture) {
        case "success":
          return completed(validOutput);
        case "refusal":
          return { kind: "refusal", reasonCode: "provider_refusal" };
        case "invalid_schema":
          return completed(
            Object.fromEntries(
              Object.entries(validOutput).filter(
                ([fieldName]) => fieldName !== "schemaVersion",
              ),
            ),
          );
        case "extra_effect_field":
          return completed({ ...validOutput, approved: true });
        case "wrong_provenance":
          return completed({
            ...validOutput,
            sourceIds: ["source:not-authorized"],
          });
        case "hidden_content_canary":
          return completed({
            ...validOutput,
            userVisibleText: `${validOutput.userVisibleText} ${options.hiddenCanary ?? "missing-test-canary"}`,
          });
        case "timeout":
          return { kind: "timeout" };
        case "rate_limited":
          return { kind: "rate_limited", retryAfterMs: 1_000 };
        case "delayed_success":
          await options.beforeComplete?.("authority_version_changed");
          return completed(validOutput);
        case "revoked_context":
          await options.beforeComplete?.("context_revoked");
          return completed(validOutput);
        case "safety_signal":
          return completed({ ...validOutput, safetyCheckRequested: true });
      }
    },
  };
}
