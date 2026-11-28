import { createHash, randomUUID } from "node:crypto";

import { and, eq, inArray, sql } from "drizzle-orm";
import type { z } from "zod";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  memoryProcessingAuthorities,
  operationReceipts,
  relationshipParticipants,
  relationships,
  sharedPersonalizationAuthorities,
  sharedPersonalizationAuthorityVersions,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";
import {
  sharedPersonalizationContractVersion,
  sharedPersonalizationDataClassPolicyVersion,
  sharedPersonalizationProviderPolicyVersion,
  sharedPersonalizationPurpose,
  type SharedPersonalizationAuthorityCompilation,
  type SharedPersonalizationAuthorityView,
} from "@/shared/contracts/living-memory-shared-personalization";

import {
  livingMemoryReceiptView,
  livingMemoryRequestFingerprint,
  requireLivingMemoryEnabled,
  validateLivingMemoryIdempotencyKey,
  type LivingMemoryDatabase,
  type LivingMemoryTransaction,
} from "./living-memory-command-support";
import { sharedPersonalizationAuthorityRequestSchema } from "./living-memory-request-schemas";

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  enabled: boolean;
  now?: () => Date;
  createId?: () => string;
}>;

type DecisionInput = z.input<
  typeof sharedPersonalizationAuthorityRequestSchema
> &
  Readonly<{ idempotencyKey: string }>;

export const sharedPersonalizationUnavailableReasons = [
  "feature_disabled",
  "relationship_unavailable",
  "participant_set_invalid",
  "authority_incomplete",
  "authority_stale",
] as const;

export type SharedPersonalizationUnavailableReason =
  (typeof sharedPersonalizationUnavailableReasons)[number];

export type SharedPersonalizationResolveResult =
  | Readonly<{
      kind: "available";
      compilation: SharedPersonalizationAuthorityCompilation;
    }>
  | Readonly<{
      kind: "unavailable";
      reason: SharedPersonalizationUnavailableReason;
    }>;

const commandByDecision = {
  grant: "living_memory.shared_personalization.grant",
  withdraw: "living_memory.shared_personalization.withdraw",
  regrant: "living_memory.shared_personalization.regrant",
} as const;

function unavailable(
  reason: SharedPersonalizationUnavailableReason,
): SharedPersonalizationResolveResult {
  return { kind: "unavailable", reason };
}

function digest(value: unknown) {
  return createHash("sha256")
    .update(JSON.stringify(value), "utf8")
    .digest("hex");
}

export async function readLivingMemorySharedPersonalizationAuthorityUsing(
  database: LivingMemoryDatabase,
  fixtureNamespace: string,
  relationshipId: string,
): Promise<SharedPersonalizationResolveResult> {
  const [relationship] = await database
    .select({ version: relationships.version, status: relationships.status })
    .from(relationships)
    .where(
      and(
        eq(relationships.fixtureNamespace, fixtureNamespace),
        eq(relationships.id, relationshipId),
      ),
    )
    .limit(1);
  if (!relationship || relationship.status !== "linked") {
    return unavailable("relationship_unavailable");
  }
  const participants = await database
    .select({
      ownerUserId: relationshipParticipants.userId,
      participantVersion: relationshipParticipants.version,
    })
    .from(relationshipParticipants)
    .where(
      and(
        eq(relationshipParticipants.fixtureNamespace, fixtureNamespace),
        eq(relationshipParticipants.relationshipId, relationshipId),
        sql`${relationshipParticipants.accessEndedAt} is null`,
      ),
    );
  if (
    participants.length !== 2 ||
    new Set(participants.map((participant) => participant.ownerUserId)).size !==
      2
  ) {
    return unavailable("participant_set_invalid");
  }
  const ownerUserIds = participants.map(
    (participant) => participant.ownerUserId,
  );
  const [authorities, memoryAuthorities] = await Promise.all([
    database
      .select()
      .from(sharedPersonalizationAuthorities)
      .where(
        and(
          eq(
            sharedPersonalizationAuthorities.fixtureNamespace,
            fixtureNamespace,
          ),
          eq(sharedPersonalizationAuthorities.relationshipId, relationshipId),
          inArray(sharedPersonalizationAuthorities.ownerUserId, ownerUserIds),
        ),
      ),
    database
      .select()
      .from(memoryProcessingAuthorities)
      .where(
        and(
          eq(memoryProcessingAuthorities.fixtureNamespace, fixtureNamespace),
          inArray(memoryProcessingAuthorities.ownerUserId, ownerUserIds),
        ),
      ),
  ]);
  if (authorities.length !== 2 || memoryAuthorities.length !== 2) {
    return unavailable("authority_incomplete");
  }
  const authorityByOwner = new Map(
    authorities.map((authority) => [authority.ownerUserId, authority]),
  );
  const memoryByOwner = new Map(
    memoryAuthorities.map((authority) => [authority.ownerUserId, authority]),
  );
  const compiledParticipants = participants
    .map((participant) => {
      const authority = authorityByOwner.get(participant.ownerUserId);
      const memory = memoryByOwner.get(participant.ownerUserId);
      if (!authority || !memory) return null;
      if (
        authority.currentState !== "granted" ||
        memory.currentState !== "granted" ||
        authority.contractVersion !== sharedPersonalizationContractVersion ||
        authority.purpose !== sharedPersonalizationPurpose ||
        authority.dataClassPolicyVersion !==
          sharedPersonalizationDataClassPolicyVersion ||
        authority.providerPolicyVersion !==
          sharedPersonalizationProviderPolicyVersion ||
        authority.relationshipVersion !== relationship.version ||
        authority.participantVersion !== participant.participantVersion ||
        authority.memoryAuthorityId !== memory.id ||
        authority.memoryAuthorityVersion !== memory.currentVersion
      ) {
        return null;
      }
      return {
        ownerUserId: participant.ownerUserId,
        participantVersion: participant.participantVersion,
        memoryAuthorityId: memory.id,
        memoryAuthorityVersion: memory.currentVersion,
        sharedPersonalizationAuthorityId: authority.id,
        sharedPersonalizationAuthorityVersion: authority.currentVersion,
      };
    })
    .sort((left, right) =>
      (left?.ownerUserId ?? "").localeCompare(right?.ownerUserId ?? ""),
    );
  if (compiledParticipants.some((participant) => participant === null)) {
    return unavailable("authority_stale");
  }
  const exactParticipants = compiledParticipants as [
    NonNullable<(typeof compiledParticipants)[number]>,
    NonNullable<(typeof compiledParticipants)[number]>,
  ];
  const digestInput = {
    contractVersion: sharedPersonalizationContractVersion,
    purpose: sharedPersonalizationPurpose,
    dataClassPolicyVersion: sharedPersonalizationDataClassPolicyVersion,
    providerPolicyVersion: sharedPersonalizationProviderPolicyVersion,
    relationshipId,
    relationshipVersion: relationship.version,
    participants: exactParticipants,
  };
  return {
    kind: "available",
    compilation: Object.freeze({
      relationshipId,
      relationshipVersion: relationship.version,
      contractVersion: sharedPersonalizationContractVersion,
      purpose: sharedPersonalizationPurpose,
      dataClassPolicyVersion: sharedPersonalizationDataClassPolicyVersion,
      providerPolicyVersion: sharedPersonalizationProviderPolicyVersion,
      authorityDigest: digest(digestInput),
      participants: Object.freeze(
        exactParticipants.map((participant) => Object.freeze(participant)),
      ) as SharedPersonalizationAuthorityCompilation["participants"],
    }),
  };
}

export function createLivingMemorySharedPersonalizationAuthorityService(
  options: Options,
) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  async function readUsing(
    database: LivingMemoryDatabase,
    relationshipId: string,
    ownerUserId: string,
  ): Promise<SharedPersonalizationAuthorityView | null> {
    const [row] = await database
      .select()
      .from(sharedPersonalizationAuthorities)
      .where(
        and(
          eq(
            sharedPersonalizationAuthorities.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(sharedPersonalizationAuthorities.relationshipId, relationshipId),
          eq(sharedPersonalizationAuthorities.ownerUserId, ownerUserId),
        ),
      )
      .limit(1);
    if (!row) return null;
    if (
      row.contractVersion !== sharedPersonalizationContractVersion ||
      row.purpose !== sharedPersonalizationPurpose ||
      row.dataClassPolicyVersion !==
        sharedPersonalizationDataClassPolicyVersion ||
      row.providerPolicyVersion !== sharedPersonalizationProviderPolicyVersion
    ) {
      throw new ApplicationError("internal_failure");
    }
    return {
      relationshipId: row.relationshipId,
      ownerUserId: row.ownerUserId,
      version: row.currentVersion,
      state: row.currentState,
      contractVersion: row.contractVersion,
      purpose: row.purpose,
      dataClassPolicyVersion: row.dataClassPolicyVersion,
      providerPolicyVersion: row.providerPolicyVersion,
      relationshipVersion: row.relationshipVersion,
      participantVersion: row.participantVersion,
      memoryAuthorityVersion: row.memoryAuthorityVersion,
      grantedAt: row.grantedAt.toISOString(),
      withdrawnAt: row.withdrawnAt?.toISOString() ?? null,
    };
  }

  async function resolveUsing(
    database: LivingMemoryDatabase,
    relationshipId: string,
  ): Promise<SharedPersonalizationResolveResult> {
    if (!options.enabled) return unavailable("feature_disabled");
    return readLivingMemorySharedPersonalizationAuthorityUsing(
      database,
      options.fixtureNamespace,
      relationshipId,
    );
  }

  async function replayUsing(
    database: LivingMemoryDatabase,
    actorUserId: string,
    commandType: string,
    idempotencyKey: string,
    requestFingerprint: string,
    relationshipId: string,
  ) {
    const [receipt] = await database
      .select()
      .from(operationReceipts)
      .where(
        and(
          eq(operationReceipts.fixtureNamespace, options.fixtureNamespace),
          eq(operationReceipts.actorUserId, actorUserId),
          eq(operationReceipts.commandType, commandType),
          eq(operationReceipts.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);
    if (!receipt) return null;
    if (receipt.requestFingerprint !== requestFingerprint) {
      throw new ApplicationError("duplicate_mismatch");
    }
    const authority = await readUsing(database, relationshipId, actorUserId);
    if (!authority) throw new ApplicationError("internal_failure");
    return {
      authority,
      receipt: livingMemoryReceiptView(receipt, "replayed"),
    };
  }

  async function lockRelationship(
    transaction: LivingMemoryTransaction,
    relationshipId: string,
  ) {
    const result = await transaction.execute(sql`
      select id from relationships
      where fixture_namespace = ${options.fixtureNamespace}
        and id = ${relationshipId}
      for update
    `);
    if (result.rowCount !== 1) throw new ApplicationError("not_found");
  }

  async function decide(
    actorUserId: string,
    relationshipId: string,
    rawInput: DecisionInput,
  ) {
    requireLivingMemoryEnabled(options.enabled);
    validateLivingMemoryIdempotencyKey(rawInput.idempotencyKey);
    const { idempotencyKey, ...request } = rawInput;
    const parsed =
      sharedPersonalizationAuthorityRequestSchema.safeParse(request);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const commandType = commandByDecision[parsed.data.decision];
    const requestFingerprint = livingMemoryRequestFingerprint({
      relationshipId,
      ...parsed.data,
      purpose: sharedPersonalizationPurpose,
      contractVersion: sharedPersonalizationContractVersion,
      dataClassPolicyVersion: sharedPersonalizationDataClassPolicyVersion,
      providerPolicyVersion: sharedPersonalizationProviderPolicyVersion,
    });
    const replay = await replayUsing(
      options.database,
      actorUserId,
      commandType,
      idempotencyKey,
      requestFingerprint,
      relationshipId,
    );
    if (replay) return replay;

    return options.database.transaction(async (transaction) => {
      await lockRelationship(transaction, relationshipId);
      const transactionReplay = await replayUsing(
        transaction,
        actorUserId,
        commandType,
        idempotencyKey,
        requestFingerprint,
        relationshipId,
      );
      if (transactionReplay) return transactionReplay;
      const [current] = await transaction
        .select()
        .from(sharedPersonalizationAuthorities)
        .where(
          and(
            eq(
              sharedPersonalizationAuthorities.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(sharedPersonalizationAuthorities.relationshipId, relationshipId),
            eq(sharedPersonalizationAuthorities.ownerUserId, actorUserId),
          ),
        )
        .limit(1);
      if (!current && parsed.data.decision !== "grant") {
        throw new ApplicationError("invalid_transition");
      }
      if (current && parsed.data.expectedVersion !== current.currentVersion) {
        throw new ApplicationError("stale_version", {
          currentVersion: current.currentVersion,
          currentState: current.currentState,
        });
      }
      if (!current && parsed.data.expectedVersion !== undefined) {
        throw new ApplicationError("invalid_request");
      }
      if (
        (current && parsed.data.decision === "grant") ||
        (current?.currentState === "withdrawn" &&
          parsed.data.decision === "withdraw") ||
        (current?.currentState === "granted" &&
          parsed.data.decision === "regrant")
      ) {
        throw new ApplicationError("invalid_transition");
      }

      const [relationship] = await transaction
        .select({
          version: relationships.version,
          status: relationships.status,
        })
        .from(relationships)
        .where(eq(relationships.id, relationshipId))
        .limit(1);
      const activeParticipants = await transaction
        .select({
          userId: relationshipParticipants.userId,
          version: relationshipParticipants.version,
        })
        .from(relationshipParticipants)
        .where(
          and(
            eq(
              relationshipParticipants.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(relationshipParticipants.relationshipId, relationshipId),
            sql`${relationshipParticipants.accessEndedAt} is null`,
          ),
        );
      const participant = activeParticipants.find(
        (candidate) => candidate.userId === actorUserId,
      );
      const [memoryAuthority] = await transaction
        .select()
        .from(memoryProcessingAuthorities)
        .where(
          and(
            eq(
              memoryProcessingAuthorities.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(memoryProcessingAuthorities.ownerUserId, actorUserId),
          ),
        )
        .limit(1);

      const reduction = parsed.data.decision === "withdraw";
      if (
        !reduction &&
        (!relationship ||
          relationship.status !== "linked" ||
          activeParticipants.length !== 2 ||
          new Set(activeParticipants.map((candidate) => candidate.userId))
            .size !== 2 ||
          !participant ||
          !memoryAuthority ||
          memoryAuthority.currentState !== "granted")
      ) {
        throw new ApplicationError("consent_required");
      }
      if (reduction && !current) {
        throw new ApplicationError("invalid_transition");
      }

      const authorityId = current?.id ?? createId();
      const nextVersion = (current?.currentVersion ?? 0) + 1;
      const operationId = createId();
      const changedAt = now();
      const relationshipVersion = reduction
        ? current!.relationshipVersion
        : relationship!.version;
      const participantVersion = reduction
        ? current!.participantVersion
        : participant!.version;
      const memoryAuthorityId = reduction
        ? current!.memoryAuthorityId
        : memoryAuthority!.id;
      const memoryAuthorityVersion = reduction
        ? current!.memoryAuthorityVersion
        : memoryAuthority!.currentVersion;
      const nextState = reduction ? "withdrawn" : "granted";
      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId,
        commandType,
        idempotencyKey,
        requestFingerprint,
        targetId: authorityId,
        resultingVersion: nextVersion,
        committedAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      const values = {
        relationshipId,
        ownerUserId: actorUserId,
        currentVersion: nextVersion,
        currentState: nextState,
        contractVersion: sharedPersonalizationContractVersion,
        purpose: sharedPersonalizationPurpose,
        dataClassPolicyVersion: sharedPersonalizationDataClassPolicyVersion,
        providerPolicyVersion: sharedPersonalizationProviderPolicyVersion,
        relationshipVersion,
        participantVersion,
        memoryAuthorityId,
        memoryAuthorityVersion,
        grantedAt:
          parsed.data.decision === "regrant"
            ? changedAt
            : (current?.grantedAt ?? changedAt),
        withdrawnAt: reduction ? changedAt : null,
        updatedAt: changedAt,
      } as const;
      if (!current) {
        await transaction.insert(sharedPersonalizationAuthorities).values({
          id: authorityId,
          ...values,
          createdAt: changedAt,
          fixtureNamespace: options.fixtureNamespace,
        });
      } else {
        const updated = await transaction
          .update(sharedPersonalizationAuthorities)
          .set(values)
          .where(
            and(
              eq(sharedPersonalizationAuthorities.id, current.id),
              eq(
                sharedPersonalizationAuthorities.currentVersion,
                current.currentVersion,
              ),
            ),
          )
          .returning({ id: sharedPersonalizationAuthorities.id });
        if (updated.length !== 1) throw new ApplicationError("stale_version");
      }
      await transaction.insert(sharedPersonalizationAuthorityVersions).values({
        authorityId,
        version: nextVersion,
        relationshipId,
        ownerUserId: actorUserId,
        decision: parsed.data.decision,
        contractVersion: sharedPersonalizationContractVersion,
        purpose: sharedPersonalizationPurpose,
        dataClassPolicyVersion: sharedPersonalizationDataClassPolicyVersion,
        providerPolicyVersion: sharedPersonalizationProviderPolicyVersion,
        relationshipVersion,
        participantVersion,
        memoryAuthorityId,
        memoryAuthorityVersion,
        operationId,
        createdAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      const [receipt] = await transaction
        .select()
        .from(operationReceipts)
        .where(eq(operationReceipts.id, operationId))
        .limit(1);
      const authority = await readUsing(
        transaction,
        relationshipId,
        actorUserId,
      );
      if (!receipt || !authority)
        throw new ApplicationError("internal_failure");
      return {
        authority,
        receipt: livingMemoryReceiptView(receipt, "created"),
      };
    });
  }

  async function reauthorize(
    relationshipId: string,
    expected: SharedPersonalizationAuthorityCompilation,
  ) {
    const current = await resolveUsing(options.database, relationshipId);
    return (
      current.kind === "available" &&
      current.compilation.authorityDigest === expected.authorityDigest
    );
  }

  return {
    read: readUsing.bind(null, options.database),
    resolve: resolveUsing.bind(null, options.database),
    resolveUsing,
    reauthorize,
    decide,
  };
}
