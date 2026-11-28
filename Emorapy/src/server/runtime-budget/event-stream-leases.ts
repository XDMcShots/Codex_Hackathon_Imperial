import { randomUUID } from "node:crypto";

import { and, count, eq, gt, lte, sql } from "drizzle-orm";

import type { RuntimeBudgetEnvironment } from "@/server/config/runtime-budget-environment";
import type { EmorapyDatabase } from "@/server/data/database";
import { runtimeEventStreamLeases } from "@/server/data/schema";
import { resolveRuntimeBudgetProfile } from "@/server/runtime-budget/budget-profiles";
import { runtimeBudgetScopeHash } from "@/server/runtime-budget/scope-hash";
import { ApplicationError } from "@/shared/contracts/application-error";

type ActiveEnvironment = Exclude<
  RuntimeBudgetEnvironment,
  { profileId: "disabled" }
>;

export type EventStreamLease = Readonly<{
  renewalIntervalMs: number;
  renew: () => Promise<boolean>;
  release: () => Promise<void>;
}>;

export type EventStreamLeaseService = Readonly<{
  acquire: (input: {
    actorId: string;
    roomId: string;
  }) => Promise<EventStreamLease>;
}>;

function expiresAt(now: Date, ttlMs: number) {
  return new Date(now.getTime() + ttlMs);
}

function inactiveLease(): EventStreamLease {
  return {
    renewalIntervalMs: 60_000,
    renew: async () => true,
    release: async () => undefined,
  };
}

export function createEventStreamLeaseService(options: {
  database: EmorapyDatabase;
  environment: RuntimeBudgetEnvironment;
  now?: () => Date;
  createId?: () => string;
}): EventStreamLeaseService {
  if (options.environment.profileId === "disabled") {
    return { acquire: async () => inactiveLease() };
  }

  const environment: ActiveEnvironment = options.environment;
  const profile = resolveRuntimeBudgetProfile(environment.profileId);
  if (!profile)
    throw new Error("An active runtime budget profile is required.");
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  return {
    async acquire(input: {
      actorId: string;
      roomId: string;
    }): Promise<EventStreamLease> {
      const actorScopeHash = runtimeBudgetScopeHash({
        secret: environment.hashSecret,
        profileVersion: profile.id,
        environmentName: environment.environmentName,
        scopeKind: "event_stream_actor",
        scopeValue: input.actorId,
      });
      const roomScopeHash = runtimeBudgetScopeHash({
        secret: environment.hashSecret,
        profileVersion: profile.id,
        environmentName: environment.environmentName,
        scopeKind: "event_stream_room",
        scopeValue: input.roomId,
      });
      const leaseId = createId();
      const acquired = await options.database.transaction(
        async (transaction) => {
          const lockKeys = [
            `runtime-event-stream:actor:${actorScopeHash}`,
            `runtime-event-stream:room:${roomScopeHash}`,
          ].sort();
          for (const lockKey of lockKeys) {
            await transaction.execute(
              sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`,
            );
          }

          const currentTime = now();
          await transaction
            .delete(runtimeEventStreamLeases)
            .where(
              and(
                eq(runtimeEventStreamLeases.profileVersion, profile.id),
                eq(
                  runtimeEventStreamLeases.environmentName,
                  environment.environmentName,
                ),
                lte(runtimeEventStreamLeases.expiresAt, currentTime),
              ),
            );

          const [actorCount] = await transaction
            .select({ value: count() })
            .from(runtimeEventStreamLeases)
            .where(
              and(
                eq(runtimeEventStreamLeases.profileVersion, profile.id),
                eq(
                  runtimeEventStreamLeases.environmentName,
                  environment.environmentName,
                ),
                eq(runtimeEventStreamLeases.actorScopeHash, actorScopeHash),
                gt(runtimeEventStreamLeases.expiresAt, currentTime),
              ),
            );
          const [roomCount] = await transaction
            .select({ value: count() })
            .from(runtimeEventStreamLeases)
            .where(
              and(
                eq(runtimeEventStreamLeases.profileVersion, profile.id),
                eq(
                  runtimeEventStreamLeases.environmentName,
                  environment.environmentName,
                ),
                eq(runtimeEventStreamLeases.roomScopeHash, roomScopeHash),
                gt(runtimeEventStreamLeases.expiresAt, currentTime),
              ),
            );
          if (
            (actorCount?.value ?? 0) >= profile.eventStreams.perActor ||
            (roomCount?.value ?? 0) >= profile.eventStreams.perRoom
          ) {
            return false;
          }

          await transaction.insert(runtimeEventStreamLeases).values({
            leaseId,
            profileVersion: profile.id,
            environmentName: environment.environmentName,
            actorScopeHash,
            roomScopeHash,
            expiresAt: expiresAt(currentTime, profile.eventStreams.leaseTtlMs),
            createdAt: currentTime,
            updatedAt: currentTime,
          });
          return true;
        },
      );
      if (!acquired) throw new ApplicationError("rate_limited");

      let released = false;
      let releaseInFlight: Promise<void> | null = null;
      return {
        renewalIntervalMs: profile.eventStreams.renewalIntervalMs,
        async renew() {
          if (released) return false;
          const currentTime = now();
          const [renewed] = await options.database
            .update(runtimeEventStreamLeases)
            .set({
              expiresAt: expiresAt(
                currentTime,
                profile.eventStreams.leaseTtlMs,
              ),
              updatedAt: currentTime,
            })
            .where(
              and(
                eq(runtimeEventStreamLeases.leaseId, leaseId),
                eq(runtimeEventStreamLeases.profileVersion, profile.id),
                eq(
                  runtimeEventStreamLeases.environmentName,
                  environment.environmentName,
                ),
                gt(runtimeEventStreamLeases.expiresAt, currentTime),
              ),
            )
            .returning({ leaseId: runtimeEventStreamLeases.leaseId });
          return Boolean(renewed);
        },
        async release() {
          if (released) return;
          if (!releaseInFlight) {
            releaseInFlight = options.database
              .delete(runtimeEventStreamLeases)
              .where(
                and(
                  eq(runtimeEventStreamLeases.leaseId, leaseId),
                  eq(runtimeEventStreamLeases.profileVersion, profile.id),
                  eq(
                    runtimeEventStreamLeases.environmentName,
                    environment.environmentName,
                  ),
                ),
              )
              .then(() => {
                released = true;
              })
              .finally(() => {
                releaseInFlight = null;
              });
          }
          await releaseInFlight;
        },
      };
    },
  };
}
