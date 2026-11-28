import { and, asc, eq } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import { privateRuntimePublications } from "@/server/data/schema/private-runtime";
import {
  privateRuntimePublicationSchema,
  type PrivateRuntimePublication,
} from "./private-runtime-source-mapping";

type PrivateRuntimePublicationTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];

export type PrivateRuntimePublicationReadScope = Readonly<{
  fixtureNamespace: string;
  ownerUserId: string;
  threadId: string;
}>;

export class PrivateRuntimePublicationReadError extends Error {
  constructor() {
    super("Private runtime publication metadata could not be read.");
    this.name = "PrivateRuntimePublicationReadError";
  }
}

export function mapPrivateRuntimePublicationRow(
  row: typeof privateRuntimePublications.$inferSelect,
): PrivateRuntimePublication {
  return privateRuntimePublicationSchema.parse({
    schemaVersion: "private_runtime_publication/1",
    receiptId: row.receiptId,
    revision: row.revision.toString(),
    fixtureNamespace: row.fixtureNamespace,
    threadId: row.threadId,
    ownerId: row.ownerUserId,
    contextSegmentId: row.contextSegmentId,
    epoch: row.epoch.toString(),
    output: {
      sourceId: row.outputMessageId,
      revision: row.outputRevision.toString(),
      seq: row.outputSeq.toString(),
    },
    runId: row.runId,
    trigger: row.trigger,
    runtimeRevision: row.runtimeRevision,
    sourceManifestDigest: row.sourceManifestDigest,
    dependencies: row.dependencies,
    state: row.state,
  });
}

export async function loadPrivateRuntimePublicationsUsing(
  databaseOrTransaction: EmorapyDatabase | PrivateRuntimePublicationTransaction,
  scope: PrivateRuntimePublicationReadScope,
): Promise<readonly PrivateRuntimePublication[]> {
  try {
    const rows = await databaseOrTransaction
      .select()
      .from(privateRuntimePublications)
      .where(
        and(
          eq(
            privateRuntimePublications.fixtureNamespace,
            scope.fixtureNamespace,
          ),
          eq(privateRuntimePublications.ownerUserId, scope.ownerUserId),
          eq(privateRuntimePublications.threadId, scope.threadId),
        ),
      )
      .orderBy(
        asc(privateRuntimePublications.outputSeq),
        asc(privateRuntimePublications.receiptId),
      );

    return Object.freeze(rows.map(mapPrivateRuntimePublicationRow));
  } catch {
    throw new PrivateRuntimePublicationReadError();
  }
}
