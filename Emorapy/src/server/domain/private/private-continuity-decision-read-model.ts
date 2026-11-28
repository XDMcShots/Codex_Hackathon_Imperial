import { and, eq } from "drizzle-orm";

import { privateConversationOperationAuthorityContract } from "@/server/ai/contracts/private-conversation-operation-authority";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  privateContinuityEligibilityDecisions,
  privateMessages,
  privateModelRuns,
  privateThreadContextAuthorities,
  privateThreads,
} from "@/server/data/schema/private";
import {
  verifyPrivateContinuityDecision,
  type PrivateContinuityDecisionRecord,
  type PrivateContinuityUnresolvedReason,
} from "@/server/domain/private/private-continuity-decision";
import type { PrivateContextMode } from "@/server/domain/private/private-context-authority";

export type PrivateContinuityDecisionDatabase =
  | EmorapyDatabase
  | Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

export type PrivateContinuityDecisionReadInput = Readonly<{
  fixtureNamespace: string;
  ownerUserId: string;
  threadId: string;
  sourceMessageId: string;
}>;

export type PrivateContinuityDecisionReadResult =
  | Readonly<{
      state: "resolved_exact_only";
      policyVersion: "private_continuity_exact_only.v1";
    }>
  | Readonly<{
      state: "unresolved";
      reason: PrivateContinuityUnresolvedReason;
    }>;

export async function loadPrivateContinuityDecisionUsing(
  database: PrivateContinuityDecisionDatabase,
  input: PrivateContinuityDecisionReadInput,
): Promise<PrivateContinuityDecisionReadResult> {
  const [source] = await database
    .select({
      id: privateMessages.id,
      ownerUserId: privateMessages.ownerUserId,
      threadId: privateMessages.threadId,
      authorType: privateMessages.authorType,
      status: privateMessages.status,
      version: privateMessages.version,
      contextSegmentId: privateMessages.contextSegmentId,
      continuityEpoch: privateMessages.continuityEpoch,
      triggerOrdinal: privateMessages.triggerOrdinal,
      futureModelUseState: privateMessages.futureModelUseState,
      futureModelUseVersion: privateMessages.futureModelUseVersion,
      contextAuthorityProvenance: privateMessages.contextAuthorityProvenance,
      fixtureNamespace: privateMessages.fixtureNamespace,
    })
    .from(privateMessages)
    .where(
      and(
        eq(privateMessages.id, input.sourceMessageId),
        eq(privateMessages.threadId, input.threadId),
        eq(privateMessages.ownerUserId, input.ownerUserId),
        eq(privateMessages.fixtureNamespace, input.fixtureNamespace),
      ),
    )
    .limit(1);
  if (!source || source.triggerOrdinal === null) {
    return { state: "unresolved", reason: "source_binding_mismatch" };
  }

  const [decision] = await database
    .select()
    .from(privateContinuityEligibilityDecisions)
    .where(
      and(
        eq(privateContinuityEligibilityDecisions.sourceMessageId, source.id),
        eq(
          privateContinuityEligibilityDecisions.ownerUserId,
          input.ownerUserId,
        ),
        eq(privateContinuityEligibilityDecisions.threadId, input.threadId),
        eq(
          privateContinuityEligibilityDecisions.fixtureNamespace,
          input.fixtureNamespace,
        ),
      ),
    )
    .limit(1);
  if (!decision) {
    return {
      state: "unresolved",
      reason: ["legacy_backfill", "legacy_writer"].includes(
        source.contextAuthorityProvenance,
      )
        ? "decision_absent_legacy_source"
        : "decision_absent_compatible_writer",
    };
  }

  const [operation] = await database
    .select({
      id: privateModelRuns.id,
      taskId: privateModelRuns.taskId,
      taskVersion: privateModelRuns.taskVersion,
    })
    .from(privateModelRuns)
    .where(
      and(
        eq(privateModelRuns.id, decision.initialOperationId),
        eq(privateModelRuns.sourceMessageId, source.id),
        eq(privateModelRuns.ownerUserId, input.ownerUserId),
        eq(privateModelRuns.threadId, input.threadId),
        eq(privateModelRuns.fixtureNamespace, input.fixtureNamespace),
      ),
    )
    .limit(1);
  const [authority] = await database
    .select({
      contextSegmentId: privateThreadContextAuthorities.currentContextSegmentId,
      continuityEpoch: privateThreadContextAuthorities.continuityEpoch,
      eligibilityEpoch: privateThreadContextAuthorities.eligibilityEpoch,
      authorityVersion: privateThreadContextAuthorities.authorityVersion,
      lifecycleVersion: privateThreadContextAuthorities.lifecycleVersion,
      correctionVersion: privateThreadContextAuthorities.correctionVersion,
      safetyVersion: privateThreadContextAuthorities.safetyVersion,
      contextMode: privateThreadContextAuthorities.contextMode,
      contextModeVersion: privateThreadContextAuthorities.contextModeVersion,
    })
    .from(privateThreadContextAuthorities)
    .where(
      and(
        eq(privateThreadContextAuthorities.threadId, input.threadId),
        eq(privateThreadContextAuthorities.ownerUserId, input.ownerUserId),
        eq(
          privateThreadContextAuthorities.fixtureNamespace,
          input.fixtureNamespace,
        ),
      ),
    )
    .limit(1);
  const [thread] = await database
    .select({ status: privateThreads.status })
    .from(privateThreads)
    .where(
      and(
        eq(privateThreads.id, input.threadId),
        eq(privateThreads.ownerUserId, input.ownerUserId),
        eq(privateThreads.fixtureNamespace, input.fixtureNamespace),
      ),
    )
    .limit(1);
  if (!operation) {
    return { state: "unresolved", reason: "operation_binding_mismatch" };
  }
  if (!authority || !thread) {
    return { state: "unresolved", reason: "current_authority_reduced" };
  }

  return verifyPrivateContinuityDecision(
    decision as PrivateContinuityDecisionRecord,
    {
      fixtureNamespace: source.fixtureNamespace,
      ownerUserId: source.ownerUserId,
      threadId: source.threadId,
      sourceMessageId: source.id,
      sourceMessageVersion: source.version,
      sourceAuthorType: source.authorType,
      sourceStatus: source.status,
      contextSegmentId: source.contextSegmentId,
      continuityEpoch: source.continuityEpoch,
      triggerOrdinal: source.triggerOrdinal,
      futureModelUseState: source.futureModelUseState,
      futureModelUseVersion: source.futureModelUseVersion,
      contextAuthorityProvenance: source.contextAuthorityProvenance,
      eligibilityEpoch: decision.eligibilityEpoch,
      authorityVersion: decision.authorityVersion,
      lifecycleVersion: decision.lifecycleVersion,
      correctionVersion: decision.correctionVersion,
      safetyVersion: decision.safetyVersion,
      contextMode: decision.contextMode as PrivateContextMode | null,
      contextModeVersion: decision.contextModeVersion,
    },
    {
      initialOperationId: operation.id,
      taskId: operation.taskId,
      taskVersion: operation.taskVersion,
      operationKind:
        privateConversationOperationAuthorityContract.operationKind,
      constraintPolicyVersion:
        privateConversationOperationAuthorityContract.constraintPolicy.id,
      confirmationPosture:
        privateConversationOperationAuthorityContract.confirmationPosture,
    },
    {
      threadStatus: thread.status,
      ...authority,
    },
  );
}

export async function readPrivateContinuityDecisionUsing(
  database: EmorapyDatabase,
  input: PrivateContinuityDecisionReadInput,
): Promise<PrivateContinuityDecisionReadResult> {
  return database.transaction(
    (transaction) => loadPrivateContinuityDecisionUsing(transaction, input),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
