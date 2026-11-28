import { createHash, randomUUID } from "node:crypto";

import { and, desc, eq } from "drizzle-orm";

import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  livingMemorySharedContextShadowDependencies,
  livingMemorySharedContextShadowReceipts,
} from "@/server/data/schema";

import {
  compileSharedRelationshipContextShadowUsing,
  sharedRelationshipContextShadowPolicyVersion,
  type SharedRelationshipContextShadowCompilation,
  type SharedRelationshipContextShadowUnavailableReason,
} from "./living-memory-shared-context-shadow-compiler";
import { projectSharedRelationshipDirectMentionCandidate } from "./living-memory-shared-relationship-candidate";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type Database = EmorapyDatabase | Transaction;

export type SharedRelationshipContextShadowRuntimeMode =
  "disabled" | "observe" | "candidate_fake";

type Scope = Readonly<{
  fixtureNamespace: string;
  interventionId: string;
  relationshipId: string;
  caseId: string;
  roomId: string;
}>;

export type SharedRelationshipContextShadowAttempt = Scope &
  Readonly<{
    attemptNumber: number;
    requestDigest: string;
    expectedProjectionId: string | null;
    expectedProjectionVersion: number | null;
    expectedProjectionContentHash: string | null;
    expectedSelectionDigest: string | null;
  }>;

type Phase = "dispatch" | "publication";

export type SharedRelationshipContextRuntimeSelection =
  | Readonly<{
      kind: "disabled";
      request: ModelTaskRequest;
      attempt: null;
    }>
  | Readonly<{
      kind: "unavailable";
      reason: SharedRelationshipContextShadowUnavailableReason;
    }>
  | Readonly<{
      kind: "prepared";
      request: ModelTaskRequest;
      attempt: SharedRelationshipContextShadowAttempt;
    }>;

export function hashSharedRelationshipContextShadowRequest(value: unknown) {
  return createHash("sha256")
    .update(JSON.stringify(value), "utf8")
    .digest("hex");
}

function compilationValues(
  compilation: SharedRelationshipContextShadowCompilation,
) {
  return {
    projectionId: compilation.projectionId,
    projectionVersion: compilation.projectionVersion,
    projectionContentHash: compilation.projectionContentHash,
    selectionDigest: compilation.selectionDigest,
    evidenceIndexedCount: compilation.evidenceIndexedCount,
    evidenceSelectedCount: compilation.sharedEvidence.length,
    evidenceOmittedCount: compilation.evidenceOmittedCount,
    supportEligibleCount: compilation.supportEligibleCount,
    supportSelectedCount: compilation.relationshipSupport.length,
    supportOmittedCount: compilation.supportOmittedCount,
    supportCharacters: compilation.supportCharacters,
  };
}

const unavailableValues = {
  projectionId: null,
  projectionVersion: null,
  projectionContentHash: null,
  selectionDigest: null,
  evidenceIndexedCount: 0,
  evidenceSelectedCount: 0,
  evidenceOmittedCount: 0,
  supportEligibleCount: 0,
  supportSelectedCount: 0,
  supportOmittedCount: 0,
  supportCharacters: 0,
} as const;

async function insertReceiptUsing(
  database: Database,
  input: Scope &
    Readonly<{
      attemptNumber: number;
      phase: "selection" | Phase;
      requestDigest: string;
      outcome: "compiled" | "matched" | "mismatched" | "unavailable";
      reasonCode: string;
      compilation: SharedRelationshipContextShadowCompilation | null;
      createdAt: Date;
    }>,
) {
  const id = randomUUID();
  await database.insert(livingMemorySharedContextShadowReceipts).values({
    id,
    interventionId: input.interventionId,
    attemptNumber: input.attemptNumber,
    phase: input.phase,
    policyVersion: sharedRelationshipContextShadowPolicyVersion,
    relationshipId: input.relationshipId,
    caseId: input.caseId,
    roomId: input.roomId,
    requestDigest: input.requestDigest,
    ...(input.compilation
      ? compilationValues(input.compilation)
      : unavailableValues),
    outcome: input.outcome,
    reasonCode: input.reasonCode,
    createdAt: input.createdAt,
    fixtureNamespace: input.fixtureNamespace,
  });
  return id;
}

export async function prepareSharedRelationshipContextShadowAttemptUsing(
  database: Database,
  input: Scope &
    Readonly<{
      mode: SharedRelationshipContextShadowRuntimeMode;
      legacyRequest: ModelTaskRequest;
      currentTime: Date;
    }>,
): Promise<SharedRelationshipContextRuntimeSelection> {
  if (input.mode === "disabled") {
    return { kind: "disabled", request: input.legacyRequest, attempt: null };
  }

  const [latest] = await database
    .select({
      attemptNumber: livingMemorySharedContextShadowReceipts.attemptNumber,
    })
    .from(livingMemorySharedContextShadowReceipts)
    .where(
      and(
        eq(
          livingMemorySharedContextShadowReceipts.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(
          livingMemorySharedContextShadowReceipts.interventionId,
          input.interventionId,
        ),
      ),
    )
    .orderBy(desc(livingMemorySharedContextShadowReceipts.attemptNumber))
    .limit(1);
  const attemptNumber = (latest?.attemptNumber ?? 0) + 1;
  const result = await compileSharedRelationshipContextShadowUsing(database, {
    fixtureNamespace: input.fixtureNamespace,
    relationshipId: input.relationshipId,
    caseId: input.caseId,
    roomId: input.roomId,
    currentTime: input.currentTime,
  });
  const compilation = result.kind === "compiled" ? result.compilation : null;
  if (input.mode === "candidate_fake" && !compilation) {
    return {
      kind: "unavailable",
      reason:
        result.kind === "unavailable" ? result.reason : "projection_invalid",
    };
  }
  const request =
    input.mode === "candidate_fake" && compilation
      ? projectSharedRelationshipDirectMentionCandidate(
          input.legacyRequest,
          compilation,
        )
      : input.legacyRequest;
  const requestDigest = hashSharedRelationshipContextShadowRequest(request);
  const receiptId = await insertReceiptUsing(database, {
    ...input,
    attemptNumber,
    phase: "selection",
    requestDigest,
    outcome: compilation ? "compiled" : "unavailable",
    reasonCode:
      result.kind === "compiled" ? "selection_compiled" : result.reason,
    compilation,
    createdAt: input.currentTime,
  });
  if (compilation && compilation.selectedDependencies.length > 0) {
    await database.insert(livingMemorySharedContextShadowDependencies).values(
      compilation.selectedDependencies.map((dependency) => ({
        receiptId,
        ...dependency,
      })),
    );
  }
  return {
    kind: "prepared",
    request,
    attempt: {
      fixtureNamespace: input.fixtureNamespace,
      interventionId: input.interventionId,
      relationshipId: input.relationshipId,
      caseId: input.caseId,
      roomId: input.roomId,
      attemptNumber,
      requestDigest,
      expectedProjectionId: compilation?.projectionId ?? null,
      expectedProjectionVersion: compilation?.projectionVersion ?? null,
      expectedProjectionContentHash: compilation?.projectionContentHash ?? null,
      expectedSelectionDigest: compilation?.selectionDigest ?? null,
    },
  };
}

export async function readSharedRelationshipContextCandidateRetryDispositionUsing(
  database: Database,
  input: Readonly<{ fixtureNamespace: string; interventionId: string }>,
) {
  const [dispatch] = await database
    .select({ id: livingMemorySharedContextShadowReceipts.id })
    .from(livingMemorySharedContextShadowReceipts)
    .where(
      and(
        eq(
          livingMemorySharedContextShadowReceipts.fixtureNamespace,
          input.fixtureNamespace,
        ),
        eq(
          livingMemorySharedContextShadowReceipts.interventionId,
          input.interventionId,
        ),
        eq(livingMemorySharedContextShadowReceipts.phase, "dispatch"),
      ),
    )
    .limit(1);
  return dispatch ? "delivery_unknown" : "pre_exposure_retry_allowed";
}

export async function observeSharedRelationshipContextShadowPhaseUsing(
  database: Database,
  input: Readonly<{
    attempt: SharedRelationshipContextShadowAttempt | null;
    phase: Phase;
    requestDigest: string;
    currentTime: Date;
  }>,
) {
  if (!input.attempt) return null;
  const current = await compileSharedRelationshipContextShadowUsing(database, {
    fixtureNamespace: input.attempt.fixtureNamespace,
    relationshipId: input.attempt.relationshipId,
    caseId: input.attempt.caseId,
    roomId: input.attempt.roomId,
    currentTime: input.currentTime,
  });
  const compilation = current.kind === "compiled" ? current.compilation : null;
  const requestMatches = input.requestDigest === input.attempt.requestDigest;
  const selectionMatches = Boolean(
    compilation &&
    input.attempt.expectedSelectionDigest &&
    compilation.projectionId === input.attempt.expectedProjectionId &&
    compilation.projectionVersion === input.attempt.expectedProjectionVersion &&
    compilation.projectionContentHash ===
      input.attempt.expectedProjectionContentHash &&
    compilation.selectionDigest === input.attempt.expectedSelectionDigest,
  );
  const outcome = !compilation
    ? ("unavailable" as const)
    : requestMatches && selectionMatches
      ? ("matched" as const)
      : ("mismatched" as const);
  const reasonCode = !compilation
    ? current.kind === "unavailable"
      ? current.reason
      : "shadow_unavailable"
    : !requestMatches
      ? "request_digest_mismatch"
      : !input.attempt.expectedSelectionDigest
        ? "selection_was_unavailable"
        : selectionMatches
          ? "reauthorization_matched"
          : "selection_digest_mismatch";
  await insertReceiptUsing(database, {
    ...input.attempt,
    phase: input.phase,
    requestDigest: input.requestDigest,
    outcome,
    reasonCode,
    compilation,
    createdAt: input.currentTime,
  });
  return { outcome, reasonCode } as const;
}
