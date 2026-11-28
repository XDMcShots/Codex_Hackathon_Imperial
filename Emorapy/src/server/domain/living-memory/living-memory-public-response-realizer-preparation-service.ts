import { and, eq } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  livingMemoryPublicResponseSemanticPlans,
  livingMemoryPublicResponseStageAttempts,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";

import {
  requireLivingMemoryEnabled,
  type LivingMemoryTransaction,
} from "./living-memory-command-support";
import { hashLivingMemoryContent } from "./living-memory-policy";
import {
  livingMemoryPublicRealizerContractVersion,
  type LivingMemoryPublicRealizerPreparation,
} from "./living-memory-public-realizer-contract";
import { prepareLivingMemoryPublicRealizer } from "./living-memory-public-realizer-preparation";
import type { createLivingMemoryPublicResponsePreparationService } from "./living-memory-public-response-preparation-service";
import {
  livingMemorySharedSemanticPlanContractVersion,
  parseLivingMemorySharedSemanticPlanOutput,
} from "./living-memory-shared-semantic-plan-contract";

type PreparationAuthority = Pick<
  ReturnType<typeof createLivingMemoryPublicResponsePreparationService>,
  "resolveCurrentUsing"
>;

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  enabled: boolean;
  preparationAuthority: PreparationAuthority;
}>;

export type LivingMemoryPublicRealizerPreparationResolution =
  | Readonly<{
      kind: "ready";
      runId: string;
      requestDigest: string;
      preparation: LivingMemoryPublicRealizerPreparation;
    }>
  | Readonly<{
      kind: "unavailable";
      runId: string;
      reason: "semantic_plan_integrity_failure" | "public_realizer_unavailable";
    }>
  | Readonly<{ kind: "invalidated"; runId: string }>
  | Readonly<{
      kind: "terminal";
      runId: string;
      runState: "terminal_failed" | "delivery_unknown" | "published";
    }>;

function unavailable(
  runId: string,
  reason: Extract<
    LivingMemoryPublicRealizerPreparationResolution,
    { kind: "unavailable" }
  >["reason"],
): LivingMemoryPublicRealizerPreparationResolution {
  return Object.freeze({ kind: "unavailable", runId, reason });
}

export function createLivingMemoryPublicResponseRealizerPreparationService(
  options: Options,
) {
  async function resolveUsing(
    transaction: LivingMemoryTransaction,
    runId: string,
  ): Promise<LivingMemoryPublicRealizerPreparationResolution> {
    requireLivingMemoryEnabled(options.enabled);
    const current = await options.preparationAuthority.resolveCurrentUsing(
      transaction,
      runId,
    );
    if (current.kind === "invalidated") {
      return Object.freeze({ kind: "invalidated", runId });
    }
    if (current.kind === "terminal") {
      if (
        current.run.state !== "terminal_failed" &&
        current.run.state !== "delivery_unknown" &&
        current.run.state !== "published"
      ) {
        throw new ApplicationError("internal_failure");
      }
      return Object.freeze({
        kind: "terminal",
        runId,
        runState: current.run.state,
      });
    }
    if (
      current.run.state !== "semantic_plan_complete" &&
      current.run.state !== "candidate_complete_unpublished"
    ) {
      throw new ApplicationError("invalid_transition");
    }

    const [attempt] = await transaction
      .select()
      .from(livingMemoryPublicResponseStageAttempts)
      .where(
        and(
          eq(
            livingMemoryPublicResponseStageAttempts.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(livingMemoryPublicResponseStageAttempts.runId, runId),
          eq(
            livingMemoryPublicResponseStageAttempts.stageRole,
            "semantic_plan",
          ),
        ),
      )
      .limit(1)
      .for("update");
    const [plan] = await transaction
      .select()
      .from(livingMemoryPublicResponseSemanticPlans)
      .where(
        and(
          eq(
            livingMemoryPublicResponseSemanticPlans.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(livingMemoryPublicResponseSemanticPlans.runId, runId),
        ),
      )
      .limit(1)
      .for("update");
    if (!attempt || !plan) {
      return unavailable(runId, "semantic_plan_integrity_failure");
    }

    const parsedPlan = parseLivingMemorySharedSemanticPlanOutput(
      current.compilation.semanticPreparation.request,
      plan.output,
    );
    if (parsedPlan.kind !== "valid") {
      return unavailable(runId, "semantic_plan_integrity_failure");
    }
    const planHash = hashLivingMemoryContent(parsedPlan.plan);
    if (
      attempt.state !== "completed" ||
      attempt.taskId !== "shared_only_semantic_planner" ||
      attempt.contractVersion !==
        livingMemorySharedSemanticPlanContractVersion ||
      plan.attemptId !== attempt.id ||
      plan.contractVersion !== livingMemorySharedSemanticPlanContractVersion ||
      attempt.outputHash !== plan.outputHash ||
      plan.outputHash !== current.run.semanticPlanHash ||
      planHash !== plan.outputHash
    ) {
      return unavailable(runId, "semantic_plan_integrity_failure");
    }

    const prepared = prepareLivingMemoryPublicRealizer({
      semanticPreparation: current.compilation.semanticPreparation,
      semanticPlanOutput: parsedPlan.plan,
      policyResolution: {
        kind: "available",
        policy: current.policy.policy,
        decisionIdentity: current.policy.decisionIdentity,
      },
    });
    if (prepared.kind !== "ready") {
      return unavailable(runId, "public_realizer_unavailable");
    }
    if (
      prepared.preparation.semanticPreparationDigest !==
        current.run.semanticPreparationDigest ||
      prepared.preparation.semanticPlanDigest !== planHash ||
      prepared.preparation.supportPolicyDecisionIdentity !==
        current.run.supportPolicyDecisionIdentity ||
      prepared.preparation.request.contractVersion !==
        livingMemoryPublicRealizerContractVersion
    ) {
      return unavailable(runId, "semantic_plan_integrity_failure");
    }

    const requestDigest = hashLivingMemoryContent(prepared.preparation.request);
    return Object.freeze({
      kind: "ready",
      runId,
      requestDigest,
      preparation: prepared.preparation,
    });
  }

  async function resolve(
    runId: string,
  ): Promise<LivingMemoryPublicRealizerPreparationResolution> {
    requireLivingMemoryEnabled(options.enabled);
    return options.database.transaction((transaction) =>
      resolveUsing(transaction, runId),
    );
  }

  return { resolve, resolveUsing };
}
