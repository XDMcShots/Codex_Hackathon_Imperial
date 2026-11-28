import { describe, expect, it, vi } from "vitest";

import {
  buildCaseBriefMaintenanceInputCountProjection,
  buildConversationInputCountProjection,
} from "@/server/ai/conversation-runtime/conversation-request-preflight";
import {
  conversationProductOutputTextFormat,
  sharedProductOutputFormatName,
} from "@/server/ai/conversation-runtime/conversation-product-output";
import { sharedCaseBriefMaintenanceFormatName } from "@/server/ai/conversation-runtime/shared-case-brief-maintenance-wire";
import { buildSharedCaseBriefMaintenanceResponseRequest } from "@/server/ai/conversation-runtime/shared-case-brief-maintenance-wire";
import { createSharedCaseBriefMaintenanceProposal } from "@/server/ai/conversation-runtime/shared-case-brief-maintenance-proposal";
import type { HardenedOpenAIProviderProfile } from "@/server/ai/openai/hardened-openai-responses-boundary";
import {
  createEcr001Wp11CaseBriefShortTrialTransport,
  type Ecr001Wp11CaseBriefShortTrialTransportSnapshot,
} from "../../scripts/evaluation/ecr001-wp11-case-brief-short-trial-transport";
import { ecr001Wp15BudgetLimits } from "../../scripts/evaluation/ecr001-wp15-budget";

const responsesUrl = "https://api.openai.com/v1/responses";
const inputTokensUrl = `${responsesUrl}/input_tokens`;
const now = new Date("2026-11-15T12:00:00.000Z");
const expiresAt = "2026-11-16T00:00:00.000Z";

const providerProfile: HardenedOpenAIProviderProfile = Object.freeze({
  credentialProfileKey: "ecr_wp11_short_trial_test",
  apiKey: "synthetic-short-trial-key",
  organization: "org_ecr_wp11_short_trial",
  project: "proj_ecr_wp11_short_trial",
  timeoutMs: 25_000,
});

type JsonRecord = Record<string, unknown>;

function replyGenerationBody(): JsonRecord {
  return {
    model: "gpt-5.6-sol",
    instructions: "Reply to the synthetic Room request.",
    input: [
      {
        role: "user",
        content: [{ type: "input_text", text: "Compare these two options." }],
      },
    ],
    reasoning: { effort: "medium" },
    text: {
      format: conversationProductOutputTextFormat(
        sharedProductOutputFormatName,
      ),
      verbosity: "medium",
    },
    tools: [],
    tool_choice: "auto",
    parallel_tool_calls: false,
    truncation: "disabled",
    max_output_tokens: ecr001Wp15BudgetLimits.maxOutputTokens,
    service_tier: "default",
    safety_identifier: "synthetic-reply-safety",
    store: false,
    background: false,
    stream: false,
    include: ["reasoning.encrypted_content"],
  };
}

function maintenanceGenerationBody(): JsonRecord {
  const plan = createSharedCaseBriefMaintenanceProposal({
    mode: "ordinary",
    newIssueId: "00000000-0000-4000-8000-000000000001",
    maintenanceInputs: {
      status: "available",
      threadId: "room-short-trial",
      epoch: "1",
      scopeDigest: "a".repeat(64),
      briefRevision: "0",
      minimumThroughSeq: "0",
      readThroughSeq: "2",
      participantUserIds: ["user-maya", "user-daniel"],
      sources: [
        {
          ref: {
            threadId: "room-short-trial",
            sourceId: "message-1",
            revision: "1",
            seq: "1",
            author: { kind: "human", actorId: "user-maya" },
            eligibilityRevision: "1",
          },
          text: "Maya prefers the earlier option.",
        },
      ],
      caseBrief: null,
    },
  });
  if (plan.status !== "ready") throw new Error("synthetic_plan_invalid");

  const profile = {
    revision: "synthetic_case_maintenance_profile",
    requestedModel: "gpt-5.6-sol",
    maxOutputTokens: ecr001Wp15BudgetLimits.maxOutputTokens,
    reasoningEffort: "medium",
    serviceTier: "default",
    verbosity: "medium",
    responseFormat: sharedCaseBriefMaintenanceFormatName,
  } as const;
  return JSON.parse(
    JSON.stringify(
      buildSharedCaseBriefMaintenanceResponseRequest(
        plan,
        profile,
        "synthetic-maintenance-safety",
      ),
    ),
  ) as JsonRecord;
}

function countBody(
  lane: "reply" | "case_maintenance",
  generationBody: JsonRecord,
): JsonRecord {
  const preview = {
    schemaVersion: "provider_request_preview/1" as const,
    serializedRequest: JSON.stringify(generationBody),
    priorObservations: [],
  };
  const projection =
    lane === "reply"
      ? buildConversationInputCountProjection(preview)
      : buildCaseBriefMaintenanceInputCountProjection(preview);
  return JSON.parse(JSON.stringify(projection.request)) as JsonRecord;
}

function reordered(value: JsonRecord): JsonRecord {
  return Object.fromEntries(Object.entries(value).reverse());
}

function requestFor(url: string, body: JsonRecord): Request {
  return new Request(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${providerProfile.apiKey}`,
      "openai-organization": providerProfile.organization ?? "",
      "openai-project": providerProfile.project ?? "",
      "content-type": "application/json",
    },
    redirect: "manual",
    body: JSON.stringify(body),
  });
}

function countResponse(inputTokens: number): Response {
  return new Response(
    JSON.stringify({
      object: "response.input_tokens",
      input_tokens: inputTokens,
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function generationResponse(status: string): Response {
  return new Response(JSON.stringify({ object: "response", status }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function trialRequests() {
  const reply = replyGenerationBody();
  const maintenance = maintenanceGenerationBody();
  return {
    replyCount: requestFor(inputTokensUrl, countBody("reply", reply)),
    replyGeneration: requestFor(responsesUrl, reordered(reply)),
    maintenanceCount: requestFor(
      inputTokensUrl,
      countBody("case_maintenance", maintenance),
    ),
    maintenanceGeneration: requestFor(responsesUrl, reordered(maintenance)),
  };
}

function createTransport(downstreamFetch: typeof globalThis.fetch) {
  return createEcr001Wp11CaseBriefShortTrialTransport({
    downstreamFetch,
    providerProfile,
    now: () => now,
    expiresAt,
  });
}

function expectStopped(
  snapshot: Ecr001Wp11CaseBriefShortTrialTransportSnapshot,
  failureCode: Ecr001Wp11CaseBriefShortTrialTransportSnapshot["failureCode"],
) {
  expect(snapshot.status).toBe("stopped");
  expect(snapshot.failureCode).toBe(failureCode);
}

describe("WP11 CaseBrief short-trial transport", () => {
  it("dispatches the exact count-generation pair for reply and maintenance", async () => {
    const requests = trialRequests();
    const expectedResponses = [
      countResponse(1_200),
      generationResponse("completed"),
      countResponse(900),
      generationResponse("completed"),
    ];
    const replies = [...expectedResponses];
    const forwarded: Request[] = [];
    const downstreamFetch: typeof globalThis.fetch = async (input) => {
      if (!(input instanceof Request)) throw new Error("request_expected");
      forwarded.push(input);
      const response = replies.shift();
      if (!response) throw new Error("synthetic_response_exhausted");
      return response;
    };
    const transport = createTransport(downstreamFetch);

    const results = [
      await transport.fetch(requests.replyCount),
      await transport.fetch(requests.replyGeneration),
      await transport.fetch(requests.maintenanceCount),
      await transport.fetch(requests.maintenanceGeneration),
    ];

    expect(results).toHaveLength(expectedResponses.length);
    results.forEach((result, index) => {
      expect(result).toBe(expectedResponses[index]);
    });
    expect(forwarded.map((request) => request.url)).toEqual([
      inputTokensUrl,
      responsesUrl,
      inputTokensUrl,
      responsesUrl,
    ]);
    expect(forwarded.map((request) => request.redirect)).toEqual([
      "manual",
      "manual",
      "manual",
      "manual",
    ]);
    expect(await forwarded[0]!.clone().json()).toEqual(
      await requests.replyCount.clone().json(),
    );
    expect(await forwarded[1]!.clone().json()).toEqual(
      await requests.replyGeneration.clone().json(),
    );
    expect(await forwarded[2]!.clone().json()).toEqual(
      await requests.maintenanceCount.clone().json(),
    );
    expect(await forwarded[3]!.clone().json()).toEqual(
      await requests.maintenanceGeneration.clone().json(),
    );
    expect(transport.snapshot()).toMatchObject({
      status: "completed",
      stage: "complete",
      failureCode: null,
      upstream: {
        requestCount: 4,
        countCalls: 2,
        generations: 2,
        countByModel: { "gpt-5.6-sol": 2, "gpt-5.6-luna": 0 },
        generationsByModel: { "gpt-5.6-sol": 2, "gpt-5.6-luna": 0 },
      },
    });
    expect(replies).toEqual([]);
  });

  it("stops before dispatch when a generation differs from its counted projection", async () => {
    const requests = trialRequests();
    const downstreamFetch = vi.fn(async () => countResponse(500));
    const transport = createTransport(downstreamFetch);
    await transport.fetch(requests.replyCount);

    const changedReply = replyGenerationBody();
    const input = changedReply.input as Array<{
      content: Array<{ text: string }>;
    }>;
    input[0]!.content[0]!.text = "A different request body.";
    await expect(
      transport.fetch(requestFor(responsesUrl, changedReply)),
    ).rejects.toThrow("ecr001_wp11_case_brief_short_trial_transport_stopped");

    expect(downstreamFetch).toHaveBeenCalledTimes(1);
    expectStopped(transport.snapshot(), "count_generation_mismatch");
    await expect(transport.fetch(requests.replyGeneration)).rejects.toThrow(
      "ecr001_wp11_case_brief_short_trial_transport_stopped",
    );
    expect(downstreamFetch).toHaveBeenCalledTimes(1);
  });

  it("rejects out-of-order and duplicate requests without further I/O", async () => {
    const requests = trialRequests();
    const downstreamFetch = vi.fn(async () => countResponse(500));
    const transport = createTransport(downstreamFetch);

    await expect(transport.fetch(requests.replyGeneration)).rejects.toThrow(
      "ecr001_wp11_case_brief_short_trial_transport_stopped",
    );
    expectStopped(transport.snapshot(), "out_of_order");
    await expect(transport.fetch(requests.replyCount)).rejects.toThrow(
      "ecr001_wp11_case_brief_short_trial_transport_stopped",
    );
    expect(downstreamFetch).not.toHaveBeenCalled();

    const responses = [
      countResponse(100),
      generationResponse("completed"),
      countResponse(100),
      generationResponse("completed"),
    ];
    const successfulDownstream = vi.fn(async () => {
      const response = responses.shift();
      if (!response) throw new Error("synthetic_response_exhausted");
      return response;
    });
    const successfulTransport = createTransport(successfulDownstream);
    for (const request of [
      requests.replyCount,
      requests.replyGeneration,
      requests.maintenanceCount,
      requests.maintenanceGeneration,
    ]) {
      await successfulTransport.fetch(request);
    }
    await expect(
      successfulTransport.fetch(requests.replyCount),
    ).rejects.toThrow("ecr001_wp11_case_brief_short_trial_transport_stopped");
    expectStopped(successfulTransport.snapshot(), "unexpected_request");
    expect(successfulDownstream).toHaveBeenCalledTimes(4);
  });

  it("returns malformed and over-limit count responses unchanged and sends no generation", async () => {
    const malformed = new Response(
      JSON.stringify({ object: "response.input_tokens" }),
      { status: 200 },
    );
    const malformedDownstream = vi.fn(async () => malformed);
    const malformedTransport = createTransport(malformedDownstream);
    const malformedRequest = trialRequests().replyCount;
    await expect(malformedTransport.fetch(malformedRequest)).resolves.toBe(
      malformed,
    );
    expectStopped(malformedTransport.snapshot(), "count_response_invalid");
    await expect(
      malformedTransport.fetch(trialRequests().replyGeneration),
    ).rejects.toThrow("ecr001_wp11_case_brief_short_trial_transport_stopped");
    expect(malformedDownstream).toHaveBeenCalledTimes(1);

    const tooLarge = countResponse(ecr001Wp15BudgetLimits.maxInputTokens + 1);
    const overLimitDownstream = vi.fn(async () => tooLarge);
    const overLimitTransport = createTransport(overLimitDownstream);
    await expect(
      overLimitTransport.fetch(trialRequests().replyCount),
    ).resolves.toBe(tooLarge);
    expectStopped(overLimitTransport.snapshot(), "input_limit_exceeded");
    await expect(
      overLimitTransport.fetch(trialRequests().replyGeneration),
    ).rejects.toThrow("ecr001_wp11_case_brief_short_trial_transport_stopped");
    expect(overLimitDownstream).toHaveBeenCalledTimes(1);
  });

  it("applies the smaller maintenance input ceiling before its generation", async () => {
    const requests = trialRequests();
    const responses = [
      countResponse(100),
      generationResponse("completed"),
      countResponse(5_001),
    ];
    const downstreamFetch = vi.fn(async () => {
      const response = responses.shift();
      if (!response) throw new Error("synthetic_response_exhausted");
      return response;
    });
    const transport = createTransport(downstreamFetch);

    await transport.fetch(requests.replyCount);
    await transport.fetch(requests.replyGeneration);
    const maintenanceCount = await transport.fetch(requests.maintenanceCount);
    expect(maintenanceCount.status).toBe(200);
    expectStopped(transport.snapshot(), "input_limit_exceeded");
    await expect(
      transport.fetch(requests.maintenanceGeneration),
    ).rejects.toThrow("ecr001_wp11_case_brief_short_trial_transport_stopped");
    expect(downstreamFetch).toHaveBeenCalledTimes(3);
  });

  it("preserves upstream rejection and stops after an incomplete generation", async () => {
    const rejected = new Response("rate limited", { status: 429 });
    const rejectedDownstream = vi.fn(async () => rejected);
    const rejectedTransport = createTransport(rejectedDownstream);
    await expect(
      rejectedTransport.fetch(trialRequests().replyCount),
    ).resolves.toBe(rejected);
    expectStopped(rejectedTransport.snapshot(), "upstream_http_error");
    await expect(
      rejectedTransport.fetch(trialRequests().replyGeneration),
    ).rejects.toThrow("ecr001_wp11_case_brief_short_trial_transport_stopped");
    expect(rejectedDownstream).toHaveBeenCalledTimes(1);

    const count = countResponse(200);
    const incomplete = generationResponse("incomplete");
    const responses = [count, incomplete];
    const incompleteDownstream = vi.fn(async () => responses.shift()!);
    const incompleteTransport = createTransport(incompleteDownstream);
    await incompleteTransport.fetch(trialRequests().replyCount);
    await expect(
      incompleteTransport.fetch(trialRequests().replyGeneration),
    ).resolves.toBe(incomplete);
    expectStopped(incompleteTransport.snapshot(), "generation_incomplete");
    await expect(
      incompleteTransport.fetch(trialRequests().maintenanceCount),
    ).rejects.toThrow("ecr001_wp11_case_brief_short_trial_transport_stopped");
    expect(incompleteDownstream).toHaveBeenCalledTimes(2);
  });

  it("stops on transport unknown without exposing the downstream error", async () => {
    const downstreamFetch = vi.fn(async () => {
      throw new Error("synthetic network detail must stay private");
    });
    const transport = createTransport(downstreamFetch);

    await expect(transport.fetch(trialRequests().replyCount)).rejects.toThrow(
      "ecr001_wp11_case_brief_short_trial_transport_stopped",
    );
    expectStopped(transport.snapshot(), "downstream_unknown");
    await expect(transport.fetch(trialRequests().replyCount)).rejects.toThrow(
      "ecr001_wp11_case_brief_short_trial_transport_stopped",
    );
    expect(downstreamFetch).toHaveBeenCalledTimes(1);
  });

  it("poisons the Room when a request races an in-flight downstream call", async () => {
    const held: { release?: (response: Response) => void } = {};
    const heldResponse = new Promise<Response>((resolve) => {
      held.release = resolve;
    });
    const downstreamFetch = vi.fn(async () => heldResponse);
    const transport = createTransport(downstreamFetch);
    const requests = trialRequests();
    const firstRequest = transport.fetch(requests.replyCount);
    await vi.waitFor(() => expect(downstreamFetch).toHaveBeenCalledTimes(1));

    await expect(transport.fetch(requests.replyCount)).rejects.toThrow(
      "ecr001_wp11_case_brief_short_trial_transport_stopped",
    );
    const count = countResponse(100);
    held.release?.(count);
    await expect(firstRequest).resolves.toBe(count);
    expectStopped(transport.snapshot(), "concurrent_request");
    await expect(transport.fetch(requests.replyGeneration)).rejects.toThrow(
      "ecr001_wp11_case_brief_short_trial_transport_stopped",
    );
    expect(downstreamFetch).toHaveBeenCalledTimes(1);
  });

  it("does not dispatch after concurrency poisons a request still being parsed", async () => {
    const streamControl: {
      releaseBody?: (body: string) => void;
      markReadStarted?: () => void;
    } = {};
    const bodyReady = new Promise<string>((resolve) => {
      streamControl.releaseBody = resolve;
    });
    const readingStarted = new Promise<void>((resolve) => {
      streamControl.markReadStarted = resolve;
    });
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        streamControl.markReadStarted?.();
        const body = await bodyReady;
        controller.enqueue(new TextEncoder().encode(body));
        controller.close();
      },
    });
    const requestInit = {
      method: "POST",
      headers: {
        authorization: `Bearer ${providerProfile.apiKey}`,
        "openai-organization": providerProfile.organization ?? "",
        "openai-project": providerProfile.project ?? "",
        "content-type": "application/json",
      },
      redirect: "manual",
      body: stream,
      duplex: "half",
    } as RequestInit & { duplex: "half" };
    const request = new Request(inputTokensUrl, requestInit);
    const requests = trialRequests();
    const downstreamFetch = vi.fn(async () => countResponse(100));
    const transport = createTransport(downstreamFetch);
    const firstRequest = transport.fetch(request);
    await readingStarted;

    await expect(transport.fetch(requests.replyCount)).rejects.toThrow(
      "ecr001_wp11_case_brief_short_trial_transport_stopped",
    );
    streamControl.releaseBody?.(
      JSON.stringify(await requests.replyCount.clone().json()),
    );
    await expect(firstRequest).rejects.toThrow(
      "ecr001_wp11_case_brief_short_trial_transport_stopped",
    );
    expectStopped(transport.snapshot(), "concurrent_request");
    expect(downstreamFetch).not.toHaveBeenCalled();
  });
});
