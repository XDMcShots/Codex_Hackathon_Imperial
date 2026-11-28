import { isDeepStrictEqual } from "node:util";

import { and, eq } from "drizzle-orm";
import { z } from "zod";

import type { ConversationRuntimeTransaction } from "@/server/runtime/conversation-runtime-authority-port";
import {
  prepareConversationRuntimeOperationUsageObservationsUsing,
  prepareConversationRuntimeOperationUsageObservationsForUpdateUsing,
  type ConversationRuntimeOperationUsageObservationBinding,
  type ConversationRuntimeOperationUsageScope,
  type ConversationRuntimeOperationUsageObservationsResult,
  type ConversationRuntimeProductUsagePublication,
} from "@/server/runtime/conversation-runtime-product-usage";
import {
  privateRuntimeOperations,
  privateRuntimePublications,
} from "@/server/data/schema/private-runtime";
import {
  sharedRuntimeOperations,
  sharedRuntimePublications,
} from "@/server/data/schema/shared-runtime";
import {
  id,
  observationSchema,
  type Observation,
} from "@/server/usage-metering/observation";

export type ConversationRuntimeReplyUsageSettlementReadinessScope =
  ConversationRuntimeOperationUsageScope;

export type ConversationRuntimeLedgerCurrentObservation = Readonly<{
  eventId: string;
  observation: Observation;
}>;

export type ConversationRuntimeReplyUsageSettlementObservationPlan = Readonly<{
  publicationKind: ConversationRuntimeProductUsagePublication["kind"];
  observations: readonly ConversationRuntimeLedgerCurrentObservation[];
}>;

export type ConversationRuntimeReplyUsageSettlementReadinessResult =
  | Readonly<{
      status: "ready_for_policy_check";
      operationId: string;
      graphId: string;
      publication: ConversationRuntimeProductUsagePublication;
      observationEventIds: readonly string[];
    }>
  | Readonly<{ status: "pending"; reason: string }>
  | Extract<
      ConversationRuntimeOperationUsageObservationsResult,
      { status: "invalid_input" | "not_found" | "unavailable" }
    >;

const scopeSchema = z
  .object({
    fixtureNamespace: z.string().min(1).max(128),
    operationId: z.uuid(),
  })
  .strict();

const ledgerCurrentObservationSchema = z
  .object({
    eventId: id,
    observation: observationSchema,
  })
  .strict();

const ledgerCurrentObservationsSchema = z.array(ledgerCurrentObservationSchema);

type PreparedObservation = Readonly<{
  eventId: string;
  attemptId: string;
  observation: Observation;
}>;

function pending(
  reason: string,
): ConversationRuntimeReplyUsageSettlementReadinessResult {
  return { status: "pending", reason };
}

async function isCompletedPublishedOperationUsing(
  transaction: ConversationRuntimeTransaction,
  scope: ConversationRuntimeReplyUsageSettlementReadinessScope,
  publication: ConversationRuntimeProductUsagePublication,
  forUpdate: boolean,
): Promise<
  | Readonly<{ status: "verified" }>
  | Readonly<{ status: "pending"; reason: string }>
  | Readonly<{ status: "unavailable" }>
> {
  try {
    if (publication.kind === "personal_reply") {
      const query = transaction
        .select({
          operationState: privateRuntimeOperations.state,
          publicationState: privateRuntimePublications.state,
        })
        .from(privateRuntimePublications)
        .innerJoin(
          privateRuntimeOperations,
          and(
            eq(
              privateRuntimeOperations.fixtureNamespace,
              privateRuntimePublications.fixtureNamespace,
            ),
            eq(
              privateRuntimeOperations.operationId,
              privateRuntimePublications.runId,
            ),
          ),
        )
        .where(
          and(
            eq(
              privateRuntimePublications.fixtureNamespace,
              scope.fixtureNamespace,
            ),
            eq(privateRuntimePublications.receiptId, publication.receiptId),
            eq(privateRuntimePublications.runId, scope.operationId),
          ),
        )
        .limit(1);
      const rows = forUpdate ? await query.for("update") : await query;
      if (rows.length === 0) {
        return {
          status: "pending",
          reason: "product_operation_not_completed",
        };
      }
      const row = rows[0];
      if (!row) return { status: "unavailable" };
      if (row.operationState !== "completed") {
        return { status: "pending", reason: "product_operation_not_completed" };
      }
      if (row.publicationState !== "published") {
        return { status: "pending", reason: "publication_not_current" };
      }
      return { status: "verified" };
    }

    const query = transaction
      .select({
        operationState: sharedRuntimeOperations.state,
      })
      .from(sharedRuntimePublications)
      .innerJoin(
        sharedRuntimeOperations,
        and(
          eq(
            sharedRuntimeOperations.fixtureNamespace,
            sharedRuntimePublications.fixtureNamespace,
          ),
          eq(
            sharedRuntimeOperations.operationId,
            sharedRuntimePublications.operationId,
          ),
        ),
      )
      .where(
        and(
          eq(
            sharedRuntimePublications.fixtureNamespace,
            scope.fixtureNamespace,
          ),
          eq(sharedRuntimePublications.receiptId, publication.receiptId),
          eq(sharedRuntimePublications.operationId, scope.operationId),
        ),
      )
      .limit(1);
    const rows = forUpdate ? await query.for("update") : await query;
    if (rows.length === 0) {
      return {
        status: "pending",
        reason: "product_operation_not_completed",
      };
    }
    const row = rows[0];
    if (!row) return { status: "unavailable" };
    if (row.operationState !== "completed") {
      return { status: "pending", reason: "product_operation_not_completed" };
    }
    return { status: "verified" };
  } catch {
    return { status: "unavailable" };
  }
}

type OperationObservationProducer = (
  transaction: ConversationRuntimeTransaction,
  scope: ConversationRuntimeReplyUsageSettlementReadinessScope,
  bindings: readonly ConversationRuntimeOperationUsageObservationBinding[],
) => Promise<ConversationRuntimeOperationUsageObservationsResult>;

type PublishedOperationReader = (
  transaction: ConversationRuntimeTransaction,
  scope: ConversationRuntimeReplyUsageSettlementReadinessScope,
  publication: ConversationRuntimeProductUsagePublication,
) => Promise<
  | Readonly<{ status: "verified" }>
  | Readonly<{ status: "pending"; reason: string }>
  | Readonly<{ status: "unavailable" }>
>;

type CurrentLedgerObservationReader = (
  transaction: ConversationRuntimeTransaction,
  scope: ConversationRuntimeReplyUsageSettlementReadinessScope,
  plan: ConversationRuntimeReplyUsageSettlementObservationPlan,
) => Promise<readonly ConversationRuntimeLedgerCurrentObservation[]>;

function immutableObservationPlan(
  publicationKind: ConversationRuntimeProductUsagePublication["kind"],
  expected: readonly PreparedObservation[],
): ConversationRuntimeReplyUsageSettlementObservationPlan {
  const observations = expected.map(({ eventId, observation }) => {
    const copy = structuredClone(observation);
    if (copy.cacheWrites !== null) Object.freeze(copy.cacheWrites);
    if (copy.tools !== null) Object.freeze(copy.tools);
    Object.freeze(copy);
    return Object.freeze({ eventId, observation: copy });
  });
  return Object.freeze({
    publicationKind,
    observations: Object.freeze(observations),
  });
}

function hasDuplicateLedgerCurrentObservationIdentity(
  observations: readonly ConversationRuntimeLedgerCurrentObservation[],
): boolean {
  const seenEventIds = new Set<string>();
  const seenAttemptIds = new Set<string>();
  for (const entry of observations) {
    if (
      seenEventIds.has(entry.eventId) ||
      seenAttemptIds.has(entry.observation.attemptId)
    ) {
      return true;
    }
    seenEventIds.add(entry.eventId);
    seenAttemptIds.add(entry.observation.attemptId);
  }
  return false;
}

export async function readConversationRuntimeReplyUsageSettlementReadinessUsing(
  transaction: ConversationRuntimeTransaction,
  untrustedScope: ConversationRuntimeReplyUsageSettlementReadinessScope,
  untrustedBindings: readonly ConversationRuntimeOperationUsageObservationBinding[],
  untrustedLedgerCurrentObservations: readonly ConversationRuntimeLedgerCurrentObservation[],
): Promise<ConversationRuntimeReplyUsageSettlementReadinessResult> {
  return readConversationRuntimeReplyUsageSettlementReadinessWithReadersUsing(
    transaction,
    untrustedScope,
    untrustedBindings,
    untrustedLedgerCurrentObservations,
    prepareConversationRuntimeOperationUsageObservationsUsing,
    (tx, scope, publication) =>
      isCompletedPublishedOperationUsing(tx, scope, publication, false),
  );
}

export async function readConversationRuntimeReplyUsageSettlementReadinessForUpdateUsing(
  transaction: ConversationRuntimeTransaction,
  untrustedScope: ConversationRuntimeReplyUsageSettlementReadinessScope,
  untrustedBindings: readonly ConversationRuntimeOperationUsageObservationBinding[],
  untrustedLedgerCurrentObservations:
    | readonly ConversationRuntimeLedgerCurrentObservation[]
    | CurrentLedgerObservationReader,
): Promise<ConversationRuntimeReplyUsageSettlementReadinessResult> {
  return readConversationRuntimeReplyUsageSettlementReadinessWithReadersUsing(
    transaction,
    untrustedScope,
    untrustedBindings,
    untrustedLedgerCurrentObservations,
    prepareConversationRuntimeOperationUsageObservationsForUpdateUsing,
    (tx, scope, publication) =>
      isCompletedPublishedOperationUsing(tx, scope, publication, true),
    true,
  );
}

async function readConversationRuntimeReplyUsageSettlementReadinessWithReadersUsing(
  transaction: ConversationRuntimeTransaction,
  untrustedScope: ConversationRuntimeReplyUsageSettlementReadinessScope,
  untrustedBindings: readonly ConversationRuntimeOperationUsageObservationBinding[],
  untrustedLedgerCurrentObservations:
    | readonly ConversationRuntimeLedgerCurrentObservation[]
    | CurrentLedgerObservationReader,
  produce: OperationObservationProducer,
  readPublishedOperation: PublishedOperationReader,
  allowLedgerReader = false,
): Promise<ConversationRuntimeReplyUsageSettlementReadinessResult> {
  let parsedScope: ReturnType<typeof scopeSchema.safeParse>;
  let parsedLedger: ReturnType<
    typeof ledgerCurrentObservationsSchema.safeParse
  > | null = null;
  let bindings: readonly ConversationRuntimeOperationUsageObservationBinding[];
  let ledgerReader: CurrentLedgerObservationReader | null = null;
  try {
    parsedScope = scopeSchema.safeParse(structuredClone(untrustedScope));
    bindings = structuredClone(untrustedBindings);
    if (typeof untrustedLedgerCurrentObservations === "function") {
      if (!allowLedgerReader) return { status: "invalid_input" };
      ledgerReader = untrustedLedgerCurrentObservations;
    } else {
      parsedLedger = ledgerCurrentObservationsSchema.safeParse(
        structuredClone(untrustedLedgerCurrentObservations),
      );
    }
  } catch {
    return { status: "invalid_input" };
  }
  if (
    !parsedScope.success ||
    (parsedLedger !== null && !parsedLedger.success)
  ) {
    return { status: "invalid_input" };
  }
  const scope = parsedScope.data;
  let ledgerCurrentObservations =
    parsedLedger?.success === true ? parsedLedger.data : null;
  if (
    ledgerCurrentObservations !== null &&
    hasDuplicateLedgerCurrentObservationIdentity(ledgerCurrentObservations)
  ) {
    return pending("ledger_observation_mismatch");
  }

  let producer: ConversationRuntimeOperationUsageObservationsResult;
  try {
    producer = await produce(transaction, scope, bindings);
  } catch {
    return { status: "unavailable" };
  }
  if (producer.status !== "verified") return producer;
  if (!producer.publication) return pending("publication_missing");

  const productOperation = await readPublishedOperation(
    transaction,
    scope,
    producer.publication,
  );
  if (productOperation.status !== "verified") return productOperation;

  const expected: PreparedObservation[] = [];
  for (const attempt of producer.attempts) {
    if (attempt.outcome.status === "pending") {
      return pending("attempts_pending");
    }
    if (attempt.outcome.status === "conflict") {
      return pending("attempts_conflict");
    }
    if (attempt.outcome.status === "not_sent") continue;
    expected.push({
      eventId: attempt.outcome.command.eventId,
      attemptId: attempt.attemptId,
      observation: attempt.outcome.command.observation,
    });
  }
  if (expected.length === 0) return pending("attempts_pending");

  const expectedEventIds = new Set<string>();
  const expectedAttemptIds = new Set<string>();
  for (const entry of expected) {
    if (
      expectedEventIds.has(entry.eventId) ||
      expectedAttemptIds.has(entry.attemptId)
    ) {
      return { status: "unavailable" };
    }
    expectedEventIds.add(entry.eventId);
    expectedAttemptIds.add(entry.attemptId);
  }

  if (ledgerCurrentObservations === null && ledgerReader !== null) {
    let readerResult: ReturnType<
      typeof ledgerCurrentObservationsSchema.safeParse
    >;
    try {
      readerResult = ledgerCurrentObservationsSchema.safeParse(
        structuredClone(
          await ledgerReader(
            transaction,
            scope,
            immutableObservationPlan(producer.publication.kind, expected),
          ),
        ),
      );
    } catch {
      return { status: "unavailable" };
    }
    if (!readerResult.success) return { status: "unavailable" };
    ledgerCurrentObservations = readerResult.data;
    if (
      hasDuplicateLedgerCurrentObservationIdentity(ledgerCurrentObservations)
    ) {
      return pending("ledger_observation_mismatch");
    }
  }
  if (ledgerCurrentObservations === null) return { status: "unavailable" };

  if (ledgerCurrentObservations.length < expected.length) {
    return pending("ledger_observation_missing");
  }
  if (ledgerCurrentObservations.length !== expected.length) {
    return pending("ledger_observation_mismatch");
  }

  const expectedByEventId = new Map(
    expected.map((entry) => [entry.eventId, entry]),
  );
  for (const current of ledgerCurrentObservations) {
    const expectedEntry = expectedByEventId.get(current.eventId);
    if (
      !expectedEntry ||
      current.observation.attemptId !== expectedEntry.attemptId ||
      current.observation.operationId !== producer.operationId ||
      !isDeepStrictEqual(current.observation, expectedEntry.observation)
    ) {
      return pending("ledger_observation_mismatch");
    }
  }

  return {
    status: "ready_for_policy_check",
    operationId: producer.operationId,
    graphId: producer.graphId,
    publication: producer.publication,
    observationEventIds: expected.map(({ eventId }) => eventId),
  };
}
