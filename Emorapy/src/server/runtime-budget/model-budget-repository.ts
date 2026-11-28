import { isDeepStrictEqual } from "node:util";

import { and, eq, isNull, sql } from "drizzle-orm";

import type { RuntimeBudgetEnvironment } from "@/server/config/runtime-budget-environment";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  runtimeModelBudgetAttemptBindings,
  runtimeModelBudgetCounters,
  runtimeModelBudgetDecisions,
} from "@/server/data/schema";
import { resolveRuntimeBudgetProfile } from "@/server/runtime-budget/budget-profiles";
import { runtimeBudgetScopeHash } from "@/server/runtime-budget/scope-hash";
import type { Fraction } from "@/server/usage-metering/exact";

type ActiveEnvironment = Exclude<
  RuntimeBudgetEnvironment,
  { profileId: "disabled" }
>;
type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

export type ModelBudgetReservationInput = Readonly<{
  operationId: string;
  attemptNumber: number;
  principalScope: string;
  reservedNanoUsd: number;
}>;

type CounterBoundary =
  | "scope_hour"
  | "scope_day"
  | "environment_hour"
  | "environment_day"
  | "environment_spend_day";

type CounterDescriptor = Readonly<{
  boundary: CounterBoundary;
  scopeHash: string;
  windowStart: Date;
  increment: number;
  limit: number | null;
}>;

export type ModelBudgetReservationResult =
  | Readonly<{ status: "reserved" }>
  | Readonly<{ status: "denied" }>
  | Readonly<{ status: "duplicate" }>;

export type ModelBudgetAttemptReservationBinding = Readonly<{
  decisionId: string;
  spendScopeHash: string;
}>;

export type ModelBudgetAttemptReservationResult =
  | Readonly<{
      status: "reserved";
      binding: ModelBudgetAttemptReservationBinding;
    }>
  | Readonly<{ status: "denied" }>
  | Readonly<{ status: "duplicate" }>;

type ModelBudgetSettlementSourceEvent = Readonly<{
  sequence: number;
  eventDigest: string;
}>;

export type ModelBudgetAttemptSettlementEvidence =
  | Readonly<{
      schemaVersion: "native_model_budget_settlement/1";
      kind: "usage";
      sourceEvent: ModelBudgetSettlementSourceEvent;
      rateVersion: string;
      rateCardDigest: string;
      providerFactDigest: string;
      exactNanoUsd: Fraction;
    }>
  | Readonly<{
      schemaVersion: "native_model_budget_settlement/1";
      kind: "not_sent";
      sourceEvent: ModelBudgetSettlementSourceEvent;
    }>;

export type ModelBudgetAttemptSettlementResult =
  | Readonly<{ status: "settled" | "replayed"; actualNanoUsd: number }>
  | Readonly<{ status: "pending"; reason: string }>
  | Readonly<{ status: "conflict" }>;

function utcHourStart(now: Date) {
  const value = new Date(now);
  value.setUTCMinutes(0, 0, 0);
  return value;
}

function utcDayStart(now: Date) {
  const value = new Date(now);
  value.setUTCHours(0, 0, 0, 0);
  return value;
}

function requireSafeAmount(value: number, allowZero: boolean) {
  if (
    !Number.isSafeInteger(value) ||
    value < 0 ||
    (!allowZero && value === 0)
  ) {
    throw new Error("Runtime model budget amount is invalid.");
  }
}

function requireActiveProfile(profileId: ActiveEnvironment["profileId"]) {
  const profile = resolveRuntimeBudgetProfile(profileId);
  if (!profile) throw new Error("An active model budget profile is required.");
  return profile;
}

async function databaseNowUsing(transaction: Transaction): Promise<Date> {
  const result = await transaction.execute<{ milliseconds: string }>(
    sql`select floor(extract(epoch from date_trunc('milliseconds', clock_timestamp())) * 1000)::bigint::text as milliseconds`,
  );
  const milliseconds = result.rows[0]?.milliseconds;
  if (
    typeof milliseconds !== "string" ||
    !/^-?(0|[1-9]\d{0,15})$/.test(milliseconds)
  ) {
    throw new Error("Runtime model budget clock is unavailable.");
  }
  const parsedMilliseconds = Number(milliseconds);
  const now = new Date(parsedMilliseconds);
  if (
    !Number.isSafeInteger(parsedMilliseconds) ||
    now.getTime() !== parsedMilliseconds
  ) {
    throw new Error("Runtime model budget clock is unavailable.");
  }
  return now;
}

export function createModelBudgetRepository(options: {
  database: EmorapyDatabase;
  environment: ActiveEnvironment;
  now?: () => Date;
  omitRequestCountLimits?: () => boolean;
}) {
  const profile = requireActiveProfile(options.environment.profileId);
  const environmentName = options.environment.environmentName;
  const hashSecret = options.environment.hashSecret;
  const environmentHash = runtimeBudgetScopeHash({
    secret: hashSecret,
    profileVersion: profile.id,
    environmentName,
    scopeKind: "environment",
    scopeValue: environmentName,
  });

  async function reserveUsing(
    transaction: Transaction,
    input: ModelBudgetReservationInput,
    now: Date,
  ): Promise<ModelBudgetAttemptReservationResult> {
    const hourStart = utcHourStart(now);
    const dayStart = utcDayStart(now);
    const scopeHash = runtimeBudgetScopeHash({
      secret: hashSecret,
      profileVersion: profile.id,
      environmentName,
      scopeKind: "model",
      scopeValue: input.principalScope,
    });
    const counters: readonly CounterDescriptor[] = [
      {
        boundary: "scope_hour",
        scopeHash,
        windowStart: hourStart,
        increment: 1,
        limit: profile.model.scope.perUtcHour,
      },
      {
        boundary: "scope_day",
        scopeHash,
        windowStart: dayStart,
        increment: 1,
        limit: profile.model.scope.perUtcDay,
      },
      {
        boundary: "environment_hour",
        scopeHash: environmentHash,
        windowStart: hourStart,
        increment: 1,
        limit: profile.model.environment.perUtcHour,
      },
      {
        boundary: "environment_day",
        scopeHash: environmentHash,
        windowStart: dayStart,
        increment: 1,
        limit: profile.model.environment.perUtcDay,
      },
      {
        boundary: "environment_spend_day",
        scopeHash: environmentHash,
        windowStart: dayStart,
        increment: input.reservedNanoUsd,
        limit: profile.model.environment.nanoUsdPerUtcDay,
      },
    ];
    const spendScopeHash = counters.find(
      ({ boundary }) => boundary === "environment_spend_day",
    )?.scopeHash;
    if (!spendScopeHash) {
      throw new Error("Runtime model budget spend scope is unavailable.");
    }

    const decisionLock = [
      profile.id,
      environmentName,
      input.operationId,
      input.attemptNumber,
    ].join(":");
    await transaction.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${decisionLock}, 0))`,
    );

    const [existing] = await transaction
      .select({ state: runtimeModelBudgetDecisions.state })
      .from(runtimeModelBudgetDecisions)
      .where(
        and(
          eq(runtimeModelBudgetDecisions.profileVersion, profile.id),
          eq(runtimeModelBudgetDecisions.environmentName, environmentName),
          eq(runtimeModelBudgetDecisions.operationId, input.operationId),
          eq(runtimeModelBudgetDecisions.attemptNumber, input.attemptNumber),
        ),
      );
    if (existing) {
      return existing.state === "denied"
        ? { status: "denied" }
        : { status: "duplicate" };
    }

    const states: Array<{
      descriptor: CounterDescriptor;
      usedUnits: number;
    }> = [];
    const omitRequestCountLimits = options.omitRequestCountLimits?.() === true;
    for (const descriptor of counters) {
      if (
        omitRequestCountLimits &&
        descriptor.boundary !== "environment_spend_day"
      )
        continue;
      await transaction
        .insert(runtimeModelBudgetCounters)
        .values({
          profileVersion: profile.id,
          environmentName,
          boundary: descriptor.boundary,
          scopeHash: descriptor.scopeHash,
          windowStart: descriptor.windowStart,
          usedUnits: 0,
          updatedAt: now,
        })
        .onConflictDoNothing();

      const [row] = await transaction
        .select({ usedUnits: runtimeModelBudgetCounters.usedUnits })
        .from(runtimeModelBudgetCounters)
        .where(
          and(
            eq(runtimeModelBudgetCounters.profileVersion, profile.id),
            eq(runtimeModelBudgetCounters.environmentName, environmentName),
            eq(runtimeModelBudgetCounters.boundary, descriptor.boundary),
            eq(runtimeModelBudgetCounters.scopeHash, descriptor.scopeHash),
            eq(runtimeModelBudgetCounters.windowStart, descriptor.windowStart),
          ),
        )
        .for("update");
      if (!row) throw new Error("Runtime model budget counter is missing.");
      states.push({ descriptor, usedUnits: row.usedUnits });
    }

    const allowed = states.every(
      ({ descriptor, usedUnits }) =>
        descriptor.limit === null ||
        usedUnits + descriptor.increment <= descriptor.limit,
    );
    if (!allowed) {
      await transaction.insert(runtimeModelBudgetDecisions).values({
        profileVersion: profile.id,
        environmentName,
        operationId: input.operationId,
        attemptNumber: input.attemptNumber,
        scopeHash,
        hourWindowStart: hourStart,
        dayWindowStart: dayStart,
        state: "denied",
        reservedNanoUsd: 0,
        createdAt: now,
      });
      return { status: "denied" };
    }

    for (const state of states) {
      await transaction
        .update(runtimeModelBudgetCounters)
        .set({
          usedUnits: state.usedUnits + state.descriptor.increment,
          updatedAt: now,
        })
        .where(
          and(
            eq(runtimeModelBudgetCounters.profileVersion, profile.id),
            eq(runtimeModelBudgetCounters.environmentName, environmentName),
            eq(runtimeModelBudgetCounters.boundary, state.descriptor.boundary),
            eq(
              runtimeModelBudgetCounters.scopeHash,
              state.descriptor.scopeHash,
            ),
            eq(
              runtimeModelBudgetCounters.windowStart,
              state.descriptor.windowStart,
            ),
          ),
        );
    }
    const [decision] = await transaction
      .insert(runtimeModelBudgetDecisions)
      .values({
        profileVersion: profile.id,
        environmentName,
        operationId: input.operationId,
        attemptNumber: input.attemptNumber,
        scopeHash,
        hourWindowStart: hourStart,
        dayWindowStart: dayStart,
        state: "reserved",
        reservedNanoUsd: input.reservedNanoUsd,
        createdAt: now,
      })
      .returning({ decisionId: runtimeModelBudgetDecisions.decisionId });
    if (!decision) {
      throw new Error("Runtime model budget reservation is unavailable.");
    }
    return {
      status: "reserved",
      binding: {
        decisionId: decision.decisionId,
        spendScopeHash,
      },
    };
  }

  function legacyResult(
    result: ModelBudgetAttemptReservationResult,
  ): ModelBudgetReservationResult {
    return { status: result.status };
  }

  return {
    scope: Object.freeze({
      profileVersion: profile.id,
      environmentName,
    }),

    async reserve(
      input: ModelBudgetReservationInput,
    ): Promise<ModelBudgetReservationResult> {
      requireSafeAmount(input.reservedNanoUsd, false);
      const now = options.now?.() ?? new Date();
      return options.database.transaction(async (transaction) =>
        legacyResult(await reserveUsing(transaction, input, now)),
      );
    },

    async reserveWithin(
      transaction: Transaction,
      input: ModelBudgetReservationInput,
    ): Promise<ModelBudgetReservationResult> {
      requireSafeAmount(input.reservedNanoUsd, false);
      const now = await databaseNowUsing(transaction);
      return legacyResult(await reserveUsing(transaction, input, now));
    },

    async reserveAttemptWithin(
      transaction: Transaction,
      input: ModelBudgetReservationInput,
    ): Promise<ModelBudgetAttemptReservationResult> {
      requireSafeAmount(input.reservedNanoUsd, false);
      const now = await databaseNowUsing(transaction);
      return reserveUsing(transaction, input, now);
    },

    async settleAttemptWithin(
      transaction: Transaction,
      input: Readonly<{
        attemptId: string;
        operationId: string;
        attemptNumber: number;
        actualNanoUsd: number;
        evidence: ModelBudgetAttemptSettlementEvidence;
      }>,
    ): Promise<ModelBudgetAttemptSettlementResult> {
      requireSafeAmount(input.actualNanoUsd, true);
      const [attemptBinding] = await transaction
        .select()
        .from(runtimeModelBudgetAttemptBindings)
        .where(eq(runtimeModelBudgetAttemptBindings.attemptId, input.attemptId))
        .limit(1)
        .for("update");
      if (
        !attemptBinding ||
        !/^[a-f0-9]{64}$/.test(attemptBinding.spendScopeHash)
      ) {
        return { status: "pending", reason: "binding_unavailable" };
      }

      const [decision] = await transaction
        .select()
        .from(runtimeModelBudgetDecisions)
        .where(
          and(
            eq(
              runtimeModelBudgetDecisions.decisionId,
              attemptBinding.decisionId,
            ),
            eq(runtimeModelBudgetDecisions.profileVersion, profile.id),
            eq(runtimeModelBudgetDecisions.environmentName, environmentName),
            eq(runtimeModelBudgetDecisions.operationId, input.operationId),
            eq(runtimeModelBudgetDecisions.attemptNumber, input.attemptNumber),
          ),
        )
        .limit(1)
        .for("update");
      if (!decision) {
        return { status: "pending", reason: "decision_unavailable" };
      }

      if (decision.state === "settled") {
        if (attemptBinding.settlementEvidence === null) {
          return { status: "pending", reason: "settlement_evidence_missing" };
        }
        if (
          decision.settledNanoUsd === input.actualNanoUsd &&
          isDeepStrictEqual(attemptBinding.settlementEvidence, input.evidence)
        ) {
          return {
            status: "replayed",
            actualNanoUsd: input.actualNanoUsd,
          };
        }
        return { status: "conflict" };
      }
      if (
        decision.state !== "reserved" ||
        attemptBinding.settlementEvidence !== null ||
        !Number.isSafeInteger(decision.reservedNanoUsd) ||
        decision.reservedNanoUsd <= 0 ||
        input.actualNanoUsd > decision.reservedNanoUsd
      ) {
        return { status: "pending", reason: "reservation_unavailable" };
      }

      const [spendCounter] = await transaction
        .select()
        .from(runtimeModelBudgetCounters)
        .where(
          and(
            eq(runtimeModelBudgetCounters.profileVersion, profile.id),
            eq(runtimeModelBudgetCounters.environmentName, environmentName),
            eq(runtimeModelBudgetCounters.boundary, "environment_spend_day"),
            eq(
              runtimeModelBudgetCounters.scopeHash,
              attemptBinding.spendScopeHash,
            ),
            eq(runtimeModelBudgetCounters.windowStart, decision.dayWindowStart),
          ),
        )
        .limit(1)
        .for("update");
      if (
        !spendCounter ||
        !Number.isSafeInteger(spendCounter.usedUnits) ||
        spendCounter.usedUnits < decision.reservedNanoUsd
      ) {
        return { status: "pending", reason: "spend_counter_unavailable" };
      }

      const nextUsedUnits =
        BigInt(spendCounter.usedUnits) -
        BigInt(decision.reservedNanoUsd) +
        BigInt(input.actualNanoUsd);
      if (
        nextUsedUnits < 0n ||
        nextUsedUnits > BigInt(Number.MAX_SAFE_INTEGER)
      ) {
        return { status: "pending", reason: "spend_counter_range" };
      }
      const now = await databaseNowUsing(transaction);
      const [updatedCounter] = await transaction
        .update(runtimeModelBudgetCounters)
        .set({ usedUnits: Number(nextUsedUnits), updatedAt: now })
        .where(
          and(
            eq(runtimeModelBudgetCounters.profileVersion, profile.id),
            eq(runtimeModelBudgetCounters.environmentName, environmentName),
            eq(runtimeModelBudgetCounters.boundary, "environment_spend_day"),
            eq(
              runtimeModelBudgetCounters.scopeHash,
              attemptBinding.spendScopeHash,
            ),
            eq(runtimeModelBudgetCounters.windowStart, decision.dayWindowStart),
          ),
        )
        .returning({ usedUnits: runtimeModelBudgetCounters.usedUnits });
      if (!updatedCounter) {
        throw new Error("Runtime model spend counter update was unavailable.");
      }

      const [updatedAttemptBinding] = await transaction
        .update(runtimeModelBudgetAttemptBindings)
        .set({ settlementEvidence: input.evidence })
        .where(
          and(
            eq(runtimeModelBudgetAttemptBindings.attemptId, input.attemptId),
            eq(
              runtimeModelBudgetAttemptBindings.decisionId,
              decision.decisionId,
            ),
            isNull(runtimeModelBudgetAttemptBindings.settlementEvidence),
          ),
        )
        .returning({ attemptId: runtimeModelBudgetAttemptBindings.attemptId });
      if (!updatedAttemptBinding) {
        throw new Error(
          "Runtime model settlement evidence update was unavailable.",
        );
      }

      const [updatedDecision] = await transaction
        .update(runtimeModelBudgetDecisions)
        .set({
          state: "settled",
          settledNanoUsd: input.actualNanoUsd,
          settledAt: now,
        })
        .where(
          and(
            eq(runtimeModelBudgetDecisions.decisionId, decision.decisionId),
            eq(runtimeModelBudgetDecisions.state, "reserved"),
          ),
        )
        .returning({ decisionId: runtimeModelBudgetDecisions.decisionId });
      if (!updatedDecision) {
        throw new Error("Runtime model settlement update was unavailable.");
      }
      return { status: "settled", actualNanoUsd: input.actualNanoUsd };
    },

    async settle(input: {
      operationId: string;
      attemptNumber: number;
      actualNanoUsd: number;
    }) {
      requireSafeAmount(input.actualNanoUsd, true);
      const now = options.now?.() ?? new Date();
      await options.database.transaction(async (transaction) => {
        const [decision] = await transaction
          .select()
          .from(runtimeModelBudgetDecisions)
          .where(
            and(
              eq(runtimeModelBudgetDecisions.profileVersion, profile.id),
              eq(runtimeModelBudgetDecisions.environmentName, environmentName),
              eq(runtimeModelBudgetDecisions.operationId, input.operationId),
              eq(
                runtimeModelBudgetDecisions.attemptNumber,
                input.attemptNumber,
              ),
            ),
          )
          .for("update");
        if (!decision || decision.state !== "reserved") return;
        if (input.actualNanoUsd > decision.reservedNanoUsd) {
          throw new Error(
            "Runtime model settlement cannot exceed its reservation.",
          );
        }

        const [spendCounter] = await transaction
          .select()
          .from(runtimeModelBudgetCounters)
          .where(
            and(
              eq(runtimeModelBudgetCounters.profileVersion, profile.id),
              eq(runtimeModelBudgetCounters.environmentName, environmentName),
              eq(runtimeModelBudgetCounters.boundary, "environment_spend_day"),
              eq(runtimeModelBudgetCounters.scopeHash, environmentHash),
              eq(
                runtimeModelBudgetCounters.windowStart,
                decision.dayWindowStart,
              ),
            ),
          )
          .for("update");
        if (!spendCounter) {
          throw new Error("Runtime model spend counter is missing.");
        }

        await transaction
          .update(runtimeModelBudgetCounters)
          .set({
            usedUnits: Math.max(
              0,
              spendCounter.usedUnits -
                decision.reservedNanoUsd +
                input.actualNanoUsd,
            ),
            updatedAt: now,
          })
          .where(
            and(
              eq(runtimeModelBudgetCounters.profileVersion, profile.id),
              eq(runtimeModelBudgetCounters.environmentName, environmentName),
              eq(runtimeModelBudgetCounters.boundary, "environment_spend_day"),
              eq(runtimeModelBudgetCounters.scopeHash, environmentHash),
              eq(
                runtimeModelBudgetCounters.windowStart,
                decision.dayWindowStart,
              ),
            ),
          );
        await transaction
          .update(runtimeModelBudgetDecisions)
          .set({
            state: "settled",
            settledNanoUsd: input.actualNanoUsd,
            settledAt: now,
          })
          .where(
            eq(runtimeModelBudgetDecisions.decisionId, decision.decisionId),
          );
      });
    },
  };
}
