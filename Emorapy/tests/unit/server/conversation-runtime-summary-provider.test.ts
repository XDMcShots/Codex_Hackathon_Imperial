import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import {
  executeOpenAICaseBriefMaintenance,
  executeOpenAISummary,
} from "@/server/ai/conversation-runtime/openai-provider";
import {
  createSharedCaseBriefMaintenanceIssueGroupItem,
  createSharedCaseBriefMaintenanceProposal,
} from "@/server/ai/conversation-runtime/shared-case-brief-maintenance-proposal";
import {
  buildCaseBriefMaintenanceInputCountProjection,
  buildConversationInputCountProjection,
  buildSummaryInputCountProjection,
} from "@/server/ai/conversation-runtime/conversation-request-preflight";
import { sharedCaseBriefMaintenanceResponseFormatName } from "@/server/ai/conversation-runtime/contracts/context";
import type { AttemptObservation } from "@/server/ai/conversation-runtime/contracts/outcome";
import { buildConversationResponseRequest } from "@/server/ai/conversation-runtime/openai-wire";
import { createInitialConversationRequestPreview } from "@/server/ai/conversation-runtime/openai-conversation-replay";
import {
  createHardenedOpenAIResponsesRawBoundary,
  type HardenedOpenAIResponsesRawBoundary,
} from "@/server/ai/openai/hardened-openai-responses-boundary";
import { personalWireInput } from "../../fixtures/conversation-runtime/wire";
import { buildOpenAISummaryResponseRequest } from "@/server/ai/conversation-runtime/openai-summary-wire";
import type { ProviderRequestPreview } from "@/server/ai/conversation-runtime/openai-conversation-replay";
import {
  sharedCaseBriefMaintenanceFirstIssueInstructions,
  sharedCaseBriefMaintenanceIssueGroupInstructions,
  buildSharedCaseBriefMaintenanceResponseRequest,
  sharedCaseBriefMaintenanceIssueIndexInstructions,
  sharedCaseBriefMaintenanceInstructions,
} from "@/server/ai/conversation-runtime/shared-case-brief-maintenance-wire";

const context = {
  systemPrompt:
    "Summarize the source text. Preserve the exact human sender attribution.",
  messages: [
    {
      role: "user" as const,
      content: [
        {
          type: "text" as const,
          text: "sender={id:person-1} 你好，請保留這段原文。",
        },
      ],
      timestamp: 1_794_199_200_000,
    },
  ],
};

const syntheticApiKey = "synthetic-openai-summary-provider-canary-key";
const responsesUrl = "https://api.openai.com/v1/responses";
const observedAt = () => "2026-11-09T13:00:00.000Z";

type FetchResponse = Readonly<{
  status?: number;
  body?: unknown;
  rawBody?: string;
}>;
type CapturedRequest = Readonly<{
  url: string;
  body: string;
  clientRequestId?: string | null;
}>;

function responseBody(overrides: Record<string, unknown> = {}) {
  return {
    id: "resp_synthetic_summary",
    object: "response",
    status: "completed",
    model: "gpt-5.6-sol",
    output: [
      {
        id: "msg_synthetic_summary",
        type: "message",
        role: "assistant",
        status: "completed",
        content: [
          { type: "output_text", text: "Summary text.", annotations: [] },
        ],
      },
    ],
    usage: {
      input_tokens: 31,
      input_tokens_details: { cached_tokens: 7 },
      output_tokens: 12,
      output_tokens_details: { reasoning_tokens: 3 },
      total_tokens: 43,
    },
    ...overrides,
  };
}

function boundaryFor(fetchImplementation: typeof globalThis.fetch) {
  return createHardenedOpenAIResponsesRawBoundary({
    environment: {},
    profile: {
      credentialProfileKey: "openai_primary_v1",
      apiKey: syntheticApiKey,
      organization: null,
      project: null,
      timeoutMs: 5_000,
    },
    fetch: fetchImplementation,
  });
}

function fakeFetch(
  responses: readonly FetchResponse[],
  captured: CapturedRequest[],
) {
  let next = 0;
  return vi.fn<typeof globalThis.fetch>(async (input, init) => {
    let body = typeof init?.body === "string" ? init.body : "";
    if (body.length === 0 && input instanceof Request) {
      body = await input.clone().text();
    }
    const headers = new Headers(
      input instanceof Request ? input.headers : undefined,
    );
    new Headers(init?.headers).forEach((value, name) =>
      headers.set(name, value),
    );
    captured.push({
      url: input instanceof Request ? input.url : String(input),
      body,
      clientRequestId: headers.get("x-client-request-id"),
    });
    const item = responses[next++];
    if (!item) throw new Error("unexpected fake fetch call");
    return new Response(
      item.rawBody ?? JSON.stringify(item.body ?? responseBody()),
      {
        status: item.status ?? 200,
        headers: {
          "content-type": "application/json",
          "x-request-id": "req_synthetic_summary",
        },
      },
    );
  });
}

function createMaintenancePlanInput(
  overrides: Readonly<{
    mode?: "ordinary" | "rebuild";
    briefRevision?: string;
    minimumThroughSeq?: string;
    sourceSeq?: string;
  }> = {},
) {
  return {
    mode: overrides.mode ?? "ordinary",
    maintenanceInputs: {
      status: "available",
      threadId: "room-maintenance-1",
      epoch: "1",
      scopeDigest: "a".repeat(64),
      briefRevision: overrides.briefRevision ?? "0",
      minimumThroughSeq: overrides.minimumThroughSeq ?? "0",
      readThroughSeq: "10",
      participantUserIds: ["user-a", "user-b"],
      sources: [
        {
          ref: {
            threadId: "room-maintenance-1",
            sourceId: "source-maintenance-1",
            revision: "1",
            seq: overrides.sourceSeq ?? "6",
            author: { kind: "human", actorId: "user-a" },
            eligibilityRevision: "1",
          },
          text: "The review was moved to the next scheduled check.",
        },
      ],
      caseBrief: null,
    },
    newIssueId: "19e56f08-7641-4a3a-9879-1d16011d8547",
  };
}

function createMaintenancePlan(
  input: Parameters<
    typeof createSharedCaseBriefMaintenanceProposal
  >[0] = createMaintenancePlanInput(),
) {
  const result = createSharedCaseBriefMaintenanceProposal(input);
  if (result.status !== "ready") {
    throw new Error(
      `expected ready maintenance projection, got ${result.status}`,
    );
  }
  return result;
}

function maintenanceSourceRef(sourceId: string, seq: string, actorId: string) {
  return {
    threadId: "room-maintenance-1",
    sourceId,
    revision: "1",
    seq,
    author: { kind: "human" as const, actorId },
    eligibilityRevision: "1",
  };
}

function createIssueIndexMaintenancePlanInput(
  issueStatus: "open" | "resolved" = "open",
) {
  const base = createMaintenancePlanInput({
    mode: "ordinary",
    briefRevision: "1",
    minimumThroughSeq: "5",
    sourceSeq: "6",
  });
  const earlierMayaRef = maintenanceSourceRef(
    "source-maya-before",
    "2",
    "user-a",
  );
  const earlierDanielRef = maintenanceSourceRef(
    "source-daniel-before",
    "3",
    "user-b",
  );
  return {
    ...base,
    projection: "issue_index" as const,
    maintenanceInputs: {
      ...base.maintenanceInputs,
      readThroughSeq: "7",
      sources: [
        {
          ref: maintenanceSourceRef("source-maya-correction", "6", "user-a"),
          text: "I checked the original note and need to correct my view.",
        },
        {
          ref: maintenanceSourceRef("source-daniel-current", "7", "user-b"),
          text: "The next review is still the best checkpoint.",
        },
      ],
      caseBrief: {
        schemaVersion: "case/1" as const,
        threadId: "room-maintenance-1",
        revision: "1",
        epoch: "1",
        throughSeq: "5",
        issues: [
          {
            id: "19e56f08-7641-4a3a-9879-1d16011d8547",
            summary: "Choose the next review checkpoint.",
            status: issueStatus,
            perspectives: [
              {
                actorId: "user-a",
                statement: "The review should follow the launch.",
                sourceRefs: [earlierMayaRef],
              },
              {
                actorId: "user-b",
                statement: "Keep the existing checkpoint.",
                sourceRefs: [earlierDanielRef],
              },
            ],
            hypotheses: [
              {
                id: "hypothesis-1",
                statement: "The review may be ready sooner.",
                uncertainty: "tentative" as const,
                sourceRefs: [earlierMayaRef],
              },
            ],
            sourceRefs: [earlierMayaRef, earlierDanielRef],
            supersedes: [],
          },
        ],
        openQuestions: [],
        progress: [],
      },
    },
  };
}

function createIssueIndexMaintenancePlan(
  issueStatus: "open" | "resolved" = "open",
) {
  return createMaintenancePlan(
    createIssueIndexMaintenancePlanInput(issueStatus),
  );
}

function createIssueGroupMaintenancePlanInput() {
  const base = createIssueIndexMaintenancePlanInput();
  const originalBrief = base.maintenanceInputs.caseBrief;
  if (!originalBrief) throw new Error("expected a source CaseBrief");
  const firstIssue = {
    ...originalBrief.issues[0]!,
    summary: "Choose the next review checkpoint.",
  };
  const secondIssue = {
    ...firstIssue,
    id: "issue-two",
    perspectives: [
      {
        actorId: "user-a",
        statement: "A quieter room makes it easier to hear each voice.",
        sourceRefs: [
          maintenanceSourceRef("source-maya-second-issue", "4", "user-a"),
        ],
      },
      firstIssue.perspectives[1]!,
    ],
  };
  const thirdIssue = {
    ...firstIssue,
    id: "issue-three",
    summary: "Set the next review date.",
    perspectives: [
      {
        actorId: "user-b",
        statement: "A short check after launch is best.",
        sourceRefs: [
          maintenanceSourceRef("source-daniel-third-issue", "5", "user-b"),
        ],
      },
    ],
  };
  const caseBrief = {
    ...originalBrief,
    issues: [firstIssue, secondIssue, thirdIssue],
  };
  const secondIssueItem = createSharedCaseBriefMaintenanceIssueGroupItem(
    caseBrief,
    secondIssue.id,
  );
  const thirdIssueItem = createSharedCaseBriefMaintenanceIssueGroupItem(
    caseBrief,
    thirdIssue.id,
  );
  if (!secondIssueItem || !thirdIssueItem) {
    throw new Error("expected non-resolved grouped issues");
  }
  return {
    ...base,
    projection: "issue_index" as const,
    issueItems: [secondIssueItem, thirdIssueItem],
    maintenanceInputs: {
      ...base.maintenanceInputs,
      sources: [base.maintenanceInputs.sources[0]!],
      caseBrief,
    },
  };
}

function maintenanceProposal(sourceAlias = "source_1") {
  return {
    action: "upsert_issue",
    issueAlias: null,
    summary: "The next review is the current checkpoint.",
    sourceAliases: [sourceAlias],
    perspectives: [
      {
        speakerId: "participant_a",
        statement: "I will use the next scheduled check.",
        sourceAliases: [sourceAlias],
      },
    ],
  };
}

function maintenanceResponse(
  text: string,
  overrides: Record<string, unknown> = {},
) {
  return responseBody({
    id: "resp_synthetic_case_maintenance",
    output: [
      {
        id: "reasoning-case-maintenance",
        type: "reasoning",
        summary: [{ type: "summary_text", text: "private reasoning" }],
      },
      {
        id: "msg_synthetic_case_maintenance",
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text, annotations: [] }],
      },
    ],
    ...overrides,
  });
}

function executeMaintenance(
  fetch: typeof globalThis.fetch,
  options: Readonly<{
    plan?: ReturnType<typeof createMaintenancePlan>;
    abortSignal?: AbortSignal;
    boundary?: HardenedOpenAIResponsesRawBoundary;
  }> = {},
) {
  const request = personalWireInput();
  const profile = {
    ...request.profile,
    responseFormat: sharedCaseBriefMaintenanceResponseFormatName,
  };
  return executeOpenAICaseBriefMaintenance({
    plan: options.plan ?? createMaintenancePlan(),
    operation: {
      operationId: "operation-maintenance-1",
      snapshotId: "snapshot-maintenance-1",
    },
    attempt: {
      attemptId: "attempt-maintenance-2",
      ordinal: 2,
      purpose: "case_maintenance",
      modelProfileRevision: profile.revision,
    },
    profile,
    safetyIdentifier: "synthetic-maintenance-safety-id",
    allowedReturnedModels: ["gpt-5.6-sol"],
    boundary: options.boundary ?? boundaryFor(fetch),
    observedAt,
    ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}),
  });
}

function executeSummary(
  fetch: typeof globalThis.fetch,
  options: Readonly<{
    allowedReturnedModels?: readonly string[];
    abortSignal?: AbortSignal;
    boundary?: HardenedOpenAIResponsesRawBoundary;
  }> = {},
) {
  const request = personalWireInput();
  return executeOpenAISummary({
    context,
    source: {
      operationId: "operation-summary-1",
      snapshotId: "snapshot-summary-1",
    },
    attempt: {
      attemptId: "attempt-summary-1",
      ordinal: 1,
      purpose: "compaction",
      modelProfileRevision: request.profile.revision,
    },
    profile: request.profile,
    maxOutputTokens: 24,
    safetyIdentifier: "synthetic-summary-safety-id",
    allowedReturnedModels: options.allowedReturnedModels ?? ["gpt-5.6-sol"],
    boundary: options.boundary ?? boundaryFor(fetch),
    observedAt,
    ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}),
  });
}

function previewOf(request: unknown): ProviderRequestPreview {
  return {
    schemaVersion: "provider_request_preview/1",
    serializedRequest: JSON.stringify(request),
    priorObservations: [],
  };
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function validPriorObservation(): AttemptObservation {
  return {
    schemaVersion: "attempt/1",
    operationId: "operation-summary",
    attemptId: "attempt-summary-1",
    purpose: "compaction",
    ordinal: 1,
    snapshotId: "snapshot-summary-1",
    provider: "openai",
    modelProfileRevision: personalWireInput().profile.revision,
    returnedModel: null,
    providerRequestId: null,
    httpStatus: null,
    sendState: "not_sent",
    outcome: "failed_known",
    usage: {
      inputTokens: null,
      cachedInputTokens: null,
      outputTokens: null,
      reasoningTokens: null,
      totalTokens: null,
      final: false,
      tokenSemanticsRevision: "openai_responses_tokens/1",
      rateRevision: null,
    },
    observedAt: "2026-11-09T13:00:00.000Z",
  };
}

describe("conversation runtime summary wire and provider", () => {
  it("builds a strict summary request and named model-input count projection", () => {
    const profile = personalWireInput().profile;
    const request = buildOpenAISummaryResponseRequest(
      context,
      profile,
      24,
      "synthetic-summary-safety-id",
    );
    const preview = previewOf(request);
    const projection = buildSummaryInputCountProjection(preview);

    expect(request).toMatchObject({
      model: profile.requestedModel,
      instructions: context.systemPrompt,
      input: [
        {
          role: "user",
          content: [
            { type: "input_text", text: context.messages[0]!.content[0]!.text },
          ],
        },
      ],
      max_output_tokens: 24,
      tools: [],
      tool_choice: "none",
      parallel_tool_calls: false,
      truncation: "disabled",
      store: false,
      background: false,
      stream: false,
    });
    expect(request).not.toHaveProperty("include");
    expect(request).not.toHaveProperty("previous_response_id");
    expect(projection).toMatchObject({
      schemaVersion: "ecr_input_count_projection/1",
      request: {
        model: profile.requestedModel,
        instructions: context.systemPrompt,
        input: request.input,
        tools: [],
        tool_choice: "none",
        parallel_tool_calls: false,
        truncation: "disabled",
      },
      requestDigest: sha256(preview.serializedRequest),
    });
    expect(projection.projectionDigest).toBe(
      sha256(JSON.stringify(projection.request)),
    );
    expect(projection.request).not.toHaveProperty("max_output_tokens");
    expect(projection.request).not.toHaveProperty("include");

    const changedContext = {
      ...context,
      messages: [
        {
          ...context.messages[0]!,
          content: [
            {
              type: "text" as const,
              text: "sender={id:person-1} 你好，這次改了summary輸入。",
            },
          ],
        },
      ],
    };
    const changedRequest = buildOpenAISummaryResponseRequest(
      changedContext,
      profile,
      24,
      "synthetic-summary-safety-id",
    );
    const changedProjection = buildSummaryInputCountProjection(
      previewOf(changedRequest),
    );
    expect(changedProjection.requestDigest).not.toBe(projection.requestDigest);
    expect(changedProjection.projectionDigest).not.toBe(
      projection.projectionDigest,
    );

    const changedTimestampRequest = buildOpenAISummaryResponseRequest(
      {
        ...context,
        messages: [{ ...context.messages[0]!, timestamp: 1_794_199_200_001 }],
      },
      profile,
      24,
      "synthetic-summary-safety-id",
    );
    expect(changedTimestampRequest).toEqual(request);
  });

  it("does not mix summary posture with conversation replay or tools", () => {
    const conversationRequest =
      buildConversationResponseRequest(personalWireInput());
    const conversationPreview =
      createInitialConversationRequestPreview(conversationRequest);
    expect(() =>
      buildSummaryInputCountProjection(conversationPreview),
    ).toThrow();

    const summaryRequest = buildOpenAISummaryResponseRequest(
      context,
      personalWireInput().profile,
      24,
      "synthetic-summary-safety-id",
    );
    expect(() =>
      buildConversationInputCountProjection(previewOf(summaryRequest)),
    ).toThrow();
    expect(() =>
      buildSummaryInputCountProjection(
        previewOf({
          ...summaryRequest,
          include: ["reasoning.encrypted_content"],
        }),
      ),
    ).toThrow();
    expect(() =>
      buildSummaryInputCountProjection(
        previewOf({ ...summaryRequest, tool_choice: "auto" }),
      ),
    ).toThrow();
    expect(() =>
      buildSummaryInputCountProjection(
        previewOf({
          ...summaryRequest,
          input: [summaryRequest.input, summaryRequest.input],
        }),
      ),
    ).toThrow();
    expect(() =>
      buildSummaryInputCountProjection({
        ...previewOf(summaryRequest),
        priorObservations: [validPriorObservation()],
      }),
    ).toThrow();
  });

  it("rejects malformed upstream context and output limits instead of normalizing them", () => {
    const profile = personalWireInput().profile;
    const invalidContexts = [
      { ...context, systemPrompt: "" },
      { ...context, extra: "field" },
      { ...context, messages: [] },
      {
        ...context,
        messages: [
          {
            ...context.messages[0]!,
            role: "assistant",
          },
        ],
      },
      {
        ...context,
        messages: [
          {
            ...context.messages[0]!,
            content: [
              ...context.messages[0]!.content,
              { type: "image", url: "synthetic" },
            ],
          },
        ],
      },
    ];
    for (const invalidContext of invalidContexts) {
      expect(() =>
        buildOpenAISummaryResponseRequest(
          invalidContext,
          profile,
          24,
          "synthetic-summary-safety-id",
        ),
      ).toThrow();
    }
    expect(() =>
      buildOpenAISummaryResponseRequest(
        context,
        profile,
        profile.maxOutputTokens + 1,
        "synthetic-summary-safety-id",
      ),
    ).toThrow();
  });

  it("executes a summary through the real SDK boundary and records compaction usage", async () => {
    const reasoningCanary = "summary-reasoning-private-canary";
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(
      [
        {
          body: responseBody({
            service_tier: "flex",
            usage: {
              input_tokens: 31,
              input_tokens_details: {
                cached_tokens: 7,
                cache_write_tokens: 6,
                cache_write_tokens_details: {
                  ttl_30m_tokens: 0,
                  ttl_12h_tokens: 2,
                },
              },
              output_tokens: 12,
              output_tokens_details: { reasoning_tokens: 3 },
              total_tokens: 43,
            },
            output: [
              {
                id: "reasoning-summary",
                type: "reasoning",
                summary: [{ type: "summary_text", text: reasoningCanary }],
              },
              responseBody().output[0],
            ],
          }),
        },
      ],
      captured,
    );

    const outcome = await executeSummary(fetch);

    expect(outcome.kind).toBe("summary");
    if (outcome.kind !== "summary") throw new Error("expected summary outcome");
    expect(outcome.text).toBe("Summary text.");
    expect(outcome).not.toHaveProperty("reply");
    expect(outcome).not.toHaveProperty("calls");
    expect(outcome.observation).toMatchObject({
      schemaVersion: "attempt/2",
      effectiveServiceTier: "flex",
      operationId: "operation-summary-1",
      attemptId: "attempt-summary-1",
      purpose: "compaction",
      ordinal: 1,
      snapshotId: "snapshot-summary-1",
      provider: "openai",
      modelProfileRevision: "model-profile-1",
      returnedModel: "gpt-5.6-sol",
      providerRequestId: "req_synthetic_summary",
      httpStatus: 200,
      sendState: "sent",
      outcome: "completed",
      usage: {
        inputTokens: 31,
        cachedInputTokens: 7,
        cacheWriteTokens: 6,
        cacheWrite30mTokens: 0,
        cacheWrite12hTokens: 2,
        outputTokens: 12,
        reasoningTokens: 3,
        totalTokens: 43,
        final: true,
        tokenSemanticsRevision: "openai_responses_tokens/2",
        rateRevision: null,
      },
      observedAt: observedAt(),
    });
    expect(JSON.stringify(outcome)).not.toContain(reasoningCanary);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(captured[0]?.url).toBe(responsesUrl);
    expect(JSON.parse(captured[0]!.body)).toMatchObject({
      model: "gpt-5.6-sol",
      instructions: context.systemPrompt,
      input: [
        {
          role: "user",
          content: [
            { type: "input_text", text: context.messages[0]!.content[0]!.text },
          ],
        },
      ],
      tools: [],
      tool_choice: "none",
      store: false,
      stream: false,
    });
    const body = JSON.parse(captured[0]!.body) as Record<string, unknown>;
    expect(body).not.toHaveProperty("include");
    expect(body).not.toHaveProperty("previous_response_id");
  });

  it.each([
    [
      "refusal",
      responseBody({
        output: [
          {
            type: "message",
            role: "assistant",
            status: "completed",
            content: [{ type: "refusal", refusal: "private refusal canary" }],
          },
        ],
      }),
      "provider_refusal",
    ],
    [
      "incomplete response",
      responseBody({ status: "incomplete" }),
      "provider_incomplete",
    ],
    [
      "incomplete message",
      responseBody({
        output: [
          {
            type: "message",
            role: "assistant",
            status: "incomplete",
            content: [
              { type: "output_text", text: "partial", annotations: [] },
            ],
          },
        ],
      }),
      "provider_incomplete",
    ],
  ])(
    "withholds a %s summary while preserving usage",
    async (_label, body, reason) => {
      const fetch = fakeFetch([{ body }], []);
      const outcome = await executeSummary(fetch);

      expect(outcome.kind).toBe("failed_known");
      if (outcome.kind !== "failed_known") throw new Error("expected failure");
      expect(outcome.reason).toBe(reason);
      expect(outcome.observation.purpose).toBe("compaction");
      expect(outcome.observation.usage).toMatchObject({
        inputTokens: 31,
        outputTokens: 12,
        final: true,
      });
      expect(outcome).not.toHaveProperty("text");
    },
  );

  it("rejects a function call even when the response also has summary text", async () => {
    const fetch = fakeFetch(
      [
        {
          body: responseBody({
            output: [
              responseBody().output[0],
              {
                type: "function_call",
                call_id: "call_summary_forbidden",
                name: "read_source",
                arguments: "{}",
                status: "completed",
              },
            ],
          }),
        },
      ],
      [],
    );
    const outcome = await executeSummary(fetch);

    expect(outcome.kind).toBe("failed_known");
    if (outcome.kind !== "failed_known") throw new Error("expected failure");
    expect(outcome.reason).toBe("provider_invalid_response");
    expect(outcome.observation.usage).toMatchObject({
      inputTokens: 31,
      outputTokens: 12,
      final: true,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["empty output", []],
    [
      "unknown output item",
      [
        {
          type: "web_search_call",
          query: "output-private-canary",
        },
      ],
    ],
  ])("withholds %s from the summary result", async (_label, output) => {
    const fetch = fakeFetch([{ body: responseBody({ output }) }], []);
    const outcome = await executeSummary(fetch);

    expect(outcome.kind).toBe("failed_known");
    if (outcome.kind !== "failed_known") throw new Error("expected failure");
    expect(outcome.reason).toMatch(
      /^(empty_output|provider_invalid_response)$/,
    );
    expect(outcome.observation.usage).toMatchObject({
      inputTokens: 31,
      outputTokens: 12,
      final: true,
    });
    expect(JSON.stringify(outcome)).not.toContain("output-private-canary");
  });

  it("keeps nonterminal results unknown and does not retry", async () => {
    const fetch = fakeFetch(
      [{ body: responseBody({ status: "in_progress" }) }],
      [],
    );
    const outcome = await executeSummary(fetch);

    expect(outcome.kind).toBe("outcome_unknown");
    if (outcome.kind !== "outcome_unknown") throw new Error("expected unknown");
    expect(outcome.reason).toBe("provider_nonterminal");
    expect(outcome.observation).toMatchObject({
      sendState: "sent",
      outcome: "outcome_unknown",
      usage: { inputTokens: 31, outputTokens: 12, final: false },
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps a post-handoff transport failure unknown without retrying", async () => {
    const captured: CapturedRequest[] = [];
    const privateCanary = "summary-transport-private-canary";
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      let body = typeof init?.body === "string" ? init.body : "";
      if (!body && input instanceof Request) body = await input.clone().text();
      captured.push({ url: String(input), body });
      throw new Error(privateCanary);
    });

    const outcome = await executeSummary(fetch);

    expect(outcome.kind).toBe("outcome_unknown");
    expect(outcome.observation).toMatchObject({
      sendState: "unknown",
      outcome: "outcome_unknown",
      httpStatus: null,
      usage: {
        inputTokens: null,
        outputTokens: null,
        totalTokens: null,
        final: false,
      },
    });
    expect(JSON.stringify(outcome)).not.toContain(privateCanary);
    expect(captured).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("withholds a result cancelled after response while retaining usage", async () => {
    const fetch = fakeFetch([{}], []);
    const actualBoundary = boundaryFor(fetch);
    const abortController = new AbortController();
    const boundary: HardenedOpenAIResponsesRawBoundary = {
      ...actualBoundary,
      execute: async (...args) => {
        const result = await actualBoundary.execute(...args);
        abortController.abort();
        return result;
      },
    };

    const outcome = await executeSummary(fetch, {
      boundary,
      abortSignal: abortController.signal,
    });

    expect(outcome.kind).toBe("failed_known");
    if (outcome.kind !== "failed_known") throw new Error("expected failure");
    expect(outcome.reason).toBe("provider_abort");
    expect(outcome.observation).toMatchObject({
      sendState: "sent",
      outcome: "failed_known",
      usage: { inputTokens: 31, outputTokens: 12, final: true },
    });
    expect(outcome).not.toHaveProperty("text");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("does not send on pre-abort and rejects a disallowed returned model", async () => {
    const preAbortCaptured: CapturedRequest[] = [];
    const preAbortFetch = fakeFetch([{}], preAbortCaptured);
    const abortController = new AbortController();
    abortController.abort();

    const preAbortOutcome = await executeOpenAISummary({
      context,
      source: {
        operationId: "operation-summary-1",
        snapshotId: "snapshot-summary-1",
      },
      attempt: {
        attemptId: "attempt-summary-1",
        ordinal: 1,
        purpose: "compaction",
        modelProfileRevision: personalWireInput().profile.revision,
      },
      profile: personalWireInput().profile,
      maxOutputTokens: 24,
      safetyIdentifier: "synthetic-summary-safety-id",
      allowedReturnedModels: ["gpt-5.6-sol"],
      boundary: boundaryFor(preAbortFetch),
      observedAt,
      abortSignal: abortController.signal,
    });
    expect(preAbortOutcome.kind).toBe("not_sent");
    expect(preAbortOutcome.observation.sendState).toBe("not_sent");
    expect(preAbortFetch).not.toHaveBeenCalled();

    const disallowedFetch = fakeFetch(
      [{ body: responseBody({ model: "gpt-synthetic-unapproved" }) }],
      [],
    );
    const disallowedOutcome = await executeSummary(disallowedFetch);
    expect(disallowedOutcome.kind).toBe("failed_known");
    if (disallowedOutcome.kind !== "failed_known") {
      throw new Error("expected disallowed model failure");
    }
    expect(disallowedOutcome.reason).toBe("model_not_allowed");
    expect(disallowedOutcome.observation.returnedModel).toBe(
      "gpt-synthetic-unapproved",
    );
    expect(disallowedOutcome).not.toHaveProperty("text");
    expect(disallowedFetch).toHaveBeenCalledTimes(1);
  });
});

describe("Shared CaseBrief maintenance provider", () => {
  it("uses the first-issue instruction only for an ordinary empty full projection", () => {
    const plan = createMaintenancePlan();
    const requestInput = personalWireInput();
    const profile = {
      ...requestInput.profile,
      responseFormat: sharedCaseBriefMaintenanceResponseFormatName,
    };
    const request = buildSharedCaseBriefMaintenanceResponseRequest(
      plan,
      profile,
      "synthetic-maintenance-safety-id",
    );
    expect(plan.modelInput).toMatchObject({
      schemaVersion: "case_brief_maintenance_input/1",
      mode: "ordinary",
      issues: [],
    });
    expect(request.instructions).toBe(
      sharedCaseBriefMaintenanceFirstIssueInstructions,
    );
    expect(request.instructions).toContain(
      "When issues is empty and you are creating its first issue, set issueAlias to null.",
    );
    expect(plan.decodeProposal(maintenanceProposal()).status).toBe("proposal");
    expect(
      plan.decodeProposal({
        ...maintenanceProposal(),
        issueAlias: "issue_1",
      }).status,
    ).toBe("invalid_input");

    const serializedRequest = JSON.stringify(request);
    const countProjection = buildCaseBriefMaintenanceInputCountProjection({
      schemaVersion: "provider_request_preview/1",
      serializedRequest,
      priorObservations: [],
    });
    expect(countProjection.request.instructions).toBe(request.instructions);
    expect(countProjection.requestDigest).toBe(sha256(serializedRequest));
    expect(() =>
      buildCaseBriefMaintenanceInputCountProjection(
        previewOf({
          ...request,
          instructions: sharedCaseBriefMaintenanceInstructions,
        }),
      ),
    ).toThrow();

    const nonEmptyInput = createIssueIndexMaintenancePlanInput();
    const nonEmptyFullPlan = createMaintenancePlan({
      mode: "ordinary",
      maintenanceInputs: nonEmptyInput.maintenanceInputs,
      newIssueId: nonEmptyInput.newIssueId,
    });
    expect(nonEmptyFullPlan.modelInput).toMatchObject({
      schemaVersion: "case_brief_maintenance_input/1",
      mode: "ordinary",
      issues: [{ issueAlias: "issue_1" }],
    });
    expect(
      buildSharedCaseBriefMaintenanceResponseRequest(
        nonEmptyFullPlan,
        profile,
        "synthetic-maintenance-safety-id",
      ).instructions,
    ).toBe(sharedCaseBriefMaintenanceInstructions);
  });

  it("pairs the issue_index schema, instructions, generation wire, and count projection", () => {
    const plan = createIssueIndexMaintenancePlan();
    const requestInput = personalWireInput();
    const profile = {
      ...requestInput.profile,
      responseFormat: sharedCaseBriefMaintenanceResponseFormatName,
    };
    const request = buildSharedCaseBriefMaintenanceResponseRequest(
      plan,
      profile,
      "synthetic-maintenance-safety-id",
    );
    const serializedRequest = JSON.stringify(request);
    const inputItems = request.input;
    if (!Array.isArray(inputItems)) {
      throw new Error("expected a structured maintenance input");
    }
    const modelInputText = (
      inputItems[0] as { content: Array<{ text: string }> }
    ).content[0]!.text;
    const parsedInput = JSON.parse(modelInputText) as Record<string, unknown>;

    expect(parsedInput).toEqual({
      schemaVersion: "case_brief_maintenance_input/2",
      projection: "issue_index",
      mode: "ordinary",
      issues: [
        {
          issueAlias: "issue_1",
          summary: "Choose the next review checkpoint.",
          status: "open",
        },
      ],
      sources: [
        {
          sourceAlias: "source_1",
          speakerId: "participant_a",
          text: "I checked the original note and need to correct my view.",
        },
        {
          sourceAlias: "source_2",
          speakerId: "participant_b",
          text: "The next review is still the best checkpoint.",
        },
      ],
    });
    expect(modelInputText).not.toContain("source-maya-correction");
    expect(modelInputText).not.toContain("user-a");
    expect(request.instructions).toBe(
      sharedCaseBriefMaintenanceIssueIndexInstructions,
    );
    const responseText = request.text;
    if (!responseText) throw new Error("expected a strict response format");
    expect(responseText.format).toMatchObject({
      type: "json_schema",
      name: "emorapy_shared_case_maintenance_v1",
      strict: true,
    });

    const preview: ProviderRequestPreview = {
      schemaVersion: "provider_request_preview/1",
      serializedRequest,
      priorObservations: [],
    };
    const countProjection =
      buildCaseBriefMaintenanceInputCountProjection(preview);
    expect(countProjection.request.input).toEqual(request.input);
    expect(countProjection.request.instructions).toBe(request.instructions);
    expect(countProjection.request.text).toEqual(request.text);
    expect(countProjection.requestDigest).toBe(sha256(serializedRequest));

    const mixedV1Instruction = {
      ...request,
      instructions: sharedCaseBriefMaintenanceInstructions,
    };
    expect(() =>
      buildCaseBriefMaintenanceInputCountProjection(
        previewOf(mixedV1Instruction),
      ),
    ).toThrow();

    const fullPlanRequest = buildSharedCaseBriefMaintenanceResponseRequest(
      createMaintenancePlan(),
      profile,
      "synthetic-maintenance-safety-id",
    );
    const mixedV2Instruction = {
      ...fullPlanRequest,
      instructions: sharedCaseBriefMaintenanceIssueIndexInstructions,
    };
    expect(() =>
      buildCaseBriefMaintenanceInputCountProjection(
        previewOf(mixedV2Instruction),
      ),
    ).toThrow();
  });

  it("prepares a grouped projection from stable full-Brief aliases and rejects out-of-group updates", () => {
    const input = createIssueGroupMaintenancePlanInput();
    const plan = createMaintenancePlan(input);
    const requestInput = personalWireInput();
    const profile = {
      ...requestInput.profile,
      responseFormat: sharedCaseBriefMaintenanceResponseFormatName,
    };
    const request = buildSharedCaseBriefMaintenanceResponseRequest(
      plan,
      profile,
      "synthetic-maintenance-safety-id",
    );
    const requestText = request.input;
    if (!Array.isArray(requestText)) {
      throw new Error("expected a structured maintenance input");
    }
    const modelInputText = (
      requestText[0] as { content: Array<{ text: string }> }
    ).content[0]!.text;
    const modelInput = JSON.parse(modelInputText) as Record<string, unknown>;
    const expectedIssue = input.maintenanceInputs.caseBrief!.issues[1]!;

    expect(plan.issueItems).toEqual(input.issueItems);
    expect(modelInput).toEqual({
      schemaVersion: "case_brief_maintenance_input/3",
      projection: "issue_group",
      mode: "ordinary",
      issues: [
        {
          issueAlias: "issue_2",
          summary: "Choose the next review checkpoint.",
          status: "open",
          distinguishingPerspective: {
            speakerId: "participant_a",
            statement: "A quieter room makes it easier to hear each voice.",
          },
        },
        {
          issueAlias: "issue_3",
          summary: "Set the next review date.",
          status: "open",
        },
      ],
      sources: [
        {
          sourceAlias: "source_1",
          speakerId: "participant_a",
          text: "I checked the original note and need to correct my view.",
        },
      ],
    });
    expect(modelInputText).not.toContain("issue-two");
    expect(modelInputText).not.toContain("contentDigest");
    expect(modelInputText).not.toContain("user-a");
    expect(request.instructions).toBe(
      sharedCaseBriefMaintenanceIssueGroupInstructions,
    );
    expect(
      createSharedCaseBriefMaintenanceProposal({
        ...input,
        maintenanceInputs: {
          ...input.maintenanceInputs,
          sources:
            createIssueIndexMaintenancePlanInput().maintenanceInputs.sources,
        },
      }).status,
    ).toBe("invalid_input");

    const countProjection = buildCaseBriefMaintenanceInputCountProjection(
      previewOf(request),
    );
    expect(countProjection.request.input).toEqual(request.input);
    expect(countProjection.request.instructions).toBe(request.instructions);
    expect(countProjection.requestDigest).toBe(sha256(JSON.stringify(request)));

    const correction = plan.decodeProposal({
      action: "upsert_issue",
      issueAlias: "issue_2",
      summary: null,
      sourceAliases: [],
      perspectives: [
        {
          speakerId: "participant_a",
          statement: "I now prefer the earlier review checkpoint.",
          sourceAliases: ["source_1"],
        },
      ],
    });
    expect(correction.status).toBe("proposal");
    if (correction.status !== "proposal") {
      throw new Error("expected a proposal for the selected group issue");
    }
    expect(correction.delta.changes).toHaveLength(1);
    const change = correction.delta.changes[0];
    expect(change).toMatchObject({ op: "upsert_issue", targetId: "issue-two" });
    if (change?.op !== "upsert_issue") {
      throw new Error("expected an issue update");
    }
    expect(change.value.perspectives[1]).toEqual(expectedIssue.perspectives[1]);

    const brief = input.maintenanceInputs.caseBrief!;
    const reorderedBrief = { ...brief, issues: [...brief.issues].reverse() };
    expect(
      createSharedCaseBriefMaintenanceIssueGroupItem(
        reorderedBrief,
        expectedIssue.id,
      )?.contentDigest,
    ).toBe(input.issueItems[0]?.contentDigest);
    const changedPeerBrief = {
      ...brief,
      issues: [
        { ...brief.issues[0]!, status: "disputed" as const },
        ...brief.issues.slice(1),
      ],
    };
    expect(
      createSharedCaseBriefMaintenanceIssueGroupItem(
        changedPeerBrief,
        expectedIssue.id,
      )?.contentDigest,
    ).not.toBe(input.issueItems[0]?.contentDigest);

    const resolvedPeerBrief = {
      ...brief,
      issues: [
        { ...brief.issues[0]!, status: "resolved" as const },
        ...brief.issues.slice(1),
      ],
    };
    const resolvedPeerGroupItem =
      createSharedCaseBriefMaintenanceIssueGroupItem(
        resolvedPeerBrief,
        expectedIssue.id,
      );
    if (!resolvedPeerGroupItem) {
      throw new Error(
        "expected the active same-summary issue to remain usable",
      );
    }
    const resolvedPeerPlan = createMaintenancePlan({
      ...input,
      issueItems: [resolvedPeerGroupItem],
      maintenanceInputs: {
        ...input.maintenanceInputs,
        caseBrief: resolvedPeerBrief,
      },
    });
    expect(resolvedPeerPlan.modelInput).toMatchObject({
      schemaVersion: "case_brief_maintenance_input/3",
      issues: [
        {
          issueAlias: "issue_2",
          summary: "Choose the next review checkpoint.",
          status: "open",
        },
      ],
    });
    expect(
      createSharedCaseBriefMaintenanceIssueGroupItem(
        resolvedPeerBrief,
        resolvedPeerBrief.issues[0]!.id,
      ),
    ).toBeNull();

    expect(
      plan.decodeProposal({
        action: "upsert_issue",
        issueAlias: "issue_1",
        summary: null,
        sourceAliases: [],
        perspectives: [
          {
            speakerId: "participant_a",
            statement: "This issue is outside the selected group.",
            sourceAliases: ["source_1"],
          },
        ],
      }),
    ).toEqual({ status: "invalid_input" });
    expect(
      createSharedCaseBriefMaintenanceProposal({
        ...input,
        issueItems: [
          { ...input.issueItems[0]!, contentDigest: "f".repeat(64) },
          input.issueItems[1]!,
        ],
      }).status,
    ).toBe("invalid_input");

    const ambiguousBrief = input.maintenanceInputs.caseBrief!;
    const ambiguousSecondIssue = {
      ...ambiguousBrief.issues[1]!,
      perspectives: ambiguousBrief.issues[0]!.perspectives,
    };
    const indistinguishableBrief = {
      ...ambiguousBrief,
      issues: [ambiguousBrief.issues[0]!, ambiguousSecondIssue],
    };
    const indistinguishableItem =
      createSharedCaseBriefMaintenanceIssueGroupItem(
        indistinguishableBrief,
        ambiguousSecondIssue.id,
      );
    if (!indistinguishableItem) {
      throw new Error("expected a digest for the non-resolved issue");
    }
    expect(
      createSharedCaseBriefMaintenanceProposal({
        ...input,
        issueItems: [indistinguishableItem],
        maintenanceInputs: {
          ...input.maintenanceInputs,
          caseBrief: indistinguishableBrief,
        },
      }).status,
    ).toBe("invalid_input");
  });

  it("decodes issue_index as one author's correction and preserves omitted Brief details", () => {
    const plan = createIssueIndexMaintenancePlan();
    const correction = plan.decodeProposal({
      action: "upsert_issue",
      issueAlias: "issue_1",
      summary: null,
      sourceAliases: [],
      perspectives: [
        {
          speakerId: "participant_a",
          statement:
            "I checked the original note; the review should happen before launch.",
          sourceAliases: ["source_1"],
        },
      ],
    });

    expect(correction.status).toBe("proposal");
    if (correction.status !== "proposal") {
      throw new Error("expected issue_index correction");
    }
    const originalIssue =
      createIssueIndexMaintenancePlanInput().maintenanceInputs.caseBrief
        .issues[0]!;
    const change = correction.delta.changes[0];
    expect(change?.op).toBe("upsert_issue");
    if (change?.op !== "upsert_issue") {
      throw new Error("expected issue update");
    }
    expect(change.targetId).toBe(originalIssue.id);
    expect(change.value.summary).toBe(originalIssue.summary);
    expect(change.value.status).toBe(originalIssue.status);
    expect(change.value.hypotheses).toEqual(originalIssue.hypotheses);
    expect(change.value.supersedes).toEqual(originalIssue.supersedes);
    expect(change.value.perspectives).toHaveLength(2);
    expect(change.value.perspectives[0]).toMatchObject({
      actorId: "user-a",
      statement:
        "I checked the original note; the review should happen before launch.",
      sourceRefs: [
        expect.objectContaining({
          sourceId: "source-maya-correction",
          seq: "6",
          author: { kind: "human", actorId: "user-a" },
        }),
      ],
    });
    expect(change.value.perspectives[1]).toEqual(originalIssue.perspectives[1]);
    expect(change.value.sourceRefs).toContainEqual(
      expect.objectContaining({ sourceId: "source-maya-correction" }),
    );
    expect(correction.delta.throughSeq).toBe("6");

    const noChange = plan.decodeProposal({
      action: "no_change",
      issueAlias: null,
      summary: null,
      sourceAliases: [],
      perspectives: [],
    });
    expect(noChange).toEqual({ status: "no_change" });
    expect(
      plan.decodeProposal({
        action: "upsert_issue",
        issueAlias: "issue_1",
        summary: null,
        sourceAliases: [],
        perspectives: [
          {
            speakerId: "participant_a",
            statement: originalIssue.perspectives[0]!.statement,
            sourceAliases: ["source_1"],
          },
        ],
      }),
    ).toEqual({ status: "no_change" });

    const baseCorrection = {
      action: "upsert_issue",
      issueAlias: "issue_1",
      summary: null,
      sourceAliases: [],
      perspectives: [
        {
          speakerId: "participant_a",
          statement: "A corrected position based on the new source.",
          sourceAliases: ["source_1"],
        },
      ],
    };
    const invalidProposals: unknown[] = [
      { ...baseCorrection, issueAlias: null },
      {
        ...baseCorrection,
        summary: "Changing the issue summary is not allowed.",
      },
      {
        ...baseCorrection,
        perspectives: [
          ...baseCorrection.perspectives,
          {
            speakerId: "participant_b",
            statement: "Changing both perspectives is not allowed.",
            sourceAliases: ["source_2"],
          },
        ],
      },
      {
        ...baseCorrection,
        perspectives: [
          { ...baseCorrection.perspectives[0], sourceAliases: ["source_2"] },
        ],
      },
      {
        ...baseCorrection,
        perspectives: [
          { ...baseCorrection.perspectives[0], sourceAliases: ["source_9"] },
        ],
      },
    ];
    for (const invalidProposal of invalidProposals) {
      expect(plan.decodeProposal(invalidProposal).status).toBe("invalid_input");
    }
    expect(
      createIssueIndexMaintenancePlan("resolved").decodeProposal(baseCorrection)
        .status,
    ).toBe("invalid_input");
  });

  it("sends the projected plan in one strict request and binds the proposal attempt", async () => {
    const callerInput = createMaintenancePlanInput({
      mode: "rebuild",
      briefRevision: "1",
      minimumThroughSeq: "5",
      sourceSeq: "5",
    });
    const plan = createMaintenancePlan(callerInput);
    expect(plan.modelInput.schemaVersion).toBe(
      "case_brief_maintenance_input/1",
    );
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch(
      [
        {
          body: maintenanceResponse(JSON.stringify(maintenanceProposal())),
        },
      ],
      captured,
    );
    const handoffFetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      callerInput.mode = "ordinary";
      callerInput.newIssueId = "0b6451e7-048d-4118-97cf-2b89feccde8f";
      return fetch(input, init);
    });

    const outcome = await executeMaintenance(handoffFetch, { plan });

    expect(plan.decodeProposal(maintenanceProposal())).toMatchObject({
      status: "proposal",
    });
    expect(outcome.kind).toBe("proposal");
    if (outcome.kind !== "proposal") throw new Error("expected proposal");
    expect(outcome.delta).toMatchObject({
      baseRevision: "1",
      epoch: "1",
      throughSeq: "5",
      scopeDigest: "a".repeat(64),
      changes: [
        {
          op: "upsert_issue",
          targetId: "19e56f08-7641-4a3a-9879-1d16011d8547",
          value: {
            summary: "The next review is the current checkpoint.",
            status: "open",
            perspectives: [
              {
                actorId: "user-a",
                statement: "I will use the next scheduled check.",
              },
            ],
          },
        },
      ],
    });
    expect(outcome.observation).toMatchObject({
      schemaVersion: "attempt/2",
      operationId: "operation-maintenance-1",
      attemptId: "attempt-maintenance-2",
      purpose: "case_maintenance",
      ordinal: 2,
      snapshotId: "snapshot-maintenance-1",
      modelProfileRevision: "model-profile-1",
      returnedModel: "gpt-5.6-sol",
      providerRequestId: "req_synthetic_summary",
      httpStatus: 200,
      sendState: "sent",
      outcome: "completed",
      usage: { inputTokens: 31, outputTokens: 12, final: true },
    });
    expect(handoffFetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(captured).toHaveLength(1);
    expect(captured[0]?.url).toBe(responsesUrl);
    expect(captured[0]?.clientRequestId).toBe("attempt-maintenance-2");
    const request = JSON.parse(captured[0]!.body) as Record<string, unknown>;
    expect(request.instructions).toBe(sharedCaseBriefMaintenanceInstructions);
    expect(request).toMatchObject({
      model: "gpt-5.6-sol",
      instructions: expect.stringContaining("quoted data"),
      input: [
        {
          role: "user",
          content: [
            {
              type: "input_text",
              text: JSON.stringify(plan.modelInput),
            },
          ],
        },
      ],
      tools: [],
      tool_choice: "none",
      parallel_tool_calls: false,
      truncation: "disabled",
      store: false,
      background: false,
      stream: false,
      max_output_tokens: personalWireInput().profile.maxOutputTokens,
      safety_identifier: "synthetic-maintenance-safety-id",
    });
    expect(request.text).toMatchObject({
      format: {
        type: "json_schema",
        name: "emorapy_shared_case_maintenance_v1",
        strict: true,
        schema: {
          additionalProperties: false,
          required: [
            "action",
            "issueAlias",
            "summary",
            "sourceAliases",
            "perspectives",
          ],
        },
      },
    });
    expect(captured[0]!.body).not.toContain("room-maintenance-1");
    expect(captured[0]!.body).not.toContain("user-a");
    expect(captured[0]!.body).not.toContain("scopeDigest");
    expect(request).not.toHaveProperty("previous_response_id");
    const capturedPreview: ProviderRequestPreview = {
      schemaVersion: "provider_request_preview/1",
      serializedRequest: captured[0]!.body,
      priorObservations: [],
    };
    const countProjection =
      buildCaseBriefMaintenanceInputCountProjection(capturedPreview);
    expect(countProjection).toMatchObject({
      schemaVersion: "ecr_input_count_projection/1",
      requestDigest: sha256(captured[0]!.body),
      request: {
        model: request.model,
        input: request.input,
        instructions: request.instructions,
        reasoning: request.reasoning,
        text: request.text,
        tools: [],
        tool_choice: "none",
        parallel_tool_calls: false,
        truncation: "disabled",
      },
    });
    expect(countProjection.projectionDigest).toBe(
      sha256(JSON.stringify(countProjection.request)),
    );
    expect(countProjection.request).not.toHaveProperty("max_output_tokens");
    expect(countProjection.request).not.toHaveProperty("safety_identifier");
    expect(() => buildSummaryInputCountProjection(capturedPreview)).toThrow();
    expect(() =>
      buildConversationInputCountProjection(capturedPreview),
    ).toThrow();

    const tamperedSchema = structuredClone(request) as Record<string, unknown>;
    const tamperedText = tamperedSchema.text as {
      format: Record<string, unknown>;
      verbosity: string;
    };
    tamperedText.format = { ...tamperedText.format, strict: false };
    expect(() =>
      buildCaseBriefMaintenanceInputCountProjection(previewOf(tamperedSchema)),
    ).toThrow();

    expect(() =>
      buildCaseBriefMaintenanceInputCountProjection({
        ...capturedPreview,
        priorObservations: [validPriorObservation()],
      }),
    ).toThrow();

    expect(() =>
      buildCaseBriefMaintenanceInputCountProjection(
        previewOf({
          ...request,
          instructions: `${String(request.instructions)} changed`,
        }),
      ),
    ).toThrow();

    expect(() =>
      buildCaseBriefMaintenanceInputCountProjection(
        previewOf({ ...request, previous_response_id: "response-extra" }),
      ),
    ).toThrow();

    const injectedModelInput = structuredClone(request) as Record<
      string,
      unknown
    >;
    const injectedInput = injectedModelInput.input as Array<{
      content: Array<{ text: string }>;
    }>;
    const decodedModelInput = JSON.parse(
      injectedInput[0]!.content[0]!.text,
    ) as Record<string, unknown>;
    decodedModelInput.injected = "not part of the A5.2 schema";
    injectedInput[0]!.content[0]!.text = JSON.stringify(decodedModelInput);
    expect(() =>
      buildCaseBriefMaintenanceInputCountProjection(
        previewOf(injectedModelInput),
      ),
    ).toThrow();

    const maintenanceProfile = {
      ...personalWireInput().profile,
      responseFormat: sharedCaseBriefMaintenanceResponseFormatName,
    };
    expect(() =>
      buildConversationResponseRequest({
        ...personalWireInput(),
        profile: maintenanceProfile,
      }),
    ).toThrow();
    expect(() =>
      buildOpenAISummaryResponseRequest(
        context,
        maintenanceProfile,
        24,
        "synthetic-maintenance-safety-id",
      ),
    ).toThrow();
    expect(plan.modelInput.mode).toBe("rebuild");
    expect(callerInput.mode).toBe("ordinary");
    expect(callerInput.newIssueId).toBe("0b6451e7-048d-4118-97cf-2b89feccde8f");
    expect(() =>
      buildSharedCaseBriefMaintenanceResponseRequest(
        plan,
        {
          ...personalWireInput().profile,
          responseFormat: "emorapy_shared_result_v1",
        },
        "synthetic-maintenance-safety-id",
      ),
    ).toThrow();
  });

  it("returns no_change and rejects a model citation outside the ready plan", async () => {
    const noChangeFetch = fakeFetch(
      [
        {
          body: maintenanceResponse(
            JSON.stringify({
              action: "no_change",
              issueAlias: null,
              summary: null,
              sourceAliases: [],
              perspectives: [],
            }),
          ),
        },
      ],
      [],
    );
    const noChange = await executeMaintenance(noChangeFetch);
    expect(noChange.kind).toBe("no_change");
    if (noChange.kind !== "no_change") throw new Error("expected no_change");
    expect(noChange.observation.outcome).toBe("completed");
    expect(noChangeFetch).toHaveBeenCalledTimes(1);

    const invalidFetch = fakeFetch(
      [
        {
          body: maintenanceResponse(
            JSON.stringify(maintenanceProposal("source_9")),
          ),
        },
      ],
      [],
    );
    const invalid = await executeMaintenance(invalidFetch);
    expect(invalid.kind).toBe("failed_known");
    if (invalid.kind !== "failed_known") throw new Error("expected failure");
    expect(invalid.reason).toBe("provider_invalid_response");
    expect(invalid.observation).toMatchObject({
      purpose: "case_maintenance",
      attemptId: "attempt-maintenance-2",
      sendState: "sent",
      outcome: "failed_known",
      usage: { inputTokens: 31, outputTokens: 12, final: true },
    });
    expect(invalidFetch).toHaveBeenCalledTimes(1);

    const malformedFetch = fakeFetch(
      [{ body: maintenanceResponse("not-json") }],
      [],
    );
    const malformed = await executeMaintenance(malformedFetch);
    expect(malformed.kind).toBe("failed_known");
    if (malformed.kind !== "failed_known") {
      throw new Error("expected malformed JSON failure");
    }
    expect(malformed.reason).toBe("provider_invalid_response");
    expect(malformed.observation.usage).toMatchObject({
      inputTokens: 31,
      outputTokens: 12,
      final: true,
    });
    expect(malformedFetch).toHaveBeenCalledTimes(1);
  });

  it("withholds complete-looking JSON from an incomplete response and keeps usage", async () => {
    const fetch = fakeFetch(
      [
        {
          body: maintenanceResponse(JSON.stringify(maintenanceProposal()), {
            status: "incomplete",
          }),
        },
      ],
      [],
    );
    const outcome = await executeMaintenance(fetch);

    expect(outcome.kind).toBe("failed_known");
    if (outcome.kind !== "failed_known") throw new Error("expected failure");
    expect(outcome.reason).toBe("provider_incomplete");
    expect(outcome.observation).toMatchObject({
      purpose: "case_maintenance",
      sendState: "sent",
      outcome: "failed_known",
      usage: { inputTokens: 31, outputTokens: 12, final: true },
    });
    expect(outcome).not.toHaveProperty("delta");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps a post-send transport failure unknown without retrying", async () => {
    const captured: CapturedRequest[] = [];
    const privateCanary = "maintenance-transport-private-canary";
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      let body = typeof init?.body === "string" ? init.body : "";
      if (!body && input instanceof Request) body = await input.clone().text();
      const headers = new Headers(
        input instanceof Request ? input.headers : undefined,
      );
      new Headers(init?.headers).forEach((value, name) =>
        headers.set(name, value),
      );
      captured.push({
        url: input instanceof Request ? input.url : String(input),
        body,
        clientRequestId: headers.get("x-client-request-id"),
      });
      throw new Error(privateCanary);
    });

    const outcome = await executeMaintenance(fetch);

    expect(outcome.kind).toBe("outcome_unknown");
    if (outcome.kind !== "outcome_unknown") throw new Error("expected unknown");
    expect(outcome.observation).toMatchObject({
      operationId: "operation-maintenance-1",
      attemptId: "attempt-maintenance-2",
      purpose: "case_maintenance",
      sendState: "unknown",
      outcome: "outcome_unknown",
    });
    expect(JSON.stringify(outcome)).not.toContain(privateCanary);
    expect(captured).toHaveLength(1);
    expect(captured[0]?.clientRequestId).toBe("attempt-maintenance-2");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("does not send when cancelled before the hardened boundary", async () => {
    const captured: CapturedRequest[] = [];
    const fetch = fakeFetch([{}], captured);
    const abortController = new AbortController();
    abortController.abort();

    const outcome = await executeMaintenance(fetch, {
      abortSignal: abortController.signal,
    });

    expect(outcome.kind).toBe("not_sent");
    expect(outcome.observation).toMatchObject({
      operationId: "operation-maintenance-1",
      attemptId: "attempt-maintenance-2",
      purpose: "case_maintenance",
      sendState: "not_sent",
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(captured).toHaveLength(0);
  });
});
