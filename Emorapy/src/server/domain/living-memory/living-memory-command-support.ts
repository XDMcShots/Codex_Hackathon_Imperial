import type { EmorapyDatabase } from "@/server/data/database";
import { operationReceipts } from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";

import { hashLivingMemoryContent } from "./living-memory-policy";

export type LivingMemoryTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];
export type LivingMemoryDatabase = EmorapyDatabase | LivingMemoryTransaction;

const idempotencyKeyPattern = /^[A-Za-z0-9_-]{8,128}$/;

export function requireLivingMemoryEnabled(enabled: boolean) {
  if (!enabled) {
    throw new ApplicationError("forbidden");
  }
}

export function validateLivingMemoryIdempotencyKey(value: string) {
  if (!idempotencyKeyPattern.test(value)) {
    throw new ApplicationError("invalid_request");
  }
}

export function livingMemoryRequestFingerprint(value: unknown) {
  return hashLivingMemoryContent(value);
}

export function livingMemoryReceiptView(
  receipt: typeof operationReceipts.$inferSelect,
  idempotencyStatus: "created" | "replayed",
) {
  return {
    operationId: receipt.id,
    commandType: receipt.commandType,
    targetId: receipt.targetId,
    resultingVersion: receipt.resultingVersion,
    idempotencyStatus,
    committedAt: receipt.committedAt.toISOString(),
  } as const;
}
