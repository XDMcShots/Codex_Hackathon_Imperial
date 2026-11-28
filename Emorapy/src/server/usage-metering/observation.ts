import { z } from "zod";

export const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);
export const modelId = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.:/@-]{0,255}$/);
const requestId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/);
export const instant = z.iso.datetime();
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const observationSchema = z
  .object({
    version: id,
    provider: id,
    requestId: requestId.nullable(),
    attemptId: id,
    operationId: id,
    model: modelId.nullable(),
    tier: id.nullable(),
    sourceAt: instant,
    sequence: count,
    final: z.boolean(),
    classification: id,
    rateVersion: id,
    input: count.nullable(),
    cachedRead: count.nullable(),
    cacheWrites: z.record(id, count).nullable(),
    output: count.nullable(),
    reasoning: count.nullable(),
    total: count.nullable(),
    tools: z.record(id, count).nullable(),
  })
  .strict();
export type Observation = z.infer<typeof observationSchema>;
export type Normalized = {
  observation: Observation;
  status: "complete" | "unresolved";
  reasons: string[];
  quantities: Record<string, number>;
};

export function normalize(raw: unknown): Normalized {
  const o = observationSchema.parse(raw);
  const reasons: string[] = [];
  if (o.version !== "1")
    return {
      observation: o,
      status: "unresolved",
      reasons: ["unsupported_version"],
      quantities: {},
    };
  const write =
    o.cacheWrites === null
      ? null
      : Object.values(o.cacheWrites).reduce((a, b) => a + BigInt(b), 0n);
  if (write !== null && write > BigInt(Number.MAX_SAFE_INTEGER))
    throw new Error("Unsafe cache aggregate");
  if (
    o.input !== null &&
    o.cachedRead !== null &&
    write !== null &&
    BigInt(o.cachedRead) + write > BigInt(o.input)
  )
    throw new Error("Overlapping input categories");
  if (o.reasoning !== null && o.output !== null && o.reasoning > o.output)
    throw new Error("Reasoning exceeds output");
  if (o.input !== null && o.output !== null) {
    const total = BigInt(o.input) + BigInt(o.output);
    if (total > BigInt(Number.MAX_SAFE_INTEGER))
      throw new Error("Unsafe total");
    if (o.total !== null && BigInt(o.total) !== total)
      throw new Error("Contradictory total");
  }
  for (const key of [
    "model",
    "tier",
    "input",
    "cachedRead",
    "cacheWrites",
    "output",
    "reasoning",
    "total",
    "tools",
  ] as const) {
    if (o[key] === null) reasons.push(`missing_${key}`);
  }
  const quantities: Record<string, number> = {};
  if (reasons.length === 0) {
    quantities.input = o.input! - o.cachedRead! - Number(write!);
    quantities.cachedRead = o.cachedRead!;
    quantities.output = o.output!;
    for (const [key, value] of Object.entries(o.cacheWrites!))
      quantities[`cacheWrite:${key}`] = value;
    for (const [key, value] of Object.entries(o.tools!))
      quantities[`tool:${key}`] = value;
  }
  return {
    observation: o,
    status: reasons.length ? "unresolved" : "complete",
    reasons,
    quantities,
  };
}

// Structural mapping only: deliberately does not import or wire the live adapter.
export function fromReceipt(
  receipt: {
    provider: string;
    providerRequestId: string | null;
    operationId: string;
    attemptNumber: number;
    returnedModel: string | null;
    createdAt: Date;
    inputTokens: number | null;
    cachedInputTokens: number | null;
    cacheWriteTokens: number | null;
    outputTokens: number | null;
    reasoningTokens: number | null;
    totalTokens: number | null;
  },
  binding: { attemptId: string; classification: string; rateVersion: string },
): Observation {
  return observationSchema.parse({
    version: "1",
    provider: receipt.provider,
    requestId: receipt.providerRequestId,
    attemptId: binding.attemptId,
    operationId: receipt.operationId,
    model: receipt.returnedModel,
    tier: null,
    sourceAt: receipt.createdAt.toISOString(),
    sequence: 0,
    final: true,
    classification: binding.classification,
    rateVersion: binding.rateVersion,
    input: receipt.inputTokens,
    cachedRead: receipt.cachedInputTokens,
    cacheWrites: receipt.cacheWriteTokens === 0 ? {} : null,
    output: receipt.outputTokens,
    reasoning: receipt.reasoningTokens,
    total: receipt.totalTokens,
    tools: null,
  });
}
