import { randomUUID } from "node:crypto";

import { and, eq, inArray, sql } from "drizzle-orm";
import type { z } from "zod";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  livingMemoryItems,
  livingMemoryItemVersions,
  livingMemoryProjections,
  livingMemoryProjectionVersions,
  memoryProcessingAuthorities,
  memoryProcessingAuthorityVersions,
  operationReceipts,
  relationshipParticipants,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";
import type { LivingMemoryAuthorityView } from "@/shared/contracts/living-memory";

import {
  livingMemoryReceiptView,
  livingMemoryRequestFingerprint,
  requireLivingMemoryEnabled,
  validateLivingMemoryIdempotencyKey,
  type LivingMemoryDatabase,
  type LivingMemoryTransaction,
} from "./living-memory-command-support";
import {
  appendLivingMemoryLifecycleVersionUsing,
  markDependentLivingMemoryProjectionsStaleUsing,
  markLivingMemoryProjectionStaleUsing,
} from "./living-memory-persistence";
import { memoryProcessingAuthorityRequestSchema } from "./living-memory-request-schemas";

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  enabled: boolean;
  now?: () => Date;
  createId?: () => string;
}>;
type DecisionInput = z.input<typeof memoryProcessingAuthorityRequestSchema> &
  Readonly<{ idempotencyKey: string }>;

const commandByDecision = {
  grant: "living_memory.authority.grant",
  withdraw: "living_memory.authority.withdraw",
  regrant: "living_memory.authority.regrant",
} as const;

export function createLivingMemoryAuthorityService(options: Options) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  async function readUsing(
    database: LivingMemoryDatabase,
    ownerUserId: string,
  ): Promise<LivingMemoryAuthorityView | null> {
    const [authority] = await database
      .select()
      .from(memoryProcessingAuthorities)
      .where(
        and(
          eq(
            memoryProcessingAuthorities.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(memoryProcessingAuthorities.ownerUserId, ownerUserId),
        ),
      )
      .limit(1);
    if (!authority) return null;
    if (authority.contractVersion !== "living_memory_service_consent.v1") {
      throw new ApplicationError("internal_failure");
    }
    return {
      ownerUserId: authority.ownerUserId,
      contractVersion: authority.contractVersion,
      version: authority.currentVersion,
      state: authority.currentState,
      grantedAt: authority.grantedAt.toISOString(),
      withdrawnAt: authority.withdrawnAt?.toISOString() ?? null,
    };
  }

  async function replayUsing(
    database: LivingMemoryDatabase,
    ownerUserId: string,
    commandType: string,
    idempotencyKey: string,
    requestFingerprint: string,
  ) {
    const [receipt] = await database
      .select()
      .from(operationReceipts)
      .where(
        and(
          eq(operationReceipts.fixtureNamespace, options.fixtureNamespace),
          eq(operationReceipts.actorUserId, ownerUserId),
          eq(operationReceipts.commandType, commandType),
          eq(operationReceipts.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);
    if (!receipt) return null;
    if (receipt.requestFingerprint !== requestFingerprint) {
      throw new ApplicationError("duplicate_mismatch");
    }
    const authority = await readUsing(database, ownerUserId);
    if (!authority) throw new ApplicationError("internal_failure");
    const invalidated = await database
      .select({ itemId: livingMemoryItemVersions.itemId })
      .from(livingMemoryItemVersions)
      .where(eq(livingMemoryItemVersions.operationId, receipt.id));
    const staleRelationshipProjections = await database
      .select({ projectionId: livingMemoryProjectionVersions.projectionId })
      .from(livingMemoryProjectionVersions)
      .innerJoin(
        livingMemoryProjections,
        and(
          eq(
            livingMemoryProjections.id,
            livingMemoryProjectionVersions.projectionId,
          ),
          eq(livingMemoryProjections.kind, "relationship_model"),
        ),
      )
      .where(
        and(
          eq(livingMemoryProjectionVersions.operationId, receipt.id),
          eq(livingMemoryProjectionVersions.state, "stale"),
        ),
      );
    return {
      authority,
      invalidatedItemCount: invalidated.length,
      staleRelationshipProjectionCount: staleRelationshipProjections.length,
      receipt: livingMemoryReceiptView(receipt, "replayed"),
    };
  }

  async function lockOwner(
    transaction: LivingMemoryTransaction,
    ownerUserId: string,
  ) {
    const result = await transaction.execute(sql`
      select id from users
      where fixture_namespace = ${options.fixtureNamespace}
        and id = ${ownerUserId}
      for update
    `);
    if (result.rowCount !== 1) throw new ApplicationError("not_found");
  }

  async function decide(ownerUserId: string, rawInput: DecisionInput) {
    requireLivingMemoryEnabled(options.enabled);
    validateLivingMemoryIdempotencyKey(rawInput.idempotencyKey);
    const { idempotencyKey, ...request } = rawInput;
    const parsed = memoryProcessingAuthorityRequestSchema.safeParse(request);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const commandType = commandByDecision[parsed.data.decision];
    const requestFingerprint = livingMemoryRequestFingerprint(parsed.data);
    const replay = await replayUsing(
      options.database,
      ownerUserId,
      commandType,
      idempotencyKey,
      requestFingerprint,
    );
    if (replay) return replay;

    return options.database.transaction(async (transaction) => {
      await lockOwner(transaction, ownerUserId);
      const transactionReplay = await replayUsing(
        transaction,
        ownerUserId,
        commandType,
        idempotencyKey,
        requestFingerprint,
      );
      if (transactionReplay) return transactionReplay;
      const [current] = await transaction
        .select()
        .from(memoryProcessingAuthorities)
        .where(
          and(
            eq(
              memoryProcessingAuthorities.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(memoryProcessingAuthorities.ownerUserId, ownerUserId),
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
      if (
        (current && parsed.data.decision === "grant") ||
        (current?.currentState === "withdrawn" &&
          parsed.data.decision === "withdraw") ||
        (current?.currentState === "granted" &&
          parsed.data.decision === "regrant")
      ) {
        throw new ApplicationError("invalid_transition", {
          currentVersion: current?.currentVersion,
          currentState: current?.currentState,
        });
      }
      if (!current && parsed.data.expectedVersion !== undefined) {
        throw new ApplicationError("invalid_request");
      }

      const authorityId = current?.id ?? createId();
      const nextVersion = (current?.currentVersion ?? 0) + 1;
      const operationId = createId();
      const changedAt = now();
      const nextState =
        parsed.data.decision === "withdraw" ? "withdrawn" : "granted";
      await transaction.insert(operationReceipts).values({
        id: operationId,
        actorUserId: ownerUserId,
        commandType,
        idempotencyKey,
        requestFingerprint,
        targetId: authorityId,
        resultingVersion: nextVersion,
        committedAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      if (!current) {
        await transaction.insert(memoryProcessingAuthorities).values({
          id: authorityId,
          ownerUserId,
          contractVersion: parsed.data.contractVersion,
          currentVersion: 1,
          currentState: "granted",
          grantedAt: changedAt,
          createdAt: changedAt,
          updatedAt: changedAt,
          fixtureNamespace: options.fixtureNamespace,
        });
      } else {
        await transaction
          .update(memoryProcessingAuthorities)
          .set({
            contractVersion: parsed.data.contractVersion,
            currentVersion: nextVersion,
            currentState: nextState,
            grantedAt:
              parsed.data.decision === "regrant"
                ? changedAt
                : current.grantedAt,
            withdrawnAt: parsed.data.decision === "withdraw" ? changedAt : null,
            updatedAt: changedAt,
          })
          .where(
            and(
              eq(memoryProcessingAuthorities.id, current.id),
              eq(
                memoryProcessingAuthorities.currentVersion,
                current.currentVersion,
              ),
            ),
          );
      }
      await transaction.insert(memoryProcessingAuthorityVersions).values({
        authorityId,
        version: nextVersion,
        ownerUserId,
        contractVersion: parsed.data.contractVersion,
        decision: parsed.data.decision,
        operationId,
        createdAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      });

      let invalidatedItemCount = 0;
      let staleRelationshipProjectionCount = 0;
      if (parsed.data.decision === "withdraw") {
        const ownerItems = await transaction
          .select({ id: livingMemoryItems.id })
          .from(livingMemoryItems)
          .where(
            and(
              eq(livingMemoryItems.fixtureNamespace, options.fixtureNamespace),
              eq(livingMemoryItems.ownerUserId, ownerUserId),
            ),
          );
        for (const item of ownerItems) {
          const invalidated = await appendLivingMemoryLifecycleVersionUsing(
            transaction,
            {
              fixtureNamespace: options.fixtureNamespace,
              itemId: item.id,
              actorUserId: ownerUserId,
              operationId,
              operation: "invalidate",
              nextState: "invalidated",
              changedAt,
            },
          );
          if (invalidated) {
            invalidatedItemCount += 1;
            await markDependentLivingMemoryProjectionsStaleUsing(transaction, {
              fixtureNamespace: options.fixtureNamespace,
              sourceAuthority: "living_memory",
              sourceId: invalidated.itemId,
              sourceVersion: invalidated.previousVersion,
              sourceContentHash: invalidated.previousContentHash,
              operationId,
              changedAt,
            });
          }
        }
        const [personalProjection] = await transaction
          .select({ id: livingMemoryProjections.id })
          .from(livingMemoryProjections)
          .where(
            and(
              eq(
                livingMemoryProjections.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(livingMemoryProjections.kind, "personal_model"),
              eq(livingMemoryProjections.ownerUserId, ownerUserId),
            ),
          )
          .limit(1);
        if (personalProjection) {
          await markLivingMemoryProjectionStaleUsing(transaction, {
            fixtureNamespace: options.fixtureNamespace,
            projectionId: personalProjection.id,
            operationId,
            changedAt,
          });
        }
        const memberships = await transaction
          .select({ relationshipId: relationshipParticipants.relationshipId })
          .from(relationshipParticipants)
          .where(
            and(
              eq(
                relationshipParticipants.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(relationshipParticipants.userId, ownerUserId),
            ),
          );
        const relationshipIds = [
          ...new Set(
            memberships.map((membership) => membership.relationshipId),
          ),
        ];
        if (relationshipIds.length > 0) {
          const relationshipProjections = await transaction
            .select({ id: livingMemoryProjections.id })
            .from(livingMemoryProjections)
            .where(
              and(
                eq(
                  livingMemoryProjections.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(livingMemoryProjections.kind, "relationship_model"),
                eq(livingMemoryProjections.currentState, "current"),
                inArray(
                  livingMemoryProjections.relationshipId,
                  relationshipIds,
                ),
              ),
            );
          for (const projection of relationshipProjections) {
            if (
              await markLivingMemoryProjectionStaleUsing(transaction, {
                fixtureNamespace: options.fixtureNamespace,
                projectionId: projection.id,
                operationId,
                changedAt,
              })
            ) {
              staleRelationshipProjectionCount += 1;
            }
          }
        }
      }
      const [receipt] = await transaction
        .select()
        .from(operationReceipts)
        .where(eq(operationReceipts.id, operationId))
        .limit(1);
      if (!receipt) throw new ApplicationError("internal_failure");
      const authority = await readUsing(transaction, ownerUserId);
      if (!authority) throw new ApplicationError("internal_failure");
      return {
        authority,
        invalidatedItemCount,
        staleRelationshipProjectionCount,
        receipt: livingMemoryReceiptView(receipt, "created"),
      };
    });
  }

  return { read: readUsing.bind(null, options.database), decide };
}
