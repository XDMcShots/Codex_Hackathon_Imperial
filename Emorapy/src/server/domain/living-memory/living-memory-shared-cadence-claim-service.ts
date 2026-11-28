import { createHash, randomBytes } from "node:crypto";

import { and, asc, eq, lte, or, sql } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  sharedLivingMemoryCadenceIntents,
  sharedLivingMemoryCadenceIntentSources,
  sharedLivingMemoryCadenceIntentStates,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";

import { hashSharedLivingMemoryCadenceValue } from "./living-memory-shared-cadence-context";
import { sharedLivingMemoryCadencePolicyVersion } from "./living-memory-shared-cadence-policy";
import { loadEligibleSharedLivingMemorySystemCheckpointUsing } from "./living-memory-shared-learning-checkpoint";
import { hasOpenSharedModelProposalUsing } from "./living-memory-shared-proposal-state";

export const sharedLivingMemoryPreExposureClaimLeaseMs = 5 * 60 * 1000;

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  enabled: boolean;
  now?: () => Date;
  createClaimToken?: () => string;
}>;

type StaleReason = "authority_not_current" | "proposal_already_open";

export type SharedLivingMemoryCadenceClaimDecision =
  | Readonly<{ kind: "idle" }>
  | Readonly<{
      kind: "stale";
      intentId: string;
      reason: StaleReason;
      stateVersion: number;
    }>
  | Readonly<{
      kind: "claimed";
      intentId: string;
      claimToken: string;
      stateVersion: number;
      leaseExpiresAt: string;
      checkpointRequest: Readonly<{
        relationshipId: string;
        caseId: string;
        roomId: string;
        checkpointMessageId: string;
        expectedCheckpointMessageVersion: number;
        expectedCheckpointFutureUseVersion: number;
        expectedRelationshipVersion: number;
        sourceMessageIds: readonly string[];
      }>;
    }>;

function sha256(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function defaultClaimToken() {
  return randomBytes(32).toString("base64url");
}

export function createLivingMemorySharedCadenceClaimService(options: Options) {
  const now = options.now ?? (() => new Date());
  const createClaimToken = options.createClaimToken ?? defaultClaimToken;

  async function claimNextIntent(
    relationshipId: string,
  ): Promise<SharedLivingMemoryCadenceClaimDecision> {
    if (!options.enabled) throw new ApplicationError("forbidden");
    return options.database.transaction(async (transaction) => {
      await transaction.execute(sql`
        select id from relationships
        where fixture_namespace = ${options.fixtureNamespace}
          and id = ${relationshipId}
        for update
      `);
      const evaluatedAt = now();
      const [candidate] = await transaction
        .select({
          intent: sharedLivingMemoryCadenceIntents,
          state: sharedLivingMemoryCadenceIntentStates,
        })
        .from(sharedLivingMemoryCadenceIntents)
        .innerJoin(
          sharedLivingMemoryCadenceIntentStates,
          eq(
            sharedLivingMemoryCadenceIntentStates.intentId,
            sharedLivingMemoryCadenceIntents.id,
          ),
        )
        .where(
          and(
            eq(
              sharedLivingMemoryCadenceIntents.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(sharedLivingMemoryCadenceIntents.relationshipId, relationshipId),
            or(
              eq(sharedLivingMemoryCadenceIntentStates.status, "pending"),
              and(
                eq(sharedLivingMemoryCadenceIntentStates.status, "claimed"),
                lte(
                  sharedLivingMemoryCadenceIntentStates.leaseExpiresAt,
                  evaluatedAt,
                ),
              ),
            ),
          ),
        )
        .orderBy(asc(sharedLivingMemoryCadenceIntents.createdAt))
        .limit(1);
      if (!candidate) return { kind: "idle" };

      await transaction.execute(sql`
        select intent_id from shared_living_memory_cadence_intent_states
        where fixture_namespace = ${options.fixtureNamespace}
          and intent_id = ${candidate.intent.id}
        for update
      `);
      const sources = await transaction
        .select()
        .from(sharedLivingMemoryCadenceIntentSources)
        .where(
          and(
            eq(
              sharedLivingMemoryCadenceIntentSources.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(
              sharedLivingMemoryCadenceIntentSources.intentId,
              candidate.intent.id,
            ),
          ),
        )
        .orderBy(asc(sharedLivingMemoryCadenceIntentSources.ordinal));
      const checkpointSource = sources.find(
        (source) => source.messageId === candidate.intent.checkpointMessageId,
      );
      if (!checkpointSource || sources.length < 2) {
        throw new ApplicationError("internal_failure");
      }
      const checkpointRequest = {
        relationshipId: candidate.intent.relationshipId,
        caseId: candidate.intent.caseId,
        roomId: candidate.intent.roomId,
        checkpointMessageId: candidate.intent.checkpointMessageId,
        expectedCheckpointMessageVersion:
          candidate.intent.checkpointMessageVersion,
        expectedCheckpointFutureUseVersion:
          checkpointSource.sourceAuthorFutureUseVersion,
        expectedRelationshipVersion: candidate.intent.relationshipVersion,
        sourceMessageIds: sources.map((source) => source.messageId),
      } as const;

      let checkpoint: Awaited<
        ReturnType<typeof loadEligibleSharedLivingMemorySystemCheckpointUsing>
      >;
      try {
        checkpoint = await loadEligibleSharedLivingMemorySystemCheckpointUsing(
          transaction,
          {
            fixtureNamespace: options.fixtureNamespace,
            request: checkpointRequest,
            now: evaluatedAt,
            lock: true,
          },
        );
      } catch (error) {
        if (!(error instanceof ApplicationError)) throw error;
        return terminalizeStale(
          candidate.intent.id,
          candidate.state.version,
          "authority_not_current",
          evaluatedAt,
        );
      }

      const canonicalIntentManifestHash = hashSharedLivingMemoryCadenceValue({
        policyVersion: sharedLivingMemoryCadencePolicyVersion,
        relationshipId: candidate.intent.relationshipId,
        relationshipVersion: candidate.intent.relationshipVersion,
        caseId: candidate.intent.caseId,
        roomId: candidate.intent.roomId,
        triggerEventId: candidate.intent.triggerEventId,
        triggerEventSequence: candidate.intent.triggerEventSequence,
        sources: sources.map((source) => ({
          id: source.messageId,
          version: source.messageVersion,
          sequence: source.messageSequence,
          authorUserId: source.sourceUserId,
          sourceAuthorFutureUseVersion: source.sourceAuthorFutureUseVersion,
          contentHash: source.contentHash,
        })),
      });
      const checkpointManifest = checkpoint.sources.map((source) => ({
        id: source.id,
        version: source.version,
        sequence: source.sequence,
        authorUserId: source.authorUserId,
        sourceAuthorFutureUseVersion: source.sourceAuthorFutureUseVersion,
        contentHash: source.contentHash,
      }));
      const intentManifest = sources.map((source) => ({
        id: source.messageId,
        version: source.messageVersion,
        sequence: source.messageSequence,
        authorUserId: source.sourceUserId,
        sourceAuthorFutureUseVersion: source.sourceAuthorFutureUseVersion,
        contentHash: source.contentHash,
      }));
      if (
        candidate.intent.policyVersion !==
          sharedLivingMemoryCadencePolicyVersion ||
        candidate.intent.inputManifestHash !== canonicalIntentManifestHash ||
        candidate.intent.participantSetDigest !==
          checkpoint.participantSetDigest ||
        candidate.intent.memoryAuthoritySetDigest !==
          checkpoint.memoryAuthoritySetDigest ||
        hashSharedLivingMemoryCadenceValue(intentManifest) !==
          hashSharedLivingMemoryCadenceValue(checkpointManifest)
      ) {
        throw new ApplicationError("internal_failure");
      }
      if (
        await hasOpenSharedModelProposalUsing(
          transaction,
          options.fixtureNamespace,
          relationshipId,
        )
      ) {
        return terminalizeStale(
          candidate.intent.id,
          candidate.state.version,
          "proposal_already_open",
          evaluatedAt,
        );
      }

      const claimToken = createClaimToken();
      if (claimToken.length < 32) {
        throw new ApplicationError("internal_failure");
      }
      const leaseExpiresAt = new Date(
        evaluatedAt.getTime() + sharedLivingMemoryPreExposureClaimLeaseMs,
      );
      const [claimed] = await transaction
        .update(sharedLivingMemoryCadenceIntentStates)
        .set({
          status: "claimed",
          version: candidate.state.version + 1,
          claimTokenHash: sha256(claimToken),
          lastClaimedAt: evaluatedAt,
          leaseExpiresAt,
          terminalReason: null,
          updatedAt: evaluatedAt,
        })
        .where(
          and(
            eq(
              sharedLivingMemoryCadenceIntentStates.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(
              sharedLivingMemoryCadenceIntentStates.intentId,
              candidate.intent.id,
            ),
            eq(
              sharedLivingMemoryCadenceIntentStates.version,
              candidate.state.version,
            ),
          ),
        )
        .returning({ version: sharedLivingMemoryCadenceIntentStates.version });
      if (!claimed) throw new ApplicationError("retryable_failure");
      return {
        kind: "claimed",
        intentId: candidate.intent.id,
        claimToken,
        stateVersion: claimed.version,
        leaseExpiresAt: leaseExpiresAt.toISOString(),
        checkpointRequest,
      };

      async function terminalizeStale(
        intentId: string,
        expectedVersion: number,
        reason: StaleReason,
        terminalAt: Date,
      ): Promise<SharedLivingMemoryCadenceClaimDecision> {
        const [stale] = await transaction
          .update(sharedLivingMemoryCadenceIntentStates)
          .set({
            status: "stale",
            version: expectedVersion + 1,
            claimTokenHash: null,
            leaseExpiresAt: null,
            terminalReason: reason,
            updatedAt: terminalAt,
          })
          .where(
            and(
              eq(
                sharedLivingMemoryCadenceIntentStates.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(sharedLivingMemoryCadenceIntentStates.intentId, intentId),
              eq(
                sharedLivingMemoryCadenceIntentStates.version,
                expectedVersion,
              ),
            ),
          )
          .returning({
            version: sharedLivingMemoryCadenceIntentStates.version,
          });
        if (!stale) throw new ApplicationError("retryable_failure");
        return {
          kind: "stale",
          intentId,
          reason,
          stateVersion: stale.version,
        };
      }
    });
  }

  async function releasePreExposureClaim(
    input: Readonly<{
      intentId: string;
      claimToken: string;
      expectedStateVersion: number;
    }>,
  ) {
    if (!options.enabled) throw new ApplicationError("forbidden");
    if (input.claimToken.length < 32) {
      throw new ApplicationError("invalid_request");
    }
    const [released] = await options.database
      .update(sharedLivingMemoryCadenceIntentStates)
      .set({
        status: "pending",
        version: input.expectedStateVersion + 1,
        claimTokenHash: null,
        leaseExpiresAt: null,
        terminalReason: null,
        updatedAt: now(),
      })
      .where(
        and(
          eq(
            sharedLivingMemoryCadenceIntentStates.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(sharedLivingMemoryCadenceIntentStates.intentId, input.intentId),
          eq(sharedLivingMemoryCadenceIntentStates.status, "claimed"),
          eq(
            sharedLivingMemoryCadenceIntentStates.version,
            input.expectedStateVersion,
          ),
          eq(
            sharedLivingMemoryCadenceIntentStates.claimTokenHash,
            sha256(input.claimToken),
          ),
        ),
      )
      .returning({ version: sharedLivingMemoryCadenceIntentStates.version });
    if (!released) throw new ApplicationError("stale_version");
    return { status: "pending" as const, stateVersion: released.version };
  }

  return { claimNextIntent, releasePreExposureClaim };
}
