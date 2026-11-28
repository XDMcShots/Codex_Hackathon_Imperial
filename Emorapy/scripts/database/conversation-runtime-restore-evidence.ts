import { z } from "zod";
import { sql } from "drizzle-orm";

import type { ConversationRuntimeTransaction } from "../../src/server/runtime/conversation-runtime-authority-port";
import {
  conversationRuntimeInputProfileId,
  conversationRuntimeTaskId,
} from "../../src/server/ai/conversation-runtime/contracts/operation-registration";
import {
  readConversationRuntimeAttemptWithEventsInSnapshotUsing,
  readConversationRuntimeOperationAttemptManifestInSnapshotUsing,
} from "../../src/server/runtime/conversation-runtime-attempt-service";

const restoreEvidenceScopeSchema = z
  .object({
    fixtureNamespace: z
      .string()
      .min(1)
      .max(128)
      .refine((value) => value.trim().length > 0),
    operationId: z.uuid().transform((value) => value.toLowerCase()),
  })
  .strict();

const restoreEvidencePageScopeSchema = z
  .object({
    fixtureNamespace: restoreEvidenceScopeSchema.shape.fixtureNamespace,
    afterOperationId: z.uuid().transform((value) => value.toLowerCase()).nullable(),
    limit: z.number().int().min(1).max(100),
  })
  .strict();

type RestoreEvidenceBoundary =
  | "operation"
  | "admission"
  | "result"
  | "publication";

export type RestoredConversationRuntimeOperationEvidenceResult =
  | Readonly<{ status: "match"; attemptCount: number }>
  | Readonly<{ status: "hold"; reason: "unavailable" }>
  | Readonly<{
      status: "hold";
      reason: "conflict";
      boundary: RestoreEvidenceBoundary;
    }>
  | Readonly<{
      status: "hold";
      reason: "missing_evidence";
      boundary: RestoreEvidenceBoundary;
    }>;

export type RestoredConversationRuntimePageEvidenceResult =
  | Readonly<{
      status: "page";
      entries: readonly Readonly<{
        operationId: string;
        evidence: RestoredConversationRuntimeOperationEvidenceResult;
      }>[];
      nextCursor: string | null;
    }>
  | Readonly<{ status: "hold"; reason: "unavailable" }>;

type AttemptManifest = Awaited<
  ReturnType<typeof readConversationRuntimeOperationAttemptManifestInSnapshotUsing>
>;
type AttemptWithEvents = Awaited<
  ReturnType<typeof readConversationRuntimeAttemptWithEventsInSnapshotUsing>
>;

function unavailable(): Readonly<{
  status: "hold";
  reason: "unavailable";
}> {
  return { status: "hold", reason: "unavailable" };
}

function missingEvidence(
  boundary: RestoreEvidenceBoundary,
): RestoredConversationRuntimeOperationEvidenceResult {
  return { status: "hold", reason: "missing_evidence", boundary };
}

function conflictEvidence(
  boundary: RestoreEvidenceBoundary,
): RestoredConversationRuntimeOperationEvidenceResult {
  return { status: "hold", reason: "conflict", boundary };
}

function sameNativeState(
  left: Extract<AttemptWithEvents, { status: "found" }>["nativeState"],
  right: Extract<AttemptWithEvents, { status: "found" }>["nativeState"],
) {
  return (
    left.providerOutcome === right.providerOutcome &&
    left.validationOutcome === right.validationOutcome &&
    left.publicationOutcome === right.publicationOutcome
  );
}

function compareResultEvents(
  trusted: Extract<AttemptWithEvents, { status: "found" }>["resultEvents"],
  restored: Extract<AttemptWithEvents, { status: "found" }>["resultEvents"],
) {
  let conflict = restored.length > trusted.length;
  const sharedLength = Math.min(trusted.length, restored.length);
  for (let index = 0; index < sharedLength; index += 1) {
    const trustedRecord = trusted[index];
    const restoredRecord = restored[index];
    if (!trustedRecord || !restoredRecord) {
      return { conflict: true, missing: false };
    }
    if (
      trustedRecord.event.sequence !== restoredRecord.event.sequence ||
      trustedRecord.event.kind !== restoredRecord.event.kind ||
      trustedRecord.event.eventDigest !== restoredRecord.event.eventDigest
    ) {
      conflict = true;
    }
  }
  return {
    conflict,
    missing: restored.length < trusted.length,
  };
}

function samePublicationBinding(
  left: Extract<AttemptWithEvents, { status: "found" }>["receipt"]["publicationBinding"],
  right: Extract<AttemptWithEvents, { status: "found" }>["receipt"]["publicationBinding"],
) {
  if (left === null || right === null) return left === right;
  return (
    left.publicationKind === right.publicationKind &&
    left.publicationReceiptId === right.publicationReceiptId &&
    left.resultEventDigest === right.resultEventDigest &&
    left.createdAt === right.createdAt
  );
}

function hasExpectedManifestIdentity(
  manifest: Extract<AttemptManifest, { status: "found" }>,
  operationId: string,
) {
  return manifest.operationId === operationId;
}

function compareManifestAttempts(
  trusted: Extract<AttemptManifest, { status: "found" }>["attempts"],
  restored: Extract<AttemptManifest, { status: "found" }>["attempts"],
) {
  let conflict = restored.length > trusted.length;
  let unavailable = false;
  const missing = restored.length < trusted.length;
  const sharedLength = Math.min(trusted.length, restored.length);
  for (let index = 0; index < sharedLength; index += 1) {
    const trustedAttempt = trusted[index];
    const restoredAttempt = restored[index];
    if (!trustedAttempt || !restoredAttempt) {
      unavailable = true;
      continue;
    }
    if (
      trustedAttempt.ordinal !== restoredAttempt.ordinal ||
      trustedAttempt.nodeId !== restoredAttempt.nodeId ||
      trustedAttempt.attemptId !== restoredAttempt.attemptId
    ) {
      conflict = true;
    }
  }
  return { conflict, missing, sharedLength, unavailable };
}

export async function compareRestoredConversationRuntimeOperationUsing(
  trusted: ConversationRuntimeTransaction,
  restored: ConversationRuntimeTransaction,
  untrustedScope: unknown,
): Promise<RestoredConversationRuntimeOperationEvidenceResult> {
  if (trusted === restored) return unavailable();

  let scopeSnapshot: unknown;
  try {
    scopeSnapshot = structuredClone(untrustedScope);
  } catch {
    return unavailable();
  }
  const parsedScope = restoreEvidenceScopeSchema.safeParse(scopeSnapshot);
  if (!parsedScope.success) return unavailable();
  const scope = parsedScope.data;

  let trustedManifest: AttemptManifest;
  let restoredManifest: AttemptManifest;
  try {
    [trustedManifest, restoredManifest] = await Promise.all([
      readConversationRuntimeOperationAttemptManifestInSnapshotUsing(
        trusted,
        scope,
      ),
      readConversationRuntimeOperationAttemptManifestInSnapshotUsing(
        restored,
        scope,
      ),
    ]);
  } catch {
    return unavailable();
  }
  if (
    trustedManifest.status !== "found" ||
    !hasExpectedManifestIdentity(trustedManifest, scope.operationId)
  ) {
    return unavailable();
  }
  if (restoredManifest.status === "not_found") {
    return missingEvidence("operation");
  }
  if (
    restoredManifest.status !== "found" ||
    !hasExpectedManifestIdentity(restoredManifest, scope.operationId)
  ) {
    return unavailable();
  }

  if (trustedManifest.graphId !== restoredManifest.graphId) {
    return conflictEvidence("operation");
  }

  const manifestComparison = compareManifestAttempts(
    trustedManifest.attempts,
    restoredManifest.attempts,
  );
  if (manifestComparison.unavailable) return unavailable();
  if (manifestComparison.conflict) return conflictEvidence("admission");
  let missingBoundary: RestoreEvidenceBoundary | undefined;

  for (let index = 0; index < manifestComparison.sharedLength; index += 1) {
    const trustedAttempt = trustedManifest.attempts[index];
    const restoredAttempt = restoredManifest.attempts[index];
    if (
      !trustedAttempt ||
      !restoredAttempt
    ) {
      return unavailable();
    }

    let trustedRead: AttemptWithEvents;
    let restoredRead: AttemptWithEvents;
    try {
      [trustedRead, restoredRead] = await Promise.all([
        readConversationRuntimeAttemptWithEventsInSnapshotUsing(trusted, {
          fixtureNamespace: scope.fixtureNamespace,
          operationId: scope.operationId,
          nodeId: trustedAttempt.nodeId,
        }),
        readConversationRuntimeAttemptWithEventsInSnapshotUsing(restored, {
          fixtureNamespace: scope.fixtureNamespace,
          operationId: scope.operationId,
          nodeId: restoredAttempt.nodeId,
        }),
      ]);
    } catch {
      return unavailable();
    }

    if (trustedRead.status !== "found") return unavailable();
    if (restoredRead.status !== "found") return unavailable();

    const trustedReceipt = trustedRead.receipt;
    const restoredReceipt = restoredRead.receipt;
    if (
      trustedReceipt.operationId !== scope.operationId ||
      trustedReceipt.graphId !== trustedManifest.graphId ||
      trustedReceipt.nodeId !== trustedAttempt.nodeId ||
      trustedReceipt.attemptId !== trustedAttempt.attemptId
    ) {
      return unavailable();
    }
    if (
      restoredReceipt.operationId !== scope.operationId ||
      restoredReceipt.graphId !== restoredManifest.graphId ||
      restoredReceipt.nodeId !== restoredAttempt.nodeId ||
      restoredReceipt.attemptId !== restoredAttempt.attemptId
    ) {
      return conflictEvidence("admission");
    }

    if (trustedReceipt.eventDigest !== restoredReceipt.eventDigest) {
      return conflictEvidence("admission");
    }

    const eventComparison = compareResultEvents(
      trustedRead.resultEvents,
      restoredRead.resultEvents,
    );
    if (eventComparison.conflict) return conflictEvidence("result");
    if (eventComparison.missing) missingBoundary ??= "result";

    const trustedPublication = trustedReceipt.publicationBinding;
    const restoredPublication = restoredReceipt.publicationBinding;
    const publicationMissing =
      trustedPublication !== null && restoredPublication === null;
    if (publicationMissing) {
      missingBoundary ??= "publication";
    } else if (!samePublicationBinding(trustedPublication, restoredPublication)) {
      return conflictEvidence("publication");
    }

    if (
      !sameNativeState(trustedRead.nativeState, restoredRead.nativeState) &&
      !eventComparison.missing &&
      !publicationMissing
    ) {
      return conflictEvidence("result");
    }
  }

  if (!missingBoundary && manifestComparison.missing) {
    missingBoundary = "admission";
  }
  if (missingBoundary) return missingEvidence(missingBoundary);
  return { status: "match", attemptCount: trustedManifest.attempts.length };
}

async function isRepeatableReadOnlySnapshotUsing(
  transaction: ConversationRuntimeTransaction,
): Promise<boolean> {
  try {
    const transactionState = await transaction.execute<{
      transaction_isolation: string;
      transaction_read_only: string;
    }>(sql`
      select current_setting('transaction_isolation') as transaction_isolation,
             current_setting('transaction_read_only') as transaction_read_only
    `);
    const state = transactionState.rows[0];
    return (
      state?.transaction_isolation === "repeatable read" &&
      state.transaction_read_only === "on"
    );
  } catch {
    return false;
  }
}

async function readRestorePageCandidatesUsing(
  transaction: ConversationRuntimeTransaction,
  scope: z.infer<typeof restoreEvidencePageScopeSchema>,
): Promise<readonly string[] | null> {
  try {
    const result = await transaction.execute<{ operation_id: string }>(sql`
      with candidates as (
        select graph.operation_id
        from public.provider_operation_graphs as graph
        where graph.fixture_namespace = ${scope.fixtureNamespace}
          and graph.task_id = ${conversationRuntimeTaskId}
          and graph.input_profile_id = ${conversationRuntimeInputProfileId}
        union
        select operation.operation_id
        from public.private_runtime_operations as operation
        where operation.fixture_namespace = ${scope.fixtureNamespace}
          and operation.state in (
            'queued', 'preparing', 'effect_pending', 'reconciliation_required'
          )
        union
        select operation.operation_id
        from public.shared_runtime_operations as operation
        where operation.fixture_namespace = ${scope.fixtureNamespace}
          and operation.state in (
            'queued', 'preparing', 'effect_pending', 'reconciliation_required'
          )
        union
        select work.maintenance_operation_id as operation_id
        from public.shared_runtime_case_brief_maintenance_work as work
        where work.fixture_namespace = ${scope.fixtureNamespace}
          and work.state in ('queued', 'claimed', 'needs_reconciliation')
      )
      select candidate.operation_id::text as operation_id
      from candidates as candidate
      where (
        ${scope.afterOperationId}::uuid is null
        or candidate.operation_id > ${scope.afterOperationId}::uuid
      )
      order by candidate.operation_id asc
      limit ${scope.limit + 1}
    `);
    const operationIds = result.rows.map((row) => {
      const parsed = z.uuid().safeParse(row.operation_id);
      return parsed.success ? parsed.data.toLowerCase() : null;
    });
    if (
      operationIds.length > scope.limit + 1 ||
      operationIds.some((operationId) => operationId === null)
    ) {
      return null;
    }
    const normalizedOperationIds = operationIds as string[];
    for (let index = 1; index < normalizedOperationIds.length; index += 1) {
      const previous = normalizedOperationIds[index - 1];
      const current = normalizedOperationIds[index];
      if (!previous || !current || previous >= current) return null;
    }
    const cursor = scope.afterOperationId;
    if (
      cursor !== null &&
      normalizedOperationIds.some((operationId) => operationId <= cursor)
    ) {
      return null;
    }
    return normalizedOperationIds;
  } catch {
    return null;
  }
}

export async function compareRestoredConversationRuntimePageUsing(
  trusted: ConversationRuntimeTransaction,
  restored: ConversationRuntimeTransaction,
  untrustedScope: unknown,
): Promise<RestoredConversationRuntimePageEvidenceResult> {
  if (trusted === restored) return unavailable();

  let scopeSnapshot: unknown;
  try {
    scopeSnapshot = structuredClone(untrustedScope);
  } catch {
    return unavailable();
  }
  const parsedScope = restoreEvidencePageScopeSchema.safeParse(scopeSnapshot);
  if (!parsedScope.success) return unavailable();
  const scope = parsedScope.data;

  const [trustedModeValid, restoredModeValid] = await Promise.all([
    isRepeatableReadOnlySnapshotUsing(trusted),
    isRepeatableReadOnlySnapshotUsing(restored),
  ]);
  if (!trustedModeValid || !restoredModeValid) return unavailable();

  const [trustedCandidates, restoredCandidates] = await Promise.all([
    readRestorePageCandidatesUsing(trusted, scope),
    readRestorePageCandidatesUsing(restored, scope),
  ]);
  if (trustedCandidates === null || restoredCandidates === null) {
    return unavailable();
  }

  const mergedCandidates = [...new Set([...trustedCandidates, ...restoredCandidates])]
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  const hasMore = mergedCandidates.length > scope.limit;
  const pageOperationIds = mergedCandidates.slice(0, scope.limit);
  const entries: Array<{
    operationId: string;
    evidence: RestoredConversationRuntimeOperationEvidenceResult;
  }> = [];

  try {
    for (const operationId of pageOperationIds) {
      const evidence = await compareRestoredConversationRuntimeOperationUsing(
        trusted,
        restored,
        { fixtureNamespace: scope.fixtureNamespace, operationId },
      );
      entries.push({ operationId, evidence });
    }
  } catch {
    return unavailable();
  }

  return {
    status: "page",
    entries,
    nextCursor: hasMore ? (pageOperationIds.at(-1) ?? null) : null,
  };
}
