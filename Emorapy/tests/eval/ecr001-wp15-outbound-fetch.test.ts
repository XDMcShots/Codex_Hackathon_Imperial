import { describe, expect, it, vi } from "vitest";

import {
  createEcr001Wp15OutboundFetch,
  type Ecr001Wp15OutboundFetchProfiles,
} from "../../scripts/evaluation/ecr001-wp15-outbound-fetch";

const responsesURL = "https://api.openai.com/v1/responses";
const countURL = `${responsesURL}/input_tokens`;
const personalModel = "gpt-5.6-luna";
const sharedModel = "gpt-5.6-sol";
const profiles: Ecr001Wp15OutboundFetchProfiles = Object.freeze({
  personal: Object.freeze({ model: personalModel, reasoningEffort: "high" }),
  shared: Object.freeze({ model: sharedModel, reasoningEffort: "medium" }),
});

function createGuardedFetch(downstreamFetch: typeof globalThis.fetch) {
  return createEcr001Wp15OutboundFetch({ downstreamFetch, profiles });
}

function request(
  input: Readonly<{
    url?: string;
    body: string;
    method?: string;
    redirect?: RequestRedirect;
    signal?: AbortSignal;
  }>,
): Request {
  return new Request(input.url ?? responsesURL, {
    method: input.method ?? "POST",
    headers: {
      "content-type": "application/json",
      "x-synthetic-request": "ecr-wp15-outbound-test",
    },
    body: input.body,
    redirect: input.redirect ?? "follow",
    ...(input.signal ? { signal: input.signal } : {}),
  });
}

function body(
  model: string,
  effort: string,
  extra: Record<string, unknown> = {},
) {
  return JSON.stringify({
    model,
    reasoning: { effort },
    ...extra,
  });
}

describe("WP15 D4 outbound fetch guard", () => {
  it("passes exact count and generation requests through the explicit transport", async () => {
    const received: Array<Readonly<{ request: Request; body: string }>> = [];
    const downstreamFetch: typeof globalThis.fetch = vi.fn(async (input) => {
      const observed = input as Request;
      received.push(
        Object.freeze({
          request: observed,
          body: await observed.clone().text(),
        }),
      );
      return new Response("synthetic", { status: 200 });
    });
    const guardedFetch = createGuardedFetch(downstreamFetch);
    const controller = new AbortController();
    const requestBodies = [
      body(personalModel, "high", { input: "count me" }),
      body(personalModel, "high", { input: "generate" }),
      JSON.stringify({
        model: sharedModel,
        reasoning: {
          context: "high",
          mode: "adaptive",
          effort: "medium",
          summary: "auto",
        },
        input: "shared count",
      }),
      body(sharedModel, "medium", { input: "shared reply" }),
    ] as const;
    const requests = [
      request({
        url: countURL,
        body: requestBodies[0],
        signal: controller.signal,
      }),
      request({
        url: responsesURL,
        body: requestBodies[1],
        signal: controller.signal,
      }),
      request({
        url: countURL,
        body: requestBodies[2],
        signal: controller.signal,
      }),
      request({
        url: responsesURL,
        body: requestBodies[3],
        signal: controller.signal,
      }),
    ];

    for (const original of requests) {
      const response = await guardedFetch(original);
      expect(response.status).toBe(200);
    }

    expect(downstreamFetch).toHaveBeenCalledTimes(4);
    expect(received).toHaveLength(4);
    expect(
      received.map(({ request: seen, body: seenBody }) => [
        seen.url,
        seen.method,
        seen.redirect,
        seen.headers.get("x-synthetic-request"),
        seenBody,
      ]),
    ).toEqual(
      requests.map((original, index) => [
        original.url,
        "POST",
        "manual",
        "ecr-wp15-outbound-test",
        requestBodies[index],
      ]),
    );
    for (const { request: seen } of received) {
      expect(seen.signal.aborted).toBe(false);
    }
    controller.abort();
    expect(received.every(({ request: seen }) => seen.signal.aborted)).toBe(
      true,
    );
  });

  it.each([
    {
      name: "wrong generation model",
      url: responsesURL,
      body: body("gpt-5.6-unknown", "high"),
      code: "ecr001_wp15_outbound_model_rejected",
    },
    {
      name: "wrong Personal reasoning",
      url: countURL,
      body: body(personalModel, "medium"),
      code: "ecr001_wp15_outbound_reasoning_rejected",
    },
    {
      name: "wrong Shared reasoning",
      url: responsesURL,
      body: body(sharedModel, "high"),
      code: "ecr001_wp15_outbound_reasoning_rejected",
    },
    {
      name: "unapproved host",
      url: "https://example.invalid/v1/responses",
      body: body(personalModel, "high"),
      code: "ecr001_wp15_outbound_destination_rejected",
    },
    {
      name: "unapproved count host",
      url: "https://example.invalid/v1/responses/input_tokens",
      body: body(sharedModel, "medium"),
      code: "ecr001_wp15_outbound_destination_rejected",
    },
    {
      name: "query string",
      url: `${responsesURL}?store=true`,
      body: body(personalModel, "high"),
      code: "ecr001_wp15_outbound_destination_rejected",
    },
    {
      name: "bare query delimiter",
      url: `${responsesURL}?`,
      body: body(personalModel, "high"),
      code: "ecr001_wp15_outbound_destination_rejected",
    },
    {
      name: "non-POST method",
      url: responsesURL,
      method: "PUT",
      body: body(personalModel, "high"),
      code: "ecr001_wp15_outbound_method_rejected",
    },
    {
      name: "malformed JSON",
      url: countURL,
      body: "{not-json",
      code: "ecr001_wp15_outbound_body_rejected",
    },
    {
      name: "direct private canary",
      url: responsesURL,
      body: body(personalModel, "high", {
        input: "MAYA_PRIVATE_SOURCE_sensitive synthetic text",
      }),
      code: "ecr001_wp15_outbound_private_canary_blocked",
    },
    {
      name: "raw duplicate-key canary hidden by JSON parsing",
      url: responsesURL,
      body: `{"model":"${personalModel}","reasoning":{"effort":"high"},"input":"MAYA_PRIVATE_SOURCE_secret","input":"synthetic safe text"}`,
      code: "ecr001_wp15_outbound_private_canary_blocked",
    },
    {
      name: "JSON unicode-escaped private canary prefix",
      url: countURL,
      body: `{"model":"${sharedModel}","reasoning":{"effort":"medium"},"input":"DANIEL_PRIVATE_SOURCE\\u005fsynthetic text"}`,
      code: "ecr001_wp15_outbound_private_canary_blocked",
    },
  ])("rejects $name before transport with a safe code", async (entry) => {
    const downstreamFetch = vi.fn<typeof globalThis.fetch>(
      async () => new Response("should not run", { status: 200 }),
    );
    const guardedFetch = createGuardedFetch(downstreamFetch);

    await expect(
      guardedFetch(
        request({
          url: entry.url,
          ...("method" in entry ? { method: entry.method } : {}),
          body: entry.body,
        }),
      ),
    ).rejects.toThrow(entry.code);
    expect(downstreamFetch).not.toHaveBeenCalled();
  });

  it("rejects profiles outside the frozen evaluation pair", () => {
    const downstreamFetch: typeof globalThis.fetch = vi.fn(
      async () => new Response("should not run", { status: 200 }),
    );

    expect(() =>
      createEcr001Wp15OutboundFetch({
        downstreamFetch,
        profiles: {
          personal: { model: sharedModel, reasoningEffort: "high" },
          shared: { model: personalModel, reasoningEffort: "medium" },
        },
      }),
    ).toThrow("ecr001_wp15_outbound_profile_pair_rejected");
  });
});
