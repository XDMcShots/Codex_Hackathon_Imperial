import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { privateRuntimeOperations } from "@/server/data/schema/private-runtime";
import { sharedRuntimeOperations } from "@/server/data/schema/shared-runtime";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  createApprovedUsageEntitlementResolver,
  readApprovedUsageEntitlementWithin,
} from "@/server/usage-metering/approved-entitlement";
import {
  createAccountUsageDisplayRuntime,
  type AccountUsageDisplayRuntime,
} from "@/server/usage-metering/account-display-runtime";
import type { AccountUsageDisplayEntitlementResolver } from "@/server/usage-metering/account-display";
import {
  createConversationRuntimeReplyUsageDispatchPort,
  type ConversationRuntimeReplyUsageDispatchPort,
  type ConversationRuntimeReplyUsageDispatchScope,
  type ResolveApprovedReplyUsageReservationWithin,
} from "@/server/runtime/conversation-runtime-reply-usage-reservation";
import type { ConversationRuntimeTransaction } from "@/server/runtime/conversation-runtime-authority-port";

type DisplayRequest = Parameters<AccountUsageDisplayEntitlementResolver>[1];
type EntitlementResult = Awaited<
  ReturnType<AccountUsageDisplayEntitlementResolver>
>;
type AvailableEntitlement = Extract<EntitlementResult, { status: "available" }>;
export type ConversationRuntimeUsageReservationPlan = Pick<
  NonNullable<Awaited<ReturnType<ResolveApprovedReplyUsageReservationWithin>>>,
  "command" | "writerGeneration"
> &
  Readonly<{ ledgerId: string; operationId: string; threadId: string }>;

const persistedDispatchRequestSchema = z
  .object({
    purpose: z.literal("reserve"),
    fixtureNamespace: z
      .string()
      .min(1)
      .max(128)
      .refine((value) => value.trim() === value),
    operationId: z.uuid().refine((value) => value === value.toLowerCase()),
    threadId: z.uuid().refine((value) => value === value.toLowerCase()),
    actorId: z.uuid().refine((value) => value === value.toLowerCase()),
    kind: z.enum(["private", "shared"]),
  })
  .strict();
const dispatchScopeSchema = persistedDispatchRequestSchema.omit({
  purpose: true,
});

export type ConversationRuntimeReplyUsageMode =
  "unmetered" | "metered" | "unavailable";

export type ResolveConversationRuntimeReplyUsageModeWithin = (
  transaction: ConversationRuntimeTransaction,
  scope: ConversationRuntimeReplyUsageDispatchScope,
) =>
  | ConversationRuntimeReplyUsageMode
  | Promise<ConversationRuntimeReplyUsageMode>;

type ResolveApprovedUsageReservationWithin = (
  transaction: ConversationRuntimeTransaction,
  scope: ConversationRuntimeReplyUsageDispatchScope,
) => Promise<ConversationRuntimeUsageReservationPlan | null>;

export function createPersistedConversationRuntimeUsageEntitlementResolver({
  fixtureNamespace,
  readerGeneration,
  resolveApprovedReservationWithin,
}: {
  fixtureNamespace: string;
  readerGeneration: number;
  resolveApprovedReservationWithin: ResolveApprovedUsageReservationWithin;
}): ConversationRuntimeUsageEntitlementResolver {
  const namespace = z
    .string()
    .min(1)
    .max(128)
    .refine((value) => value.trim() === value)
    .safeParse(fixtureNamespace);
  const configurationIsValid =
    namespace.success &&
    Number.isSafeInteger(readerGeneration) &&
    readerGeneration > 0 &&
    typeof resolveApprovedReservationWithin === "function";
  const displayResolver = createApprovedUsageEntitlementResolver({
    fixtureNamespace,
    readerGeneration,
  });

  return async (transaction, rawRequest) => {
    if (!configurationIsValid || !namespace.success) {
      return { status: "unavailable" };
    }

    let request: unknown;
    try {
      request = structuredClone(rawRequest);
    } catch {
      return { status: "unavailable" };
    }
    if (!request || typeof request !== "object" || Array.isArray(request)) {
      return { status: "unavailable" };
    }
    const record = request as Record<string, unknown>;

    if (record.purpose === "display") {
      const displayRequest = { ...record };
      delete displayRequest.purpose;
      return displayResolver(
        transaction,
        displayRequest as Parameters<AccountUsageDisplayEntitlementResolver>[1],
      );
    }

    const parsedRequest = persistedDispatchRequestSchema.safeParse(request);
    if (
      !parsedRequest.success ||
      parsedRequest.data.fixtureNamespace !== namespace.data
    ) {
      return { status: "unavailable" };
    }
    const scope: ConversationRuntimeReplyUsageDispatchScope = {
      fixtureNamespace: parsedRequest.data.fixtureNamespace,
      operationId: parsedRequest.data.operationId,
      threadId: parsedRequest.data.threadId,
      actorId: parsedRequest.data.actorId,
      kind: parsedRequest.data.kind,
    };

    try {
      let expectedRelationshipId: string | undefined;
      if (scope.kind === "private") {
        const operations = await transaction
          .select({ operationId: privateRuntimeOperations.operationId })
          .from(privateRuntimeOperations)
          .where(
            and(
              eq(privateRuntimeOperations.fixtureNamespace, namespace.data),
              eq(privateRuntimeOperations.operationId, scope.operationId),
              eq(privateRuntimeOperations.ownerUserId, scope.actorId),
              eq(privateRuntimeOperations.threadId, scope.threadId),
            ),
          )
          .limit(1);
        if (operations.length !== 1) return { status: "unavailable" };
      } else {
        const operations = await transaction
          .select({ relationshipId: sharedRuntimeOperations.relationshipId })
          .from(sharedRuntimeOperations)
          .where(
            and(
              eq(sharedRuntimeOperations.fixtureNamespace, namespace.data),
              eq(sharedRuntimeOperations.operationId, scope.operationId),
              eq(sharedRuntimeOperations.actorUserId, scope.actorId),
              eq(sharedRuntimeOperations.roomId, scope.threadId),
            ),
          )
          .limit(1);
        const operation = operations[0];
        if (operations.length !== 1 || !operation) {
          return { status: "unavailable" };
        }
        expectedRelationshipId = operation.relationshipId;
      }

      const databaseClock = await transaction.execute<{ nowMs: number }>(sql`
        select (extract(epoch from pg_catalog.clock_timestamp()) * 1000)::double precision as "nowMs"
      `);
      const nowMs = databaseClock.rows[0]?.nowMs;
      if (typeof nowMs !== "number" || !Number.isFinite(nowMs)) {
        return { status: "unavailable" };
      }

      const entitlement = await readApprovedUsageEntitlementWithin(
        transaction,
        {
          actorId: scope.actorId,
          fixtureNamespace: namespace.data,
          kind: scope.kind,
          at: new Date(nowMs).toISOString(),
        },
        namespace.data,
        readerGeneration,
        expectedRelationshipId,
      );
      if (
        entitlement.status !== "available" ||
        entitlement.binding.actorId !== scope.actorId ||
        entitlement.binding.kind !== scope.kind
      ) {
        return { status: "unavailable" };
      }

      const rawPlan = await resolveApprovedReservationWithin(
        transaction,
        scope,
      );
      if (rawPlan === null) return { status: "unavailable" };
      const plan = structuredClone(rawPlan);
      const command = plan.command;
      if (
        plan.operationId !== scope.operationId ||
        plan.threadId !== scope.threadId ||
        plan.ledgerId !== entitlement.binding.ledgerId ||
        !Number.isSafeInteger(plan.writerGeneration) ||
        plan.writerGeneration <= 0 ||
        !command ||
        typeof command !== "object" ||
        command.type !== "reserve" ||
        command.operationId !== scope.operationId ||
        command.actorId !== scope.actorId ||
        command.grantId !== entitlement.binding.grantId
      ) {
        return { status: "unavailable" };
      }

      return { ...entitlement, reservation: plan };
    } catch {
      return { status: "unavailable" };
    }
  };
}

export type ConversationRuntimeUsageEntitlementRequest =
  | Readonly<{ purpose: "display" } & DisplayRequest>
  | Readonly<
      { purpose: "reserve" } & ConversationRuntimeReplyUsageDispatchScope
    >;

export type ConversationRuntimeUsageEntitlementResult =
  | Exclude<EntitlementResult, { status: "available" }>
  | (AvailableEntitlement &
      Readonly<{
        reservation?: ConversationRuntimeUsageReservationPlan;
      }>);

export type ConversationRuntimeUsageEntitlementResolver = (
  transaction: Parameters<AccountUsageDisplayEntitlementResolver>[0],
  request: ConversationRuntimeUsageEntitlementRequest,
) => Promise<ConversationRuntimeUsageEntitlementResult>;

export type ConversationRuntimeUsageEntitlementPorts = Readonly<{
  display: AccountUsageDisplayRuntime;
  reserveReplyUsageWithin: ConversationRuntimeReplyUsageDispatchPort;
}>;

type CreateConversationRuntimeUsageEntitlementPortsInput = Readonly<{
  displayDatabase: Pick<EmorapyDatabase, "transaction">;
  fixtureNamespace: string;
  resolveEntitlementWithin: ConversationRuntimeUsageEntitlementResolver;
  resolveReplyUsageModeWithin?: ResolveConversationRuntimeReplyUsageModeWithin;
  now?: () => Date;
}>;

export function createConversationRuntimeUsageEntitlementPorts({
  displayDatabase,
  fixtureNamespace,
  resolveEntitlementWithin,
  resolveReplyUsageModeWithin,
  now = () => new Date(),
}: CreateConversationRuntimeUsageEntitlementPortsInput): ConversationRuntimeUsageEntitlementPorts {
  const display = createAccountUsageDisplayRuntime({
    database: displayDatabase,
    fixtureNamespace,
    resolveEntitlementWithin: (transaction, request) =>
      resolveEntitlementWithin(
        transaction,
        Object.freeze({
          ...structuredClone(request),
          purpose: "display" as const,
        }),
      ),
    now,
  });

  const dispatchPort = createConversationRuntimeReplyUsageDispatchPort(
    async (transaction, scope) => {
      const request = Object.freeze({
        ...structuredClone(scope),
        purpose: "reserve" as const,
      });
      if (request.fixtureNamespace !== fixtureNamespace) return null;

      const entitlement = await resolveEntitlementWithin(transaction, request);
      if (entitlement.status !== "available") return null;

      const reservation = entitlement.reservation;
      if (
        !reservation ||
        reservation.operationId !== request.operationId ||
        reservation.threadId !== request.threadId ||
        reservation.ledgerId !== entitlement.binding.ledgerId
      ) {
        return null;
      }

      return {
        binding: entitlement.binding,
        command: reservation.command,
        readerGeneration: entitlement.readerGeneration,
        writerGeneration: reservation.writerGeneration,
      };
    },
  );

  const reserveReplyUsageWithin: ConversationRuntimeReplyUsageDispatchPort =
    resolveReplyUsageModeWithin === undefined
      ? dispatchPort
      : async (transaction, untrustedScope) => {
          let clonedScope: unknown;
          try {
            clonedScope = structuredClone(untrustedScope);
          } catch {
            return { status: "denied" };
          }
          const parsedScope = dispatchScopeSchema.safeParse(clonedScope);
          if (
            !parsedScope.success ||
            parsedScope.data.fixtureNamespace !== fixtureNamespace
          ) {
            return { status: "denied" };
          }

          let mode: ConversationRuntimeReplyUsageMode;
          try {
            mode = await resolveReplyUsageModeWithin(
              transaction,
              Object.freeze(parsedScope.data),
            );
          } catch {
            return { status: "denied" };
          }
          if (mode === "unmetered") return { status: "unmetered" };
          if (mode !== "metered") return { status: "denied" };
          return dispatchPort(transaction, parsedScope.data);
        };

  return { display, reserveReplyUsageWithin };
}
