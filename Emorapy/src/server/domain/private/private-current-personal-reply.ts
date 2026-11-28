import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import type { EmorapyDatabase } from "@/server/data/database";
import type { z } from "zod";
import type { personalTodoReplySelectionSchema } from "@/shared/contracts/personal-chat-todo";
import {
  privateMessages,
  privateModelRuns,
  privateRuntimeOperations,
  privateRuntimePublications,
  privateThreadContextAuthorities,
  privateThreads,
} from "@/server/data/schema";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
export type PersonalReplySelection = z.infer<
  typeof personalTodoReplySelectionSchema
>;

export async function readCurrentPersonalReplyUsing(
  database: EmorapyDatabase | Transaction,
  namespace: string,
  input: PersonalReplySelection & { principalId: string },
  purpose: "avatar" | "avatar-live" | "todo" | "interview",
  lock = false,
) {
  const thread = privateThreads;
  const authority = privateThreadContextAuthorities;
  const receipt = privateRuntimePublications;
  const output = privateMessages;
  const run = privateModelRuns;
  const operation = privateRuntimeOperations;
  const trigger = alias(privateMessages, "current_personal_reply_trigger");

  // Read the committed publication and current authority in one database snapshot.
  const eligible = database
    .select({
      id: output.id,
      content: output.content,
      sourceContent: trigger.content,
      receiptId: receipt.receiptId,
      todoAction: output.personalTodoAction,
    })
    .from(thread)
    .innerJoin(authority, eq(authority.threadId, thread.id))
    .innerJoin(output, eq(output.id, input.messageId))
    .innerJoin(receipt, eq(receipt.outputMessageId, output.id))
    .innerJoin(run, eq(run.id, receipt.runId))
    .innerJoin(operation, eq(operation.operationId, run.id))
    .innerJoin(trigger, eq(trigger.id, run.sourceMessageId))
    .where(
      and(
        eq(thread.id, input.threadId),
        ...[thread, authority, output, receipt, run, operation, trigger].map(
          (row) =>
            and(
              eq(row.fixtureNamespace, namespace),
              eq(row.ownerUserId, input.principalId),
            ),
        ),
        ...[output, receipt, run, operation, trigger].map((row) =>
          eq(row.threadId, thread.id),
        ),
        eq(thread.status, "active"),
        eq(thread.version, input.threadVersion),
        eq(authority.currentContextSegmentId, input.segmentId),
        eq(authority.contextMode, "ordinary"),
        ...[output, receipt, operation, trigger].map((row) =>
          eq(row.contextSegmentId, authority.currentContextSegmentId),
        ),
        eq(output.continuityEpoch, authority.continuityEpoch),
        eq(trigger.continuityEpoch, authority.continuityEpoch),
        eq(output.authorType, "private_ai"),
        eq(output.status, "committed"),
        eq(output.version, input.messageVersion),
        eq(output.modelRunId, run.id),
        isNull(output.personalChatModule),
        // The publication allocates this sequence and increments the thread version.
        sql`${output.threadSequence} = ${thread.version} - 1`,
        eq(receipt.state, "published"),
        eq(receipt.outputRevision, BigInt(input.messageVersion)),
        sql`${receipt.outputSeq} = ${output.threadSequence}`,
        sql`${receipt.epoch} = ${authority.continuityEpoch}`,
        eq(receipt.epoch, operation.epoch),
        eq(receipt.runtimeRevision, operation.runtimeRevision),
        sql`${receipt.trigger}->>'sourceId' = ${trigger.id}::text`,
        eq(receipt.sourceManifestDigest, run.inputManifestHash),
        eq(run.taskId, "AI-PRI-CONVERSE-001"),
        eq(run.status, "validated"),
        eq(operation.state, "completed"),
        eq(operation.sourceMessageId, trigger.id),
        sql`${operation.eligibilityRevision} = ${authority.eligibilityEpoch}`,
        eq(trigger.authorType, "human"),
        eq(trigger.status, "committed"),
        eq(trigger.futureModelUseState, "eligible"),
        eq(trigger.triggerOrdinal, output.replyToTriggerOrdinal),
        sql`${operation.triggerEligibilityRevision} = ${trigger.futureModelUseVersion}`,
        purpose === "todo" ? isNotNull(output.personalTodoAction) : undefined,
        purpose !== "avatar"
          ? and(
              eq(trigger.triggerOrdinal, authority.lastTriggerOrdinal),
              sql`${operation.triggerSeq} = ${trigger.threadSequence}`,
              sql`${operation.triggerRevision} = ${trigger.version}`,
              sql`${receipt.trigger}->>'revision' = ${trigger.version}::text`,
              sql`${operation.membershipRevision} = ${authority.lifecycleVersion}`,
              sql`${operation.authorityVersion} = ${authority.authorityVersion}`,
              sql`${operation.correctionVersion} = ${authority.correctionVersion}`,
              sql`${operation.safetyVersion} = ${authority.safetyVersion}`,
              sql`${operation.contextModeVersion} = ${authority.contextModeVersion}`,
            )
          : undefined,
      ),
    )
    .limit(1);

  const [reply] = await (lock
    ? eligible.for("update", {
        of: [authority, output, receipt, run, operation, trigger],
      })
    : eligible);
  return reply;
}
