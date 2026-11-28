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
import { privateResetContinuityPreviewVersion } from "@/shared/contracts/private-conversation";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type Database = EmorapyDatabase | Transaction;

type LifecycleTransitionInput = Readonly<{
  expectedThreadVersion: number;
  expectedEligibilityEpoch: number;
}>;

type ResetContinuityInput = LifecycleTransitionInput &
  Readonly<{
    effectPreviewVersion: typeof privateResetContinuityPreviewVersion;
    expectedContinuityEpoch: number;
  }>;

type LifecycleCommandReceipt = Readonly<{
  operationId: string;
  commandType: string;
  targetId: string;
  resultingVersion: number;
  idempotencyStatus: "created" | "replayed";
  committedAt: string;
}>;

type LifecycleCommandResult = Readonly<{
  threadId: string;
  receipt: LifecycleCommandReceipt;
}>;

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  enabled: boolean;
  now: () => Date;
  createId: () => string;
}>;

const commands = {
  archive: "private_thread.archive",
  reopen: "private_thread.reopen",
  reset: "private_thread.reset_continuity",
} as const;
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

function requestFingerprint(
  command: keyof typeof commands,
  threadId: string,
  input: LifecycleTransitionInput | ResetContinuityInput,
) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        command,
        threadId,
        expectedThreadVersion: input.expectedThreadVersion,
        ...(command === "reset"
          ? {
              effectPreviewVersion: (input as ResetContinuityInput)
                .effectPreviewVersion,
              expectedContinuityEpoch: (input as ResetContinuityInput)
                .expectedContinuityEpoch,
            }
          : {}),
        expectedEligibilityEpoch: input.expectedEligibilityEpoch,
      }),
      "utf8",
    )
    .digest("hex");
}

function validInput(
  command: keyof typeof commands,
  threadId: string,
  input: LifecycleTransitionInput | ResetContinuityInput,
  idempotencyKey: string,
) {
  return (
    uuidPattern.test(threadId) &&
    Number.isInteger(input.expectedThreadVersion) &&
    input.expectedThreadVersion > 0 &&
    Number.isInteger(input.expectedEligibilityEpoch) &&
    input.expectedEligibilityEpoch > 0 &&
    (command !== "reset" ||
      ((input as ResetContinuityInput).effectPreviewVersion ===
        privateResetContinuityPreviewVersion &&
        Number.isInteger(
          (input as ResetContinuityInput).expectedContinuityEpoch,
        ) &&
        (input as ResetContinuityInput).expectedContinuityEpoch > 0)) &&
    /^[A-Za-z0-9_-]{8,128}$/.test(idempotencyKey)
  );
}

export function createPrivateConversationLifecycleTransitionService(
  options: Options,
) {
  async function replayReceipt(
    database: Database,
    ownerUserId: string,
    commandType: (typeof commands)[keyof typeof commands],
    idempotencyKey: string,
    fingerprint: string,
  ): Promise<LifecycleCommandResult | null> {
    const [receipt] = await database
      .select()
      .from(operationReceipts)
      .where(
        and(
          eq(operationReceipts.fixtureNamespace, options.fixtureNamespace),
          eq(operationReceipts.actorUserId, ownerUserId),
          eq(operationReceipts.commandType, commandType),
          eq(operationReceipts.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);

    if (!receipt) return null;
    if (receipt.requestFingerprint !== fingerprint) {
      throw new ApplicationError("duplicate_mismatch");
    }
    return {
      threadId: receipt.targetId,
      receipt: {
        operationId: receipt.id,
        commandType: receipt.commandType,
        targetId: receipt.targetId,
        resultingVersion: receipt.resultingVersion,
        idempotencyStatus: "replayed",
        committedAt: receipt.committedAt.toISOString(),
      },
    };
  }

  async function transitionConversation(
    ownerUserId: string,
    threadId: string,
    input: LifecycleTransitionInput | ResetContinuityInput,
    idempotencyKey: string,
    transition: keyof typeof commands,
  ): Promise<LifecycleCommandResult> {
    if (!options.enabled) throw new ApplicationError("forbidden");
    if (!validInput(transition, threadId, input, idempotencyKey)) {
      throw new ApplicationError("invalid_request");
    }

    const commandType = commands[transition];
    const fingerprint = requestFingerprint(transition, threadId, input);
    const initialReplay = await replayReceipt(
      options.database,
      ownerUserId,
      commandType,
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

        const replay = await replayReceipt(
          transaction,
          ownerUserId,
          commandType,
          idempotencyKey,
          fingerprint,
        );
        if (replay) return replay;

        await transaction.execute(sql`
          select authority.thread_id
          from private_thread_context_authorities as authority
          where authority.thread_id = ${threadId}
            and authority.owner_user_id = ${ownerUserId}
            and authority.fixture_namespace = ${options.fixtureNamespace}
          for update
        `);
        const [current] = await transaction
          .select({
            purpose: privateThreads.purpose,
            status: privateThreads.status,
            threadVersion: privateThreads.version,
            currentContextSegmentId:
              privateThreadContextAuthorities.currentContextSegmentId,
            continuityEpoch: privateThreadContextAuthorities.continuityEpoch,
            eligibilityEpoch: privateThreadContextAuthorities.eligibilityEpoch,
            authorityVersion: privateThreadContextAuthorities.authorityVersion,
            lifecycleVersion: privateThreadContextAuthorities.lifecycleVersion,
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
        const requiredStatus = transition === "reopen" ? "archived" : "active";
        if (
          current.status !== requiredStatus ||
          current.threadVersion !== input.expectedThreadVersion ||
          current.eligibilityEpoch !== input.expectedEligibilityEpoch ||
          (transition === "reset" &&
            current.continuityEpoch !==
              (input as ResetContinuityInput).expectedContinuityEpoch)
        ) {
          throw new ApplicationError("stale_version", {
            currentVersion: current.threadVersion,
            currentState: current.status,
          });
        }
        if (
          current.threadVersion >= Number.MAX_SAFE_INTEGER ||
          current.eligibilityEpoch >= Number.MAX_SAFE_INTEGER ||
          current.authorityVersion >= Number.MAX_SAFE_INTEGER ||
          current.lifecycleVersion >= Number.MAX_SAFE_INTEGER ||
          ((transition === "reopen" || transition === "reset") &&
            current.continuityEpoch >= Number.MAX_SAFE_INTEGER)
        ) {
          throw new ApplicationError("conflict");
        }

        if (transition === "reopen") {
          const [active] = await transaction
            .select({ id: privateThreads.id })
            .from(privateThreads)
            .where(
              and(
                eq(privateThreads.ownerUserId, ownerUserId),
                eq(privateThreads.fixtureNamespace, options.fixtureNamespace),
                eq(privateThreads.purpose, current.purpose),
                eq(privateThreads.status, "active"),
              ),
            )
            .limit(1);
          if (active) throw new ApplicationError("conflict");
        }

        const currentTime = options.now();
        const operationId = options.createId();
        const resultingThreadVersion = current.threadVersion + 1;

        if (transition === "reset") {
          await insertReceipt(
            transaction,
            ownerUserId,
            operationId,
            commandType,
            idempotencyKey,
            fingerprint,
            threadId,
            resultingThreadVersion,
            currentTime,
          );
          await applyReset(
            transaction,
            ownerUserId,
            threadId,
            current,
            currentTime,
          );
        } else if (transition === "archive") {
          await applyArchive(
            transaction,
            ownerUserId,
            threadId,
            current,
            currentTime,
          );
        } else {
          await applyReopen(
            transaction,
            ownerUserId,
            threadId,
            current,
            currentTime,
          );
        }

        if (transition !== "reset") {
          await insertReceipt(
            transaction,
            ownerUserId,
            operationId,
            commandType,
            idempotencyKey,
            fingerprint,
            threadId,
            resultingThreadVersion,
            currentTime,
          );
        }
        return {
          threadId,
          receipt: {
            operationId,
            commandType,
            targetId: threadId,
            resultingVersion: resultingThreadVersion,
            idempotencyStatus: "created" as const,
            committedAt: currentTime.toISOString(),
          },
        };
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const replay = await replayReceipt(
        options.database,
        ownerUserId,
        commandType,
        idempotencyKey,
        fingerprint,
      );
      if (replay) return replay;
      throw new ApplicationError("conflict", { cause: error });
    }
  }

  type CurrentAuthority = Readonly<{
    threadVersion: number;
    currentContextSegmentId: string;
    continuityEpoch: number;
    eligibilityEpoch: number;
    authorityVersion: number;
    lifecycleVersion: number;
  }>;

  function insertReceipt(
    transaction: Transaction,
    ownerUserId: string,
    operationId: string,
    commandType: (typeof commands)[keyof typeof commands],
    idempotencyKey: string,
    requestFingerprint: string,
    threadId: string,
    resultingVersion: number,
    committedAt: Date,
  ) {
    return transaction.insert(operationReceipts).values({
      id: operationId,
      actorUserId: ownerUserId,
      commandType,
      idempotencyKey,
      requestFingerprint,
      targetId: threadId,
      resultingVersion,
      committedAt,
      fixtureNamespace: options.fixtureNamespace,
    });
  }

  async function applyArchive(
    transaction: Transaction,
    ownerUserId: string,
    threadId: string,
    current: CurrentAuthority,
    currentTime: Date,
  ) {
    const [archived] = await transaction
      .update(privateThreads)
      .set({
        status: "archived",
        version: current.threadVersion + 1,
        updatedAt: currentTime,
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
    if (!archived) throw new ApplicationError("stale_version");

    const [authority] = await transaction
      .update(privateThreadContextAuthorities)
      .set({
        eligibilityEpoch: current.eligibilityEpoch + 1,
        authorityVersion: current.authorityVersion + 1,
        lifecycleVersion: current.lifecycleVersion + 1,
        updatedAt: currentTime,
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
            privateThreadContextAuthorities.eligibilityEpoch,
            current.eligibilityEpoch,
          ),
          eq(
            privateThreadContextAuthorities.lifecycleVersion,
            current.lifecycleVersion,
          ),
        ),
      )
      .returning({ threadId: privateThreadContextAuthorities.threadId });
    if (!authority) throw new ApplicationError("stale_version");
  }

  async function applyReopen(
    transaction: Transaction,
    ownerUserId: string,
    threadId: string,
    current: CurrentAuthority,
    currentTime: Date,
  ) {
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

    await transaction.insert(privateContextSegments).values({
      id: contextSegmentId,
      threadId,
      ownerUserId,
      segmentOrdinal: nextContinuityEpoch,
      provenance: "new_write",
      createdAt: currentTime,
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
        updatedAt: currentTime,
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
            current.currentContextSegmentId,
          ),
          eq(
            privateThreadContextAuthorities.continuityEpoch,
            current.continuityEpoch,
          ),
          eq(
            privateThreadContextAuthorities.eligibilityEpoch,
            current.eligibilityEpoch,
          ),
        ),
      )
      .returning({ threadId: privateThreadContextAuthorities.threadId });
    if (!authority) throw new ApplicationError("stale_version");

    const [reopened] = await transaction
      .update(privateThreads)
      .set({
        status: "active",
        version: current.threadVersion + 1,
        updatedAt: currentTime,
      })
      .where(
        and(
          eq(privateThreads.id, threadId),
          eq(privateThreads.ownerUserId, ownerUserId),
          eq(privateThreads.fixtureNamespace, options.fixtureNamespace),
          eq(privateThreads.status, "archived"),
          eq(privateThreads.version, current.threadVersion),
        ),
      )
      .returning({ id: privateThreads.id });
    if (!reopened) throw new ApplicationError("stale_version");
  }

  async function applyReset(
    transaction: Transaction,
    ownerUserId: string,
    threadId: string,
    current: CurrentAuthority,
    currentTime: Date,
  ) {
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

    await transaction.insert(privateContextSegments).values({
      id: contextSegmentId,
      threadId,
      ownerUserId,
      segmentOrdinal: nextContinuityEpoch,
      provenance: "new_write",
      createdAt: currentTime,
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
        updatedAt: currentTime,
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
            current.currentContextSegmentId,
          ),
          eq(
            privateThreadContextAuthorities.continuityEpoch,
            current.continuityEpoch,
          ),
          eq(
            privateThreadContextAuthorities.eligibilityEpoch,
            current.eligibilityEpoch,
          ),
        ),
      )
      .returning({ threadId: privateThreadContextAuthorities.threadId });
    if (!authority) throw new ApplicationError("stale_version");

    const [reset] = await transaction
      .update(privateThreads)
      .set({
        version: current.threadVersion + 1,
        updatedAt: currentTime,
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
    if (!reset) throw new ApplicationError("stale_version");
  }

  function archiveConversation(
    ownerUserId: string,
    threadId: string,
    input: LifecycleTransitionInput,
    idempotencyKey: string,
  ) {
    return transitionConversation(
      ownerUserId,
      threadId,
      input,
      idempotencyKey,
      "archive",
    );
  }

  function reopenConversation(
    ownerUserId: string,
    threadId: string,
    input: LifecycleTransitionInput,
    idempotencyKey: string,
  ) {
    return transitionConversation(
      ownerUserId,
      threadId,
      input,
      idempotencyKey,
      "reopen",
    );
  }

  function resetContinuity(
    ownerUserId: string,
    threadId: string,
    input: ResetContinuityInput,
    idempotencyKey: string,
  ) {
    return transitionConversation(
      ownerUserId,
      threadId,
      input,
      idempotencyKey,
      "reset",
    );
  }

  return { archiveConversation, reopenConversation, resetContinuity };
}
