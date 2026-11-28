import { createHash } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";

import {
  casePrivatePreparations,
  contextCapsules,
  contextCapsuleVersions,
  privateMessages,
  relationshipParticipants,
  relationshipRooms,
  relationships,
  repairCases,
  roomMessages,
} from "@/server/data/schema";
import { readContextCapsuleSourceAuthorityUsing } from "@/server/domain/consent/context-capsule-source-authority";
import {
  loadPrivateContextAuthorityUsing,
  type PrivateContextAuthorityDatabase,
} from "@/server/domain/private/private-context-authority-read-model";
import {
  PrivateContextAuthorityReconciliationError,
  reconcilePrivateContextAuthority,
} from "@/server/domain/private/private-context-authority";
import { readEligibleRoomMessageUsing } from "@/server/domain/room/shared-ai-source-time-authority";
import { ApplicationError } from "@/shared/contracts/application-error";
import type {
  LivingMemoryDependency,
  LivingMemoryTarget,
} from "@/shared/contracts/living-memory";

import type { LivingMemoryDatabase } from "./living-memory-command-support";
import {
  loadLegacyPersonalMemoryEntriesUsing,
  loadLegacyRelationshipMemoryEntriesUsing,
} from "./living-memory-legacy-adapter";

type Input = Readonly<{
  fixtureNamespace: string;
  target: LivingMemoryTarget;
  dependencies: readonly LivingMemoryDependency[];
  now: Date;
}>;

function denySource(): never {
  // Source existence, ownership, and lifecycle failures deliberately share one
  // outward shape so the fence does not become a cross-owner discovery API.
  throw new ApplicationError("forbidden");
}

function sha256Utf8(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function dependencyMatches(
  dependency: LivingMemoryDependency,
  expected: Readonly<{
    sourceId: string;
    sourceVersion: number;
    sourceContentHash: string;
    sourceOwnerUserId: string | null;
    relationshipId: string | null;
  }>,
) {
  return (
    dependency.sourceId === expected.sourceId &&
    dependency.sourceVersion === expected.sourceVersion &&
    dependency.sourceContentHash === expected.sourceContentHash &&
    dependency.sourceOwnerUserId === expected.sourceOwnerUserId &&
    dependency.relationshipId === expected.relationshipId
  );
}

async function assertPrivateMessageUsing(
  database: LivingMemoryDatabase,
  input: Input,
  dependency: LivingMemoryDependency,
) {
  if (input.target.scope !== "owner_private") denySource();
  const [source] = await database
    .select({
      id: privateMessages.id,
      threadId: privateMessages.threadId,
      ownerUserId: privateMessages.ownerUserId,
      version: privateMessages.version,
      content: privateMessages.content,
    })
    .from(privateMessages)
    .where(
      and(
        eq(privateMessages.fixtureNamespace, input.fixtureNamespace),
        eq(privateMessages.id, dependency.sourceId),
      ),
    )
    .limit(1);
  if (!source || source.ownerUserId !== input.target.ownerUserId) denySource();

  await database.execute(sql`
    select id from private_threads
    where fixture_namespace = ${input.fixtureNamespace}
      and id = ${source.threadId}
      and owner_user_id = ${source.ownerUserId}
    for share
  `);
  await database.execute(sql`
    select thread_id from private_thread_context_authorities
    where fixture_namespace = ${input.fixtureNamespace}
      and thread_id = ${source.threadId}
      and owner_user_id = ${source.ownerUserId}
    for share
  `);
  await database.execute(sql`
    select id from private_messages
    where fixture_namespace = ${input.fixtureNamespace}
      and id = ${source.id}
    for share
  `);

  try {
    const authority = await loadPrivateContextAuthorityUsing(
      database as PrivateContextAuthorityDatabase,
      {
        fixtureNamespace: input.fixtureNamespace,
        ownerUserId: source.ownerUserId,
        threadId: source.threadId,
      },
    );
    reconcilePrivateContextAuthority(authority);
    const current = authority.messages.find(
      (message) => message.id === source.id,
    );
    if (
      !current ||
      authority.thread.status !== "active" ||
      current.authorType !== "human" ||
      current.status !== "committed" ||
      !current.effectiveFutureUse.eligible ||
      !dependencyMatches(dependency, {
        sourceId: source.id,
        sourceVersion: current.version,
        sourceContentHash: sha256Utf8(source.content),
        sourceOwnerUserId: source.ownerUserId,
        relationshipId: null,
      })
    ) {
      denySource();
    }
  } catch (error) {
    if (
      error instanceof ApplicationError ||
      error instanceof PrivateContextAuthorityReconciliationError
    ) {
      denySource();
    }
    throw error;
  }
}

async function readActiveRelationshipParticipantsUsing(
  database: LivingMemoryDatabase,
  fixtureNamespace: string,
  relationshipId: string,
) {
  await database.execute(sql`
    select id from relationships
    where fixture_namespace = ${fixtureNamespace}
      and id = ${relationshipId}
    for share
  `);
  const [relationship] = await database
    .select({ status: relationships.status })
    .from(relationships)
    .where(
      and(
        eq(relationships.fixtureNamespace, fixtureNamespace),
        eq(relationships.id, relationshipId),
      ),
    )
    .limit(1);
  if (relationship?.status !== "linked") denySource();
  const participants = await database
    .select({
      userId: relationshipParticipants.userId,
      accessEndedAt: relationshipParticipants.accessEndedAt,
    })
    .from(relationshipParticipants)
    .where(
      and(
        eq(relationshipParticipants.fixtureNamespace, fixtureNamespace),
        eq(relationshipParticipants.relationshipId, relationshipId),
      ),
    );
  const active = participants
    .filter((participant) => participant.accessEndedAt === null)
    .map((participant) => participant.userId);
  if (active.length !== 2) denySource();
  return active;
}

async function assertRoomMessageUsing(
  database: LivingMemoryDatabase,
  input: Input,
  dependency: LivingMemoryDependency,
) {
  const [source] = await database
    .select({
      id: roomMessages.id,
      caseId: roomMessages.caseId,
      roomId: roomMessages.roomId,
      relationshipId: relationshipRooms.relationshipId,
      authorUserId: roomMessages.authorUserId,
      caseStatus: repairCases.status,
    })
    .from(roomMessages)
    .innerJoin(
      relationshipRooms,
      and(
        eq(relationshipRooms.fixtureNamespace, roomMessages.fixtureNamespace),
        eq(relationshipRooms.caseId, roomMessages.caseId),
        eq(relationshipRooms.id, roomMessages.roomId),
      ),
    )
    .innerJoin(
      repairCases,
      and(
        eq(repairCases.fixtureNamespace, roomMessages.fixtureNamespace),
        eq(repairCases.id, roomMessages.caseId),
      ),
    )
    .where(
      and(
        eq(roomMessages.fixtureNamespace, input.fixtureNamespace),
        eq(roomMessages.id, dependency.sourceId),
      ),
    )
    .limit(1);
  if (
    !source ||
    !source.roomId ||
    !source.authorUserId ||
    source.caseStatus !== "room_active"
  ) {
    denySource();
  }
  if (
    input.target.scope === "relationship" &&
    source.relationshipId !== input.target.relationshipId
  ) {
    denySource();
  }
  if (
    input.target.scope === "owner_private" &&
    source.authorUserId !== input.target.ownerUserId
  ) {
    denySource();
  }
  const participantUserIds = await readActiveRelationshipParticipantsUsing(
    database,
    input.fixtureNamespace,
    source.relationshipId,
  );
  await database.execute(sql`
    select id from room_messages
    where fixture_namespace = ${input.fixtureNamespace}
      and id = ${source.id}
    for share
  `);
  const eligible = await readEligibleRoomMessageUsing(database, {
    fixtureNamespace: input.fixtureNamespace,
    caseId: source.caseId,
    roomId: source.roomId,
    messageId: source.id,
    purpose: "shared_conversation",
    participantUserIds,
    now: input.now,
  });
  if (
    !eligible ||
    eligible.authorType !== "human" ||
    !eligible.authorUserId ||
    !dependencyMatches(dependency, {
      sourceId: eligible.messageId,
      sourceVersion: eligible.messageVersion,
      sourceContentHash: sha256Utf8(eligible.exactText),
      sourceOwnerUserId: eligible.authorUserId,
      relationshipId: source.relationshipId,
    })
  ) {
    denySource();
  }
}

async function assertContextCapsuleUsing(
  database: LivingMemoryDatabase,
  input: Input,
  dependency: LivingMemoryDependency,
) {
  const [source] = await database
    .select({
      id: contextCapsules.id,
      currentVersion: contextCapsules.currentVersion,
      displayOrder: contextCapsules.displayOrder,
      sourceUserId: contextCapsules.sourceUserId,
      caseId: contextCapsules.caseId,
      caseVersion: casePrivatePreparations.version,
      caseStatus: repairCases.status,
      relationshipId: repairCases.relationshipId,
      exactText: contextCapsuleVersions.exactText,
      claimType: contextCapsuleVersions.claimType,
      audience: contextCapsuleVersions.audience,
      purpose: contextCapsuleVersions.purpose,
      visibilityScope: contextCapsuleVersions.visibilityScope,
      duration: contextCapsuleVersions.duration,
      expectedEffect: contextCapsuleVersions.expectedEffect,
      authorType: contextCapsuleVersions.authorType,
    })
    .from(contextCapsules)
    .innerJoin(
      contextCapsuleVersions,
      and(
        eq(contextCapsuleVersions.capsuleId, contextCapsules.id),
        eq(contextCapsuleVersions.version, contextCapsules.currentVersion),
      ),
    )
    .innerJoin(repairCases, eq(repairCases.id, contextCapsules.caseId))
    .innerJoin(
      casePrivatePreparations,
      and(
        eq(casePrivatePreparations.caseId, contextCapsules.caseId),
        eq(casePrivatePreparations.ownerUserId, contextCapsules.sourceUserId),
        eq(
          casePrivatePreparations.fixtureNamespace,
          contextCapsules.fixtureNamespace,
        ),
      ),
    )
    .where(
      and(
        eq(contextCapsules.fixtureNamespace, input.fixtureNamespace),
        eq(contextCapsules.id, dependency.sourceId),
        eq(repairCases.fixtureNamespace, input.fixtureNamespace),
      ),
    )
    .limit(1);
  if (!source) denySource();
  if (
    ![
      "private_draft",
      "awaiting_partner",
      "partner_preparing",
      "room_ready",
      "room_active",
    ].includes(source.caseStatus) ||
    source.audience !== "case_participants" ||
    source.purpose !== "repair_conversation" ||
    source.visibilityScope !== "current_case" ||
    source.duration !== "until_case_closure"
  ) {
    denySource();
  }
  if (
    input.target.scope === "relationship" &&
    source.relationshipId !== input.target.relationshipId
  ) {
    denySource();
  }
  if (
    input.target.scope === "owner_private" &&
    source.sourceUserId !== input.target.ownerUserId
  ) {
    denySource();
  }
  const activeParticipants = await readActiveRelationshipParticipantsUsing(
    database,
    input.fixtureNamespace,
    source.relationshipId,
  );
  if (!activeParticipants.includes(source.sourceUserId)) denySource();
  await database.execute(sql`
    select id from context_capsules
    where fixture_namespace = ${input.fixtureNamespace}
      and id = ${source.id}
    for share
  `);
  await database.execute(sql`
    select item.id
    from context_capsule_version_sources as source
    join structured_reflection_items as item
      on item.id = source.structured_item_id
    where source.capsule_id = ${source.id}
      and source.capsule_version = ${source.currentVersion}
      and item.fixture_namespace = ${input.fixtureNamespace}
    order by item.id
    for share of item
  `);
  const authority = await readContextCapsuleSourceAuthorityUsing(database, {
    fixtureNamespace: input.fixtureNamespace,
    ownerUserId: source.sourceUserId,
    caseId: source.caseId,
    caseVersion: source.caseVersion,
    capsule: {
      id: source.id,
      version: source.currentVersion,
      displayOrder: source.displayOrder,
      exactText: source.exactText,
      claimType: source.claimType,
      audience: source.audience,
      purpose: source.purpose,
      visibilityScope: source.visibilityScope,
      duration: source.duration,
      expectedEffect: source.expectedEffect,
      authorType: source.authorType,
    },
  });
  if (
    !authority.eligibleForFutureCaseUse ||
    !dependencyMatches(dependency, {
      sourceId: authority.id,
      sourceVersion: authority.version,
      sourceContentHash: sha256Utf8(authority.exactText),
      sourceOwnerUserId: source.sourceUserId,
      relationshipId: source.relationshipId,
    })
  ) {
    denySource();
  }
}

async function assertLegacySourceUsing(
  database: LivingMemoryDatabase,
  input: Input,
  dependency: LivingMemoryDependency,
) {
  if (dependency.sourceKind === "legacy_personal_context") {
    await database.execute(sql`
      select id from personal_context_items
      where fixture_namespace = ${input.fixtureNamespace}
        and id = ${dependency.sourceId}
      for share
    `);
  } else if (dependency.sourceKind === "legacy_private_memory") {
    await database.execute(sql`
      select id from private_memory_items
      where fixture_namespace = ${input.fixtureNamespace}
        and id = ${dependency.sourceId}
      for share
    `);
  } else if (input.target.scope === "relationship") {
    await readActiveRelationshipParticipantsUsing(
      database,
      input.fixtureNamespace,
      input.target.relationshipId,
    );
    await database.execute(sql`
      select id from shared_memory_items
      where fixture_namespace = ${input.fixtureNamespace}
        and id = ${dependency.sourceId}
      for share
    `);
  }
  const entries =
    dependency.sourceKind === "legacy_shared_memory"
      ? input.target.scope === "relationship"
        ? await loadLegacyRelationshipMemoryEntriesUsing(
            database,
            input.fixtureNamespace,
            input.target.relationshipId,
            input.now,
          )
        : []
      : input.target.scope === "owner_private"
        ? await loadLegacyPersonalMemoryEntriesUsing(
            database,
            input.fixtureNamespace,
            input.target.ownerUserId,
          )
        : [];
  const current = entries.find(
    (entry) =>
      entry.sourceAuthority === dependency.sourceKind &&
      entry.sourceId === dependency.sourceId,
  );
  if (
    !current ||
    !dependencyMatches(dependency, {
      sourceId: current.sourceId,
      sourceVersion: current.sourceVersion,
      sourceContentHash: current.sourceContentHash,
      sourceOwnerUserId: current.ownerUserId,
      relationshipId: current.relationshipId,
    })
  ) {
    denySource();
  }
}

async function assertDependencyUsing(
  database: LivingMemoryDatabase,
  input: Input,
  dependency: LivingMemoryDependency,
) {
  switch (dependency.sourceKind) {
    case "private_message":
      return assertPrivateMessageUsing(database, input, dependency);
    case "room_message":
      return assertRoomMessageUsing(database, input, dependency);
    case "context_capsule":
      return assertContextCapsuleUsing(database, input, dependency);
    case "legacy_personal_context":
    case "legacy_private_memory":
    case "legacy_shared_memory":
      return assertLegacySourceUsing(database, input, dependency);
    case "owner_entry":
      return denySource();
  }
}

export async function assertLivingMemorySourceAuthorityUsing(
  database: LivingMemoryDatabase,
  input: Input,
) {
  const dependencies = [...input.dependencies].sort((left, right) =>
    [
      left.relationshipId ?? "",
      left.sourceKind,
      left.sourceId,
      String(left.sourceVersion).padStart(16, "0"),
    ]
      .join(":")
      .localeCompare(
        [
          right.relationshipId ?? "",
          right.sourceKind,
          right.sourceId,
          String(right.sourceVersion).padStart(16, "0"),
        ].join(":"),
      ),
  );
  for (const dependency of dependencies) {
    try {
      await assertDependencyUsing(database, input, dependency);
    } catch (error) {
      if (error instanceof ApplicationError) denySource();
      throw error;
    }
  }
}
