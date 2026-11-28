import { createHash } from "node:crypto";

import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { z } from "zod";

import type { EmorapyDatabase } from "@/server/data/database";
import { privateMessages } from "@/server/data/schema";
import {
  loadPrivateContextAuthorityUsing,
  type PrivateContextAuthorityDatabase,
} from "@/server/domain/private/private-context-authority-read-model";
import {
  PrivateContextAuthorityReconciliationError,
  reconcilePrivateContextAuthority,
} from "@/server/domain/private/private-context-authority";
import { ApplicationError } from "@/shared/contracts/application-error";

import { extractPrivateLivingMemoryCheckpointRequestSchema } from "./living-memory-request-schemas";

type Database =
  | EmorapyDatabase
  | Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];
type Request = z.infer<
  typeof extractPrivateLivingMemoryCheckpointRequestSchema
>;

export type LivingMemoryLearningExactSource = Readonly<{
  id: string;
  version: number;
  content: string;
  contentHash: string;
  futureModelUseVersion: number;
  threadSequence: number;
}>;

export type LivingMemoryLearningCheckpoint = Readonly<{
  authorityVersion: number;
  sources: readonly LivingMemoryLearningExactSource[];
  inputManifestHash: string;
}>;

function sha256(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function manifestHash(sources: readonly LivingMemoryLearningExactSource[]) {
  return sha256(
    JSON.stringify(
      sources.map((source) => ({
        id: source.id,
        version: source.version,
        futureModelUseVersion: source.futureModelUseVersion,
        contentHash: source.contentHash,
      })),
    ),
  );
}

async function lockCheckpointSourcesUsing(
  database: Database,
  fixtureNamespace: string,
  ownerUserId: string,
  request: Request,
) {
  await database.execute(sql`
    select id from private_threads
    where fixture_namespace = ${fixtureNamespace}
      and id = ${request.threadId}
      and owner_user_id = ${ownerUserId}
    for update
  `);
  await database.execute(sql`
    select thread_id from private_thread_context_authorities
    where fixture_namespace = ${fixtureNamespace}
      and thread_id = ${request.threadId}
      and owner_user_id = ${ownerUserId}
    for update
  `);
  for (const sourceMessageId of [...request.sourceMessageIds].sort()) {
    await database.execute(sql`
      select id from private_messages
      where fixture_namespace = ${fixtureNamespace}
        and owner_user_id = ${ownerUserId}
        and thread_id = ${request.threadId}
        and id = ${sourceMessageId}
      for update
    `);
  }
}

export async function loadEligibleLivingMemoryCheckpointUsing(
  database: Database,
  input: Readonly<{
    fixtureNamespace: string;
    ownerUserId: string;
    request: Request;
    lock: boolean;
  }>,
): Promise<LivingMemoryLearningCheckpoint> {
  if (input.lock) {
    await lockCheckpointSourcesUsing(
      database,
      input.fixtureNamespace,
      input.ownerUserId,
      input.request,
    );
  }

  let authority: Awaited<ReturnType<typeof loadPrivateContextAuthorityUsing>>;
  try {
    authority = await loadPrivateContextAuthorityUsing(
      database as PrivateContextAuthorityDatabase,
      {
        fixtureNamespace: input.fixtureNamespace,
        ownerUserId: input.ownerUserId,
        threadId: input.request.threadId,
      },
    );
    reconcilePrivateContextAuthority(authority);
  } catch (error) {
    if (
      error instanceof ApplicationError ||
      error instanceof PrivateContextAuthorityReconciliationError
    ) {
      throw new ApplicationError("stale_version");
    }
    throw error;
  }
  if (
    authority.thread.status !== "active" ||
    authority.authority.authorityVersion !==
      input.request.expectedAuthorityVersion
  ) {
    throw new ApplicationError("stale_version");
  }
  const latestEligibleHuman = [...authority.messages]
    .reverse()
    .find(
      (message) =>
        message.contextSegmentId === authority.currentSegment.id &&
        message.authorType === "human" &&
        message.status === "committed" &&
        message.effectiveFutureUse.eligible,
    );
  if (latestEligibleHuman?.id !== input.request.checkpointMessageId) {
    throw new ApplicationError("invalid_request");
  }

  const authorityByMessageId = new Map(
    authority.messages.map((message) => [message.id, message]),
  );
  const rows = await database
    .select({
      id: privateMessages.id,
      version: privateMessages.version,
      content: privateMessages.content,
      futureModelUseVersion: privateMessages.futureModelUseVersion,
      threadSequence: privateMessages.threadSequence,
    })
    .from(privateMessages)
    .where(
      and(
        eq(privateMessages.fixtureNamespace, input.fixtureNamespace),
        eq(privateMessages.ownerUserId, input.ownerUserId),
        eq(privateMessages.threadId, input.request.threadId),
        inArray(privateMessages.id, input.request.sourceMessageIds),
      ),
    )
    .orderBy(asc(privateMessages.threadSequence), asc(privateMessages.id));
  if (rows.length !== input.request.sourceMessageIds.length) {
    throw new ApplicationError("stale_version");
  }

  const sources: LivingMemoryLearningExactSource[] = rows.map((row) => {
    const current = authorityByMessageId.get(row.id);
    if (
      !current ||
      current.contextSegmentId !== authority.currentSegment.id ||
      current.authorType !== "human" ||
      current.status !== "committed" ||
      !current.effectiveFutureUse.eligible ||
      current.version !== row.version ||
      current.futureModelUseVersion !== row.futureModelUseVersion ||
      row.content !== row.content.trim() ||
      row.content.length < 1 ||
      row.content.length > 4_000
    ) {
      throw new ApplicationError("stale_version");
    }
    return { ...row, contentHash: sha256(row.content) };
  });
  if (sources.at(-1)?.id !== input.request.checkpointMessageId) {
    throw new ApplicationError("invalid_request");
  }
  return {
    authorityVersion: authority.authority.authorityVersion,
    sources,
    inputManifestHash: manifestHash(sources),
  };
}
