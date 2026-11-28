import { mkdtempSync, readFileSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import OpenAI from "openai";
import type { ResponseCreateParamsNonStreaming } from "openai/resources/responses/responses";
import { describe, expect, it } from "vitest";

import { buildConversationResponseRequest } from "@/server/ai/conversation-runtime/openai-wire";
import { createInitialConversationRequestPreview } from "@/server/ai/conversation-runtime/openai-conversation-replay";
import { createHardenedOpenAIInputTokenCountBoundary } from "@/server/ai/openai/hardened-openai-responses-boundary";
import { buildOpenAIResponseRequest } from "@/server/ai/openai/openai-model-adapter";
import type { OpenAIEnvironment } from "@/server/config/openai-environment";
import { createEcr001Wp15BudgetGate } from "../../scripts/evaluation/ecr001-wp15-budget";
import { openEcr001Wp15BatchReceipt } from "../../scripts/evaluation/ecr001-wp15-batch-receipt";
import {
  createEcr001Wp15LegacyFetch,
  type Ecr001Wp15LegacyCountBoundary,
  type Ecr001Wp15LegacyCountOutboundPreflight,
  type Ecr001Wp15LegacyCountRequest,
  type Ecr001Wp15LegacyFetchRequest,
} from "../../scripts/evaluation/ecr001-wp15-legacy-fetch";
import { createEcr001Wp15NativeFetch } from "../../scripts/evaluation/ecr001-wp15-native-fetch";
import { projectEcr001Wp15GenerationRequest } from "../../scripts/evaluation/ecr001-wp15-wire";
import { modelTaskRequestFixture } from "../fixtures/model-task-request";
import { personalWireInput } from "../fixtures/conversation-runtime/wire";

const responsesURL = "https://api.openai.com/v1/responses";
const configuration: OpenAIEnvironment = {
  OPENAI_API_KEY: "synthetic-eval-key",
  OPENAI_CREDENTIAL_PROFILE_KEY: "openai_primary_v1",
  OPENAI_ATTESTED_ORGANIZATION: "org_synthetic_eval",
  OPENAI_ATTESTED_PROJECT: "proj_synthetic_eval",
  OPENAI_SAFETY_IDENTIFIER_SECRET:
    "synthetic-eval-safety-identifier-secret-32-characters",
  OPENAI_MODEL_PRIVATE: "gpt-5.6-luna",
  OPENAI_MODEL_SHARED: "gpt-5.6-sol",
  OPENAI_REASONING_EFFORT: "high",
  OPENAI_STORE: false,
  MODEL_TIMEOUT_MS: 5_000,
};

function temporaryReceipt() {
  const directory = mkdtempSync(join(tmpdir(), "ecr001-wp15-preflight-"));
  const path = join(directory, "batch.jsonl");
  const receipt = openEcr001Wp15BatchReceipt({
    path,
    batchId: "wp15-preflight-batch",
    sourceDigest: "a".repeat(64),
  });
  return Object.freeze({
    path,
    receipt,
    cleanup: () => {
      receipt.close();
      unlinkSync(path);
      rmdirSync(directory);
    },
  });
}

function readReceipt(path: string): Record<string, unknown>[] {
  return readFileSync(path, "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

async function captureSdkGeneration(
  request: ResponseCreateParamsNonStreaming,
  clientRequestId: string,
): Promise<string> {
  let serializedRequest: string | null = null;
  const client = new OpenAI({
    apiKey: "synthetic-eval-key",
    baseURL: "https://api.openai.com/v1",
    maxRetries: 0,
    fetch: async (input, init) => {
      const rawRequest = new Request(input, init);
      serializedRequest = await rawRequest.clone().text();
      return new Response(
        JSON.stringify({
          id: "resp_wp15_preflight_capture",
          object: "response",
          created_at: 1,
          status: "completed",
          model: request.model,
          output: [],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  await client.responses.create(request, {
    headers: { "x-client-request-id": clientRequestId },
  });
  if (serializedRequest === null) {
    throw new Error("wp15_preflight_generation_body_missing");
  }
  return serializedRequest;
}

type CountBoundaryMode =
  "exact" | "wrong_bytes" | "wrong_client_id" | "wrong_returned_request";

function createCountBoundary(mode: CountBoundaryMode) {
  const rawRequests: Ecr001Wp15LegacyCountRequest[] = [];
  let activePreflight: Ecr001Wp15LegacyCountOutboundPreflight | null = null;
  let preflightCalls = 0;
  let syntheticCountResponses = 0;

  const rawSdkFetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const observed: Ecr001Wp15LegacyCountRequest = Object.freeze({
      url: request.url,
      method: request.method.toUpperCase(),
      serializedRequest: await request.clone().text(),
      clientRequestId: request.headers.get("x-client-request-id"),
    });
    rawRequests.push(observed);
    if (!activePreflight) {
      throw new Error("wp15_preflight_verifier_missing");
    }

    const outbound =
      mode === "wrong_bytes"
        ? { ...observed, serializedRequest: `${observed.serializedRequest} ` }
        : mode === "wrong_client_id"
          ? { ...observed, clientRequestId: "wrong-count-request-id" }
          : observed;
    try {
      activePreflight(outbound);
    } catch {
      // Model a caller attempting to reuse a failed one-shot verifier.
      activePreflight(observed);
      throw new Error("wp15_preflight_unexpectedly_accepted_retry");
    }

    syntheticCountResponses += 1;
    return new Response(
      JSON.stringify({ object: "response.input_tokens", input_tokens: 73 }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  const hardenedBoundary = createHardenedOpenAIInputTokenCountBoundary({
    environment: Object.freeze({}),
    profile: {
      credentialProfileKey: "wp15_preflight_synthetic",
      apiKey: "synthetic-count-only-key",
      organization: null,
      project: null,
      timeoutMs: 5_000,
    },
    fetch: rawSdkFetch,
  });

  const boundary: Ecr001Wp15LegacyCountBoundary = Object.freeze({
    countInputTokens: async (countRequest, requestOptions) => {
      const capturedIndex = rawRequests.length;
      const previousPreflight = activePreflight;
      activePreflight = (outbound) => {
        preflightCalls += 1;
        requestOptions.preflightOutbound(outbound);
      };
      try {
        const execution = await hardenedBoundary.countInputTokens(
          countRequest,
          {
            clientRequestId: requestOptions.clientRequestId,
            ...(requestOptions.abortSignal
              ? { abortSignal: requestOptions.abortSignal }
              : {}),
          },
        );
        const outbound = rawRequests[capturedIndex];
        if (!outbound) {
          throw new Error("wp15_preflight_raw_request_missing");
        }
        return {
          data: execution.data,
          response: execution.response,
          request:
            mode === "wrong_returned_request"
              ? { ...outbound, clientRequestId: "wrong-returned-count-id" }
              : outbound,
        };
      } finally {
        activePreflight = previousPreflight;
      }
    },
  });

  return Object.freeze({
    boundary,
    rawRequests,
    get preflightCalls() {
      return preflightCalls;
    },
    get syntheticCountResponses() {
      return syntheticCountResponses;
    },
  });
}

function personalLegacyGenerationRequest(
  serializedRequest: string,
  clientRequestId: string,
): Ecr001Wp15LegacyFetchRequest {
  return Object.freeze({
    url: responsesURL,
    method: "POST",
    serializedRequest,
    clientRequestId,
  });
}

describe("WP15 D4 legacy count outbound preflight", () => {
  it("verifies the raw SDK POST before count transport and accepts short slot _2", async () => {
    const fixture = modelTaskRequestFixture("AI-PRI-CONVERSE-001", {
      principalScope: "owner:wp15-preflight-eval",
    });
    const request = buildOpenAIResponseRequest(fixture, configuration);
    const clientRequestId = "req_wp15_preflight_personal_legacy_2";
    const serializedRequest = await captureSdkGeneration(
      request,
      clientRequestId,
    );
    const temporary = temporaryReceipt();
    try {
      const budget = createEcr001Wp15BudgetGate();
      const count = createCountBoundary("exact");
      const adapter = createEcr001Wp15LegacyFetch({
        slotId: "personal_legacy_2",
        budget,
        receipt: temporary.receipt,
        countBoundary: count.boundary,
      });
      let generationCalls = 0;
      const generationTransport = async () => {
        generationCalls += 1;
        return new Response("synthetic generation", { status: 200 });
      };
      const response = await adapter(
        personalLegacyGenerationRequest(serializedRequest, clientRequestId),
        generationTransport,
      );

      expect(response.status).toBe(200);
      expect(generationCalls).toBe(1);
      expect(count.preflightCalls).toBe(1);
      expect(count.syntheticCountResponses).toBe(1);
      expect(count.rawRequests).toHaveLength(1);
      expect(count.rawRequests[0]).toMatchObject({
        url: `${responsesURL}/input_tokens`,
        method: "POST",
        clientRequestId: expect.stringMatching(/^legacy_count_[a-f0-9]{64}$/),
      });
      expect(budget.snapshot()).toMatchObject({
        status: "ready",
        countedInputs: [{ slotId: "personal_legacy_2", inputTokens: 73 }],
        generatedSlots: ["personal_legacy_2"],
      });
      expect(readReceipt(temporary.path)).toMatchObject([
        {
          event: "batch_opened",
        },
        {
          event: "generation_reserved",
          sequence: 1,
          slotId: "personal_legacy_2",
        },
        {
          event: "generation_result",
          sequence: 1,
          slotId: "personal_legacy_2",
          outcome: "completed",
        },
      ]);
    } finally {
      temporary.cleanup();
    }
  });

  it.each([
    {
      mode: "wrong_bytes",
      expectedError: "ecr001_legacy_count_outbound_reused",
      expectedPreflightCalls: 2,
      expectedCountResponses: 0,
    },
    {
      mode: "wrong_client_id",
      expectedError: "ecr001_legacy_count_outbound_reused",
      expectedPreflightCalls: 2,
      expectedCountResponses: 0,
    },
    {
      mode: "wrong_returned_request",
      expectedError: "ecr001_legacy_count_response_invalid",
      expectedPreflightCalls: 1,
      expectedCountResponses: 1,
    },
  ] as const)(
    "rejects raw or returned count evidence that differs from the approved outbound ($mode)",
    async ({
      mode,
      expectedError,
      expectedPreflightCalls,
      expectedCountResponses,
    }) => {
      const fixture = modelTaskRequestFixture("AI-PRI-CONVERSE-001", {
        principalScope: `owner:wp15-preflight-${mode}`,
      });
      const request = buildOpenAIResponseRequest(fixture, configuration);
      const serializedRequest = await captureSdkGeneration(
        request,
        `req_wp15_preflight_${mode}`,
      );
      const temporary = temporaryReceipt();
      try {
        const budget = createEcr001Wp15BudgetGate();
        const count = createCountBoundary(mode);
        const adapter = createEcr001Wp15LegacyFetch({
          slotId: "personal_legacy_1",
          budget,
          receipt: temporary.receipt,
          countBoundary: count.boundary,
        });
        let generationCalls = 0;
        const generationTransport = async () => {
          generationCalls += 1;
          return new Response("must not generate", { status: 200 });
        };

        await expect(
          adapter(
            personalLegacyGenerationRequest(
              serializedRequest,
              `req_wp15_preflight_${mode}`,
            ),
            generationTransport,
          ),
        ).rejects.toThrow(expectedError);
        expect(count.rawRequests).toHaveLength(1);
        expect(count.preflightCalls).toBe(expectedPreflightCalls);
        expect(count.syntheticCountResponses).toBe(expectedCountResponses);
        expect(generationCalls).toBe(0);
        expect(budget.snapshot()).toMatchObject({
          status: "stopped",
          stopReason: "count_unavailable",
          generatedSlots: [],
        });
        expect(readReceipt(temporary.path)).toHaveLength(1);
      } finally {
        temporary.cleanup();
      }
    },
  );

  it("allows each exact _2 short slot singly and rejects cross-lane sequences", () => {
    const temporary = temporaryReceipt();
    try {
      for (const slotId of ["personal_legacy_2", "shared_legacy_2"] as const) {
        expect(
          createEcr001Wp15LegacyFetch({
            slotId,
            budget: createEcr001Wp15BudgetGate(),
            receipt: temporary.receipt,
            countBoundary: createCountBoundary("exact").boundary,
          }),
        ).toEqual(expect.any(Function));
      }
      for (const slotId of ["personal_ecr_2", "shared_ecr_2"] as const) {
        expect(
          createEcr001Wp15NativeFetch({
            slotId,
            scope: { operationId: "operation_wp15_short_slot_2" },
            budget: createEcr001Wp15BudgetGate(),
            receipt: temporary.receipt,
            resolveCountOperation: async ({ operationId }) => ({
              operationId,
            }),
            readVerifiedGenerationAdmission: async () => null,
          }),
        ).toEqual(expect.any(Function));
      }
      expect(() =>
        createEcr001Wp15NativeFetch({
          slotId: "personal_ecr_1",
          subsequentSlotIds: ["shared_ecr_2"],
          scope: { operationId: "operation_wp15_cross_lane" },
          budget: createEcr001Wp15BudgetGate(),
          receipt: temporary.receipt,
          resolveCountOperation: async ({ operationId }) => ({ operationId }),
          readVerifiedGenerationAdmission: async () => null,
        }),
      ).toThrow("ecr001_native_fetch_slot_invalid");
      expect(() =>
        createEcr001Wp15NativeFetch({
          slotId: "personal_ecr_1",
          subsequentSlotIds: ["personal_ecr_2"],
          scope: { operationId: "operation_wp15_same_lane_short_sequence" },
          budget: createEcr001Wp15BudgetGate(),
          receipt: temporary.receipt,
          resolveCountOperation: async ({ operationId }) => ({ operationId }),
          readVerifiedGenerationAdmission: async () => null,
        }),
      ).toThrow("ecr001_native_fetch_slot_invalid");
      expect(() =>
        createEcr001Wp15NativeFetch({
          slotId: "shared_long_history_1",
          subsequentSlotIds: ["shared_long_history_3"],
          scope: { operationId: "operation_wp15_wrong_long_slot" },
          budget: createEcr001Wp15BudgetGate(),
          receipt: temporary.receipt,
          resolveCountOperation: async ({ operationId }) => ({ operationId }),
          readVerifiedGenerationAdmission: async () => null,
        }),
      ).toThrow("ecr001_native_fetch_slot_invalid");
    } finally {
      temporary.cleanup();
    }
  });

  it("runs an exact Personal native _2 slot with supplied admission evidence", async () => {
    const input = personalWireInput();
    const nativeRequest = buildConversationResponseRequest({
      ...input,
      profile: {
        ...input.profile,
        requestedModel: "gpt-5.6-luna",
        serviceTier: "default",
      },
    });
    const preview = createInitialConversationRequestPreview(nativeRequest);
    const serializedGeneration = await captureSdkGeneration(
      JSON.parse(preview.serializedRequest) as ResponseCreateParamsNonStreaming,
      "req_wp15_native_personal_2",
    );
    const projection = projectEcr001Wp15GenerationRequest({
      lane: "personal_ecr",
      serializedRequest: serializedGeneration,
    });
    if (projection.status !== "projected") {
      throw new Error("wp15_preflight_native_projection_rejected");
    }

    const temporary = temporaryReceipt();
    try {
      const budget = createEcr001Wp15BudgetGate();
      const operationId = "operation_wp15_native_personal_2";
      const countId = "count_wp15_native_personal_2";
      const nativeFetch = createEcr001Wp15NativeFetch({
        slotId: "personal_ecr_2",
        scope: { operationId },
        budget,
        receipt: temporary.receipt,
        resolveCountOperation: async () => ({ operationId }),
        readVerifiedGenerationAdmission: async (read) => ({
          operationId: read.operationId,
          evidence: {
            schemaVersion: "ecr001_wp15_native_admission_evidence/1",
            countId: read.countId,
            lane: "personal_ecr",
            slotId: read.slotId,
            model: read.projection.model,
            operationId: read.operationId,
            requestDigest: read.projection.requestDigest,
            projectionDigest: read.projection.projectionDigest,
            inputTokens: 73,
            outputTokenLimit: read.projection.outputTokenLimit,
          },
        }),
      });
      const countResponse = await nativeFetch(
        {
          url: `${responsesURL}/input_tokens`,
          method: "POST",
          serializedRequest: JSON.stringify(projection.countRequest),
          clientRequestId: countId,
        },
        async () =>
          new Response(
            JSON.stringify({
              object: "response.input_tokens",
              input_tokens: 73,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      );
      expect(countResponse.status).toBe(200);
      const generationResponse = await nativeFetch(
        {
          url: responsesURL,
          method: "POST",
          serializedRequest: serializedGeneration,
          clientRequestId: "req_wp15_native_personal_2",
        },
        async () =>
          new Response("synthetic native generation", { status: 200 }),
      );

      expect(generationResponse.status).toBe(200);
      expect(budget.snapshot()).toMatchObject({
        status: "ready",
        countedInputs: [{ slotId: "personal_ecr_2", inputTokens: 73 }],
        generatedSlots: ["personal_ecr_2"],
      });
      expect(readReceipt(temporary.path)).toMatchObject([
        { event: "batch_opened" },
        { event: "generation_reserved", slotId: "personal_ecr_2" },
        {
          event: "generation_result",
          slotId: "personal_ecr_2",
          outcome: "completed",
        },
      ]);
    } finally {
      temporary.cleanup();
    }
  });
});
