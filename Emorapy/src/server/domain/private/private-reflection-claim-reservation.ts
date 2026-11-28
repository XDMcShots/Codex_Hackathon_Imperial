import { createHash } from "node:crypto";

import { and, eq, or } from "drizzle-orm";
import { sql } from "drizzle-orm";

import { isRetryableModelTaskFailure } from "@/server/ai/contracts/model-task-failure";
import type { EmorapyDatabase } from "@/server/data/database";
import { privateModelMemoryDependencies } from "@/server/data/schema/memory";
import {
  privateModelRuns,
  privateReflectionClaims,
  privateReflectionKeyBindings,
} from "@/server/data/schema/private";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type Source = Readonly<{
  id: string;
  version: number;
  futureModelUseVersion: number;
  triggerOrdinal: number;
  threadVersion: number;
  contextSegmentId: string;
  continuityEpoch: number;
  contextMode: "ordinary" | "current_segment_only";
  contextModeVersion: number;
}>;
type MemoryVersion = Readonly<{ id: string; version: number }>;
type Run = Readonly<{
  id: string;
  status: "validated" | "withheld";
  failureKind: string | null;
}>;
type Reservation =
  | Readonly<{ kind: "dispatch"; operationId: string }>
  | Readonly<{ kind: "replay"; run: Run; retryAllowed: boolean }>
  | Readonly<{
      kind: "error";
      code: "conflict" | "delivery_unknown" | "duplicate_mismatch";
    }>;

const taskId = "AI-PRI-REFLECT-001";
const commandType = "private_reflection.run";
const claimLifetimeMs = 60_000;
const unconfirmedFailures = new Set([
  "delivery_unknown",
  "timeout",
  "provider_error",
  "model_invocation_already_reserved",
]);
const budgetDenialProof = "budget_denied_before_handoff_v1";

function sameUuid(a: string, b: string) {
  return a.toLowerCase() === b.toLowerCase();
}

function reflectionManifestHash(
  source: Source,
  memories: readonly MemoryVersion[],
) {
  const manifest =
    memories.length === 0
      ? `${source.id}:${source.version}`
      : JSON.stringify({
          sourceMessageId: source.id,
          sourceVersion: source.version,
          memories: memories.map(({ id, version }) => ({ id, version })),
        });
  return createHash("sha256").update(manifest, "utf8").digest("hex");
}

export async function convergeExpiredPrivateReflection(
  input: Readonly<{
    database: EmorapyDatabase;
    fixtureNamespace: string;
    ownerUserId: string;
    threadId: string;
    sourceMessageId: string;
    expectedOperationId?: string;
    checkAuthority?: (transaction: Transaction) => Promise<boolean>;
  }>,
) {
  const result = await input.database.transaction(async (transaction) => {
    const locked = await transaction.execute(sql`
      select id from private_threads
      where id = ${input.threadId} and owner_user_id = ${input.ownerUserId}
        and fixture_namespace = ${input.fixtureNamespace}
      for update
    `);
    if (locked.rows.length !== 1)
      return { kind: "result" as const, allowed: false };
    const converge = () =>
      transaction
        .update(privateReflectionClaims)
        .set({ status: "delivery_unknown" })
        .where(
          and(
            eq(
              privateReflectionClaims.fixtureNamespace,
              input.fixtureNamespace,
            ),
            eq(privateReflectionClaims.ownerUserId, input.ownerUserId),
            eq(privateReflectionClaims.threadId, input.threadId),
            eq(privateReflectionClaims.sourceMessageId, input.sourceMessageId),
            eq(privateReflectionClaims.taskId, taskId),
            eq(privateReflectionClaims.status, "started"),
            sql`${privateReflectionClaims.deadlineAt} <= clock_timestamp()`,
          ),
        );
    await converge();
    if (!input.expectedOperationId)
      return { kind: "result" as const, allowed: true };
    const isCurrent = async () => {
      const [current] = await transaction
        .select({ id: privateReflectionClaims.id })
        .from(privateReflectionClaims)
        .where(
          and(
            eq(privateReflectionClaims.id, input.expectedOperationId!),
            eq(
              privateReflectionClaims.fixtureNamespace,
              input.fixtureNamespace,
            ),
            eq(privateReflectionClaims.ownerUserId, input.ownerUserId),
            eq(privateReflectionClaims.threadId, input.threadId),
            eq(privateReflectionClaims.sourceMessageId, input.sourceMessageId),
            eq(privateReflectionClaims.taskId, taskId),
            eq(privateReflectionClaims.status, "started"),
            sql`${privateReflectionClaims.deadlineAt} > clock_timestamp()`,
          ),
        )
        .limit(1);
      return Boolean(current);
    };
    if (!(await isCurrent()))
      return { kind: "result" as const, allowed: false };
    let allowed = true;
    let authorityError: unknown;
    let authorityFailed = false;
    try {
      if (input.checkAuthority)
        allowed = await input.checkAuthority(transaction);
    } catch (error) {
      authorityError = error;
      authorityFailed = true;
    }
    // Authority reads can take time; decide expiry using the database clock
    // only after they finish and commit any expiry even when a read failed.
    await converge();
    if (authorityFailed)
      return { kind: "error" as const, error: authorityError };
    return { kind: "result" as const, allowed: allowed && (await isCurrent()) };
  });
  if (result.kind === "error") throw result.error;
  return result.allowed;
}

export async function reservePrivateReflection(
  input: Readonly<{
    database: EmorapyDatabase;
    fixtureNamespace: string;
    ownerUserId: string;
    threadId: string;
    source: Source;
    idempotencyKey: string;
    operationId: string;
    recheckSource: (transaction: Transaction) => Promise<void>;
    memoryVersions: readonly MemoryVersion[];
  }>,
): Promise<Reservation> {
  const {
    database,
    fixtureNamespace,
    ownerUserId,
    threadId,
    source,
    idempotencyKey,
  } = input;
  return database.transaction(async (transaction): Promise<Reservation> => {
    await transaction.execute(sql`
      select id from private_threads
      where id = ${threadId} and owner_user_id = ${ownerUserId}
        and fixture_namespace = ${fixtureNamespace}
      for update
    `);
    await input.recheckSource(transaction);
    const time = await transaction.execute<{ milliseconds: string }>(
      sql`select floor(extract(epoch from clock_timestamp()) * 1000)::bigint::text as milliseconds`,
    );
    const milliseconds = time.rows[0]?.milliseconds;
    if (
      typeof milliseconds !== "string" ||
      !/^-?(0|[1-9]\d{0,15})$/.test(milliseconds)
    ) {
      throw new Error("Reflection claim clock unavailable.");
    }
    const parsedMilliseconds = Number(milliseconds);
    const currentTime = new Date(parsedMilliseconds);
    if (
      !Number.isSafeInteger(parsedMilliseconds) ||
      currentTime.getTime() !== parsedMilliseconds
    ) {
      throw new Error("Reflection claim clock unavailable.");
    }

    const [binding] = await transaction
      .select()
      .from(privateReflectionKeyBindings)
      .where(
        and(
          eq(privateReflectionKeyBindings.fixtureNamespace, fixtureNamespace),
          eq(privateReflectionKeyBindings.ownerUserId, ownerUserId),
          eq(privateReflectionKeyBindings.threadId, threadId),
          eq(privateReflectionKeyBindings.commandType, commandType),
          eq(privateReflectionKeyBindings.originalKey, idempotencyKey),
        ),
      )
      .limit(1);
    if (binding && !sameUuid(binding.sourceMessageId, source.id)) {
      return { kind: "error", code: "duplicate_mismatch" };
    }

    const claims = await transaction
      .select()
      .from(privateReflectionClaims)
      .where(
        and(
          eq(privateReflectionClaims.fixtureNamespace, fixtureNamespace),
          eq(privateReflectionClaims.ownerUserId, ownerUserId),
          eq(privateReflectionClaims.threadId, threadId),
          eq(privateReflectionClaims.sourceMessageId, source.id),
          eq(privateReflectionClaims.taskId, taskId),
        ),
      );
    const relevantRuns = await transaction
      .select({
        id: privateModelRuns.id,
        sourceMessageId: privateModelRuns.sourceMessageId,
        idempotencyKey: privateModelRuns.idempotencyKey,
        status: privateModelRuns.status,
        failureKind: privateModelRuns.failureKind,
        completedAt: privateModelRuns.completedAt,
        inputManifestHash: privateModelRuns.inputManifestHash,
      })
      .from(privateModelRuns)
      .where(
        and(
          eq(privateModelRuns.fixtureNamespace, fixtureNamespace),
          eq(privateModelRuns.ownerUserId, ownerUserId),
          eq(privateModelRuns.threadId, threadId),
          eq(privateModelRuns.taskId, taskId),
          or(
            eq(privateModelRuns.sourceMessageId, source.id),
            eq(privateModelRuns.idempotencyKey, idempotencyKey),
          ),
        ),
      );

    // Do not infer historical claim authority or key identity from legacy rows.
    if (
      relevantRuns.some(
        (run) => !claims.some((claim) => claim.finalRunId === run.id),
      )
    ) {
      return { kind: "error", code: "conflict" };
    }
    for (const claim of claims) {
      if (claim.status !== "known_failure") continue;
      const run = relevantRuns.find(
        (candidate) => candidate.id === claim.finalRunId,
      );
      if (
        !run ||
        run.status !== "withheld" ||
        !run.completedAt ||
        !run.failureKind ||
        run.failureKind === "pending_execution" ||
        unconfirmedFailures.has(run.failureKind) ||
        (run.failureKind === "model_budget_exhausted"
          ? claim.budgetDenialProof !== budgetDenialProof
          : claim.budgetDenialProof !== null)
      ) {
        return { kind: "error", code: "conflict" };
      }
    }

    let barrier = claims.find((claim) =>
      ["started", "delivery_unknown", "validated"].includes(claim.status),
    );
    if (barrier?.status === "started" && barrier.deadlineAt <= currentTime) {
      await transaction
        .update(privateReflectionClaims)
        .set({ status: "delivery_unknown" })
        .where(
          and(
            eq(privateReflectionClaims.id, barrier.id),
            eq(privateReflectionClaims.status, "started"),
          ),
        );
      barrier = { ...barrier, status: "delivery_unknown" };
    }

    const snapshotMatches = (claim: (typeof claims)[number]) =>
      claim.sourceVersion === source.version &&
      claim.futureUseVersion === source.futureModelUseVersion &&
      claim.sourceTriggerOrdinal === source.triggerOrdinal &&
      sameUuid(claim.contextSegmentId, source.contextSegmentId) &&
      claim.continuityEpoch === source.continuityEpoch &&
      claim.contextMode === source.contextMode &&
      claim.contextModeVersion === source.contextModeVersion;

    const knownFailures = claims
      .filter((claim) => claim.status === "known_failure")
      .map((claim) => ({
        claim,
        // The validation above has already rejected missing or incomplete runs.
        run: relevantRuns.find(
          (candidate) => candidate.id === claim.finalRunId,
        )!,
      }));
    const latestCompletion = Math.max(
      -Infinity,
      ...knownFailures.map(({ run }) => run.completedAt!.getTime()),
    );
    const latestFailures = knownFailures.filter(
      ({ run }) => run.completedAt!.getTime() === latestCompletion,
    );
    // Equal completion times do not establish an order; every tied outcome
    // must permit a retry for the current source snapshot.
    const latestFailureAllowsRetry = latestFailures.every(
      ({ claim, run }) =>
        snapshotMatches(claim) && isRetryableModelTaskFailure(run.failureKind),
    );

    const addBinding = async (claimId: string) => {
      await transaction.insert(privateReflectionKeyBindings).values({
        fixtureNamespace,
        ownerUserId,
        threadId,
        commandType,
        originalKey: idempotencyKey,
        sourceMessageId: source.id,
        taskId,
        claimId,
      });
    };
    const replay = async (
      claim: (typeof claims)[number],
    ): Promise<Reservation> => {
      const run = relevantRuns.find(
        (candidate) => candidate.id === claim.finalRunId,
      );
      if (
        !run ||
        !run.completedAt ||
        (claim.status === "validated" && run.status !== "validated") ||
        (claim.status === "known_failure" &&
          (run.status !== "withheld" ||
            !run.failureKind ||
            run.failureKind === "pending_execution"))
      ) {
        return { kind: "error", code: "conflict" };
      }
      if (claim.status === "validated") {
        if (
          !snapshotMatches(claim) ||
          run.inputManifestHash !==
            reflectionManifestHash(source, input.memoryVersions)
        ) {
          return { kind: "error", code: "conflict" };
        }
        const dependencies = await transaction
          .select({
            id: privateModelMemoryDependencies.itemId,
            version: privateModelMemoryDependencies.itemVersion,
          })
          .from(privateModelMemoryDependencies)
          .where(
            and(
              eq(
                privateModelMemoryDependencies.fixtureNamespace,
                fixtureNamespace,
              ),
              eq(privateModelMemoryDependencies.runId, run.id),
            ),
          );
        if (
          dependencies.length !== input.memoryVersions.length ||
          dependencies.some(
            (item) =>
              !input.memoryVersions.some(
                (expected) =>
                  sameUuid(item.id, expected.id) &&
                  item.version === expected.version,
              ),
          )
        ) {
          return { kind: "error", code: "conflict" };
        }
      }
      return {
        kind: "replay",
        run: { id: run.id, status: run.status, failureKind: run.failureKind },
        retryAllowed:
          claim.status === "known_failure" &&
          !barrier &&
          snapshotMatches(claim) &&
          latestFailureAllowsRetry &&
          isRetryableModelTaskFailure(run.failureKind),
      };
    };

    if (binding) {
      const bound = claims.find((claim) => claim.id === binding.claimId);
      if (!bound) return { kind: "error", code: "conflict" };
      if (bound.status === "known_failure" || bound.status === "validated")
        return replay(bound);
      return {
        kind: "error",
        code:
          barrier?.status === "delivery_unknown"
            ? "delivery_unknown"
            : "conflict",
      };
    }
    if (barrier) {
      if (barrier.status === "validated") {
        const outcome = await replay(barrier);
        if (outcome.kind === "error") return outcome;
        await addBinding(barrier.id);
        return outcome;
      }
      await addBinding(barrier.id);
      return {
        kind: "error",
        code:
          barrier.status === "delivery_unknown"
            ? "delivery_unknown"
            : "conflict",
      };
    }
    if (!latestFailureAllowsRetry) {
      return { kind: "error", code: "conflict" };
    }
    await transaction.insert(privateReflectionClaims).values({
      id: input.operationId,
      fixtureNamespace,
      ownerUserId,
      threadId,
      sourceMessageId: source.id,
      taskId,
      sourceVersion: source.version,
      futureUseVersion: source.futureModelUseVersion,
      sourceTriggerOrdinal: source.triggerOrdinal,
      threadVersion: source.threadVersion,
      contextSegmentId: source.contextSegmentId,
      continuityEpoch: source.continuityEpoch,
      contextMode: source.contextMode,
      contextModeVersion: source.contextModeVersion,
      startedAt: currentTime,
      deadlineAt: new Date(currentTime.getTime() + claimLifetimeMs),
      status: "started",
      finalRunId: null,
      finalRunStatus: null,
    });
    await addBinding(input.operationId);
    return { kind: "dispatch", operationId: input.operationId };
  });
}
