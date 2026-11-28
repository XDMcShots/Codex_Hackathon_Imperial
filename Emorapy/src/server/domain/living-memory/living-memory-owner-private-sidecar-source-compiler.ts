import { createHash } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";

import {
  aiInterventions,
  livingMemoryItems,
  livingMemoryItemVersions,
  livingMemoryPublicResponseRuns,
  roomMessages,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";

import type { createLivingMemorySharedPersonalizationAuthorityService } from "./living-memory-shared-personalization-authority-service";
import type { LivingMemoryDatabase } from "./living-memory-command-support";
import { hashLivingMemoryContent } from "./living-memory-policy";
import {
  prepareLivingMemoryOwnerPrivateSidecar,
  type LivingMemoryOwnerPrivateSidecarRequest,
} from "./living-memory-owner-private-sidecar-contract";

type AuthorityResolver = Pick<
  ReturnType<typeof createLivingMemorySharedPersonalizationAuthorityService>,
  "resolveUsing"
>;

export type LivingMemoryOwnerPrivateSidecarSource = Readonly<{
  itemId: string;
  itemVersion: number;
  sourceContentHash: string;
  statement: string;
  supportImplication: string;
}>;

export type LivingMemoryOwnerPrivateSidecarCompilation = Readonly<{
  publicRunId: string;
  relationshipId: string;
  caseId: string;
  roomId: string;
  ownerUserId: string;
  sharedAuthorityDigest: string;
  directMentionMessageId: string;
  directMentionMessageVersion: number;
  directMentionContentHash: string;
  displayMessageId: string;
  displayMessageVersion: number;
  displayContentHash: string;
  sources: readonly LivingMemoryOwnerPrivateSidecarSource[];
  sourceSetDigest: string;
  request: LivingMemoryOwnerPrivateSidecarRequest;
  requestDigest: string;
}>;

type Options = Readonly<{
  fixtureNamespace: string;
  authority: AuthorityResolver;
}>;

function currentAt(value: Date | null, now: Date) {
  return value === null || value.getTime() > now.getTime();
}

function hashExactText(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function sourceEligible(
  item: typeof livingMemoryItems.$inferSelect,
  version: typeof livingMemoryItemVersions.$inferSelect,
  ownerUserId: string,
  now: Date,
) {
  return (
    item.currentState === "active" &&
    item.ownerUserId === ownerUserId &&
    item.subjectUserId === ownerUserId &&
    item.relationshipId === null &&
    version.version === item.currentVersion &&
    version.scope === "owner_private" &&
    version.state === "active" &&
    version.ownerUserId === ownerUserId &&
    version.subjectUserId === ownerUserId &&
    version.relationshipId === null &&
    version.purposes.includes("owner_private_shared_sidecar") &&
    version.consumers.includes("owner_private_sidecar") &&
    version.providerExposure === "eligible" &&
    version.sensitivity !== "restricted" &&
    currentAt(version.reviewAt, now) &&
    currentAt(version.expiresAt, now)
  );
}

function selectWithinBudget(
  rows: readonly Readonly<{
    item: typeof livingMemoryItems.$inferSelect;
    version: typeof livingMemoryItemVersions.$inferSelect;
  }>[],
) {
  const ordered = [...rows].sort((left, right) => {
    const time = right.item.updatedAt.getTime() - left.item.updatedAt.getTime();
    return time || left.item.id.localeCompare(right.item.id);
  });
  const selected: LivingMemoryOwnerPrivateSidecarSource[] = [];
  let characters = 0;
  for (const row of ordered) {
    const next =
      row.version.statement.length + row.version.supportImplication.length;
    if (selected.length >= 8 || characters + next > 8_000) continue;
    selected.push(
      Object.freeze({
        itemId: row.item.id,
        itemVersion: row.version.version,
        sourceContentHash: row.version.contentHash,
        statement: row.version.statement,
        supportImplication: row.version.supportImplication,
      }),
    );
    characters += next;
  }
  return Object.freeze(selected);
}

export async function compileLivingMemoryOwnerPrivateSidecarUsing(
  database: LivingMemoryDatabase,
  options: Options,
  input: Readonly<{
    publicRunId: string;
    ownerUserId: string;
    now: Date;
    lockAuthority?: boolean;
  }>,
): Promise<LivingMemoryOwnerPrivateSidecarCompilation> {
  if (input.lockAuthority) {
    await database.execute(sql`
      select id from living_memory_public_response_runs
      where fixture_namespace = ${options.fixtureNamespace}
        and id = ${input.publicRunId}
      for update
    `);
  }
  const [run] = await database
    .select()
    .from(livingMemoryPublicResponseRuns)
    .where(
      and(
        eq(
          livingMemoryPublicResponseRuns.fixtureNamespace,
          options.fixtureNamespace,
        ),
        eq(livingMemoryPublicResponseRuns.id, input.publicRunId),
      ),
    )
    .limit(1);
  if (
    !run ||
    run.state !== "published" ||
    run.publishedAt === null ||
    run.invalidatedAt !== null
  ) {
    throw new ApplicationError("not_found");
  }

  if (input.lockAuthority) {
    await database.execute(sql`
      select id from relationships
      where fixture_namespace = ${options.fixtureNamespace}
        and id = ${run.relationshipId}
      for share
    `);
    await database.execute(sql`
      select relationship_id from relationship_participants
      where fixture_namespace = ${options.fixtureNamespace}
        and relationship_id = ${run.relationshipId}
      for share
    `);
    await database.execute(sql`
      select id from shared_personalization_authorities
      where fixture_namespace = ${options.fixtureNamespace}
        and relationship_id = ${run.relationshipId}
      for share
    `);
    await database.execute(sql`
      select authority.id from memory_processing_authorities authority
      inner join relationship_participants participant
        on participant.fixture_namespace = authority.fixture_namespace
       and participant.user_id = authority.owner_user_id
      where participant.fixture_namespace = ${options.fixtureNamespace}
        and participant.relationship_id = ${run.relationshipId}
        and participant.access_ended_at is null
      for share of authority
    `);
  }

  const authority = await options.authority.resolveUsing(
    database,
    run.relationshipId,
  );
  if (
    authority.kind !== "available" ||
    !authority.compilation.participants.some(
      (participant) => participant.ownerUserId === input.ownerUserId,
    )
  ) {
    throw new ApplicationError("not_found");
  }

  const [intervention] = await database
    .select()
    .from(aiInterventions)
    .where(
      and(
        eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
        eq(aiInterventions.id, run.interventionId),
      ),
    )
    .limit(1);
  if (
    !intervention ||
    intervention.executionKind !== "living_memory_two_stage" ||
    intervention.status !== "displayed" ||
    intervention.invalidatedAt !== null ||
    !intervention.displayMessageId ||
    intervention.directMentionMessageId !== run.directMentionMessageId
  ) {
    throw new ApplicationError("not_found");
  }

  const [directMention, display] = await Promise.all([
    database
      .select()
      .from(roomMessages)
      .where(
        and(
          eq(roomMessages.fixtureNamespace, options.fixtureNamespace),
          eq(roomMessages.id, run.directMentionMessageId),
        ),
      )
      .limit(1)
      .then((rows) => rows[0]),
    database
      .select()
      .from(roomMessages)
      .where(
        and(
          eq(roomMessages.fixtureNamespace, options.fixtureNamespace),
          eq(roomMessages.id, intervention.displayMessageId!),
        ),
      )
      .limit(1)
      .then((rows) => rows[0]),
  ]);
  if (
    !directMention ||
    !display ||
    directMention.version !== run.directMentionMessageVersion ||
    directMention.roomId !== run.roomId ||
    directMention.caseId !== run.caseId ||
    directMention.status !== "saved" ||
    directMention.invalidatedAt !== null ||
    directMention.authorType !== "human" ||
    directMention.messageType !== "human" ||
    hashExactText(directMention.displayContent) !==
      run.directMentionContentHash ||
    display.roomId !== run.roomId ||
    display.caseId !== run.caseId ||
    display.status !== "saved" ||
    display.invalidatedAt !== null ||
    display.authorType !== "shared_facilitator" ||
    display.messageType !== "facilitator_intervention"
  ) {
    throw new ApplicationError("not_found");
  }

  if (input.lockAuthority) {
    await database.execute(sql`
      select id from living_memory_items
      where fixture_namespace = ${options.fixtureNamespace}
        and owner_user_id = ${input.ownerUserId}
      for share
    `);
  }
  const rows = await database
    .select({ item: livingMemoryItems, version: livingMemoryItemVersions })
    .from(livingMemoryItems)
    .innerJoin(
      livingMemoryItemVersions,
      and(
        eq(livingMemoryItemVersions.itemId, livingMemoryItems.id),
        eq(livingMemoryItemVersions.version, livingMemoryItems.currentVersion),
      ),
    )
    .where(
      and(
        eq(livingMemoryItems.fixtureNamespace, options.fixtureNamespace),
        eq(livingMemoryItems.ownerUserId, input.ownerUserId),
      ),
    );
  const sources = selectWithinBudget(
    rows.filter(({ item, version }) =>
      sourceEligible(item, version, input.ownerUserId, input.now),
    ),
  );
  if (sources.length === 0) {
    throw new ApplicationError("not_found");
  }

  const displayContentHash = hashExactText(display.displayContent);
  const sourceSetDigest = hashLivingMemoryContent(
    sources.map((source) => ({
      itemId: source.itemId,
      itemVersion: source.itemVersion,
      sourceContentHash: source.sourceContentHash,
    })),
  );
  const request = prepareLivingMemoryOwnerPrivateSidecar({
    directMentionText: directMention.displayContent,
    publicResponseText: display.displayContent,
    personalEntries: sources,
  });
  const requestDigest = hashLivingMemoryContent(request);

  return Object.freeze({
    publicRunId: run.id,
    relationshipId: run.relationshipId,
    caseId: run.caseId,
    roomId: run.roomId,
    ownerUserId: input.ownerUserId,
    sharedAuthorityDigest: authority.compilation.authorityDigest,
    directMentionMessageId: directMention.id,
    directMentionMessageVersion: directMention.version,
    directMentionContentHash: run.directMentionContentHash,
    displayMessageId: display.id,
    displayMessageVersion: display.version,
    displayContentHash,
    sources,
    sourceSetDigest,
    request,
    requestDigest,
  });
}
