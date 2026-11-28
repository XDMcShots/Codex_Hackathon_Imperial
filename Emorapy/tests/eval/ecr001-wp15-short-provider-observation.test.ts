import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  createEcr001Wp15ShortProviderObservation,
  type Ecr001Wp15ShortProviderObservationRecord,
} from "../../scripts/evaluation/ecr001-wp15-short-provider-observation";

const responsesUrl = "https://api.openai.com/v1/responses";
const countUrl = `${responsesUrl}/input_tokens`;

function generationRequest(
  body: string,
  clientRequestId = "ecr001-test:turn-1",
): Request {
  return new Request(responsesUrl, {
    method: "POST",
    headers: { "x-client-request-id": clientRequestId },
    body,
    redirect: "manual",
  });
}

function observationsJson(
  records: readonly Ecr001Wp15ShortProviderObservationRecord[],
): string {
  return JSON.stringify(records);
}

function countedFetch(handler: (request: Request) => Promise<Response>) {
  let calls = 0;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    calls += 1;
    const request =
      input instanceof Request && init === undefined
        ? input
        : new Request(input, init);
    return handler(request);
  };
  return Object.freeze({ fetch, calls: () => calls });
}

describe("WP15 short provider observations", () => {
  it("observes only generation responses without changing the transport", async () => {
    const requestBody = JSON.stringify({
      model: "gpt-5.6-luna",
      input: "synthetic only",
    });
    const originalResponseBody = {
      id: "resp_synthetic_1",
      status: "completed",
      model: "gpt-5.6-luna-2026-11-13",
      service_tier: "priority",
      usage: {
        input_tokens: 73,
        input_tokens_details: {
          cached_tokens: 11,
          cache_write_tokens: 3,
          cache_write_tokens_details: {
            ttl_30m_tokens: 2,
            ttl_12h_tokens: 1,
          },
        },
        output_tokens: 20,
        output_tokens_details: { reasoning_tokens: 7 },
        total_tokens: 93,
      },
    };
    const response = new Response(JSON.stringify(originalResponseBody), {
      status: 200,
      headers: {
        "content-type": "application/json",
        "x-request-id": "req_synthetic_1",
      },
    });
    const downstream = countedFetch(async (request) => {
      if (request.url === countUrl) return new Response("count");
      return response;
    });
    let now = 100;
    const observation = createEcr001Wp15ShortProviderObservation({
      downstreamFetch: downstream.fetch,
      monotonicNow: () => {
        const value = now;
        now += 2.5;
        return value;
      },
    });

    const countResponse = await observation.fetch(
      new Request(countUrl, { method: "POST", body: "{}" }),
    );
    expect(await countResponse.text()).toBe("count");
    const original = await observation.fetch(generationRequest(requestBody));
    expect(original).toBe(response);
    expect(await original.clone().json()).toEqual(originalResponseBody);

    const records = await observation.waitForObservations();
    expect(records).toEqual([
      {
        sequence: 1,
        clientRequestId: "ecr001-test:turn-1",
        requestDigest: createHash("sha256").update(requestBody).digest("hex"),
        requestedModel: "gpt-5.6-luna",
        providerRequestId: "req_synthetic_1",
        httpStatus: 200,
        elapsedMs: 2.5,
        responseKind: "http_response",
        providerStatus: "completed",
        returnedModel: "gpt-5.6-luna-2026-11-13",
        serviceTier: "priority",
        usage: {
          inputTokens: 73,
          cachedInputTokens: 11,
          cacheWriteTokens: 3,
          cacheWrite30mTokens: 2,
          cacheWrite12hTokens: 1,
          outputTokens: 20,
          reasoningTokens: 7,
          totalTokens: 93,
        },
      },
    ]);
    expect(downstream.calls()).toBe(2);
    expect(observationsJson(records)).not.toContain("synthetic only");
  });

  it("keeps unavailable usage and tier fields null when provider data is absent or invalid", async () => {
    const downstream = countedFetch(
      async () =>
        new Response(
          JSON.stringify({
            status: "completed",
            model: "gpt-5.6-luna",
            service_tier: "unsafe tier value",
            usage: {
              input_tokens: -1,
              input_tokens_details: {
                cached_tokens: "11",
                cache_write_tokens: 2.5,
                cache_write_tokens_details: {
                  ttl_30m_tokens: -3,
                  ttl_12h_tokens: "1",
                },
              },
              output_tokens: Number.MAX_SAFE_INTEGER + 1,
              output_tokens_details: { reasoning_tokens: 4 },
              total_tokens: null,
            },
          }),
          { status: 200 },
        ),
    );
    const observation = createEcr001Wp15ShortProviderObservation({
      downstreamFetch: downstream.fetch,
      monotonicNow: () => 10,
    });

    await observation.fetch(
      generationRequest('{"model":"gpt-5.6-luna"}', "unsafe request value"),
    );

    const records = await observation.waitForObservations();
    expect(records[0]).toMatchObject({
      clientRequestId: null,
      serviceTier: null,
      providerStatus: "completed",
      usage: {
        inputTokens: null,
        cachedInputTokens: null,
        cacheWriteTokens: null,
        cacheWrite30mTokens: null,
        cacheWrite12hTokens: null,
        outputTokens: null,
        reasoningTokens: 4,
        totalTokens: null,
      },
    });
    expect(observationsJson(records)).not.toContain("secret");
    expect(downstream.calls()).toBe(1);
  });

  it("records a non-2xx status without replacing a parsed provider response", async () => {
    const response = new Response(
      JSON.stringify({ status: "failed", model: "gpt-5.6-sol", usage: {} }),
      {
        status: 503,
        headers: { "x-request-id": "req_synthetic_503" },
      },
    );
    const downstream = countedFetch(async () => response);
    const observation = createEcr001Wp15ShortProviderObservation({
      downstreamFetch: downstream.fetch,
      monotonicNow: () => 5,
    });

    const actual = await observation.fetch(
      generationRequest('{"model":"gpt-5.6-sol"}'),
    );
    expect(actual).toBe(response);
    expect(actual.status).toBe(503);
    expect(await actual.clone().json()).toEqual({
      status: "failed",
      model: "gpt-5.6-sol",
      usage: {},
    });
    expect(await observation.waitForObservations()).toMatchObject([
      {
        responseKind: "http_response",
        providerStatus: "failed",
        httpStatus: 503,
        providerRequestId: "req_synthetic_503",
        requestedModel: "gpt-5.6-sol",
        returnedModel: "gpt-5.6-sol",
        usage: {
          inputTokens: null,
          cachedInputTokens: null,
          cacheWriteTokens: null,
          cacheWrite30mTokens: null,
          cacheWrite12hTokens: null,
          outputTokens: null,
          reasoningTokens: null,
          totalTokens: null,
        },
      },
    ]);
    expect(downstream.calls()).toBe(1);
  });

  it("records an unparseable response without changing its status or body", async () => {
    const response = new Response("not-json", {
      status: 502,
      headers: { "x-request-id": "req_synthetic_502" },
    });
    const downstream = countedFetch(async () => response);
    const observation = createEcr001Wp15ShortProviderObservation({
      downstreamFetch: downstream.fetch,
      monotonicNow: () => 5,
    });

    const actual = await observation.fetch(
      generationRequest('{"model":"gpt-5.6-sol"}'),
    );
    expect(actual).toBe(response);
    expect(actual.status).toBe(502);
    expect(await actual.clone().text()).toBe("not-json");
    expect(await observation.waitForObservations()).toMatchObject([
      {
        responseKind: "unparseable_response",
        providerStatus: null,
        httpStatus: 502,
        providerRequestId: "req_synthetic_502",
        requestedModel: "gpt-5.6-sol",
        returnedModel: null,
        serviceTier: null,
        usage: null,
      },
    ]);
    expect(downstream.calls()).toBe(1);
  });

  it("bounds a stalled response clone without holding the SDK response", async () => {
    const streamControl: {
      current?: ReadableStreamDefaultController<Uint8Array>;
    } = {};
    const response = new Response(
      new ReadableStream<Uint8Array>({
        start(value) {
          streamControl.current = value;
        },
      }),
      { status: 200, headers: { "x-request-id": "req_stalled_clone" } },
    );
    const downstream = countedFetch(async () => response);
    const observation = createEcr001Wp15ShortProviderObservation({
      downstreamFetch: downstream.fetch,
      monotonicNow: () => 9,
      observationDrainTimeoutMs: 5,
    });

    const actual = await observation.fetch(
      generationRequest('{"model":"gpt-5.6-luna"}'),
    );
    expect(actual).toBe(response);
    const records = await observation.waitForObservations();
    expect(records).toMatchObject([
      {
        responseKind: "unparseable_response",
        httpStatus: 200,
        providerRequestId: "req_stalled_clone",
        requestedModel: "gpt-5.6-luna",
        providerStatus: null,
        usage: null,
      },
    ]);
    streamControl.current?.close();
    expect(downstream.calls()).toBe(1);
  });

  it("records transport throws and rethrows the original error", async () => {
    const error = new TypeError("synthetic transport failure");
    const downstream = countedFetch(async () => {
      throw error;
    });
    const observation = createEcr001Wp15ShortProviderObservation({
      downstreamFetch: downstream.fetch,
      monotonicNow: () => 1,
    });

    await expect(
      observation.fetch(generationRequest('{"model":"gpt-5.6-sol"}')),
    ).rejects.toBe(error);
    expect(await observation.waitForObservations()).toMatchObject([
      {
        responseKind: "transport_throw",
        httpStatus: null,
        providerRequestId: null,
        usage: null,
      },
    ]);
    expect(downstream.calls()).toBe(1);
  });
});
