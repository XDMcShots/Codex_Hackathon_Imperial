import { z } from "zod";

import { providerBatchEvidenceDigest } from "@/server/ai/provider-control/provider-batch-reconciliation-profile";

const customIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(?:_[a-z0-9]+)*$/);
const providerRequestIdentitySchema = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const outputLineSchema = z
  .object({
    id: providerRequestIdentitySchema,
    custom_id: customIdSchema,
    response: z
      .object({
        status_code: z.literal(200),
        request_id: providerRequestIdentitySchema,
        body: z.record(z.string(), z.unknown()),
      })
      .strict(),
    error: z.null(),
  })
  .strict();
const errorLineSchema = z
  .object({
    id: providerRequestIdentitySchema,
    custom_id: customIdSchema,
    response: z.null(),
    error: z
      .object({
        code: z
          .string()
          .min(1)
          .max(64)
          .regex(/^[a-z0-9]+(?:_[a-z0-9]+)*$/),
        message: z.string().min(1).max(2_048),
      })
      .strict(),
  })
  .strict();

export type ProviderBatchOutputEnvelope = z.infer<typeof outputLineSchema>;
export type ProviderBatchErrorEnvelope = z.infer<typeof errorLineSchema>;

export type ProviderBatchResultItem = Readonly<{
  customId: string;
  category: "output" | "error" | "blocked";
  resultDigest: string;
}>;

export class ProviderBatchResultPartitionError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = "ProviderBatchResultPartitionError";
    this.code = code;
  }
}

function fail(code: string): never {
  throw new ProviderBatchResultPartitionError(code);
}

function parseLines<T>(content: string, schema: z.ZodType<T>): T[] {
  if (content.length === 0) return [];
  const rawLines = content.split("\n");
  if (rawLines.at(-1) === "") rawLines.pop();
  if (rawLines.length === 0 || rawLines.some((line) => line.length === 0)) {
    fail("provider_batch_result_content_invalid");
  }
  return rawLines.map((line) => {
    try {
      return schema.parse(JSON.parse(line));
    } catch {
      fail("provider_batch_result_content_invalid");
    }
  });
}

export function parseProviderBatchResultEnvelopes(
  input: Readonly<{
    outputContent: string;
    errorContent: string;
  }>,
) {
  return {
    outputs: parseLines(input.outputContent, outputLineSchema),
    errors: parseLines(input.errorContent, errorLineSchema),
  } as const;
}

export function buildProviderBatchResultPartition(
  input: Readonly<{
    expectedCustomIds: readonly string[];
    status: "failed" | "completed" | "expired" | "cancelled";
    completedCount: number;
    failedCount: number;
    outputContent: string;
    errorContent: string;
  }>,
) {
  const { outputs, errors } = parseProviderBatchResultEnvelopes(input);
  const expectedIds = new Set(input.expectedCustomIds);
  const observedIds = new Set<string>();
  const resultItems: ProviderBatchResultItem[] = [];
  for (const item of outputs) {
    if (!expectedIds.has(item.custom_id) || observedIds.has(item.custom_id)) {
      fail("provider_batch_result_identity_invalid");
    }
    observedIds.add(item.custom_id);
    resultItems.push({
      customId: item.custom_id,
      category: "output",
      resultDigest: providerBatchEvidenceDigest(item.response.body),
    });
  }
  for (const item of errors) {
    if (!expectedIds.has(item.custom_id) || observedIds.has(item.custom_id)) {
      fail("provider_batch_result_identity_invalid");
    }
    observedIds.add(item.custom_id);
    resultItems.push({
      customId: item.custom_id,
      category: "error",
      resultDigest: providerBatchEvidenceDigest({ errorCode: item.error.code }),
    });
  }
  if (
    outputs.length !== input.completedCount ||
    errors.length !== input.failedCount
  ) {
    fail("provider_batch_result_count_mismatch");
  }
  const missing = input.expectedCustomIds.filter(
    (customId) => !observedIds.has(customId),
  );
  if (["completed", "expired"].includes(input.status) && missing.length > 0) {
    fail("provider_batch_result_not_exhaustive");
  }
  for (const customId of missing) {
    resultItems.push({
      customId,
      category: "blocked",
      resultDigest: providerBatchEvidenceDigest({
        status: input.status,
        outcome: "provider_level_blocked",
      }),
    });
  }
  resultItems.sort((left, right) =>
    left.customId.localeCompare(right.customId),
  );
  return {
    resultItems,
    outputCount: outputs.length,
    errorCount: errors.length,
    blockedCount: missing.length,
    partitionDigest: providerBatchEvidenceDigest(resultItems),
  } as const;
}
