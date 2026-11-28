import { createHash } from "node:crypto";

import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import type { EmorapyDatabase } from "@/server/data/database";
import { users } from "@/server/data/schema/identity";
import { privateRuntimeOperations } from "@/server/data/schema/private-runtime";
import {
  relationshipParticipants,
  relationships,
} from "@/server/data/schema/relationship";
import { relationshipRooms } from "@/server/data/schema/relationship-room";
import { sharedRuntimeOperations } from "@/server/data/schema/shared-runtime";
import { approvedUsagePeriods } from "@/server/data/schema/usage-entitlements";
import type { AccountUsageDisplayEntitlementResolver } from "@/server/usage-metering/account-display";
import { readApprovedUsageEntitlementWithin } from "@/server/usage-metering/approved-entitlement";
import { applyApprovedUsageGrantWithin } from "@/server/usage-metering/approved-entitlement-writer";
import { recordApprovedReplySettlementWorkWithin } from "@/server/usage-metering/approved-reply-settlement-work";
import { fraction } from "@/server/usage-metering/exact";
import { id } from "@/server/usage-metering/observation";
import type { ConversationRuntimeTransaction } from "./conversation-runtime-authority-port";
import { readConversationRuntimeOperationUsageUsing } from "./conversation-runtime-product-usage";
import type { ConversationRuntimeReplyUsageDispatchScope } from "./conversation-runtime-reply-usage-reservation";
import {
  createConversationRuntimeReplyUsageSettlementPlanResolver,
  type ResolveConversationRuntimeSettlementAttemptTerms,
} from "./conversation-runtime-reply-usage-settlement-plan";
import {
  createConversationRuntimeUsageEntitlementPorts,
  createPersistedConversationRuntimeUsageEntitlementResolver,
} from "./conversation-runtime-usage-entitlement-ports";

const pilotUnits = 100;
const pilotDurationMs = 24 * 60 * 60 * 1_000;
const reservationDurationMs = 5 * 60 * 1_000;
const actorId = z.uuid().refine((value) => value === value.toLowerCase());
const generation = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const poolSchema = z
  .object({ ledgerId: id, grantId: id, accountId: id, poolId: id })
  .strict();
export const approvedReplyUsagePilotApprovalSchema = z
  .object({
    approvalId: id,
    fixtureNamespace: z
      .string()
      .min(1)
      .max(128)
      .refine((value) => value.trim() === value),
    actorIds: z
      .tuple([actorId, actorId])
      .refine(([first, second]) => first !== second),
    relationshipId: actorId,
    roomId: actorId,
    startsAt: z.iso.datetime(),
    cycleId: id,
    policyVersion: id,
    reserveUnits: z.number().int().min(1).max(pilotUnits),
    privatePools: z.tuple([poolSchema, poolSchema]),
    sharedPool: poolSchema,
  })
  .strict()
  .refine(({ privatePools, sharedPool }) => {
    const pools = [...privatePools, sharedPool];
    return new Set(pools.map((pool) => pool.ledgerId)).size === pools.length;
  });

export type ApprovedReplyUsagePilotApproval = z.infer<
  typeof approvedReplyUsagePilotApprovalSchema
>;

type Kind = ConversationRuntimeReplyUsageDispatchScope["kind"];
type Pool = Readonly<z.infer<typeof poolSchema>>;

async function databaseTime(transaction: ConversationRuntimeTransaction) {
  const {
    rows: [row],
  } = await transaction.execute<{ millis: number }>(sql`
    select (extract(epoch from pg_catalog.clock_timestamp()) * 1000)::double precision as millis
  `);
  if (typeof row?.millis !== "number" || !Number.isFinite(row.millis)) {
    throw new Error("Usage pilot database clock is unavailable");
  }
  return new Date(row.millis);
}

/** Trusted operator composition for a single QA pilot. The caller owns startup and credentials. */
export function createApprovedReplyUsagePilot({
  approval: input,
  database,
  readerGeneration: rawReaderGeneration,
  writerGeneration: rawWriterGeneration,
  workerRole,
  resolveAttemptTerms,
}: Readonly<{
  approval: unknown;
  database: Pick<EmorapyDatabase, "transaction">;
  readerGeneration: number;
  writerGeneration: number;
  workerRole: string;
  resolveAttemptTerms: ResolveConversationRuntimeSettlementAttemptTerms;
}>) {
  const approval = approvedReplyUsagePilotApprovalSchema.parse(input);
  const readerGeneration = generation.parse(rawReaderGeneration);
  const writerGeneration = generation.parse(rawWriterGeneration);
  const {
    fixtureNamespace,
    roomId,
    relationshipId,
    actorIds,
    cycleId,
    policyVersion,
  } = approval;
  const start = new Date(approval.startsAt);
  const end = new Date(start.getTime() + pilotDurationMs);
  const deadline = end.toISOString();
  const approvalRef = `d7-pilot:${createHash("sha256").update(JSON.stringify(approval)).digest("hex")}`;
  const inWindow = (at: Date) => at >= start && at < end;
  const writeTransaction = {
    isolationLevel: "read committed",
    accessMode: "read write",
  } as const;

  function poolFor(
    kind: Kind,
    actor: string,
    targetRoom: string,
  ): Pool | undefined {
    if (!actorIds.includes(actor)) return undefined;
    if (kind === "shared")
      return targetRoom === roomId ? approval.sharedPool : undefined;
    return approval.privatePools[actor === actorIds[0] ? 0 : 1];
  }

  function exactPeriodQuery(
    transaction: ConversationRuntimeTransaction,
    kind: Kind,
    actor: string,
    pool: Pool,
  ) {
    return transaction
      .select({ revokedAt: approvedUsagePeriods.revokedAt })
      .from(approvedUsagePeriods)
      .where(
        and(
          eq(approvedUsagePeriods.fixtureNamespace, fixtureNamespace),
          eq(approvedUsagePeriods.approvalRef, approvalRef),
          eq(approvedUsagePeriods.actorUserId, actor),
          eq(approvedUsagePeriods.poolKind, kind),
          eq(approvedUsagePeriods.ledgerId, pool.ledgerId),
          eq(approvedUsagePeriods.grantId, pool.grantId),
        ),
      )
      .limit(2);
  }

  async function resolveOperation(
    transaction: ConversationRuntimeTransaction,
    kind: Kind,
    operationId: string,
  ) {
    if (kind === "private") {
      const [operation] = await transaction
        .select({
          actor: privateRuntimeOperations.ownerUserId,
          thread: privateRuntimeOperations.threadId,
        })
        .from(privateRuntimeOperations)
        .where(
          and(
            eq(privateRuntimeOperations.fixtureNamespace, fixtureNamespace),
            eq(privateRuntimeOperations.operationId, operationId),
          ),
        )
        .limit(1);
      return operation;
    }
    const [operation] = await transaction
      .select({
        actor: sharedRuntimeOperations.actorUserId,
        thread: sharedRuntimeOperations.roomId,
      })
      .from(sharedRuntimeOperations)
      .where(
        and(
          eq(sharedRuntimeOperations.fixtureNamespace, fixtureNamespace),
          eq(sharedRuntimeOperations.operationId, operationId),
          eq(sharedRuntimeOperations.relationshipId, relationshipId),
        ),
      )
      .limit(1);
    return operation;
  }

  const resolveDisplayEntitlementWithin: AccountUsageDisplayEntitlementResolver =
    async (transaction, request) => {
      const pool = poolFor(request.kind, request.actorId, roomId);
      if (!pool || !inWindow(await databaseTime(transaction)))
        return { status: "unavailable" };
      const entitlement = await readApprovedUsageEntitlementWithin(
        transaction,
        request,
        fixtureNamespace,
        readerGeneration,
        request.kind === "shared" ? relationshipId : undefined,
        approvalRef,
      );
      if (
        entitlement.status !== "available" ||
        entitlement.binding.ledgerId !== pool.ledgerId ||
        entitlement.binding.grantId !== pool.grantId ||
        entitlement.binding.accountId !== pool.accountId ||
        entitlement.binding.poolId !== pool.poolId ||
        entitlement.binding.cycleId !== cycleId ||
        entitlement.binding.policyVersion !== policyVersion
      ) {
        return { status: "unavailable" };
      }
      return entitlement;
    };

  const entitlement =
    createPersistedConversationRuntimeUsageEntitlementResolver({
      fixtureNamespace,
      readerGeneration,
      async resolveApprovedReservationWithin(transaction, scope) {
        const pool = poolFor(scope.kind, scope.actorId, scope.threadId);
        if (!pool) return null;
        const now = await databaseTime(transaction);
        if (!inWindow(now)) return null;
        return {
          ledgerId: pool.ledgerId,
          operationId: scope.operationId,
          threadId: scope.threadId,
          writerGeneration,
          command: {
            type: "reserve",
            eventId: `d7-pilot-reserve:${scope.operationId}`,
            operationId: scope.operationId,
            actorId: scope.actorId,
            grantId: pool.grantId,
            amount: fraction(approval.reserveUnits),
            at: now.toISOString(),
            expiresAt: new Date(
              Math.min(end.getTime(), now.getTime() + reservationDurationMs),
            ).toISOString(),
          },
        };
      },
    });
  const { reserveReplyUsageWithin } =
    createConversationRuntimeUsageEntitlementPorts({
      displayDatabase: database,
      fixtureNamespace,
      resolveEntitlementWithin: entitlement,
      async resolveReplyUsageModeWithin(transaction, scope) {
        const pool = poolFor(scope.kind, scope.actorId, scope.threadId);
        if (!pool || !inWindow(await databaseTime(transaction)))
          return "unmetered";
        const periods = await exactPeriodQuery(
          transaction,
          scope.kind,
          scope.actorId,
          pool,
        );
        if (periods.length !== 1) return "unavailable";
        return periods[0]?.revokedAt === null ? "metered" : "unmetered";
      },
    });

  const resolveSettlement =
    createConversationRuntimeReplyUsageSettlementPlanResolver({
      database,
      fixtureNamespace,
      readerGeneration,
      writerGeneration,
      latePolicy: "pending",
      resolveAttemptTerms,
      async resolveLedgerBindingWithin(transaction, work) {
        if (
          !inWindow(new Date(work.publishedAt)) ||
          !inWindow(await databaseTime(transaction))
        )
          return null;
        const operation = await resolveOperation(
          transaction,
          work.kind,
          work.operationId,
        );
        if (!operation) return null;
        const pool = poolFor(work.kind, operation.actor, operation.thread);
        if (
          !pool ||
          pool.ledgerId !== work.ledgerId ||
          pool.grantId !== work.grantId
        )
          return null;
        const periods = await exactPeriodQuery(
          transaction,
          work.kind,
          operation.actor,
          pool,
        );
        if (periods.length !== 1 || periods[0]?.revokedAt !== null) return null;
        return {
          ...pool,
          actorId: operation.actor,
          kind: work.kind,
          cycleId,
          policyVersion,
        };
      },
    });

  return {
    reserveReplyUsageWithin,
    resolveDisplayEntitlementWithin,
    async resolveApprovedSettlementPlan(
      work: Parameters<typeof resolveSettlement>[0],
    ) {
      const plan = await resolveSettlement(work);
      return plan ? { ...plan, settleBefore: deadline } : null;
    },
    issue() {
      return database.transaction(async (transaction) => {
        if ((await databaseTime(transaction)) >= end)
          throw new Error("Usage pilot period has expired");
        const [room] = await transaction
          .select({ id: relationshipRooms.id })
          .from(relationshipRooms)
          .innerJoin(
            relationships,
            and(
              eq(relationships.id, relationshipRooms.relationshipId),
              eq(relationships.fixtureNamespace, fixtureNamespace),
              eq(relationships.status, "linked"),
            ),
          )
          .where(
            and(
              eq(relationshipRooms.id, roomId),
              eq(relationshipRooms.fixtureNamespace, fixtureNamespace),
              eq(relationshipRooms.relationshipId, relationshipId),
            ),
          )
          .limit(1);
        const members = await transaction
          .select({ id: relationshipParticipants.userId })
          .from(relationshipParticipants)
          .innerJoin(
            users,
            and(
              eq(users.id, relationshipParticipants.userId),
              eq(users.fixtureNamespace, fixtureNamespace),
              eq(users.status, "active"),
            ),
          )
          .where(
            and(
              eq(relationshipParticipants.relationshipId, relationshipId),
              eq(relationshipParticipants.fixtureNamespace, fixtureNamespace),
              isNull(relationshipParticipants.accessEndedAt),
            ),
          )
          .limit(3);
        if (
          !room ||
          members.length !== 2 ||
          !actorIds.every((actor) => members.some(({ id }) => id === actor))
        ) {
          throw new Error(
            "Usage pilot room or participant scope does not match",
          );
        }
        const grants = [
          {
            pool: approval.privatePools[0],
            kind: "private",
            actors: [actorIds[0]],
            relation: null,
          },
          {
            pool: approval.privatePools[1],
            kind: "private",
            actors: [actorIds[1]],
            relation: null,
          },
          {
            pool: approval.sharedPool,
            kind: "shared",
            actors: actorIds,
            relation: relationshipId,
          },
        ] as const;
        const results = [];
        for (const [index, entry] of grants.entries()) {
          const { grantId, poolId, accountId, ledgerId } = entry.pool;
          results.push(
            await applyApprovedUsageGrantWithin(transaction, {
              approvalRef,
              fixtureNamespace,
              ledgerId,
              readerGeneration,
              writerGeneration,
              payerUserId: entry.actors[0],
              relationshipId: entry.relation,
              command: {
                type: "grant",
                eventId: `${approvalRef}:${index}`,
                grant: {
                  id: grantId,
                  poolId,
                  accountId,
                  cycleId,
                  policyVersion,
                  kind: entry.kind,
                  actors: [...entry.actors],
                  amount: fraction(pilotUnits),
                  start: start.toISOString(),
                  end: deadline,
                },
              },
            }),
          );
        }
        if (results.every((result) => result.status === "replayed"))
          return { status: "replayed" } as const;
        if (results.every((result) => result.status === "applied"))
          return { status: "issued" } as const;
        throw new Error(
          "Usage pilot grant set does not match the original issue",
        );
      }, writeTransaction);
    },
    async approvePublishedReply(kind: Kind, operationId: string) {
      const verifiedOperationId = actorId.parse(operationId);
      const usage = await database.transaction(
        (transaction) =>
          readConversationRuntimeOperationUsageUsing(transaction, {
            fixtureNamespace,
            operationId: verifiedOperationId,
          }),
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
      const publication =
        usage.status === "verified" ? usage.publication : null;
      if (
        usage.status !== "verified" ||
        !publication ||
        !inWindow(new Date(publication.publishedAt))
      ) {
        throw new Error("Usage pilot reply lacks an eligible publication");
      }
      return database.transaction(async (transaction) => {
        const operation = await resolveOperation(
          transaction,
          kind,
          verifiedOperationId,
        );
        const pool =
          operation && poolFor(kind, operation.actor, operation.thread);
        if (!operation || !pool)
          throw new Error("Usage pilot reply is outside the approved scope");
        // Take a row lock so withdrawal and approval cannot cross each other.
        const periods = await exactPeriodQuery(
          transaction,
          kind,
          operation.actor,
          pool,
        ).for("share");
        if (
          periods.length !== 1 ||
          periods[0]?.revokedAt !== null ||
          !inWindow(await databaseTime(transaction))
        ) {
          throw new Error("Usage pilot grant is no longer active");
        }
        return recordApprovedReplySettlementWorkWithin(transaction, {
          workerRole,
          fixtureNamespace,
          operationId,
          graphId: usage.graphId,
          receiptId: publication.receiptId,
          kind,
          ledgerId: pool.ledgerId,
          grantId: pool.grantId,
        });
      }, writeTransaction);
    },
    withdraw() {
      return database.transaction(async (transaction) => {
        await transaction
          .update(approvedUsagePeriods)
          .set({ revokedAt: sql`pg_catalog.clock_timestamp()` })
          .where(
            and(
              eq(approvedUsagePeriods.fixtureNamespace, fixtureNamespace),
              eq(approvedUsagePeriods.approvalRef, approvalRef),
              isNull(approvedUsagePeriods.revokedAt),
            ),
          );
        await transaction.execute(sql`
          update usage_product_v1.approved_operations as operation set active = false
          from usage_product_v1.settlement_funding as funding
          where operation.caller = ${workerRole}::name and operation.active
            and operation.fixture_namespace = ${fixtureNamespace}
            and funding.fixture_namespace = operation.fixture_namespace
            and funding.operation_id = operation.operation_id
            and exists (
              select 1 from usage_entitlements.approved_periods as period
              where period.fixture_namespace = funding.fixture_namespace
                and period.approval_ref = ${approvalRef}
                and period.ledger_id = funding.ledger_id and period.grant_id = funding.grant_id
            )
        `);
      }, writeTransaction);
    },
  };
}
