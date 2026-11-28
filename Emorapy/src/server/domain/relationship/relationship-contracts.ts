import { createHash } from "node:crypto";

import type { EmorapyDatabase } from "@/server/data/database";
import { ApplicationError } from "@/shared/contracts/application-error";
import type {
  RelationshipProposalDecision,
  RelationshipProposalReadModel,
} from "@/shared/contracts/relationship";

export type {
  RelationshipProposalDecision,
  RelationshipProposalReadModel,
} from "@/shared/contracts/relationship";

export type RelationshipTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];

export type RelationshipDatabase = EmorapyDatabase | RelationshipTransaction;

export type RelationshipServiceRuntime = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now: () => Date;
  createId: () => string;
}>;

export type RelationshipCommandReceipt = Readonly<{
  operationId: string;
  commandType: string;
  targetId: string;
  resultingVersion: number;
  idempotencyStatus: "not_applicable" | "created" | "replayed";
  committedAt: string;
}>;

export type RelationshipCommandResult = Readonly<{
  proposal: RelationshipProposalReadModel;
  receipt: RelationshipCommandReceipt;
}>;

export type CreateRelationshipProposalInput = Readonly<{
  inviteeUserId: string;
  neutralLabel: string;
  expiresAt: Date;
  idempotencyKey: string;
}>;

export type EditRelationshipProposalInput = Readonly<{
  expectedVersion: number;
  neutralLabel: string;
  expiresAt: Date;
  idempotencyKey: string;
}>;

export type DecideRelationshipProposalInput = Readonly<{
  proposalVersion: number;
  expectedVersion: number;
  decision: RelationshipProposalDecision;
}>;

export function requestFingerprint(value: Readonly<Record<string, unknown>>) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function participantPairKey(firstUserId: string, secondUserId: string) {
  return [firstUserId, secondUserId].sort().join(":");
}

export function validateIdempotencyKey(value: string) {
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(value)) {
    throw new ApplicationError("invalid_request");
  }
}

export function validateProposalFields(
  neutralLabel: string,
  expiresAt: Date,
  currentTime: Date,
) {
  const normalizedLabel = neutralLabel.trim();

  if (
    normalizedLabel.length < 1 ||
    normalizedLabel.length > 80 ||
    !Number.isFinite(expiresAt.getTime()) ||
    expiresAt <= currentTime
  ) {
    throw new ApplicationError("invalid_request");
  }

  return normalizedLabel;
}

export function isPostgresUniqueViolation(error: unknown) {
  let currentError = error;

  for (let depth = 0; depth < 3; depth += 1) {
    if (typeof currentError !== "object" || currentError === null) {
      return false;
    }

    if ("code" in currentError && currentError.code === "23505") {
      return true;
    }

    currentError = "cause" in currentError ? currentError.cause : undefined;
  }

  return false;
}
