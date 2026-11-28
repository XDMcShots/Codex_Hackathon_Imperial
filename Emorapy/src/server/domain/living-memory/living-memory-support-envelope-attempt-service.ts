import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  livingMemoryEnvelopeGenerationAttempts,
  livingMemoryEnvelopeGenerationEnvelopes,
  livingMemoryEnvelopeGenerationLanes,
  livingMemoryEnvelopeGenerationSets,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";
import type { LivingMemorySupportEnvelope } from "@/shared/contracts/living-memory-shared-personalization";

import {
  livingMemoryRequestFingerprint,
  requireLivingMemoryEnabled,
  type LivingMemoryTransaction,
} from "./living-memory-command-support";
import type { LivingMemorySupportEnvelopeAdvisorRequest } from "./living-memory-support-envelope-advisor-contract";
import {
  assertLivingMemoryEnvelopeGenerationCurrentUsing,
  lockLivingMemoryEnvelopeGenerationProjectionsUsing,
  lockLivingMemoryEnvelopeRelationshipUsing,
  validateLivingMemorySupportEnvelopeCompilation,
  type LivingMemoryEnvelopeAuthorityResolver,
} from "./living-memory-support-envelope-generation-command-support";
import type { LivingMemorySupportEnvelopeSourceResult } from "./living-memory-support-envelope-source-policy";
import { hashLivingMemoryContent } from "./living-memory-policy";

type TerminalReason =
  | "advisor_unavailable"
  | "invalid_output"
  | "authority_stale"
  | "dependency_stale"
  | "deadline_exceeded"
  | "delivery_unknown";

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  enabled: boolean;
  authority: LivingMemoryEnvelopeAuthorityResolver;
  resolutionTimeoutMs: number;
  now?: () => Date;
  createId?: () => string;
}>;

type AttemptScope = Readonly<{
  relationshipId: string;
  generationSetId: string;
  laneId: string;
  laneOrdinal: number;
  authorityDigest: string;
  validThrough: Date | null;
}>;

export type LivingMemoryEnvelopeAttemptTransition =
  | Readonly<{ kind: "dispatch"; resolutionDeadlineAt: Date }>
  | Readonly<{ kind: "in_progress"; resolutionDeadlineAt: Date }>
  | Readonly<{ kind: "completed" }>
  | Readonly<{
      kind: "terminal";
      state: "terminal_failed" | "delivery_unknown";
    }>;

function terminalSetState(attemptState: string) {
  return attemptState === "delivery_unknown"
    ? ("delivery_unknown" as const)
    : ("terminal_failed" as const);
}

function clientRequestIdDigest(attemptId: string, requestDigest: string) {
  return livingMemoryRequestFingerprint({
    attemptId,
    requestDigest,
    purpose: "living_memory_support_envelope_fake_dispatch",
  });
}

function assertResolutionTimeout(value: number) {
  if (!Number.isInteger(value) || value < 100 || value > 300_000) {
    throw new Error(
      "Living-memory envelope resolution timeout must be 100-300000ms.",
    );
  }
}

async function loadAttemptScope(
  database: EmorapyDatabase,
  fixtureNamespace: string,
  attemptId: string,
): Promise<AttemptScope> {
  const [row] = await database
    .select({
      relationshipId: livingMemoryEnvelopeGenerationSets.relationshipId,
      generationSetId: livingMemoryEnvelopeGenerationAttempts.generationSetId,
      laneId: livingMemoryEnvelopeGenerationAttempts.laneId,
      laneOrdinal: livingMemoryEnvelopeGenerationLanes.ordinal,
      authorityDigest: livingMemoryEnvelopeGenerationSets.authorityDigest,
      validThrough: livingMemoryEnvelopeGenerationSets.validThrough,
    })
    .from(livingMemoryEnvelopeGenerationAttempts)
    .innerJoin(
      livingMemoryEnvelopeGenerationLanes,
      eq(
        livingMemoryEnvelopeGenerationLanes.id,
        livingMemoryEnvelopeGenerationAttempts.laneId,
      ),
    )
    .innerJoin(
      livingMemoryEnvelopeGenerationSets,
      eq(
        livingMemoryEnvelopeGenerationSets.id,
        livingMemoryEnvelopeGenerationAttempts.generationSetId,
      ),
    )
    .where(
      and(
        eq(
          livingMemoryEnvelopeGenerationSets.fixtureNamespace,
          fixtureNamespace,
        ),
        eq(livingMemoryEnvelopeGenerationAttempts.id, attemptId),
      ),
    )
    .limit(1);
  if (!row) throw new ApplicationError("not_found");
  return row;
}

async function loadLockedAttemptUsing(
  transaction: LivingMemoryTransaction,
  fixtureNamespace: string,
  attemptId: string,
) {
  const [row] = await transaction
    .select({
      attempt: livingMemoryEnvelopeGenerationAttempts,
      lane: livingMemoryEnvelopeGenerationLanes,
      set: livingMemoryEnvelopeGenerationSets,
    })
    .from(livingMemoryEnvelopeGenerationAttempts)
    .innerJoin(
      livingMemoryEnvelopeGenerationLanes,
      eq(
        livingMemoryEnvelopeGenerationLanes.id,
        livingMemoryEnvelopeGenerationAttempts.laneId,
      ),
    )
    .innerJoin(
      livingMemoryEnvelopeGenerationSets,
      eq(
        livingMemoryEnvelopeGenerationSets.id,
        livingMemoryEnvelopeGenerationAttempts.generationSetId,
      ),
    )
    .where(
      and(
        eq(
          livingMemoryEnvelopeGenerationSets.fixtureNamespace,
          fixtureNamespace,
        ),
        eq(livingMemoryEnvelopeGenerationAttempts.id, attemptId),
      ),
    )
    .limit(1)
    .for("update");
  if (!row) throw new ApplicationError("not_found");
  return row;
}

function assertExactAttemptCompilation(
  row: Awaited<ReturnType<typeof loadLockedAttemptUsing>>,
  compilation: Extract<
    LivingMemorySupportEnvelopeSourceResult,
    { kind: "compiled" }
  >["compilation"],
  request: LivingMemorySupportEnvelopeAdvisorRequest,
  requestDigest: string,
) {
  const bundles = validateLivingMemorySupportEnvelopeCompilation(compilation);
  const bundle = bundles[row.lane.ordinal];
  if (
    !bundle ||
    row.set.relationshipId !== compilation.relationshipId ||
    row.set.generationSetDigest !== compilation.generationSetDigest ||
    row.set.authorityDigest !== compilation.authority.authorityDigest ||
    row.lane.projectionId !== bundle.projectionId ||
    row.lane.projectionVersion !== bundle.projectionVersion ||
    row.lane.projectionContentHash !== bundle.projectionContentHash ||
    row.lane.inputDigest !== bundle.inputDigest ||
    row.lane.role !== bundle.role ||
    row.lane.ownerUserId !== bundle.ownerUserId ||
    row.attempt.requestDigest !== requestDigest ||
    hashLivingMemoryContent(request) !== requestDigest
  ) {
    throw new ApplicationError("stale_version");
  }
}

async function terminalizeAttemptUsing(
  transaction: LivingMemoryTransaction,
  row: Awaited<ReturnType<typeof loadLockedAttemptUsing>>,
  input: Readonly<{
    state: "failed_after_dispatch" | "delivery_unknown";
    reason: TerminalReason;
    outputHash: string | null;
    changedAt: Date;
  }>,
) {
  const setState =
    input.state === "delivery_unknown"
      ? ("delivery_unknown" as const)
      : ("terminal_failed" as const);
  await transaction
    .update(livingMemoryEnvelopeGenerationAttempts)
    .set({
      state: input.state,
      outputHash: input.outputHash,
      terminalReason: input.reason,
      updatedAt: input.changedAt,
      completedAt: input.changedAt,
    })
    .where(eq(livingMemoryEnvelopeGenerationAttempts.id, row.attempt.id));
  await transaction
    .update(livingMemoryEnvelopeGenerationLanes)
    .set({
      state: setState,
      terminalReason: input.reason,
      updatedAt: input.changedAt,
      completedAt: input.changedAt,
    })
    .where(eq(livingMemoryEnvelopeGenerationLanes.id, row.lane.id));
  await transaction
    .update(livingMemoryEnvelopeGenerationSets)
    .set({
      state: setState,
      terminalReason: input.reason,
      updatedAt: input.changedAt,
      completedAt: input.changedAt,
    })
    .where(eq(livingMemoryEnvelopeGenerationSets.id, row.set.id));
}

export function createLivingMemorySupportEnvelopeAttemptService(
  options: Options,
) {
  assertResolutionTimeout(options.resolutionTimeoutMs);
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  async function authorizeAttempt(
    attemptId: string,
    compilation: Extract<
      LivingMemorySupportEnvelopeSourceResult,
      { kind: "compiled" }
    >["compilation"],
    request: LivingMemorySupportEnvelopeAdvisorRequest,
    requestDigest: string,
  ) {
    requireLivingMemoryEnabled(options.enabled);
    const scope = await loadAttemptScope(
      options.database,
      options.fixtureNamespace,
      attemptId,
    );
    return options.database.transaction(async (transaction) => {
      await lockLivingMemoryEnvelopeRelationshipUsing(
        transaction,
        options.fixtureNamespace,
        scope.relationshipId,
      );
      await assertLivingMemoryEnvelopeGenerationCurrentUsing(
        transaction,
        options,
        {
          generationSetId: scope.generationSetId,
          relationshipId: scope.relationshipId,
          authorityDigest: scope.authorityDigest,
          validThrough: scope.validThrough,
          currentTime: now(),
        },
      );
      const row = await loadLockedAttemptUsing(
        transaction,
        options.fixtureNamespace,
        attemptId,
      );
      assertExactAttemptCompilation(row, compilation, request, requestDigest);
      if (row.attempt.state === "reserved") {
        await transaction
          .update(livingMemoryEnvelopeGenerationAttempts)
          .set({ state: "dispatch_authorized", updatedAt: now() })
          .where(eq(livingMemoryEnvelopeGenerationAttempts.id, attemptId));
        return "authorized" as const;
      }
      if (row.attempt.state === "dispatch_authorized") {
        return "authorized" as const;
      }
      return row.attempt.state;
    });
  }

  async function markDispatched(
    attemptId: string,
    compilation: Extract<
      LivingMemorySupportEnvelopeSourceResult,
      { kind: "compiled" }
    >["compilation"],
    request: LivingMemorySupportEnvelopeAdvisorRequest,
    requestDigest: string,
  ): Promise<LivingMemoryEnvelopeAttemptTransition> {
    requireLivingMemoryEnabled(options.enabled);
    const scope = await loadAttemptScope(
      options.database,
      options.fixtureNamespace,
      attemptId,
    );
    return options.database.transaction(async (transaction) => {
      await lockLivingMemoryEnvelopeRelationshipUsing(
        transaction,
        options.fixtureNamespace,
        scope.relationshipId,
      );
      await assertLivingMemoryEnvelopeGenerationCurrentUsing(
        transaction,
        options,
        {
          generationSetId: scope.generationSetId,
          relationshipId: scope.relationshipId,
          authorityDigest: scope.authorityDigest,
          validThrough: scope.validThrough,
          currentTime: now(),
        },
      );
      const row = await loadLockedAttemptUsing(
        transaction,
        options.fixtureNamespace,
        attemptId,
      );
      assertExactAttemptCompilation(row, compilation, request, requestDigest);
      if (row.attempt.state === "dispatch_authorized") {
        if (row.set.state !== "preparing" || row.lane.state !== "pending") {
          throw new ApplicationError("invalid_transition");
        }
        const dispatchedAt = now();
        const resolutionDeadlineAt = new Date(
          dispatchedAt.getTime() + options.resolutionTimeoutMs,
        );
        await transaction
          .update(livingMemoryEnvelopeGenerationAttempts)
          .set({
            state: "dispatched",
            clientRequestIdDigest: clientRequestIdDigest(
              attemptId,
              requestDigest,
            ),
            updatedAt: dispatchedAt,
            dispatchedAt,
            resolutionDeadlineAt,
          })
          .where(eq(livingMemoryEnvelopeGenerationAttempts.id, attemptId));
        return Object.freeze({ kind: "dispatch", resolutionDeadlineAt });
      }
      if (row.attempt.state === "dispatched") {
        if (!row.attempt.resolutionDeadlineAt) {
          throw new ApplicationError("internal_failure");
        }
        return Object.freeze({
          kind: "in_progress",
          resolutionDeadlineAt: row.attempt.resolutionDeadlineAt,
        });
      }
      if (row.attempt.state === "completed") {
        return Object.freeze({ kind: "completed" });
      }
      return Object.freeze({
        kind: "terminal",
        state: terminalSetState(row.attempt.state),
      });
    });
  }

  async function failAfterDispatch(
    attemptId: string,
    reason: Exclude<TerminalReason, "delivery_unknown">,
  ): Promise<LivingMemoryEnvelopeAttemptTransition> {
    requireLivingMemoryEnabled(options.enabled);
    const scope = await loadAttemptScope(
      options.database,
      options.fixtureNamespace,
      attemptId,
    );
    return options.database.transaction(async (transaction) => {
      await lockLivingMemoryEnvelopeRelationshipUsing(
        transaction,
        options.fixtureNamespace,
        scope.relationshipId,
      );
      await lockLivingMemoryEnvelopeGenerationProjectionsUsing(
        transaction,
        options.fixtureNamespace,
        scope.generationSetId,
      );
      const row = await loadLockedAttemptUsing(
        transaction,
        options.fixtureNamespace,
        attemptId,
      );
      if (row.attempt.state === "completed") {
        return Object.freeze({ kind: "completed" });
      }
      if (
        row.attempt.state === "failed_after_dispatch" ||
        row.attempt.state === "failed_before_dispatch" ||
        row.attempt.state === "delivery_unknown"
      ) {
        return Object.freeze({
          kind: "terminal",
          state: terminalSetState(row.attempt.state),
        });
      }
      if (
        row.attempt.state !== "dispatched" ||
        !row.attempt.resolutionDeadlineAt
      ) {
        throw new ApplicationError("invalid_transition");
      }
      const changedAt = now();
      const expired =
        changedAt.getTime() >= row.attempt.resolutionDeadlineAt.getTime();
      await terminalizeAttemptUsing(transaction, row, {
        state: expired ? "delivery_unknown" : "failed_after_dispatch",
        reason: expired ? "delivery_unknown" : reason,
        outputHash: null,
        changedAt,
      });
      return Object.freeze({
        kind: "terminal",
        state: expired ? "delivery_unknown" : "terminal_failed",
      });
    });
  }

  async function completeAttempt(
    attemptId: string,
    envelope: LivingMemorySupportEnvelope,
  ): Promise<LivingMemoryEnvelopeAttemptTransition> {
    requireLivingMemoryEnabled(options.enabled);
    const scope = await loadAttemptScope(
      options.database,
      options.fixtureNamespace,
      attemptId,
    );
    return options.database.transaction(async (transaction) => {
      await lockLivingMemoryEnvelopeRelationshipUsing(
        transaction,
        options.fixtureNamespace,
        scope.relationshipId,
      );
      await assertLivingMemoryEnvelopeGenerationCurrentUsing(
        transaction,
        options,
        {
          generationSetId: scope.generationSetId,
          relationshipId: scope.relationshipId,
          authorityDigest: scope.authorityDigest,
          validThrough: scope.validThrough,
          currentTime: now(),
        },
      );
      const row = await loadLockedAttemptUsing(
        transaction,
        options.fixtureNamespace,
        attemptId,
      );
      if (row.attempt.state === "completed") {
        return Object.freeze({ kind: "completed" });
      }
      if (
        row.attempt.state === "failed_after_dispatch" ||
        row.attempt.state === "failed_before_dispatch" ||
        row.attempt.state === "delivery_unknown"
      ) {
        return Object.freeze({
          kind: "terminal",
          state: terminalSetState(row.attempt.state),
        });
      }
      if (
        row.attempt.state !== "dispatched" ||
        !row.attempt.resolutionDeadlineAt
      ) {
        throw new ApplicationError("invalid_transition");
      }
      const changedAt = now();
      if (changedAt.getTime() >= row.attempt.resolutionDeadlineAt.getTime()) {
        await terminalizeAttemptUsing(transaction, row, {
          state: "delivery_unknown",
          reason: "delivery_unknown",
          outputHash: null,
          changedAt,
        });
        return Object.freeze({
          kind: "terminal",
          state: "delivery_unknown",
        });
      }

      const outputHash = hashLivingMemoryContent(envelope);
      await transaction.insert(livingMemoryEnvelopeGenerationEnvelopes).values({
        id: createId(),
        generationSetId: row.set.id,
        laneId: row.lane.id,
        policyVersion: envelope.policyVersion,
        role: envelope.role,
        pacing: envelope.pacing,
        acknowledgementOrder: envelope.acknowledgementOrder,
        questionLoad: envelope.questionLoad,
        resolutionPressure: envelope.resolutionPressure,
        wordingDirectness: envelope.wordingDirectness,
        contentHash: outputHash,
        createdAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction
        .update(livingMemoryEnvelopeGenerationAttempts)
        .set({
          state: "completed",
          outputHash,
          updatedAt: changedAt,
          completedAt: changedAt,
        })
        .where(eq(livingMemoryEnvelopeGenerationAttempts.id, attemptId));
      await transaction
        .update(livingMemoryEnvelopeGenerationLanes)
        .set({
          state: "generated_complete",
          updatedAt: changedAt,
          completedAt: changedAt,
        })
        .where(eq(livingMemoryEnvelopeGenerationLanes.id, row.lane.id));

      const lanes = await transaction
        .select({ state: livingMemoryEnvelopeGenerationLanes.state })
        .from(livingMemoryEnvelopeGenerationLanes)
        .where(
          eq(livingMemoryEnvelopeGenerationLanes.generationSetId, row.set.id),
        );
      const envelopes = await transaction
        .select({ id: livingMemoryEnvelopeGenerationEnvelopes.id })
        .from(livingMemoryEnvelopeGenerationEnvelopes)
        .where(
          eq(
            livingMemoryEnvelopeGenerationEnvelopes.generationSetId,
            row.set.id,
          ),
        );
      const complete =
        lanes.length === 3 &&
        envelopes.length === 3 &&
        lanes.every((lane) =>
          ["neutral_complete", "generated_complete"].includes(lane.state),
        );
      if (complete) {
        await transaction
          .update(livingMemoryEnvelopeGenerationSets)
          .set({
            state: "complete_unpublished",
            updatedAt: changedAt,
            completedAt: changedAt,
          })
          .where(eq(livingMemoryEnvelopeGenerationSets.id, row.set.id));
      }
      return Object.freeze({ kind: "completed" });
    });
  }

  async function recoverExpiredAttempt(
    attemptId: string,
  ): Promise<LivingMemoryEnvelopeAttemptTransition> {
    requireLivingMemoryEnabled(options.enabled);
    const scope = await loadAttemptScope(
      options.database,
      options.fixtureNamespace,
      attemptId,
    );
    return options.database.transaction(async (transaction) => {
      await lockLivingMemoryEnvelopeRelationshipUsing(
        transaction,
        options.fixtureNamespace,
        scope.relationshipId,
      );
      await lockLivingMemoryEnvelopeGenerationProjectionsUsing(
        transaction,
        options.fixtureNamespace,
        scope.generationSetId,
      );
      const row = await loadLockedAttemptUsing(
        transaction,
        options.fixtureNamespace,
        attemptId,
      );
      if (row.attempt.state === "completed") {
        return Object.freeze({ kind: "completed" });
      }
      if (
        row.attempt.state === "failed_after_dispatch" ||
        row.attempt.state === "failed_before_dispatch" ||
        row.attempt.state === "delivery_unknown"
      ) {
        return Object.freeze({
          kind: "terminal",
          state: terminalSetState(row.attempt.state),
        });
      }
      if (
        row.attempt.state !== "dispatched" ||
        !row.attempt.resolutionDeadlineAt
      ) {
        throw new ApplicationError("invalid_transition");
      }
      const changedAt = now();
      if (changedAt.getTime() < row.attempt.resolutionDeadlineAt.getTime()) {
        return Object.freeze({
          kind: "in_progress",
          resolutionDeadlineAt: row.attempt.resolutionDeadlineAt,
        });
      }
      await terminalizeAttemptUsing(transaction, row, {
        state: "delivery_unknown",
        reason: "delivery_unknown",
        outputHash: null,
        changedAt,
      });
      return Object.freeze({
        kind: "terminal",
        state: "delivery_unknown",
      });
    });
  }

  return {
    authorizeAttempt,
    completeAttempt,
    failAfterDispatch,
    markDispatched,
    recoverExpiredAttempt,
  };
}
