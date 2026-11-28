import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import {
  sharedRolloutScopeDigest,
  type SharedRolloutScope,
} from "@/server/ai/provider-control/shared-scoped-rollout-contract";
import type { EmorapyDatabase } from "@/server/data/database";
import { providerScopedRolloutAuthorities } from "@/server/data/schema";
import type { ProviderOperationTransaction } from "./provider-operation-service";
import { ApplicationError } from "@/shared/contracts/application-error";
import {
  qualificationClaimProofSchema,
  type QualificationClaimProof,
} from "@/server/ai/provider-control/shared-semantic-qualification-contract";
import { readSharedQualificationBindingUsing } from "./shared-semantic-qualification-service";

type Database = EmorapyDatabase | ProviderOperationTransaction;
const authorityInput = z
  .object({
    rolloutId: z.uuid(),
    qualificationEpochId: z.uuid().nullable().default(null),
    scopeDigest: z.string().regex(/^[a-f0-9]{64}$/),
    providerExecutionProfileDigest: z.string().regex(/^[a-f0-9]{64}$/),
    revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    state: z.enum(["disabled", "active"]),
    notBefore: z.date(),
    expiresAt: z.date(),
    ceilingNanoUsd: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  })
  .strict()
  .refine(
    (v) =>
      v.expiresAt > v.notBefore &&
      v.expiresAt.getTime() - v.notBefore.getTime() <= 3600000,
  );
const deny = () => {
  throw new ApplicationError("model_unavailable", {
    currentState: "shared_ai_not_available",
  });
};

export function createSharedScopedRolloutService(options: {
  database: EmorapyDatabase;
  fixtureNamespace: string;
  profileDigest: string;
  mode: "disabled" | "scoped";
  now?: () => Date;
}) {
  const now = options.now ?? (() => new Date());
  function match(scope: SharedRolloutScope) {
    let digest: string;
    try {
      digest = sharedRolloutScopeDigest(options.fixtureNamespace, scope);
    } catch {
      return null;
    }
    return and(
      eq(
        providerScopedRolloutAuthorities.fixtureNamespace,
        options.fixtureNamespace,
      ),
      eq(providerScopedRolloutAuthorities.scopeDigest, digest),
      eq(
        providerScopedRolloutAuthorities.providerExecutionProfileDigest,
        options.profileDigest,
      ),
      eq(providerScopedRolloutAuthorities.state, "active"),
      eq(providerScopedRolloutAuthorities.taskId, "AI-SHR-CONVERSE-001"),
    );
  }
  function valid(
    row: typeof providerScopedRolloutAuthorities.$inferSelect | undefined,
  ) {
    const time = now();
    return (
      !!row &&
      row.notBefore <= time &&
      row.expiresAt > time &&
      row.claimedOperationId === null
    );
  }
  return {
    // No HTTP route or automatic runtime activation calls this operator method.
    async register(input: z.input<typeof authorityInput>) {
      const value = authorityInput.parse(input);
      await options.database.insert(providerScopedRolloutAuthorities).values({
        ...value,
        fixtureNamespace: options.fixtureNamespace,
        taskId: "AI-SHR-CONVERSE-001",
      });
    },
    async activate(rolloutId: string, expectedRevision: number) {
      z.uuid().parse(rolloutId);
      z.number()
        .int()
        .positive()
        .max(Number.MAX_SAFE_INTEGER - 1)
        .parse(expectedRevision);
      return options.database.transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(providerScopedRolloutAuthorities)
          .where(
            and(
              eq(providerScopedRolloutAuthorities.rolloutId, rolloutId),
              eq(
                providerScopedRolloutAuthorities.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(
                providerScopedRolloutAuthorities.providerExecutionProfileDigest,
                options.profileDigest,
              ),
              eq(providerScopedRolloutAuthorities.revision, expectedRevision),
              eq(providerScopedRolloutAuthorities.state, "disabled"),
            ),
          )
          .for("update");
        if (!row || !valid(row)) return deny();
        if (
          row.qualificationEpochId &&
          !(await readSharedQualificationBindingUsing(tx, {
            namespace: options.fixtureNamespace,
            epochId: row.qualificationEpochId,
            profileDigest: options.profileDigest,
            scopeDigest: row.scopeDigest,
            now: now(),
          }))
        )
          return deny();
        await tx
          .update(providerScopedRolloutAuthorities)
          .set({
            state: "active",
            revision: expectedRevision + 1,
            updatedAt: now(),
          })
          .where(
            and(
              eq(providerScopedRolloutAuthorities.rolloutId, rolloutId),
              eq(
                providerScopedRolloutAuthorities.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerScopedRolloutAuthorities.revision, expectedRevision),
            ),
          );
      });
    },
    async revoke(rolloutId: string, expectedRevision: number) {
      z.uuid().parse(rolloutId);
      z.number()
        .int()
        .positive()
        .max(Number.MAX_SAFE_INTEGER - 1)
        .parse(expectedRevision);
      const rows = await options.database
        .update(providerScopedRolloutAuthorities)
        .set({
          state: "revoked",
          revision: expectedRevision + 1,
          updatedAt: now(),
        })
        .where(
          and(
            eq(providerScopedRolloutAuthorities.rolloutId, rolloutId),
            eq(
              providerScopedRolloutAuthorities.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(
              providerScopedRolloutAuthorities.providerExecutionProfileDigest,
              options.profileDigest,
            ),
            eq(providerScopedRolloutAuthorities.revision, expectedRevision),
            inArray(providerScopedRolloutAuthorities.state, [
              "disabled",
              "active",
              "consumed",
            ]),
          ),
        )
        .returning({ rolloutId: providerScopedRolloutAuthorities.rolloutId });
      if (rows.length !== 1) return deny();
    },
    async resolve(
      scope: SharedRolloutScope | null,
      database: Database = options.database,
    ) {
      if (options.mode !== "scoped" || !scope) return null;
      const filter = match(scope);
      if (!filter) return null;
      const [row] = await database
        .select()
        .from(providerScopedRolloutAuthorities)
        .where(filter)
        .limit(1);
      return valid(row) ? row! : null;
    },
    async available(
      scope: SharedRolloutScope | null,
      database: Database = options.database,
    ) {
      if (options.mode !== "scoped" || !scope) return false;
      const filter = match(scope);
      if (!filter) return false;
      const [row] = await database
        .select()
        .from(providerScopedRolloutAuthorities)
        .where(filter)
        .limit(1);
      return valid(row);
    },
    async claimWithin(
      transaction: ProviderOperationTransaction,
      scope: SharedRolloutScope | null,
      operationId: string,
      reservedNanoUsd: number,
      proof?: QualificationClaimProof,
    ) {
      if (
        options.mode !== "scoped" ||
        !scope ||
        !Number.isSafeInteger(reservedNanoUsd) ||
        reservedNanoUsd <= 0
      )
        return deny();
      const filter = match(scope);
      if (!filter) return deny();
      // The write-ahead provider attempt and this run-wide single-use claim commit together.
      const [row] = await transaction
        .select()
        .from(providerScopedRolloutAuthorities)
        .where(filter)
        .limit(1)
        .for("update");
      if (!row || !valid(row) || reservedNanoUsd > row.ceilingNanoUsd)
        return deny();
      if (row.qualificationEpochId) {
        const parsed = qualificationClaimProofSchema.safeParse(proof);
        if (!parsed.success || parsed.data.epochId !== row.qualificationEpochId)
          return deny();
        const bound = await readSharedQualificationBindingUsing(transaction, {
          namespace: options.fixtureNamespace,
          epochId: row.qualificationEpochId,
          profileDigest: options.profileDigest,
          scopeDigest: row.scopeDigest,
          now: now(),
        });
        if (!bound || bound.breaker.breakerId !== parsed.data.breakerId)
          return deny();
      } else if (proof !== undefined) return deny();
      const time = now();
      if (time >= row.expiresAt || time < row.notBefore) return deny();
      const claimed = await transaction
        .update(providerScopedRolloutAuthorities)
        .set({
          state: "consumed",
          claimedOperationId: operationId,
          claimedProjectionHash: proof?.projectionHash ?? null,
          reservedNanoUsd,
          claimedAt: time,
          updatedAt: time,
        })
        .where(
          and(
            eq(providerScopedRolloutAuthorities.rolloutId, row.rolloutId),
            eq(
              providerScopedRolloutAuthorities.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(providerScopedRolloutAuthorities.revision, row.revision),
            sql`${providerScopedRolloutAuthorities.claimedOperationId} is null`,
          ),
        )
        .returning({ rolloutId: providerScopedRolloutAuthorities.rolloutId });
      if (claimed.length !== 1) return deny();
    },
  };
}
