import { and, eq } from "drizzle-orm";

import { privateConversationOperationAuthorityContract } from "@/server/ai/contracts/private-conversation-operation-authority";
import type { EmorapyDatabase } from "@/server/data/database";
import { privateModelRuns } from "@/server/data/schema/private";
import {
  loadPrivateContextAuthorityUsing,
  type PrivateContextAuthorityReadInput,
} from "@/server/domain/private/private-context-authority-read-model";
import { reconcilePrivateContextAuthority } from "@/server/domain/private/private-context-authority";
import {
  loadPrivateContinuityDecisionUsing,
  type PrivateContinuityDecisionReadResult,
} from "@/server/domain/private/private-continuity-decision-read-model";

export type PrivateConversationModelInputAuthorityReadInput =
  PrivateContextAuthorityReadInput &
    Readonly<{
      operationId: string;
      sourceMessageId: string;
    }>;

export type PrivateConversationModelInputAuthoritySnapshot = Readonly<{
  operation: Readonly<{
    id: string;
    ownerUserId: string;
    threadId: string;
    sourceMessageId: string;
    taskId: "AI-PRI-CONVERSE-001";
    taskVersion: "3.0.0";
    status: "withheld";
    failureKind: "pending_execution";
    fixtureNamespace: string;
  }>;
  contextAuthority: Awaited<
    ReturnType<typeof loadPrivateContextAuthorityUsing>
  >;
  continuityDecision: PrivateContinuityDecisionReadResult;
}>;

export async function readPrivateConversationModelInputAuthorityUsing(
  database: EmorapyDatabase,
  input: PrivateConversationModelInputAuthorityReadInput,
): Promise<PrivateConversationModelInputAuthoritySnapshot> {
  return database.transaction(
    async (transaction) => {
      const taskConfiguration =
        privateConversationOperationAuthorityContract.taskConfiguration;
      const [operation] = await transaction
        .select({
          id: privateModelRuns.id,
          ownerUserId: privateModelRuns.ownerUserId,
          threadId: privateModelRuns.threadId,
          sourceMessageId: privateModelRuns.sourceMessageId,
          taskId: privateModelRuns.taskId,
          taskVersion: privateModelRuns.taskVersion,
          status: privateModelRuns.status,
          failureKind: privateModelRuns.failureKind,
          fixtureNamespace: privateModelRuns.fixtureNamespace,
        })
        .from(privateModelRuns)
        .where(
          and(
            eq(privateModelRuns.id, input.operationId),
            eq(privateModelRuns.ownerUserId, input.ownerUserId),
            eq(privateModelRuns.threadId, input.threadId),
            eq(privateModelRuns.sourceMessageId, input.sourceMessageId),
            eq(
              privateModelRuns.taskId,
              privateConversationOperationAuthorityContract.taskId,
            ),
            eq(privateModelRuns.taskVersion, taskConfiguration.taskVersion),
            eq(privateModelRuns.status, "withheld"),
            eq(privateModelRuns.failureKind, "pending_execution"),
            eq(privateModelRuns.fixtureNamespace, input.fixtureNamespace),
          ),
        )
        .limit(1);
      if (
        !operation ||
        operation.taskId !==
          privateConversationOperationAuthorityContract.taskId ||
        operation.taskVersion !== taskConfiguration.taskVersion ||
        operation.status !== "withheld" ||
        operation.failureKind !== "pending_execution"
      ) {
        throw new Error(
          "Private Model Input operation authority is unavailable.",
        );
      }
      const operationAuthority = Object.freeze({
        id: operation.id,
        ownerUserId: operation.ownerUserId,
        threadId: operation.threadId,
        sourceMessageId: operation.sourceMessageId,
        taskId: privateConversationOperationAuthorityContract.taskId,
        taskVersion: taskConfiguration.taskVersion,
        status: "withheld" as const,
        failureKind: "pending_execution" as const,
        fixtureNamespace: operation.fixtureNamespace,
      });
      const contextAuthority = await loadPrivateContextAuthorityUsing(
        transaction,
        input,
      );
      reconcilePrivateContextAuthority(contextAuthority);
      const continuityDecision = await loadPrivateContinuityDecisionUsing(
        transaction,
        input,
      );
      return Object.freeze({
        operation: operationAuthority,
        contextAuthority,
        continuityDecision,
      });
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
