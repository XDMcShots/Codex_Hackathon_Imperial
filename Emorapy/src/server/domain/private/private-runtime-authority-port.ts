import {
  authorizePrivateRuntimeCompactionDispatchUsing,
  authorizePrivateRuntimeDispatchUsing,
} from "@/server/domain/private/private-runtime-dispatch-authority";
import { privateRuntimeProviderScopeKeyDigest } from "@/server/domain/private/private-runtime-provider-scope";
import type { ConversationRuntimeAuthorityPort } from "@/server/runtime/conversation-runtime-authority-port";

type CreatePrivateRuntimeAuthorityPortOptions = Readonly<{
  fixtureNamespace: string;
  supportedPublicationRuntimeRevisions: readonly string[];
}>;

export function createPrivateRuntimeAuthorityPort(
  options: CreatePrivateRuntimeAuthorityPortOptions,
): ConversationRuntimeAuthorityPort {
  const fixtureNamespace = options.fixtureNamespace;
  const supportedPublicationRuntimeRevisions = Object.freeze([
    ...options.supportedPublicationRuntimeRevisions,
  ]);

  function providerScopeKeyDigest(
    input: Parameters<
      ConversationRuntimeAuthorityPort["providerScopeKeyDigest"]
    >[0],
  ): string {
    const principalId = input.principalId;
    const threadId = input.threadId;
    const epoch = input.epoch;
    return privateRuntimeProviderScopeKeyDigest({
      fixtureNamespace,
      principalId,
      threadId,
      epoch,
    });
  }

  async function authorizeConversationWithin(
    transaction: Parameters<
      ConversationRuntimeAuthorityPort["authorizeConversationWithin"]
    >[0],
    input: Parameters<
      ConversationRuntimeAuthorityPort["authorizeConversationWithin"]
    >[1],
    identity: Parameters<
      ConversationRuntimeAuthorityPort["authorizeConversationWithin"]
    >[2],
  ): ReturnType<
    ConversationRuntimeAuthorityPort["authorizeConversationWithin"]
  > {
    const principalId = input.principalId;
    const workerId = input.workerId;
    const turn = input.turn;
    const scope = input.scope;
    const snapshot = input.snapshot;
    const readStamp = input.readStamp;
    const result = await authorizePrivateRuntimeDispatchUsing(
      transaction,
      {
        fixtureNamespace,
        principalId,
        workerId,
        turn,
        scope,
        snapshot,
        readStamp,
        supportedPublicationRuntimeRevisions,
      },
      identity,
    );
    if (result.status !== "authorized") return result;
    return {
      ...result,
      operationalQuotaScope: `owner:${principalId}`,
    };
  }

  async function authorizeCompactionWithin(
    transaction: Parameters<
      ConversationRuntimeAuthorityPort["authorizeCompactionWithin"]
    >[0],
    input: Parameters<
      ConversationRuntimeAuthorityPort["authorizeCompactionWithin"]
    >[1],
    identity: Parameters<
      ConversationRuntimeAuthorityPort["authorizeCompactionWithin"]
    >[2],
  ): ReturnType<ConversationRuntimeAuthorityPort["authorizeCompactionWithin"]> {
    const principalId = input.principalId;
    const workerId = input.workerId;
    const source = input.source;
    const phase = input.phase;
    const result = await authorizePrivateRuntimeCompactionDispatchUsing(
      transaction,
      {
        fixtureNamespace,
        principalId,
        workerId,
        supportedPublicationRuntimeRevisions,
        source,
        phase,
      },
      identity,
    );
    if (result.status !== "authorized") return result;
    return {
      ...result,
      operationalQuotaScope: `owner:${principalId}`,
    };
  }

  return Object.freeze({
    providerScopeKeyDigest,
    authorizeConversationWithin,
    authorizeCompactionWithin,
  });
}
