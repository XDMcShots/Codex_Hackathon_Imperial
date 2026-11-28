import type { ConversationRuntimeAuthorizeIdentity } from "@/server/ai/conversation-runtime/contracts/attempt-admission";
import type { ConversationRuntimeTransaction } from "@/server/runtime/conversation-runtime-authority-port";
import type { SharedAiSourceTimeEnvironment } from "@/server/config/shared-ai-source-time-environment";
import { lockSharedAiSourceTimeControlForDispatchUsing } from "@/server/domain/room/shared-ai-source-time-authority";
import { readSharedRuntimeCaseBriefForContextUsing } from "@/server/domain/room/shared-runtime-case-brief-store";
import { sharedRuntimeProviderScopeKeyDigest } from "@/server/domain/room/shared-runtime-provider-scope";
import {
  authorizeSharedRuntimeCompactionDispatchUsing,
  authorizeSharedRuntimeDispatchUsing,
} from "@/server/domain/room/shared-runtime-dispatch-authority";
import type { SharedRuntimeRelationshipSupportDigestReader } from "@/server/domain/room/shared-runtime-relationship-support-authority";
import type {
  ConversationRuntimeAuthorityCompactionInput,
  ConversationRuntimeAuthorityConversationInput,
  ConversationRuntimeAuthorityPort,
} from "@/server/runtime/conversation-runtime-authority-port";

export function createSharedRuntimeAuthorityPort(
  options: Readonly<{
    fixtureNamespace: string;
    sourceTimeEnvironment?: SharedAiSourceTimeEnvironment;
    readRelationshipSupportDigestUsing?: SharedRuntimeRelationshipSupportDigestReader;
  }>,
): ConversationRuntimeAuthorityPort {
  const fixtureNamespace = options.fixtureNamespace;
  const sourceTimeEnvironment = options.sourceTimeEnvironment;
  const { readRelationshipSupportDigestUsing } = options;

  async function sourceTimeAllowsWithin(
    transaction: ConversationRuntimeTransaction,
  ) {
    return (
      sourceTimeEnvironment === undefined ||
      (await lockSharedAiSourceTimeControlForDispatchUsing(transaction, {
        fixtureNamespace,
        runtime: sourceTimeEnvironment,
      }))
    );
  }

  return Object.freeze({
    providerScopeKeyDigest: ({ threadId, epoch }) =>
      sharedRuntimeProviderScopeKeyDigest({
        fixtureNamespace,
        roomId: threadId,
        epoch,
      }),
    authorizeConversationWithin: async (
      transaction: ConversationRuntimeTransaction,
      input: ConversationRuntimeAuthorityConversationInput,
      identity: ConversationRuntimeAuthorizeIdentity,
    ) => {
      if (!(await sourceTimeAllowsWithin(transaction))) {
        return { status: "denied" as const };
      }
      return authorizeSharedRuntimeDispatchUsing(
        transaction,
        { fixtureNamespace, ...input },
        identity,
        readSharedRuntimeCaseBriefForContextUsing,
        readRelationshipSupportDigestUsing,
      );
    },
    authorizeCompactionWithin: async (
      transaction: ConversationRuntimeTransaction,
      input: ConversationRuntimeAuthorityCompactionInput,
      identity: ConversationRuntimeAuthorizeIdentity,
    ) => {
      if (!(await sourceTimeAllowsWithin(transaction))) {
        return { status: "denied" as const };
      }
      return authorizeSharedRuntimeCompactionDispatchUsing(
        transaction,
        { fixtureNamespace, ...input },
        identity,
        readRelationshipSupportDigestUsing,
      );
    },
  });
}
