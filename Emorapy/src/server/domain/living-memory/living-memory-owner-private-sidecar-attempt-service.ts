import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  livingMemoryOwnerPrivateSidecarAttempts,
  livingMemoryOwnerPrivateSidecarCandidates,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";

import {
  livingMemoryRequestFingerprint,
  requireLivingMemoryEnabled,
  type LivingMemoryTransaction,
} from "./living-memory-command-support";
import type { LivingMemoryOwnerPrivateSidecarRequest } from "./living-memory-owner-private-sidecar-contract";
import type { createLivingMemoryOwnerPrivateSidecarService } from "./living-memory-owner-private-sidecar-service";

type SidecarService = ReturnType<
  typeof createLivingMemoryOwnerPrivateSidecarService
>;

type TerminalReason =
  | "authority_stale"
  | "dependency_stale"
  | "executor_unavailable"
  | "invalid_output"
  | "deadline_exceeded"
  | "delivery_unknown";

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  enabled: boolean;
  sidecars: Pick<SidecarService, "prepare" | "prepareCurrentUsing">;
  resolutionTimeoutMs: number;
  now?: () => Date;
  createId?: () => string;
}>;

export type LivingMemoryOwnerPrivateSidecarAttemptView = Readonly<{
  id: string;
  publicRunId: string;
  ownerUserId: string;
  requestDigest: string;
  sourceSetDigest: string;
  sharedAuthorityDigest: string;
  state:
    | "reserved"
    | "dispatched"
    | "completed"
    | "failed_before_dispatch"
    | "failed_after_dispatch"
    | "delivery_unknown";
  candidateId: string | null;
  terminalReason: TerminalReason | null;
  resolutionDeadlineAt: string | null;
}>;

export type LivingMemoryOwnerPrivateSidecarDispatch =
  | Readonly<{
      kind: "dispatch";
      attempt: LivingMemoryOwnerPrivateSidecarAttemptView;
      request: LivingMemoryOwnerPrivateSidecarRequest;
    }>
  | Readonly<{
      kind: "in_progress";
      attempt: LivingMemoryOwnerPrivateSidecarAttemptView;
    }>
  | Readonly<{
      kind: "completed";
      attempt: LivingMemoryOwnerPrivateSidecarAttemptView;
    }>
  | Readonly<{
      kind: "terminal";
      attempt: LivingMemoryOwnerPrivateSidecarAttemptView;
    }>;

function assertResolutionTimeout(value: number) {
  if (!Number.isInteger(value) || value < 100 || value > 300_000) {
    throw new Error("Sidecar resolution timeout must be 100-300000ms.");
  }
}

function view(
  row: typeof livingMemoryOwnerPrivateSidecarAttempts.$inferSelect,
): LivingMemoryOwnerPrivateSidecarAttemptView {
  return Object.freeze({
    id: row.id,
    publicRunId: row.publicRunId,
    ownerUserId: row.ownerUserId,
    requestDigest: row.requestDigest,
    sourceSetDigest: row.sourceSetDigest,
    sharedAuthorityDigest: row.sharedAuthorityDigest,
    state: row.state,
    candidateId: row.candidateId,
    terminalReason: row.terminalReason,
    resolutionDeadlineAt: row.resolutionDeadlineAt?.toISOString() ?? null,
  });
}

function isTerminal(
  state: LivingMemoryOwnerPrivateSidecarAttemptView["state"],
) {
  return (
    state === "failed_before_dispatch" ||
    state === "failed_after_dispatch" ||
    state === "delivery_unknown"
  );
}

function staleReason(
  error: unknown,
): "authority_stale" | "dependency_stale" | null {
  if (!(error instanceof ApplicationError)) return null;
  if (error.code === "consent_required") return "authority_stale";
  if (error.code === "not_found" || error.code === "stale_version") {
    return "dependency_stale";
  }
  return null;
}

function clientRequestIdDigest(attemptId: string, requestDigest: string) {
  return livingMemoryRequestFingerprint({
    attemptId,
    requestDigest,
    purpose: "living_memory_owner_private_sidecar_fake_dispatch",
  });
}

export function createLivingMemoryOwnerPrivateSidecarAttemptService(
  options: Options,
) {
  assertResolutionTimeout(options.resolutionTimeoutMs);
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  async function loadForUpdate(
    transaction: LivingMemoryTransaction,
    attemptId: string,
  ) {
    const [row] = await transaction
      .select()
      .from(livingMemoryOwnerPrivateSidecarAttempts)
      .where(
        and(
          eq(
            livingMemoryOwnerPrivateSidecarAttempts.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(livingMemoryOwnerPrivateSidecarAttempts.id, attemptId),
        ),
      )
      .limit(1)
      .for("update");
    if (!row) throw new ApplicationError("not_found");
    return row;
  }

  async function reserve(ownerUserId: string, publicRunId: string) {
    requireLivingMemoryEnabled(options.enabled);
    const [existing] = await options.database
      .select()
      .from(livingMemoryOwnerPrivateSidecarAttempts)
      .where(
        and(
          eq(
            livingMemoryOwnerPrivateSidecarAttempts.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(livingMemoryOwnerPrivateSidecarAttempts.publicRunId, publicRunId),
          eq(livingMemoryOwnerPrivateSidecarAttempts.ownerUserId, ownerUserId),
        ),
      )
      .limit(1);
    if (existing) return view(existing);
    const prepared = await options.sidecars.prepare(ownerUserId, publicRunId);
    return options.database.transaction(async (transaction) => {
      await transaction
        .insert(livingMemoryOwnerPrivateSidecarAttempts)
        .values({
          id: createId(),
          publicRunId,
          ownerUserId,
          requestDigest: prepared.requestDigest,
          sourceSetDigest: prepared.sourceSetDigest,
          sharedAuthorityDigest: prepared.sharedAuthorityDigest,
          state: "reserved",
          createdAt: now(),
          updatedAt: now(),
          fixtureNamespace: options.fixtureNamespace,
        })
        .onConflictDoNothing({
          target: [
            livingMemoryOwnerPrivateSidecarAttempts.fixtureNamespace,
            livingMemoryOwnerPrivateSidecarAttempts.publicRunId,
            livingMemoryOwnerPrivateSidecarAttempts.ownerUserId,
          ],
        });
      const [row] = await transaction
        .select()
        .from(livingMemoryOwnerPrivateSidecarAttempts)
        .where(
          and(
            eq(
              livingMemoryOwnerPrivateSidecarAttempts.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(
              livingMemoryOwnerPrivateSidecarAttempts.publicRunId,
              publicRunId,
            ),
            eq(
              livingMemoryOwnerPrivateSidecarAttempts.ownerUserId,
              ownerUserId,
            ),
          ),
        )
        .limit(1)
        .for("update");
      if (!row) throw new ApplicationError("internal_failure");
      if (
        row.requestDigest !== prepared.requestDigest ||
        row.sourceSetDigest !== prepared.sourceSetDigest ||
        row.sharedAuthorityDigest !== prepared.sharedAuthorityDigest
      ) {
        throw new ApplicationError("duplicate_mismatch");
      }
      return view(row);
    });
  }

  async function terminalizeBeforeDispatch(
    transaction: LivingMemoryTransaction,
    row: typeof livingMemoryOwnerPrivateSidecarAttempts.$inferSelect,
    reason: "authority_stale" | "dependency_stale",
  ) {
    const changedAt = now();
    const [failed] = await transaction
      .update(livingMemoryOwnerPrivateSidecarAttempts)
      .set({
        state: "failed_before_dispatch",
        terminalReason: reason,
        completedAt: changedAt,
        updatedAt: changedAt,
      })
      .where(
        and(
          eq(livingMemoryOwnerPrivateSidecarAttempts.id, row.id),
          eq(livingMemoryOwnerPrivateSidecarAttempts.state, "reserved"),
        ),
      )
      .returning();
    if (!failed) throw new ApplicationError("stale_version");
    return view(failed);
  }

  async function reconcileCandidateUsing(
    transaction: LivingMemoryTransaction,
    row: typeof livingMemoryOwnerPrivateSidecarAttempts.$inferSelect,
  ) {
    const [candidate] = await transaction
      .select()
      .from(livingMemoryOwnerPrivateSidecarCandidates)
      .where(
        and(
          eq(
            livingMemoryOwnerPrivateSidecarCandidates.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(
            livingMemoryOwnerPrivateSidecarCandidates.publicRunId,
            row.publicRunId,
          ),
          eq(
            livingMemoryOwnerPrivateSidecarCandidates.ownerUserId,
            row.ownerUserId,
          ),
        ),
      )
      .limit(1);
    if (!candidate) return null;
    if (
      candidate.requestDigest !== row.requestDigest ||
      candidate.sourceSetDigest !== row.sourceSetDigest ||
      candidate.sharedAuthorityDigest !== row.sharedAuthorityDigest
    ) {
      throw new ApplicationError("duplicate_mismatch");
    }
    const changedAt = now();
    const [completed] = await transaction
      .update(livingMemoryOwnerPrivateSidecarAttempts)
      .set({
        state: "completed",
        candidateId: candidate.id,
        outputHash: candidate.outputHash,
        completedAt: changedAt,
        updatedAt: changedAt,
      })
      .where(
        and(
          eq(livingMemoryOwnerPrivateSidecarAttempts.id, row.id),
          eq(livingMemoryOwnerPrivateSidecarAttempts.state, "dispatched"),
        ),
      )
      .returning();
    if (!completed) throw new ApplicationError("stale_version");
    return completed;
  }

  async function authorizeAndDispatch(
    attemptId: string,
  ): Promise<LivingMemoryOwnerPrivateSidecarDispatch> {
    requireLivingMemoryEnabled(options.enabled);
    return options.database.transaction(async (transaction) => {
      const row = await loadForUpdate(transaction, attemptId);
      if (row.state === "completed") {
        return Object.freeze({
          kind: "completed" as const,
          attempt: view(row),
        });
      }
      if (isTerminal(row.state)) {
        return Object.freeze({ kind: "terminal" as const, attempt: view(row) });
      }
      if (row.state === "dispatched") {
        const reconciled = await reconcileCandidateUsing(transaction, row);
        if (reconciled) {
          return Object.freeze({
            kind: "completed" as const,
            attempt: view(reconciled),
          });
        }
        if (
          !row.resolutionDeadlineAt ||
          row.resolutionDeadlineAt.getTime() <= now().getTime()
        ) {
          const changedAt = now();
          const [expired] = await transaction
            .update(livingMemoryOwnerPrivateSidecarAttempts)
            .set({
              state: "delivery_unknown",
              terminalReason: "deadline_exceeded",
              completedAt: changedAt,
              updatedAt: changedAt,
            })
            .where(eq(livingMemoryOwnerPrivateSidecarAttempts.id, row.id))
            .returning();
          if (!expired) throw new ApplicationError("stale_version");
          return Object.freeze({
            kind: "terminal" as const,
            attempt: view(expired),
          });
        }
        return Object.freeze({
          kind: "in_progress" as const,
          attempt: view(row),
        });
      }

      let prepared: Awaited<ReturnType<SidecarService["prepare"]>>;
      try {
        prepared = await options.sidecars.prepareCurrentUsing(
          transaction,
          row.ownerUserId,
          row.publicRunId,
          true,
        );
      } catch (error) {
        const reason = staleReason(error);
        if (!reason) throw error;
        const failed = await terminalizeBeforeDispatch(
          transaction,
          row,
          reason,
        );
        return Object.freeze({ kind: "terminal" as const, attempt: failed });
      }
      if (
        prepared.requestDigest !== row.requestDigest ||
        prepared.sourceSetDigest !== row.sourceSetDigest ||
        prepared.sharedAuthorityDigest !== row.sharedAuthorityDigest
      ) {
        const failed = await terminalizeBeforeDispatch(
          transaction,
          row,
          "dependency_stale",
        );
        return Object.freeze({ kind: "terminal" as const, attempt: failed });
      }

      const dispatchedAt = now();
      const resolutionDeadlineAt = new Date(
        dispatchedAt.getTime() + options.resolutionTimeoutMs,
      );
      const [dispatched] = await transaction
        .update(livingMemoryOwnerPrivateSidecarAttempts)
        .set({
          state: "dispatched",
          clientRequestIdDigest: clientRequestIdDigest(
            row.id,
            row.requestDigest,
          ),
          resolutionDeadlineAt,
          dispatchedAt,
          updatedAt: dispatchedAt,
        })
        .where(
          and(
            eq(livingMemoryOwnerPrivateSidecarAttempts.id, row.id),
            eq(livingMemoryOwnerPrivateSidecarAttempts.state, "reserved"),
          ),
        )
        .returning();
      if (!dispatched) throw new ApplicationError("stale_version");
      return Object.freeze({
        kind: "dispatch" as const,
        attempt: view(dispatched),
        request: prepared.request,
      });
    });
  }

  async function complete(attemptId: string, candidateId: string) {
    requireLivingMemoryEnabled(options.enabled);
    return options.database.transaction(async (transaction) => {
      const row = await loadForUpdate(transaction, attemptId);
      if (row.state === "completed") {
        if (row.candidateId !== candidateId) {
          throw new ApplicationError("duplicate_mismatch");
        }
        return view(row);
      }
      if (row.state !== "dispatched") {
        throw new ApplicationError("invalid_transition");
      }
      const [candidate] = await transaction
        .select()
        .from(livingMemoryOwnerPrivateSidecarCandidates)
        .where(
          and(
            eq(
              livingMemoryOwnerPrivateSidecarCandidates.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(livingMemoryOwnerPrivateSidecarCandidates.id, candidateId),
            eq(
              livingMemoryOwnerPrivateSidecarCandidates.publicRunId,
              row.publicRunId,
            ),
            eq(
              livingMemoryOwnerPrivateSidecarCandidates.ownerUserId,
              row.ownerUserId,
            ),
          ),
        )
        .limit(1);
      if (
        !candidate ||
        candidate.requestDigest !== row.requestDigest ||
        candidate.sourceSetDigest !== row.sourceSetDigest ||
        candidate.sharedAuthorityDigest !== row.sharedAuthorityDigest
      ) {
        throw new ApplicationError("stale_version");
      }
      const changedAt = now();
      const [completed] = await transaction
        .update(livingMemoryOwnerPrivateSidecarAttempts)
        .set({
          state: "completed",
          candidateId: candidate.id,
          outputHash: candidate.outputHash,
          completedAt: changedAt,
          updatedAt: changedAt,
        })
        .where(
          and(
            eq(livingMemoryOwnerPrivateSidecarAttempts.id, row.id),
            eq(livingMemoryOwnerPrivateSidecarAttempts.state, "dispatched"),
          ),
        )
        .returning();
      if (!completed) throw new ApplicationError("stale_version");
      return view(completed);
    });
  }

  async function failAfterDispatch(
    attemptId: string,
    input: Readonly<{
      state: "failed_after_dispatch" | "delivery_unknown";
      reason: TerminalReason;
    }>,
  ) {
    requireLivingMemoryEnabled(options.enabled);
    return options.database.transaction(async (transaction) => {
      const row = await loadForUpdate(transaction, attemptId);
      if (row.state === "completed" || isTerminal(row.state)) return view(row);
      if (row.state !== "dispatched") {
        throw new ApplicationError("invalid_transition");
      }
      const changedAt = now();
      const [failed] = await transaction
        .update(livingMemoryOwnerPrivateSidecarAttempts)
        .set({
          state: input.state,
          terminalReason: input.reason,
          completedAt: changedAt,
          updatedAt: changedAt,
        })
        .where(eq(livingMemoryOwnerPrivateSidecarAttempts.id, row.id))
        .returning();
      if (!failed) throw new ApplicationError("stale_version");
      return view(failed);
    });
  }

  async function readForPublicRun(ownerUserId: string, publicRunId: string) {
    requireLivingMemoryEnabled(options.enabled);
    const [row] = await options.database
      .select()
      .from(livingMemoryOwnerPrivateSidecarAttempts)
      .where(
        and(
          eq(
            livingMemoryOwnerPrivateSidecarAttempts.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(livingMemoryOwnerPrivateSidecarAttempts.publicRunId, publicRunId),
          eq(livingMemoryOwnerPrivateSidecarAttempts.ownerUserId, ownerUserId),
        ),
      )
      .limit(1);
    if (!row) throw new ApplicationError("not_found");
    return view(row);
  }

  return Object.freeze({
    reserve,
    authorizeAndDispatch,
    complete,
    failAfterDispatch,
    readForPublicRun,
  });
}
