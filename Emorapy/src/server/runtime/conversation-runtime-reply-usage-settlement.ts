import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import type { ConversationRuntimeTransaction } from "@/server/runtime/conversation-runtime-authority-port";
import {
  readConversationRuntimeReplyUsageSettlementReadinessForUpdateUsing,
  type ConversationRuntimeLedgerCurrentObservation,
  type ConversationRuntimeReplyUsageSettlementReadinessResult,
  type ConversationRuntimeReplyUsageSettlementReadinessScope,
} from "@/server/runtime/conversation-runtime-usage-settlement-readiness";
import type { ConversationRuntimeOperationUsageObservationBinding } from "@/server/runtime/conversation-runtime-product-usage";
import {
  applyUsageLedgerCommandUsing,
  readUsageLedgerOperationObservationsForUpdateUsing,
  readUsageLedgerSettlementReplayUsing,
} from "@/server/usage-metering/ledger-storage-repository";

const scopeSchema = z
  .object({
    fixtureNamespace: z.string().min(1).max(128),
    operationId: z.uuid(),
  })
  .strict();

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export type ConversationRuntimeReplyUsageSettlementInput = Parameters<
  typeof readUsageLedgerSettlementReplayUsing
>[1] &
  Readonly<{
    scope: ConversationRuntimeReplyUsageSettlementReadinessScope;
    bindings: readonly ConversationRuntimeOperationUsageObservationBinding[];
  }>;

export type ConversationRuntimeReplyUsageSettlementResult =
  | Awaited<ReturnType<typeof applyUsageLedgerCommandUsing>>
  | Exclude<
      ConversationRuntimeReplyUsageSettlementReadinessResult,
      { status: "ready_for_policy_check" }
    >;

type ConversationRuntimeReplyUsageSettlementOptions = Readonly<{
  backfillMissingObservations?: boolean;
}>;

function matchesExpectedObservations(
  expected: readonly ConversationRuntimeLedgerCurrentObservation[],
  current: readonly ConversationRuntimeLedgerCurrentObservation[],
  allowSubset: boolean,
): boolean {
  if (
    current.length > expected.length ||
    (!allowSubset && current.length !== expected.length)
  ) {
    return false;
  }

  const expectedByEventId = new Map(
    expected.map((entry) => [entry.eventId, entry]),
  );

  const currentEventIds = new Set<string>();
  const currentAttemptIds = new Set<string>();
  for (const entry of current) {
    if (
      currentEventIds.has(entry.eventId) ||
      currentAttemptIds.has(entry.observation.attemptId)
    ) {
      return false;
    }
    currentEventIds.add(entry.eventId);
    currentAttemptIds.add(entry.observation.attemptId);

    const expectedEntry = expectedByEventId.get(entry.eventId);
    if (
      !expectedEntry ||
      entry.observation.attemptId !== expectedEntry.observation.attemptId ||
      !isDeepStrictEqual(entry.observation, expectedEntry.observation)
    ) {
      return false;
    }
  }

  return true;
}

export async function settleConversationRuntimeReplyUsageUsing(
  transaction: ConversationRuntimeTransaction,
  untrustedInput: ConversationRuntimeReplyUsageSettlementInput,
  options: ConversationRuntimeReplyUsageSettlementOptions = {},
): Promise<ConversationRuntimeReplyUsageSettlementResult> {
  let snapshot: unknown;
  try {
    snapshot = structuredClone(untrustedInput);
  } catch {
    return { status: "invalid_input" };
  }
  if (!isRecord(snapshot)) return { status: "invalid_input" };
  const scope = scopeSchema.safeParse(snapshot.scope);
  const command = snapshot.command;
  if (
    !scope.success ||
    !isRecord(command) ||
    command.operationId !== scope.data.operationId
  ) {
    return { status: "invalid_input" };
  }
  const input = snapshot as ConversationRuntimeReplyUsageSettlementInput;

  const replayInput = {
    readerGeneration: input.readerGeneration,
    writerGeneration: input.writerGeneration,
    binding: input.binding,
    command: input.command,
  };
  const firstReplay = await readUsageLedgerSettlementReplayUsing(
    transaction,
    replayInput,
  );
  if (firstReplay.status !== "absent") return firstReplay;

  let ledgerRevision: number | undefined;
  const ledgerReadUnavailable = new Error(
    "Usage ledger operation is unavailable",
  );
  let callbackFailure: Readonly<{ thrown: unknown }> | undefined;
  const readiness =
    await readConversationRuntimeReplyUsageSettlementReadinessForUpdateUsing(
      transaction,
      scope.data,
      input.bindings,
      async (ledgerTransaction, parsedScope, plan) => {
        let backfillStarted = false;
        try {
          const current =
            await readUsageLedgerOperationObservationsForUpdateUsing(
              ledgerTransaction,
              {
                readerGeneration: input.readerGeneration,
                writerGeneration: input.writerGeneration,
                operationId: parsedScope.operationId,
                binding: input.binding,
              },
            );
          if (current.status !== "available") {
            throw ledgerReadUnavailable;
          }
          let observations = current.observations;
          ledgerRevision = current.revision;

          if (!options.backfillMissingObservations) return observations;

          const expectedPublicationKind =
            input.binding.kind === "private"
              ? "personal_reply"
              : "shared_reply";
          if (
            plan.publicationKind !== expectedPublicationKind ||
            !matchesExpectedObservations(plan.observations, observations, true)
          ) {
            return observations;
          }

          const currentEventIds = new Set(
            observations.map(({ eventId }) => eventId),
          );
          const missing = plan.observations.filter(
            ({ eventId }) => !currentEventIds.has(eventId),
          );
          if (missing.length === 0) return observations;

          let revision = current.revision;
          for (const entry of missing) {
            backfillStarted = true;
            const applied = await applyUsageLedgerCommandUsing(
              ledgerTransaction,
              {
                ledgerId: input.binding.ledgerId,
                readerGeneration: input.readerGeneration,
                writerGeneration: input.writerGeneration,
                command: {
                  type: "observe",
                  eventId: entry.eventId,
                  observation: entry.observation,
                },
                expectedRevision: revision,
              },
            );
            if (
              applied.status !== "applied" ||
              applied.revision !== revision + 1
            ) {
              throw new Error("Usage observation backfill was not applied");
            }
            revision = applied.revision;
          }

          const verified =
            await readUsageLedgerOperationObservationsForUpdateUsing(
              ledgerTransaction,
              {
                readerGeneration: input.readerGeneration,
                writerGeneration: input.writerGeneration,
                operationId: parsedScope.operationId,
                binding: input.binding,
              },
            );
          if (
            verified.status !== "available" ||
            verified.revision !== revision ||
            !matchesExpectedObservations(
              plan.observations,
              verified.observations,
              false,
            )
          ) {
            throw new Error("Usage observation backfill verification failed");
          }
          observations = verified.observations;
          ledgerRevision = verified.revision;
          return observations;
        } catch (error) {
          if (backfillStarted) callbackFailure = { thrown: error };
          throw error;
        }
      },
    );

  if (callbackFailure) throw callbackFailure.thrown;

  if (readiness.status === "ready_for_policy_check") {
    if (ledgerRevision === undefined) {
      return { status: "unavailable" };
    }
    const expectedPublicationKind =
      input.binding.kind === "private" ? "personal_reply" : "shared_reply";
    if (readiness.publication.kind !== expectedPublicationKind) {
      return { status: "unavailable" };
    }
    return applyUsageLedgerCommandUsing(transaction, {
      ledgerId: input.binding.ledgerId,
      readerGeneration: input.readerGeneration,
      writerGeneration: input.writerGeneration,
      command: input.command,
      expectedRevision: ledgerRevision,
    });
  }

  const secondReplay = await readUsageLedgerSettlementReplayUsing(
    transaction,
    replayInput,
  );
  if (secondReplay.status === "replayed") return secondReplay;
  return readiness;
}
