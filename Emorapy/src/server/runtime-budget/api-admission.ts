import { and, eq } from "drizzle-orm";

import type { RuntimeBudgetEnvironment } from "@/server/config/runtime-budget-environment";
import type { EmorapyDatabase } from "@/server/data/database";
import { runtimeApiTokenBuckets } from "@/server/data/schema";
import { resolveRuntimeBudgetProfile } from "@/server/runtime-budget/budget-profiles";
import { runtimeBudgetScopeHash } from "@/server/runtime-budget/scope-hash";
import { ApplicationError } from "@/shared/contracts/application-error";

const tokenMicrounits = 1_000_000;

type ActiveEnvironment = Exclude<
  RuntimeBudgetEnvironment,
  { profileId: "disabled" }
>;

type BucketBoundary = "actor" | "environment";

type BucketDescriptor = Readonly<{
  boundary: BucketBoundary;
  scopeHash: string;
  refillPerMinute: number;
  capacityMicrounits: number;
}>;

function refilledAvailable(options: {
  availableMicrounits: number;
  lastRefillAt: Date;
  now: Date;
  refillPerMinute: number;
  capacityMicrounits: number;
}) {
  const elapsedMs = Math.max(
    0,
    options.now.getTime() - options.lastRefillAt.getTime(),
  );
  const refill = Math.floor(
    (elapsedMs * options.refillPerMinute * tokenMicrounits) / 60_000,
  );
  return Math.min(
    options.capacityMicrounits,
    options.availableMicrounits + refill,
  );
}

export async function admitAuthenticatedApiRequest(options: {
  database: EmorapyDatabase;
  environment: RuntimeBudgetEnvironment;
  actorId: string;
  now?: () => Date;
}) {
  if (options.environment.profileId === "disabled") return;

  const environment: ActiveEnvironment = options.environment;
  const profile = resolveRuntimeBudgetProfile(environment.profileId);
  if (!profile) return;
  const now = options.now?.() ?? new Date();
  const shared = {
    secret: environment.hashSecret,
    profileVersion: profile.id,
    environmentName: environment.environmentName,
  } as const;
  const buckets: readonly BucketDescriptor[] = [
    {
      boundary: "actor",
      scopeHash: runtimeBudgetScopeHash({
        ...shared,
        scopeKind: "actor",
        scopeValue: options.actorId,
      }),
      refillPerMinute: profile.authenticatedApi.actor.refillPerMinute,
      capacityMicrounits:
        profile.authenticatedApi.actor.burst * tokenMicrounits,
    },
    {
      boundary: "environment",
      scopeHash: runtimeBudgetScopeHash({
        ...shared,
        scopeKind: "environment",
        scopeValue: environment.environmentName,
      }),
      refillPerMinute: profile.authenticatedApi.environment.refillPerMinute,
      capacityMicrounits:
        profile.authenticatedApi.environment.burst * tokenMicrounits,
    },
  ];

  const admitted = await options.database.transaction(async (transaction) => {
    const states: Array<{
      descriptor: BucketDescriptor;
      availableMicrounits: number;
    }> = [];

    for (const descriptor of buckets) {
      await transaction
        .insert(runtimeApiTokenBuckets)
        .values({
          profileVersion: profile.id,
          environmentName: environment.environmentName,
          boundary: descriptor.boundary,
          scopeHash: descriptor.scopeHash,
          availableMicrounits: descriptor.capacityMicrounits,
          lastRefillAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing();

      const [row] = await transaction
        .select()
        .from(runtimeApiTokenBuckets)
        .where(
          and(
            eq(runtimeApiTokenBuckets.profileVersion, profile.id),
            eq(
              runtimeApiTokenBuckets.environmentName,
              environment.environmentName,
            ),
            eq(runtimeApiTokenBuckets.boundary, descriptor.boundary),
            eq(runtimeApiTokenBuckets.scopeHash, descriptor.scopeHash),
          ),
        )
        .for("update");

      if (!row) throw new Error("Runtime API budget bucket is unavailable.");
      states.push({
        descriptor,
        availableMicrounits: refilledAvailable({
          availableMicrounits: row.availableMicrounits,
          lastRefillAt: row.lastRefillAt,
          now,
          refillPerMinute: descriptor.refillPerMinute,
          capacityMicrounits: descriptor.capacityMicrounits,
        }),
      });
    }

    const allow = states.every(
      (state) => state.availableMicrounits >= tokenMicrounits,
    );

    for (const state of states) {
      await transaction
        .update(runtimeApiTokenBuckets)
        .set({
          availableMicrounits: allow
            ? state.availableMicrounits - tokenMicrounits
            : state.availableMicrounits,
          lastRefillAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(runtimeApiTokenBuckets.profileVersion, profile.id),
            eq(
              runtimeApiTokenBuckets.environmentName,
              environment.environmentName,
            ),
            eq(runtimeApiTokenBuckets.boundary, state.descriptor.boundary),
            eq(runtimeApiTokenBuckets.scopeHash, state.descriptor.scopeHash),
          ),
        );
    }

    return allow;
  });

  if (!admitted) throw new ApplicationError("rate_limited");
}
