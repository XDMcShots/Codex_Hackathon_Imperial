import { describe, expect, it } from "vitest";
import { add, fraction, multiply } from "@/server/usage-metering/exact";
import { normalize, fromReceipt } from "@/server/usage-metering/observation";
import { cost, usage } from "@/server/usage-metering/valuation";

export const observation = {
  version: "1",
  provider: "synthetic",
  requestId: "req-1",
  attemptId: "attempt-1",
  operationId: "op-1",
  model: "model-a",
  tier: "standard",
  sourceAt: "2026-11-06T10:00:00.000Z",
  sequence: 1,
  final: true,
  classification: "delivered",
  rateVersion: "rates-1",
  input: 100,
  cachedRead: 20,
  cacheWrites: { short: 10 },
  output: 50,
  reasoning: 30,
  total: 150,
  tools: { search: 2 },
};
export const rates = {
  version: "rates-1",
  provider: "synthetic",
  model: "model-a",
  tier: "standard",
  currency: "USD" as const,
  nanoUsd: {
    input: fraction(2),
    cachedRead: fraction(1),
    "cacheWrite:short": fraction(3),
    output: fraction(4),
    "tool:search": fraction(5),
  },
};
export const policy = {
  version: "policy-1",
  classifications: {
    delivered: "charge",
    retry: "exempt",
    cancelled: "pending",
  },
  weights: {
    "synthetic/model-a/standard": {
      input: fraction(1, 3),
      cachedRead: fraction(1, 3),
      "cacheWrite:short": fraction(1, 3),
      output: fraction(2, 3),
      "tool:search": fraction(1),
    },
  },
} as const;

describe("exact usage valuation", () => {
  it("hand-calculates mutually exclusive input, output includes reasoning, and tool costs", () => {
    const n = normalize(observation);
    expect(cost(n, rates)).toEqual({ status: "known", amount: fraction(400) });
    expect(usage(n, policy)).toEqual({
      status: "known",
      amount: fraction(206, 3),
    });
  });
  it("does not accumulate fractional rounding drift", () => {
    let sum = fraction(0);
    for (let i = 0; i < 30000; i++) sum = add(sum, fraction(1, 3));
    expect(sum).toEqual(fraction(10000));
    expect(multiply(fraction("9007199254740993"), fraction(3))).toEqual(
      fraction("27021597764222979"),
    );
    expect(() => fraction("1".repeat(79))).toThrow();
  });
  it.each([
    { input: -1 },
    { output: 1.2 },
    { input: Number.MAX_SAFE_INTEGER + 1 },
    { cachedRead: 95 },
    { reasoning: 51 },
    { total: 151 },
    {
      input: Number.MAX_SAFE_INTEGER,
      cachedRead: 0,
      cacheWrites: {},
      output: 1,
    },
    { tools: { search: -1 } },
    { prompt: "forbidden" },
  ])("rejects invalid or unsafe usage: %j", (patch) => {
    expect(() => normalize({ ...observation, ...patch })).toThrow();
  });
  it("keeps missing, zero, unsupported schema, price and policy distinct", () => {
    expect(cost(normalize({ ...observation, input: null }), rates).status).toBe(
      "unresolved",
    );
    expect(
      cost(normalize({ ...observation, version: "future" }), rates).status,
    ).toBe("unresolved");
    expect(cost(normalize(observation), undefined).status).toBe("unresolved");
    expect(
      cost(normalize({ ...observation, cacheWrites: { long: 10 } }), rates)
        .status,
    ).toBe("unresolved");
    expect(usage(normalize(observation), undefined).status).toBe("unresolved");
    expect(
      usage(normalize({ ...observation, classification: "cancelled" }), policy)
        .status,
    ).toBe("unresolved");
    const zero = normalize({
      ...observation,
      input: 0,
      cachedRead: 0,
      cacheWrites: {},
      output: 0,
      reasoning: 0,
      total: 0,
      tools: {},
    });
    expect(cost(zero, rates)).toEqual({ status: "known", amount: fraction(0) });
  });
  it("requires explicit weights and final usage but permits explicit exemption on unknown cost", () => {
    expect(
      usage(normalize({ ...observation, final: false }), policy).status,
    ).toBe("unresolved");
    expect(
      usage(normalize({ ...observation, classification: "background" }), policy)
        .status,
    ).toBe("unresolved");
    expect(
      usage(
        normalize({ ...observation, classification: "retry", input: null }),
        policy,
      ),
    ).toEqual({ status: "known", amount: fraction(0) });
  });
  it("receipt mapping preserves missing tier/tool/lifetime information and does not invent priceability", () => {
    const mapped = fromReceipt(
      {
        provider: "synthetic",
        providerRequestId: null,
        operationId: "op-1",
        attemptNumber: 1,
        returnedModel: "model-a",
        createdAt: new Date(observation.sourceAt),
        inputTokens: 100,
        cachedInputTokens: 20,
        cacheWriteTokens: 10,
        outputTokens: 50,
        reasoningTokens: 30,
        totalTokens: 150,
      },
      {
        attemptId: "stable-attempt-1",
        classification: "delivered",
        rateVersion: "rates-1",
      },
    );
    expect(mapped.tier).toBe(null);
    expect(mapped.tools).toBe(null);
    expect(mapped.cacheWrites).toBe(null);
    expect(cost(normalize(mapped), rates).status).toBe("unresolved");
  });
});

it("prices cache lifetimes distinctly, and omission of a chargeable weight remains unresolved", () => {
  const n = normalize({ ...observation, cacheWrites: { short: 5, long: 5 } });
  const card = {
    ...rates,
    nanoUsd: { ...rates.nanoUsd, "cacheWrite:long": fraction(7) },
  };
  expect(cost(n, card)).toEqual({ status: "known", amount: fraction(420) });
  expect(usage(n, policy).status).toBe("unresolved");
  expect(() =>
    cost(normalize(observation), {
      ...rates,
      nanoUsd: { input: fraction(-1) },
    }),
  ).toThrow();
});

it("preserves provider model names and request IDs accepted by the existing receipt contract", () => {
  const n = normalize({
    ...observation,
    model: "fake/emorapy-v0",
    requestId: "r".repeat(256),
  });
  expect(n.status).toBe("complete");
  expect(n.observation.model).toBe("fake/emorapy-v0");
  expect(cost(n, { ...rates, model: "fake/emorapy-v0" }).status).toBe("known");
});
