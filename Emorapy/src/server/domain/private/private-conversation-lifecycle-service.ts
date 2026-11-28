import { createHash } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import { privateThreads } from "@/server/data/schema/private";
import { operationReceipts } from "@/server/data/schema/relationship";
import { ApplicationError } from "@/shared/contracts/application-error";
type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type Database = EmorapyDatabase | Transaction;

type StartNewConversationInput = Readonly<{
  expectedActiveThreadId: string;
  expectedActiveThreadVersion: number;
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

const startNewConversationCommand = "private_thread.new_conversation";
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

function requestFingerprint(input: StartNewConversationInput) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        command: "new_conversation",
        expectedActiveThreadId: input.expectedActiveThreadId,
        expectedActiveThreadVersion: input.expectedActiveThreadVersion,
      }),
      "utf8",
    )
    .digest("hex");
}

export function createPrivateConversationLifecycleService(options: Options) {
  async function replayReceipt(
    database: Database,
    ownerUserId: string,
    commandType: string,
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

  async function startNewConversation(
    ownerUserId: string,
    input: StartNewConversationInput,
    idempotencyKey: string,
  ): Promise<LifecycleCommandResult> {
    if (!options.enabled) throw new ApplicationError("forbidden");
    if (
      !uuidPattern.test(input.expectedActiveThreadId) ||
      !Number.isInteger(input.expectedActiveThreadVersion) ||
      input.expectedActiveThreadVersion < 1 ||
      !/^[A-Za-z0-9_-]{8,128}$/.test(idempotencyKey)
    ) {
      throw new ApplicationError("invalid_request");
    }

    const fingerprint = requestFingerprint(input);
    const initialReplay = await replayReceipt(
      options.database,
      ownerUserId,
      startNewConversationCommand,
      idempotencyKey,
      fingerprint,
    );
    if (initialReplay) return initialReplay;

    try {
      return await options.database.transaction(async (transaction) => {
        await transaction.execute(sql`
          select id
          from private_threads
          where id = ${input.expectedActiveThreadId}
            and owner_user_id = ${ownerUserId}
            and fixture_namespace = ${options.fixtureNamespace}
          for update
        `);

        const replay = await replayReceipt(
          transaction,
          ownerUserId,
          startNewConversationCommand,
          idempotencyKey,
          fingerprint,
        );
        if (replay) return replay;

        const [currentThread] = await transaction
          .select({
            id: privateThreads.id,
            purpose: privateThreads.purpose,
            status: privateThreads.status,
            version: privateThreads.version,
          })
          .from(privateThreads)
          .where(
            and(
              eq(privateThreads.id, input.expectedActiveThreadId),
              eq(privateThreads.ownerUserId, ownerUserId),
              eq(privateThreads.fixtureNamespace, options.fixtureNamespace),
            ),
          )
          .limit(1);

        if (!currentThread) throw new ApplicationError("not_found");
        if (
          currentThread.status !== "active" ||
          currentThread.version !== input.expectedActiveThreadVersion
        ) {
          throw new ApplicationError("stale_version", {
            currentVersion: currentThread.version,
            currentState: currentThread.status,
          });
        }

        const currentTime = options.now();
        const [archived] = await transaction
          .update(privateThreads)
          .set({
            status: "archived",
            version: currentThread.version + 1,
            updatedAt: currentTime,
          })
          .where(
            and(
              eq(privateThreads.id, currentThread.id),
              eq(privateThreads.ownerUserId, ownerUserId),
              eq(privateThreads.fixtureNamespace, options.fixtureNamespace),
              eq(privateThreads.status, "active"),
              eq(privateThreads.version, currentThread.version),
            ),
          )
          .returning({ id: privateThreads.id });
        if (!archived) throw new ApplicationError("stale_version");

        const threadId = options.createId();
        const operationId = options.createId();
        await transaction.insert(privateThreads).values({
          id: threadId,
          ownerUserId,
          purpose: currentThread.purpose,
          status: "active",
          createdAt: currentTime,
          updatedAt: currentTime,
          version: 1,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId: ownerUserId,
          commandType: startNewConversationCommand,
          idempotencyKey,
          requestFingerprint: fingerprint,
          targetId: threadId,
          resultingVersion: 1,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });

        return {
          threadId,
          receipt: {
            operationId,
            commandType: startNewConversationCommand,
            targetId: threadId,
            resultingVersion: 1,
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
        startNewConversationCommand,
        idempotencyKey,
        fingerprint,
      );
      if (replay) return replay;
      throw new ApplicationError("conflict", { cause: error });
    }
  }

  return { startNewConversation };
}
