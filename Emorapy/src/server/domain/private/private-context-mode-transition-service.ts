import { createHash } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  privateContextSegments,
  privateThreadContextAuthorities,
  privateThreads,
} from "@/server/data/schema/private";
import { operationReceipts } from "@/server/data/schema/relationship";
import { ApplicationError } from "@/shared/contracts/application-error";
import { privateCurrentSegmentOnlyEffectPreviewVersion } from "@/shared/contracts/private-conversation";

export { privateCurrentSegmentOnlyEffectPreviewVersion } from "@/shared/contracts/private-conversation";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type Database = EmorapyDatabase | Transaction;

export const privateCurrentSegmentOnlyCommand =
  "private_thread.enter_current_segment_only" as const;

export type EnterPrivateCurrentSegmentOnlyInput = Readonly<{
  effectPreviewVersion: typeof privateCurrentSegmentOnlyEffectPreviewVersion;
  expectedThreadVersion: number;
  expectedContextSegmentId: string;
  expectedContinuityEpoch: number;
  expectedEligibilityEpoch: number;
  expectedModeVersion: number;
}>;

type ContextModeTransitionResult = Readonly<{
  threadId: string;
  contextMode: "current_segment_only";
  contextModeVersion: number;
  contextSegmentId: string;
  continuityEpoch: number;
  receipt: Readonly<{
    operationId: string;
    commandType: typeof privateCurrentSegmentOnlyCommand;
    targetId: string;
    resultingVersion: number;
    idempotencyStatus: "created" | "replayed";
    committedAt: string;
  }>;
}>;

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  enabled: boolean;
  now: () => Date;
  createId: () => string;
}>;

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isUniqueViolation(error: unknown) {
  let currentError = error;
  for (let depth = 0; depth < 3; depth += 1) {
    if (typeof currentError !== "object" || currentError === null) return false;
    if ("code" in currentError && currentError.code === "23505") return true;
    currentError = "cause" in currentError ? currentError.cause : undefined;
  }
  return false;
}

function validPositiveVersion(value: number) {
  return Number.isSafeInteger(value) && value > 0;
}

function requestFingerprint(
  threadId: string,
  input: EnterPrivateCurrentSegmentOnlyInput,
) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        command: privateCurrentSegmentOnlyCommand,
        threadId,
        effectPreviewVersion: input.effectPreviewVersion,
        expectedThreadVersion: input.expectedThreadVersion,
        expectedContextSegmentId: input.expectedContextSegmentId,
        expectedContinuityEpoch: input.expectedContinuityEpoch,
        expectedEligibilityEpoch: input.expectedEligibilityEpoch,
        expectedModeVersion: input.expectedModeVersion,
      }),
      "utf8",
    )
    .digest("hex");
}

function validInput(
  threadId: string,
  input: EnterPrivateCurrentSegmentOnlyInput,
  idempotencyKey: string,
) {
  return (
    uuidPattern.test(threadId) &&
    uuidPattern.test(input.expectedContextSegmentId) &&
    input.effectPreviewVersion ===
      privateCurrentSegmentOnlyEffectPreviewVersion &&
    validPositiveVersion(input.expectedThreadVersion) &&
    validPositiveVersion(input.expectedContinuityEpoch) &&
    validPositiveVersion(input.expectedEligibilityEpoch) &&
    validPositiveVersion(input.expectedModeVersion) &&
    /^[A-Za-z0-9_-]{8,128}$/.test(idempotencyKey)
  );
}

export function createPrivateContextModeTransitionService(options: Options) {
  async function replayReceipt(
    database: Database,
    ownerUserId: string,
    idempotencyKey: string,
    fingerprint: string,
  ): Promise<ContextModeTransitionResult | null> {
    const [receipt] = await database
      .select()
      .from(operationReceipts)
      .where(
        and(
          eq(operationReceipts.fixtureNamespace, options.fixtureNamespace),
          eq(operationReceipts.actorUserId, ownerUserId),
          eq(operationReceipts.commandType, privateCurrentSegmentOnlyCommand),
          eq(operationReceipts.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);
    if (!receipt) return null;
    if (receipt.requestFingerprint !== fingerprint) {
      throw new ApplicationError("duplicate_mismatch");
    }

    const [authority] = await database
      .select({
        contextMode: privateThreadContextAuthorities.contextMode,
        contextModeVersion: privateThreadContextAuthorities.contextModeVersion,
        contextSegmentId:
          privateThreadContextAuthorities.currentContextSegmentId,
        continuityEpoch: privateThreadContextAuthorities.continuityEpoch,
      })
      .from(privateThreadContextAuthorities)
      .where(
        and(
          eq(privateThreadContextAuthorities.threadId, receipt.targetId),
          eq(privateThreadContextAuthorities.ownerUserId, ownerUserId),
          eq(
            privateThreadContextAuthorities.fixtureNamespace,
            options.fixtureNamespace,
          ),
        ),
      )
      .limit(1);
    if (!authority || authority.contextMode !== "current_segment_only") {
      throw new ApplicationError("conflict");
    }

    return {
      threadId: receipt.targetId,
      contextMode: "current_segment_only",
      contextModeVersion: authority.contextModeVersion,
      contextSegmentId: authority.contextSegmentId,
      continuityEpoch: authority.continuityEpoch,
      receipt: {
        operationId: receipt.id,
        commandType: privateCurrentSegmentOnlyCommand,
        targetId: receipt.targetId,
        resultingVersion: receipt.resultingVersion,
        idempotencyStatus: "replayed",
        committedAt: receipt.committedAt.toISOString(),
      },
    };
  }

  async function enterCurrentSegmentOnly(
    ownerUserId: string,
    threadId: string,
    input: EnterPrivateCurrentSegmentOnlyInput,
    idempotencyKey: string,
  ): Promise<ContextModeTransitionResult> {
    if (!options.enabled) throw new ApplicationError("forbidden");
    if (!validInput(threadId, input, idempotencyKey)) {
      throw new ApplicationError("invalid_request");
    }

    const fingerprint = requestFingerprint(threadId, input);
    const initialReplay = await replayReceipt(
      options.database,
      ownerUserId,
      idempotencyKey,
      fingerprint,
    );
    if (initialReplay) return initialReplay;

    try {
      return await options.database.transaction(async (transaction) => {
        await transaction.execute(sql`
          select thread.id
          from private_threads as thread
          where thread.id = ${threadId}
            and thread.owner_user_id = ${ownerUserId}
            and thread.fixture_namespace = ${options.fixtureNamespace}
          for update
        `);
        await transaction.execute(sql`
          select authority.thread_id
          from private_thread_context_authorities as authority
          where authority.thread_id = ${threadId}
            and authority.owner_user_id = ${ownerUserId}
            and authority.fixture_namespace = ${options.fixtureNamespace}
          for update
        `);

        const replay = await replayReceipt(
          transaction,
          ownerUserId,
          idempotencyKey,
          fingerprint,
        );
        if (replay) return replay;

        const [current] = await transaction
          .select({
            status: privateThreads.status,
            threadVersion: privateThreads.version,
            contextSegmentId:
              privateThreadContextAuthorities.currentContextSegmentId,
            continuityEpoch: privateThreadContextAuthorities.continuityEpoch,
            eligibilityEpoch: privateThreadContextAuthorities.eligibilityEpoch,
            authorityVersion: privateThreadContextAuthorities.authorityVersion,
            lifecycleVersion: privateThreadContextAuthorities.lifecycleVersion,
            contextMode: privateThreadContextAuthorities.contextMode,
            contextModeVersion:
              privateThreadContextAuthorities.contextModeVersion,
          })
          .from(privateThreads)
          .innerJoin(
            privateThreadContextAuthorities,
            and(
              eq(privateThreadContextAuthorities.threadId, privateThreads.id),
              eq(
                privateThreadContextAuthorities.ownerUserId,
                privateThreads.ownerUserId,
              ),
              eq(
                privateThreadContextAuthorities.fixtureNamespace,
                privateThreads.fixtureNamespace,
              ),
            ),
          )
          .where(
            and(
              eq(privateThreads.id, threadId),
              eq(privateThreads.ownerUserId, ownerUserId),
              eq(privateThreads.fixtureNamespace, options.fixtureNamespace),
            ),
          )
          .limit(1);
        if (!current) throw new ApplicationError("not_found");
        if (
          current.status !== "active" ||
          current.contextMode !== "ordinary" ||
          current.threadVersion !== input.expectedThreadVersion ||
          current.contextSegmentId !== input.expectedContextSegmentId ||
          current.continuityEpoch !== input.expectedContinuityEpoch ||
          current.eligibilityEpoch !== input.expectedEligibilityEpoch ||
          current.contextModeVersion !== input.expectedModeVersion
        ) {
          throw new ApplicationError("stale_version", {
            currentVersion: current.threadVersion,
            currentState: current.status,
          });
        }
        if (
          [
            current.threadVersion,
            current.continuityEpoch,
            current.eligibilityEpoch,
            current.authorityVersion,
            current.lifecycleVersion,
            current.contextModeVersion,
          ].some((value) => value >= Number.MAX_SAFE_INTEGER)
        ) {
          throw new ApplicationError("conflict");
        }

        const committedAt = options.now();
        const operationId = options.createId();
        const resultingThreadVersion = current.threadVersion + 1;
        const nextContinuityEpoch = current.continuityEpoch + 1;
        const segmentResult = await transaction.execute<{ id: string }>(sql`
          select private_context_segment_id_v1(
            ${options.fixtureNamespace},
            ${threadId}::uuid,
            ${nextContinuityEpoch}::bigint
          ) as id
        `);
        const contextSegmentId = segmentResult.rows[0]?.id;
        if (!contextSegmentId) throw new ApplicationError("internal_failure");

        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId: ownerUserId,
          commandType: privateCurrentSegmentOnlyCommand,
          idempotencyKey,
          requestFingerprint: fingerprint,
          targetId: threadId,
          resultingVersion: resultingThreadVersion,
          committedAt,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction.insert(privateContextSegments).values({
          id: contextSegmentId,
          threadId,
          ownerUserId,
          segmentOrdinal: nextContinuityEpoch,
          provenance: "new_write",
          createdAt: committedAt,
          fixtureNamespace: options.fixtureNamespace,
        });

        const [authority] = await transaction
          .update(privateThreadContextAuthorities)
          .set({
            currentContextSegmentId: contextSegmentId,
            continuityEpoch: nextContinuityEpoch,
            eligibilityEpoch: current.eligibilityEpoch + 1,
            lastTriggerOrdinal: 0,
            authorityVersion: current.authorityVersion + 1,
            lifecycleVersion: current.lifecycleVersion + 1,
            contextMode: "current_segment_only",
            contextModeVersion: current.contextModeVersion + 1,
            updatedAt: committedAt,
          })
          .where(
            and(
              eq(privateThreadContextAuthorities.threadId, threadId),
              eq(privateThreadContextAuthorities.ownerUserId, ownerUserId),
              eq(
                privateThreadContextAuthorities.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(
                privateThreadContextAuthorities.currentContextSegmentId,
                current.contextSegmentId,
              ),
              eq(
                privateThreadContextAuthorities.continuityEpoch,
                current.continuityEpoch,
              ),
              eq(
                privateThreadContextAuthorities.eligibilityEpoch,
                current.eligibilityEpoch,
              ),
              eq(privateThreadContextAuthorities.contextMode, "ordinary"),
              eq(
                privateThreadContextAuthorities.contextModeVersion,
                current.contextModeVersion,
              ),
            ),
          )
          .returning({ threadId: privateThreadContextAuthorities.threadId });
        if (!authority) throw new ApplicationError("stale_version");

        const [thread] = await transaction
          .update(privateThreads)
          .set({
            version: resultingThreadVersion,
            updatedAt: committedAt,
          })
          .where(
            and(
              eq(privateThreads.id, threadId),
              eq(privateThreads.ownerUserId, ownerUserId),
              eq(privateThreads.fixtureNamespace, options.fixtureNamespace),
              eq(privateThreads.status, "active"),
              eq(privateThreads.version, current.threadVersion),
            ),
          )
          .returning({ id: privateThreads.id });
        if (!thread) throw new ApplicationError("stale_version");

        return {
          threadId,
          contextMode: "current_segment_only" as const,
          contextModeVersion: current.contextModeVersion + 1,
          contextSegmentId,
          continuityEpoch: nextContinuityEpoch,
          receipt: {
            operationId,
            commandType: privateCurrentSegmentOnlyCommand,
            targetId: threadId,
            resultingVersion: resultingThreadVersion,
            idempotencyStatus: "created" as const,
            committedAt: committedAt.toISOString(),
          },
        };
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const replay = await replayReceipt(
        options.database,
        ownerUserId,
        idempotencyKey,
        fingerprint,
      );
      if (replay) return replay;
      throw new ApplicationError("conflict", { cause: error });
    }
  }

  return { enterCurrentSegmentOnly };
}
