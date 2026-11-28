import { createHash } from "node:crypto";

import { and, eq, inArray, or, sql } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  privateMessages,
  privateModelMessageDependencies,
  privateModelRuns,
  privateThreadContextAuthorities,
} from "@/server/data/schema/private";
import { operationReceipts } from "@/server/data/schema/relationship";
import { invalidateLivingMemoryDependentsForSourceMutationUsing } from "@/server/domain/living-memory/living-memory-source-mutation";
import { ApplicationError } from "@/shared/contracts/application-error";
import { privateFutureUseWithdrawalEffectPreviewVersion } from "@/shared/contracts/private-conversation";

export { privateFutureUseWithdrawalEffectPreviewVersion } from "@/shared/contracts/private-conversation";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type Database = EmorapyDatabase | Transaction;

export const privateFutureUseWithdrawalCommand =
  "private_message.withdraw_future_use" as const;

export type WithdrawPrivateMessageFutureUseInput = Readonly<{
  effectPreviewVersion: typeof privateFutureUseWithdrawalEffectPreviewVersion;
  expectedThreadId: string;
  expectedMessageVersion: number;
  expectedFutureModelUseState: "eligible";
  expectedFutureModelUseVersion: number;
  expectedEligibilityEpoch: number;
}>;

type WithdrawalResult = Readonly<{
  threadId: string;
  messageId: string;
  futureModelUseState: "withdrawn";
  futureModelUseVersion: number;
  dependentRunCount: number;
  dependentOutputCount: number;
  receipt: Readonly<{
    operationId: string;
    commandType: typeof privateFutureUseWithdrawalCommand;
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

function validPositiveVersion(value: number) {
  return Number.isSafeInteger(value) && value > 0;
}

function isUniqueViolation(error: unknown) {
  let currentError = error;
  for (let depth = 0; depth < 3; depth += 1) {
    if (typeof currentError !== "object" || currentError === null) return false;
    if ("code" in currentError && currentError.code === "23505") return true;
    currentError = "cause" in currentError ? currentError.cause : undefined;
  }
  return false;
}

function fingerprint(
  messageId: string,
  input: WithdrawPrivateMessageFutureUseInput,
) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        command: privateFutureUseWithdrawalCommand,
        messageId,
        ...input,
      }),
      "utf8",
    )
    .digest("hex");
}

function validInput(
  messageId: string,
  input: WithdrawPrivateMessageFutureUseInput,
  idempotencyKey: string,
) {
  return (
    uuidPattern.test(messageId) &&
    uuidPattern.test(input.expectedThreadId) &&
    input.effectPreviewVersion ===
      privateFutureUseWithdrawalEffectPreviewVersion &&
    input.expectedFutureModelUseState === "eligible" &&
    validPositiveVersion(input.expectedMessageVersion) &&
    validPositiveVersion(input.expectedFutureModelUseVersion) &&
    validPositiveVersion(input.expectedEligibilityEpoch) &&
    /^[A-Za-z0-9_-]{8,128}$/.test(idempotencyKey)
  );
}

export function createPrivateMessageFutureUseWithdrawalService(
  options: Options,
) {
  async function dependencyClosure(
    database: Database,
    ownerUserId: string,
    threadId: string,
    messageId: string,
    messageVersion: number,
  ) {
    const rows = await database
      .select({ id: privateModelRuns.id })
      .from(privateModelRuns)
      .leftJoin(
        privateModelMessageDependencies,
        eq(privateModelMessageDependencies.runId, privateModelRuns.id),
      )
      .where(
        and(
          eq(privateModelRuns.ownerUserId, ownerUserId),
          eq(privateModelRuns.threadId, threadId),
          eq(privateModelRuns.fixtureNamespace, options.fixtureNamespace),
          or(
            eq(privateModelRuns.sourceMessageId, messageId),
            and(
              eq(privateModelMessageDependencies.messageId, messageId),
              eq(
                privateModelMessageDependencies.messageVersion,
                messageVersion,
              ),
            ),
          ),
        ),
      );
    const runIds = [...new Set(rows.map(({ id }) => id))];
    const outputs =
      runIds.length === 0
        ? []
        : await database
            .select({
              id: privateMessages.id,
              futureModelUseState: privateMessages.futureModelUseState,
            })
            .from(privateMessages)
            .where(
              and(
                eq(privateMessages.ownerUserId, ownerUserId),
                eq(privateMessages.threadId, threadId),
                eq(privateMessages.fixtureNamespace, options.fixtureNamespace),
                inArray(privateMessages.modelRunId, runIds),
              ),
            );
    if (outputs.some((output) => output.futureModelUseState === "eligible")) {
      throw new ApplicationError("conflict");
    }
    return {
      dependentRunCount: runIds.length,
      dependentOutputCount: outputs.length,
    };
  }

  async function replayReceipt(
    database: Database,
    ownerUserId: string,
    idempotencyKey: string,
    requestFingerprint: string,
  ): Promise<WithdrawalResult | null> {
    const [receipt] = await database
      .select()
      .from(operationReceipts)
      .where(
        and(
          eq(operationReceipts.fixtureNamespace, options.fixtureNamespace),
          eq(operationReceipts.actorUserId, ownerUserId),
          eq(operationReceipts.commandType, privateFutureUseWithdrawalCommand),
          eq(operationReceipts.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);
    if (!receipt) return null;
    if (receipt.requestFingerprint !== requestFingerprint) {
      throw new ApplicationError("duplicate_mismatch");
    }
    const [message] = await database
      .select({
        id: privateMessages.id,
        threadId: privateMessages.threadId,
        version: privateMessages.version,
        futureModelUseState: privateMessages.futureModelUseState,
        futureModelUseVersion: privateMessages.futureModelUseVersion,
      })
      .from(privateMessages)
      .where(
        and(
          eq(privateMessages.id, receipt.targetId),
          eq(privateMessages.ownerUserId, ownerUserId),
          eq(privateMessages.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .limit(1);
    if (
      !message ||
      message.futureModelUseState !== "withdrawn" ||
      message.futureModelUseVersion !== receipt.resultingVersion
    ) {
      throw new ApplicationError("conflict");
    }
    const closure = await dependencyClosure(
      database,
      ownerUserId,
      message.threadId,
      message.id,
      message.version,
    );
    return {
      threadId: message.threadId,
      messageId: message.id,
      futureModelUseState: "withdrawn",
      futureModelUseVersion: message.futureModelUseVersion,
      ...closure,
      receipt: {
        operationId: receipt.id,
        commandType: privateFutureUseWithdrawalCommand,
        targetId: receipt.targetId,
        resultingVersion: receipt.resultingVersion,
        idempotencyStatus: "replayed",
        committedAt: receipt.committedAt.toISOString(),
      },
    };
  }

  async function withdrawFutureUse(
    ownerUserId: string,
    messageId: string,
    input: WithdrawPrivateMessageFutureUseInput,
    idempotencyKey: string,
  ): Promise<WithdrawalResult> {
    if (!options.enabled) throw new ApplicationError("forbidden");
    if (!validInput(messageId, input, idempotencyKey)) {
      throw new ApplicationError("invalid_request");
    }
    const requestFingerprint = fingerprint(messageId, input);
    const initialReplay = await replayReceipt(
      options.database,
      ownerUserId,
      idempotencyKey,
      requestFingerprint,
    );
    if (initialReplay) return initialReplay;

    try {
      return await options.database.transaction(async (transaction) => {
        await transaction.execute(sql`
          select thread.id
          from private_threads as thread
          where thread.id = ${input.expectedThreadId}
            and thread.owner_user_id = ${ownerUserId}
            and thread.fixture_namespace = ${options.fixtureNamespace}
          for update
        `);
        await transaction.execute(sql`
          select authority.thread_id
          from private_thread_context_authorities as authority
          where authority.thread_id = ${input.expectedThreadId}
            and authority.owner_user_id = ${ownerUserId}
            and authority.fixture_namespace = ${options.fixtureNamespace}
          for update
        `);
        await transaction.execute(sql`
          select message.id
          from private_messages as message
          where message.id = ${messageId}
            and message.owner_user_id = ${ownerUserId}
            and message.fixture_namespace = ${options.fixtureNamespace}
          for update
        `);
        const replay = await replayReceipt(
          transaction,
          ownerUserId,
          idempotencyKey,
          requestFingerprint,
        );
        if (replay) return replay;

        const [current] = await transaction
          .select({
            threadId: privateMessages.threadId,
            messageVersion: privateMessages.version,
            status: privateMessages.status,
            futureModelUseState: privateMessages.futureModelUseState,
            futureModelUseVersion: privateMessages.futureModelUseVersion,
            content: privateMessages.content,
            eligibilityEpoch: privateThreadContextAuthorities.eligibilityEpoch,
            authorityVersion: privateThreadContextAuthorities.authorityVersion,
          })
          .from(privateMessages)
          .innerJoin(
            privateThreadContextAuthorities,
            and(
              eq(
                privateThreadContextAuthorities.threadId,
                privateMessages.threadId,
              ),
              eq(
                privateThreadContextAuthorities.ownerUserId,
                privateMessages.ownerUserId,
              ),
              eq(
                privateThreadContextAuthorities.fixtureNamespace,
                privateMessages.fixtureNamespace,
              ),
            ),
          )
          .where(
            and(
              eq(privateMessages.id, messageId),
              eq(privateMessages.ownerUserId, ownerUserId),
              eq(privateMessages.fixtureNamespace, options.fixtureNamespace),
            ),
          )
          .limit(1);
        if (!current) throw new ApplicationError("not_found");
        if (
          current.threadId !== input.expectedThreadId ||
          current.status !== "committed" ||
          current.messageVersion !== input.expectedMessageVersion ||
          current.futureModelUseState !== input.expectedFutureModelUseState ||
          current.futureModelUseVersion !==
            input.expectedFutureModelUseVersion ||
          current.eligibilityEpoch !== input.expectedEligibilityEpoch
        ) {
          throw new ApplicationError("stale_version", {
            currentVersion: current.messageVersion,
            currentState: current.futureModelUseState,
          });
        }
        if (
          current.futureModelUseVersion >= Number.MAX_SAFE_INTEGER ||
          current.eligibilityEpoch >= Number.MAX_SAFE_INTEGER ||
          current.authorityVersion >= Number.MAX_SAFE_INTEGER
        ) {
          throw new ApplicationError("conflict");
        }
        const closure = await dependencyClosure(
          transaction,
          ownerUserId,
          current.threadId,
          messageId,
          current.messageVersion,
        );
        const committedAt = options.now();
        const operationId = options.createId();
        const resultingVersion = current.futureModelUseVersion + 1;
        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId: ownerUserId,
          commandType: privateFutureUseWithdrawalCommand,
          idempotencyKey,
          requestFingerprint,
          targetId: messageId,
          resultingVersion,
          committedAt,
          fixtureNamespace: options.fixtureNamespace,
        });
        const [message] = await transaction
          .update(privateMessages)
          .set({
            futureModelUseState: "withdrawn",
            futureModelUseVersion: resultingVersion,
          })
          .where(
            and(
              eq(privateMessages.id, messageId),
              eq(privateMessages.ownerUserId, ownerUserId),
              eq(privateMessages.threadId, current.threadId),
              eq(privateMessages.fixtureNamespace, options.fixtureNamespace),
              eq(privateMessages.status, "committed"),
              eq(privateMessages.version, current.messageVersion),
              eq(privateMessages.futureModelUseState, "eligible"),
              eq(
                privateMessages.futureModelUseVersion,
                current.futureModelUseVersion,
              ),
            ),
          )
          .returning({ id: privateMessages.id });
        if (!message) throw new ApplicationError("stale_version");
        const [authority] = await transaction
          .update(privateThreadContextAuthorities)
          .set({
            eligibilityEpoch: current.eligibilityEpoch + 1,
            authorityVersion: current.authorityVersion + 1,
            updatedAt: committedAt,
          })
          .where(
            and(
              eq(privateThreadContextAuthorities.threadId, current.threadId),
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
                privateThreadContextAuthorities.authorityVersion,
                current.authorityVersion,
              ),
            ),
          )
          .returning({ threadId: privateThreadContextAuthorities.threadId });
        if (!authority) throw new ApplicationError("stale_version");
        await invalidateLivingMemoryDependentsForSourceMutationUsing(
          transaction,
          {
            fixtureNamespace: options.fixtureNamespace,
            now: () => committedAt,
            createId: options.createId,
            recordEmptyMutation: false,
          },
          ownerUserId,
          {
            sourceKind: "private_message",
            sourceId: messageId,
            previousVersion: current.messageVersion,
            previousContentHash: createHash("sha256")
              .update(current.content, "utf8")
              .digest("hex"),
            mutation: "withdrawn",
            idempotencyKey: operationId,
          },
        );
        return {
          threadId: current.threadId,
          messageId,
          futureModelUseState: "withdrawn" as const,
          futureModelUseVersion: resultingVersion,
          ...closure,
          receipt: {
            operationId,
            commandType: privateFutureUseWithdrawalCommand,
            targetId: messageId,
            resultingVersion,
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
        requestFingerprint,
      );
      if (replay) return replay;
      throw new ApplicationError("conflict", { cause: error });
    }
  }

  return { withdrawFutureUse };
}
