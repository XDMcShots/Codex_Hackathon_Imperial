import { and, eq, gt, isNull, lte } from "drizzle-orm";
import { z } from "zod";

import {
  relationshipParticipants,
  relationships,
} from "@/server/data/schema/relationship";
import { users } from "@/server/data/schema/identity";
import { approvedUsagePeriods } from "@/server/data/schema/usage-entitlements";
import type { AccountUsageDisplayEntitlementResolver } from "./account-display";
import { id } from "./observation";

const fixtureNamespaceSchema = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => value.trim() === value);
const requestSchema = z
  .object({
    actorId: z.string().uuid(),
    fixtureNamespace: fixtureNamespaceSchema,
    kind: z.enum(["private", "shared"]),
    at: z.iso.datetime(),
  })
  .strict();

const periodSchema = z
  .object({
    actorUserId: z.string().uuid(),
    payerUserId: z.string().uuid(),
    relationshipId: z.string().uuid().nullable(),
    poolKind: z.enum(["private", "shared"]),
    accountId: id,
    cycleId: id,
    ledgerId: id,
    grantId: id,
    poolId: id,
    policyVersion: id,
  })
  .strict();

type Request = Parameters<AccountUsageDisplayEntitlementResolver>[1];
type Transaction = Parameters<AccountUsageDisplayEntitlementResolver>[0];
export async function readApprovedUsageEntitlementWithin(
  transaction: Transaction,
  rawRequest: Request,
  namespace: string,
  readerGeneration: number,
  expectedRelationshipId?: string,
  expectedApprovalRef?: string,
): Promise<Awaited<ReturnType<AccountUsageDisplayEntitlementResolver>>> {
  try {
    const parsedRequest = requestSchema.safeParse(structuredClone(rawRequest));
    if (
      !parsedRequest.success ||
      parsedRequest.data.fixtureNamespace !== namespace
    ) {
      return { status: "unavailable" };
    }
    const request = parsedRequest.data;
    const requestedAt = new Date(request.at);

    const candidates = await transaction
      .select({
        actorUserId: approvedUsagePeriods.actorUserId,
        payerUserId: approvedUsagePeriods.payerUserId,
        relationshipId: approvedUsagePeriods.relationshipId,
        poolKind: approvedUsagePeriods.poolKind,
        accountId: approvedUsagePeriods.accountId,
        cycleId: approvedUsagePeriods.cycleId,
        ledgerId: approvedUsagePeriods.ledgerId,
        grantId: approvedUsagePeriods.grantId,
        poolId: approvedUsagePeriods.poolId,
        policyVersion: approvedUsagePeriods.policyVersion,
      })
      .from(approvedUsagePeriods)
      .innerJoin(
        users,
        and(
          eq(users.id, approvedUsagePeriods.actorUserId),
          eq(users.fixtureNamespace, approvedUsagePeriods.fixtureNamespace),
          eq(users.status, "active"),
        ),
      )
      .where(
        and(
          eq(approvedUsagePeriods.fixtureNamespace, namespace),
          eq(approvedUsagePeriods.actorUserId, request.actorId),
          eq(approvedUsagePeriods.poolKind, request.kind),
          lte(approvedUsagePeriods.effectiveFrom, requestedAt),
          gt(approvedUsagePeriods.effectiveUntil, requestedAt),
          isNull(approvedUsagePeriods.revokedAt),
          expectedApprovalRef === undefined
            ? undefined
            : eq(approvedUsagePeriods.approvalRef, expectedApprovalRef),
        ),
      )
      .limit(2);

    if (candidates.length !== 1 || !candidates[0]) {
      return { status: "unavailable" };
    }
    const period = periodSchema.safeParse(candidates[0]);
    if (
      !period.success ||
      period.data.actorUserId !== request.actorId ||
      period.data.poolKind !== request.kind ||
      (expectedRelationshipId !== undefined &&
        period.data.relationshipId !== expectedRelationshipId)
    ) {
      return { status: "unavailable" };
    }

    if (period.data.relationshipId) {
      const participants = await transaction
        .select({ userId: relationshipParticipants.userId })
        .from(relationshipParticipants)
        .innerJoin(
          relationships,
          and(
            eq(relationships.id, relationshipParticipants.relationshipId),
            eq(relationships.fixtureNamespace, namespace),
            eq(relationships.status, "linked"),
          ),
        )
        .innerJoin(
          users,
          and(
            eq(users.id, relationshipParticipants.userId),
            eq(users.fixtureNamespace, namespace),
            eq(users.status, "active"),
          ),
        )
        .where(
          and(
            eq(relationshipParticipants.fixtureNamespace, namespace),
            eq(
              relationshipParticipants.relationshipId,
              period.data.relationshipId,
            ),
            isNull(relationshipParticipants.accessEndedAt),
          ),
        )
        .limit(3);
      const participantIds = new Set(
        participants.map((participant) => participant.userId),
      );
      if (
        participants.length !== 2 ||
        !participantIds.has(period.data.actorUserId) ||
        !participantIds.has(period.data.payerUserId)
      ) {
        return { status: "unavailable" };
      }
    } else if (
      period.data.poolKind !== "private" ||
      period.data.actorUserId !== period.data.payerUserId
    ) {
      return { status: "unavailable" };
    }

    return {
      status: "available",
      readerGeneration,
      binding: {
        ledgerId: period.data.ledgerId,
        grantId: period.data.grantId,
        accountId: period.data.accountId,
        cycleId: period.data.cycleId,
        poolId: period.data.poolId,
        kind: period.data.poolKind,
        policyVersion: period.data.policyVersion,
        actorId: period.data.actorUserId,
      },
    };
  } catch {
    return { status: "unavailable" };
  }
}

export function createApprovedUsageEntitlementResolver(input: {
  fixtureNamespace: string;
  readerGeneration: number;
}): AccountUsageDisplayEntitlementResolver {
  const namespace = fixtureNamespaceSchema.safeParse(input.fixtureNamespace);
  const readerGeneration = input.readerGeneration;
  const configurationIsValid =
    namespace.success &&
    Number.isSafeInteger(readerGeneration) &&
    readerGeneration > 0;

  return async (transaction: Transaction, rawRequest: Request) => {
    if (!configurationIsValid || !namespace.success) {
      return { status: "unavailable" };
    }
    return readApprovedUsageEntitlementWithin(
      transaction,
      rawRequest,
      namespace.data,
      readerGeneration,
    );
  };
}
