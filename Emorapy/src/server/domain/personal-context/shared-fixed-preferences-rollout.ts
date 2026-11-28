import { and, eq, or } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import { relationshipRooms } from "@/server/data/schema";
import type { SharedConversationRuntimeStartupConfiguration } from "@/server/config/shared-conversation-runtime-environment";
import { parseSharedConversationRuntimeDeploymentPolicy } from "@/server/config/shared-conversation-runtime-policy";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type Database = EmorapyDatabase | Transaction;

type RoomScope = Readonly<{
  roomId: string;
  caseId: string;
}>;

export type SharedFixedPreferencesAllocationReader = (
  transaction: Database,
  relationshipId: string,
) => Promise<boolean>;

function scopeKey(scope: RoomScope) {
  return `${scope.roomId.toLowerCase()}\u0000${scope.caseId.toLowerCase()}`;
}

function isFixedPreferencesPolicy(policy: unknown) {
  return (
    parseSharedConversationRuntimeDeploymentPolicy(policy)
      .sharedRelationshipSupportProjection === "fixed_preferences_v1"
  );
}

export function createSharedFixedPreferencesAllocationReader(input: {
  fixtureNamespace: string;
  configuration: SharedConversationRuntimeStartupConfiguration;
}): SharedFixedPreferencesAllocationReader {
  const allowedScopes = new Map<string, RoomScope>();
  let namespaceWide = false;
  let validConfiguration = input.configuration.mode !== "unavailable";

  if (input.configuration.mode === "ecr_v1") {
    const configuration = input.configuration;
    try {
      if (configuration.roomPolicyAllocations) {
        for (const allocation of Object.values(
          configuration.roomPolicyAllocations,
        )) {
          if (!allocation) continue;
          if (!isFixedPreferencesPolicy(allocation.deploymentPolicy)) continue;
          for (const scope of allocation.roomScopes) {
            allowedScopes.set(scopeKey(scope), scope);
          }
        }
      } else if (isFixedPreferencesPolicy(configuration.deploymentPolicy)) {
        if (configuration.roomScopes === "namespace") {
          namespaceWide = true;
        } else {
          for (const scope of configuration.roomScopes) {
            allowedScopes.set(scopeKey(scope), scope);
          }
        }
      }
    } catch {
      validConfiguration = false;
      allowedScopes.clear();
      namespaceWide = false;
    }
  }

  return async (transaction, relationshipId) => {
    if (!validConfiguration) return false;
    if (namespaceWide) return true;
    if (allowedScopes.size === 0) return false;

    const exactRoomPairs = [...allowedScopes.values()].map((scope) =>
      and(
        eq(relationshipRooms.id, scope.roomId),
        eq(relationshipRooms.caseId, scope.caseId),
      ),
    );
    const [match] = await transaction
      .select({ id: relationshipRooms.id })
      .from(relationshipRooms)
      .where(
        and(
          eq(relationshipRooms.fixtureNamespace, input.fixtureNamespace),
          eq(relationshipRooms.relationshipId, relationshipId),
          or(...exactRoomPairs),
        ),
      )
      .limit(1);
    return match !== undefined;
  };
}
