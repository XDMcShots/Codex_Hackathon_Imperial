import { randomUUID } from "node:crypto";

import { and, asc, eq, inArray, sql } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  aiInterventions,
  livingMemoryPublicResponseRequiredAtoms,
  livingMemoryPublicResponseRequiredAtomSources,
  livingMemoryPublicResponseRuns,
  livingMemoryPublicResponseSources,
  repairCases,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";

import {
  livingMemoryRequestFingerprint,
  requireLivingMemoryEnabled,
  validateLivingMemoryIdempotencyKey,
  type LivingMemoryTransaction,
} from "./living-memory-command-support";
import { hashLivingMemoryContent } from "./living-memory-policy";
import {
  compileLivingMemoryPublicResponsePreparationUsing,
  livingMemoryPublicResponseContractVersions,
  type LivingMemoryPublicResponsePreparationCompilation,
} from "./living-memory-public-response-preparation";
import type { createLivingMemorySupportEnvelopePublicationService } from "./living-memory-support-envelope-publication-service";

type PolicyResolver = Pick<
  ReturnType<typeof createLivingMemorySupportEnvelopePublicationService>,
  "resolveUsing"
>;

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  enabled: boolean;
  policy: PolicyResolver;
  now?: () => Date;
  createId?: () => string;
}>;

type ReservationView = Readonly<{
  runId: string;
  interventionId: string;
  relationshipId: string;
  caseId: string;
  roomId: string;
  state: typeof livingMemoryPublicResponseRuns.$inferSelect.state;
  semanticPreparationDigest: string;
  requestFingerprint: string;
  idempotencyStatus: "created" | "replayed";
}>;

async function lockRelationshipUsing(
  transaction: LivingMemoryTransaction,
  fixtureNamespace: string,
  relationshipId: string,
) {
  const result = await transaction.execute(sql`
    select id from relationships
    where fixture_namespace = ${fixtureNamespace}
      and id = ${relationshipId}
    for update
  `);
  if (result.rowCount !== 1) throw new ApplicationError("not_found");
}

async function lockCaseUsing(
  transaction: LivingMemoryTransaction,
  fixtureNamespace: string,
  caseId: string,
) {
  const [row] = await transaction
    .select({ id: repairCases.id })
    .from(repairCases)
    .where(
      and(
        eq(repairCases.fixtureNamespace, fixtureNamespace),
        eq(repairCases.id, caseId),
      ),
    )
    .limit(1)
    .for("update");
  if (!row) throw new ApplicationError("not_found");
}

function reservationView(
  row: typeof livingMemoryPublicResponseRuns.$inferSelect,
  idempotencyStatus: ReservationView["idempotencyStatus"],
): ReservationView {
  return Object.freeze({
    runId: row.id,
    interventionId: row.interventionId,
    relationshipId: row.relationshipId,
    caseId: row.caseId,
    roomId: row.roomId,
    state: row.state,
    semanticPreparationDigest: row.semanticPreparationDigest,
    requestFingerprint: row.requestFingerprint,
    idempotencyStatus,
  });
}

function preparationIdentity(
  compilation: LivingMemoryPublicResponsePreparationCompilation,
  policy: Readonly<{ decisionIdentity: string; policy: unknown }>,
) {
  const supportPolicyHash = hashLivingMemoryContent(policy.policy);
  const requestFingerprint = livingMemoryRequestFingerprint({
    runContractVersion: livingMemoryPublicResponseContractVersions.run,
    semanticPlanContractVersion:
      livingMemoryPublicResponseContractVersions.semanticPlan,
    publicRealizerContractVersion:
      livingMemoryPublicResponseContractVersions.publicRealizer,
    scope: compilation.scope,
    semanticPreparationDigest:
      compilation.semanticPreparation.preparationDigest,
    semanticRequestDigest: compilation.semanticRequestDigest,
    sourceSetDigest: compilation.sourceSetDigest,
    requiredAtomSetDigest: compilation.requiredAtomSetDigest,
    supportPolicyDecisionIdentity: policy.decisionIdentity,
    supportPolicyHash,
  });
  return { supportPolicyHash, requestFingerprint } as const;
}

async function loadInterventionScopeUsing(
  database: EmorapyDatabase,
  fixtureNamespace: string,
  interventionId: string,
) {
  const [scope] = await database
    .select({
      relationshipId: repairCases.relationshipId,
      caseId: aiInterventions.caseId,
    })
    .from(aiInterventions)
    .innerJoin(
      repairCases,
      and(
        eq(repairCases.id, aiInterventions.caseId),
        eq(repairCases.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(aiInterventions.fixtureNamespace, fixtureNamespace),
        eq(aiInterventions.id, interventionId),
      ),
    )
    .limit(1);
  if (!scope) throw new ApplicationError("not_found");
  return scope;
}

export function createLivingMemoryPublicResponsePreparationService(
  options: Options,
) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  async function reserve(
    input: Readonly<{
      interventionId: string;
      idempotencyKey: string;
      interventionRequestFingerprint: string;
    }>,
  ): Promise<ReservationView> {
    requireLivingMemoryEnabled(options.enabled);
    validateLivingMemoryIdempotencyKey(input.idempotencyKey);
    if (!/^[a-f0-9]{64}$/.test(input.interventionRequestFingerprint)) {
      throw new ApplicationError("invalid_request");
    }
    const scope = await loadInterventionScopeUsing(
      options.database,
      options.fixtureNamespace,
      input.interventionId,
    );

    return options.database.transaction(async (transaction) => {
      await lockRelationshipUsing(
        transaction,
        options.fixtureNamespace,
        scope.relationshipId,
      );
      await lockCaseUsing(transaction, options.fixtureNamespace, scope.caseId);
      const [intervention] = await transaction
        .select()
        .from(aiInterventions)
        .where(
          and(
            eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
            eq(aiInterventions.id, input.interventionId),
          ),
        )
        .limit(1)
        .for("update");
      if (!intervention) throw new ApplicationError("not_found");
      if (
        intervention.idempotencyKey !== input.idempotencyKey ||
        intervention.requestFingerprint !== input.interventionRequestFingerprint
      ) {
        throw new ApplicationError("duplicate_mismatch");
      }

      const compilation =
        await compileLivingMemoryPublicResponsePreparationUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          interventionId: input.interventionId,
          currentTime: now(),
        });
      const policy = await options.policy.resolveUsing(
        transaction,
        compilation.scope.relationshipId,
      );
      if (policy.kind !== "available") {
        throw new ApplicationError("consent_required");
      }
      const identity = preparationIdentity(compilation, policy);
      const [existing] = await transaction
        .select()
        .from(livingMemoryPublicResponseRuns)
        .where(
          eq(
            livingMemoryPublicResponseRuns.interventionId,
            input.interventionId,
          ),
        )
        .limit(1)
        .for("update");
      if (existing) {
        if (existing.requestFingerprint !== identity.requestFingerprint) {
          throw new ApplicationError("duplicate_mismatch");
        }
        return reservationView(existing, "replayed");
      }

      if (intervention.executionKind === "single_model") {
        if (
          intervention.taskId !== "AI-SHR-CONVERSE-001" ||
          intervention.status !== "pending"
        ) {
          throw new ApplicationError("invalid_transition");
        }
        const converted = await transaction
          .update(aiInterventions)
          .set({
            executionKind: "living_memory_two_stage",
            taskId: null,
            taskVersion: null,
            promptVersion: null,
            schemaVersion: null,
          })
          .where(
            and(
              eq(aiInterventions.id, intervention.id),
              eq(aiInterventions.executionKind, "single_model"),
              eq(aiInterventions.status, "pending"),
            ),
          )
          .returning({ id: aiInterventions.id });
        if (converted.length !== 1) {
          throw new ApplicationError("stale_version");
        }
      } else if (intervention.executionKind !== "living_memory_two_stage") {
        throw new ApplicationError("invalid_transition");
      }

      const changedAt = now();
      const runId = createId();
      await transaction.insert(livingMemoryPublicResponseRuns).values({
        id: runId,
        interventionId: input.interventionId,
        relationshipId: compilation.scope.relationshipId,
        relationshipVersion: compilation.scope.relationshipVersion,
        caseId: compilation.scope.caseId,
        caseVersionAtTarget: compilation.scope.caseVersionAtTarget,
        roomId: compilation.scope.roomId,
        directMentionMessageId: compilation.scope.directMentionMessageId,
        directMentionMessageVersion:
          compilation.scope.directMentionMessageVersion,
        directMentionMessageSequence:
          compilation.scope.directMentionMessageSequence,
        directMentionContentHash: compilation.scope.directMentionContentHash,
        charterVersionId: compilation.scope.charterVersionId,
        charterVersion: compilation.scope.charterVersion,
        runContractVersion: livingMemoryPublicResponseContractVersions.run,
        semanticPlanContractVersion:
          livingMemoryPublicResponseContractVersions.semanticPlan,
        publicRealizerContractVersion:
          livingMemoryPublicResponseContractVersions.publicRealizer,
        semanticPreparationDigest:
          compilation.semanticPreparation.preparationDigest,
        semanticRequestDigest: compilation.semanticRequestDigest,
        sourceSetDigest: compilation.sourceSetDigest,
        requiredAtomSetDigest: compilation.requiredAtomSetDigest,
        supportPolicyDecisionIdentity: policy.decisionIdentity,
        supportPolicyHash: identity.supportPolicyHash,
        requestFingerprint: identity.requestFingerprint,
        state: "prepared",
        terminalReason: null,
        createdAt: changedAt,
        updatedAt: changedAt,
        invalidatedAt: null,
        fixtureNamespace: options.fixtureNamespace,
      });
      await transaction.insert(livingMemoryPublicResponseSources).values(
        compilation.sources.map((source, ordinal) => ({
          runId,
          ordinal,
          ...source,
          fixtureNamespace: options.fixtureNamespace,
        })),
      );
      await transaction.insert(livingMemoryPublicResponseRequiredAtoms).values(
        compilation.requiredAtoms.map((atom, ordinal) => ({
          runId,
          ordinal,
          atomAlias: atom.atomAlias,
          atomId: atom.atomId,
          atomVersion: atom.atomVersion,
          atomContentHash: atom.atomContentHash,
          kind: atom.kind,
          atomOrder: atom.atomOrder,
          sourceSetDigest: atom.sourceSetDigest,
          fixtureNamespace: options.fixtureNamespace,
        })),
      );
      const sourceOrdinalByAlias = new Map(
        compilation.sources.map((source, ordinal) => [
          source.sourceAlias,
          ordinal,
        ]),
      );
      await transaction
        .insert(livingMemoryPublicResponseRequiredAtomSources)
        .values(
          compilation.requiredAtoms.flatMap((atom, atomOrdinal) =>
            atom.sourceAliases.map((sourceAlias) => {
              const sourceOrdinal = sourceOrdinalByAlias.get(sourceAlias);
              if (sourceOrdinal === undefined) {
                throw new ApplicationError("internal_failure");
              }
              return {
                runId,
                atomOrdinal,
                sourceOrdinal,
                fixtureNamespace: options.fixtureNamespace,
              };
            }),
          ),
        );
      const [created] = await transaction
        .select()
        .from(livingMemoryPublicResponseRuns)
        .where(eq(livingMemoryPublicResponseRuns.id, runId))
        .limit(1);
      if (!created) throw new ApplicationError("internal_failure");
      return reservationView(created, "created");
    });
  }

  async function resolveCurrentUsing(
    transaction: LivingMemoryTransaction,
    runId: string,
  ) {
    requireLivingMemoryEnabled(options.enabled);
    const [scope] = await transaction
      .select({
        relationshipId: livingMemoryPublicResponseRuns.relationshipId,
        caseId: livingMemoryPublicResponseRuns.caseId,
        interventionId: livingMemoryPublicResponseRuns.interventionId,
      })
      .from(livingMemoryPublicResponseRuns)
      .where(
        and(
          eq(
            livingMemoryPublicResponseRuns.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(livingMemoryPublicResponseRuns.id, runId),
        ),
      )
      .limit(1);
    if (!scope) throw new ApplicationError("not_found");

    await lockRelationshipUsing(
      transaction,
      options.fixtureNamespace,
      scope.relationshipId,
    );
    await lockCaseUsing(transaction, options.fixtureNamespace, scope.caseId);
    const [parent] = await transaction
      .select({ id: aiInterventions.id })
      .from(aiInterventions)
      .where(
        and(
          eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
          eq(aiInterventions.id, scope.interventionId),
        ),
      )
      .limit(1)
      .for("update");
    if (!parent) throw new ApplicationError("not_found");
    const [run] = await transaction
      .select()
      .from(livingMemoryPublicResponseRuns)
      .where(
        and(
          eq(
            livingMemoryPublicResponseRuns.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(livingMemoryPublicResponseRuns.id, runId),
        ),
      )
      .limit(1)
      .for("update");
    if (!run) throw new ApplicationError("not_found");
    if (run.state === "invalidated") {
      return Object.freeze({
        kind: "invalidated" as const,
        run,
        staleReason: "dependency_stale" as const,
      });
    }
    if (
      run.state === "terminal_failed" ||
      run.state === "delivery_unknown" ||
      run.state === "published"
    ) {
      return Object.freeze({ kind: "terminal" as const, run });
    }

    let current:
      | Readonly<{
          compilation: LivingMemoryPublicResponsePreparationCompilation;
          policy: Extract<
            Awaited<ReturnType<PolicyResolver["resolveUsing"]>>,
            { kind: "available" }
          >;
          supportPolicyHash: string;
          requestFingerprint: string;
        }>
      | undefined;
    let staleReason: "authority_stale" | "dependency_stale" =
      "dependency_stale";
    try {
      const compilation =
        await compileLivingMemoryPublicResponsePreparationUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          interventionId: run.interventionId,
          currentTime: now(),
        });
      const policy = await options.policy.resolveUsing(
        transaction,
        compilation.scope.relationshipId,
      );
      if (policy.kind === "available") {
        const identity = preparationIdentity(compilation, policy);
        current = {
          compilation,
          policy,
          supportPolicyHash: identity.supportPolicyHash,
          requestFingerprint: identity.requestFingerprint,
        };
      } else {
        staleReason = "authority_stale";
      }
    } catch (error) {
      if (!(error instanceof ApplicationError)) throw error;
    }

    const sources = await transaction
      .select()
      .from(livingMemoryPublicResponseSources)
      .where(eq(livingMemoryPublicResponseSources.runId, run.id))
      .orderBy(asc(livingMemoryPublicResponseSources.ordinal));
    const atoms = await transaction
      .select()
      .from(livingMemoryPublicResponseRequiredAtoms)
      .where(eq(livingMemoryPublicResponseRequiredAtoms.runId, run.id))
      .orderBy(asc(livingMemoryPublicResponseRequiredAtoms.ordinal));
    const sourceIdentity = sources.map((source) => ({
      sourceAlias: source.sourceAlias,
      sourceId: source.sourceId,
      sourceVersion: source.sourceVersion,
      sourceContentHash: source.sourceContentHash,
    }));
    const atomIdentity = atoms.map((atom) => ({
      atomAlias: atom.atomAlias,
      atomId: atom.atomId,
      atomVersion: atom.atomVersion,
      atomContentHash: atom.atomContentHash,
    }));
    if (
      current &&
      (current.policy.decisionIdentity !== run.supportPolicyDecisionIdentity ||
        current.supportPolicyHash !== run.supportPolicyHash)
    ) {
      staleReason = "authority_stale";
    }
    const remainsCurrent =
      current !== undefined &&
      current.requestFingerprint === run.requestFingerprint &&
      current.compilation.semanticPreparation.preparationDigest ===
        run.semanticPreparationDigest &&
      current.compilation.semanticRequestDigest === run.semanticRequestDigest &&
      current.compilation.sourceSetDigest === run.sourceSetDigest &&
      current.compilation.requiredAtomSetDigest === run.requiredAtomSetDigest &&
      hashLivingMemoryContent(sourceIdentity) ===
        hashLivingMemoryContent(
          current.compilation.semanticPreparation.sourceBindings,
        ) &&
      hashLivingMemoryContent(atomIdentity) ===
        hashLivingMemoryContent(
          current.compilation.semanticPreparation.requiredAtomBindings,
        );
    if (current && remainsCurrent) {
      return Object.freeze({
        kind: "current" as const,
        run,
        compilation: current.compilation,
        policy: current.policy,
      });
    }

    const changedAt = now();
    const [invalidated] = await transaction
      .update(livingMemoryPublicResponseRuns)
      .set({
        state: "invalidated",
        terminalReason: "dependency_or_authority_stale",
        invalidatedAt: changedAt,
        updatedAt: changedAt,
      })
      .where(
        and(
          eq(livingMemoryPublicResponseRuns.id, run.id),
          inArray(livingMemoryPublicResponseRuns.state, [
            "prepared",
            "semantic_plan_complete",
            "candidate_complete_unpublished",
          ]),
        ),
      )
      .returning();
    if (!invalidated) throw new ApplicationError("stale_version");
    const withheld = await transaction
      .update(aiInterventions)
      .set({
        status: "withheld",
        failureKind: "living_memory_dependency_stale",
        completedAt: changedAt,
      })
      .where(
        and(
          eq(aiInterventions.id, run.interventionId),
          eq(aiInterventions.executionKind, "living_memory_two_stage"),
          eq(aiInterventions.status, "pending"),
        ),
      )
      .returning({ id: aiInterventions.id });
    if (withheld.length !== 1) {
      const [alreadyClosed] = await transaction
        .select({
          status: aiInterventions.status,
          failureKind: aiInterventions.failureKind,
        })
        .from(aiInterventions)
        .where(eq(aiInterventions.id, run.interventionId))
        .limit(1)
        .for("update");
      if (
        alreadyClosed?.status !== "withheld" ||
        (alreadyClosed.failureKind !== "context_revoked" &&
          alreadyClosed.failureKind !== "living_memory_dependency_stale")
      ) {
        throw new ApplicationError("stale_version");
      }
    }
    return Object.freeze({
      kind: "invalidated" as const,
      run: invalidated,
      staleReason,
    });
  }

  async function reauthorize(runId: string): Promise<ReservationView> {
    requireLivingMemoryEnabled(options.enabled);
    return options.database.transaction(async (transaction) => {
      const resolution = await resolveCurrentUsing(transaction, runId);
      return reservationView(resolution.run, "replayed");
    });
  }

  return { reserve, reauthorize, resolveCurrentUsing };
}
