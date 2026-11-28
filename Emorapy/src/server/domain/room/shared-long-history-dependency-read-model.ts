import { and, eq, inArray } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  roomMessageExactContextDependencies,
  roomMessages,
  users,
} from "@/server/data/schema";
import type { HumanRoomMessageReadModel } from "@/shared/contracts/room";

type Database =
  | EmorapyDatabase
  | Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type ExactLink = NonNullable<
  HumanRoomMessageReadModel["exactContextLinks"]
>[number];

export async function readExactContextLinksUsing(
  database: Database,
  fixtureNamespace: string,
  roomId: string,
  dependentMessages: readonly Readonly<{ id: string; version: number }>[],
) {
  const links = new Map<string, ExactLink[]>();
  if (dependentMessages.length === 0) return links;
  const edges = await database
    .select()
    .from(roomMessageExactContextDependencies)
    .where(
      and(
        eq(
          roomMessageExactContextDependencies.fixtureNamespace,
          fixtureNamespace,
        ),
        eq(roomMessageExactContextDependencies.roomId, roomId),
        inArray(
          roomMessageExactContextDependencies.dependentMessageId,
          dependentMessages.map((message) => message.id),
        ),
      ),
    );
  if (edges.length === 0) return links;
  const dependencies = await database
    .select({
      id: roomMessages.id,
      version: roomMessages.version,
      authorType: roomMessages.authorType,
      displayName: users.displayName,
      text: roomMessages.displayContent,
      invalidatedAt: roomMessages.invalidatedAt,
    })
    .from(roomMessages)
    .leftJoin(
      users,
      and(
        eq(users.id, roomMessages.authorUserId),
        eq(users.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(roomMessages.fixtureNamespace, fixtureNamespace),
        eq(roomMessages.roomId, roomId),
        inArray(
          roomMessages.id,
          edges.map((edge) => edge.dependencyMessageId),
        ),
      ),
    );
  for (const edge of edges) {
    const key = `${edge.dependentMessageId}:${edge.dependentMessageVersion}`;
    const dependency = dependencies.find(
      (candidate) =>
        candidate.id === edge.dependencyMessageId &&
        candidate.version === edge.dependencyMessageVersion,
    );
    const available =
      dependency?.authorType === "human" &&
      dependency.invalidatedAt === null &&
      dependency.displayName !== null;
    const value: ExactLink = {
      kind: edge.dependencyKind,
      messageId: edge.dependencyMessageId,
      messageVersion: edge.dependencyMessageVersion,
      availability: available ? "available" : "unavailable",
      authorDisplayName: available ? dependency.displayName : null,
      text: available ? dependency.text : null,
    };
    links.set(key, [...(links.get(key) ?? []), value]);
  }
  return links;
}
