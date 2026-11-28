import { and, eq } from "drizzle-orm";
import {
  sharedSemanticQualificationInputSchema,
  type SharedSemanticQualificationInput,
} from "@/server/ai/provider-control/shared-semantic-qualification-contract";
import {
  approvedModelMappingDigest,
  contentFreeCanonicalDigest,
  freezeProviderExecutionProfile,
  type ProviderExecutionProfile,
} from "@/server/ai/provider-control/provider-execution-profile";
import { sharedRolloutScopeDigest } from "@/server/ai/provider-control/shared-scoped-rollout-contract";
import { readSharedScopedRolloutScopeUsing } from "@/server/domain/room/shared-scoped-rollout-scope";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  providerSemanticBreakers,
  providerSemanticQualificationEpochs,
} from "@/server/data/schema/provider-operation";
import type { ProviderOperationTransaction } from "./provider-operation-service";
import { ApplicationError } from "@/shared/contracts/application-error";

type Database = EmorapyDatabase | ProviderOperationTransaction;
function deny(): never {
  throw new ApplicationError("model_unavailable", {
    currentState: "shared_ai_not_available",
  });
}

export function createSharedSemanticQualificationService(options: {
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now?: () => Date;
}) {
  return {
    // Operator-only registration. No route, readiness read or provider invocation calls it.
    async register(
      input: SharedSemanticQualificationInput,
      profile: ProviderExecutionProfile,
    ) {
      const value = sharedSemanticQualificationInputSchema.parse(input);
      const frozen = freezeProviderExecutionProfile(profile);
      const now = (options.now ?? (() => new Date()))();
      if (value.expiresAt <= now) deny();
      return options.database.transaction(async (tx) => {
        const scope = await readSharedScopedRolloutScopeUsing(
          tx,
          options.fixtureNamespace,
          value.room,
        );
        if (
          !scope ||
          sharedRolloutScopeDigest(options.fixtureNamespace, scope) !==
            value.expectedScopeDigest
        )
          deny();
        const [predecessor] = await tx
          .select()
          .from(providerSemanticBreakers)
          .where(
            and(
              eq(
                providerSemanticBreakers.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(
                providerSemanticBreakers.breakerId,
                value.predecessorBreakerId,
              ),
            ),
          )
          .for("update");
        if (
          !predecessor ||
          predecessor.state !== "open" ||
          predecessor.breakerClass !== "base_transport" ||
          predecessor.revision !== value.expectedPredecessorRevision ||
          predecessor.providerExecutionProfileDigest !== frozen.digest
        )
          deny();
        await tx.insert(providerSemanticQualificationEpochs).values({
          epochId: value.epochId,
          fixtureNamespace: options.fixtureNamespace,
          predecessorBreakerId: predecessor.breakerId,
          predecessorRevision: predecessor.revision,
          providerExecutionProfileDigest: frozen.digest,
          scopeDigest: value.expectedScopeDigest,
          operationScopeKeyDigest: contentFreeCanonicalDigest(
            "emorapy.shared_direct_mention.v1",
            `case:${scope.caseId}`,
          ),
          taskId: "AI-SHR-CONVERSE-001",
          decisionDigest: value.decisionDigest,
          notBefore: value.notBefore,
          expiresAt: value.expiresAt,
          ceilingNanoUsd: value.ceilingNanoUsd,
          createdAt: now,
        });
        await tx.insert(providerSemanticBreakers).values({
          breakerId: value.breakerId,
          qualificationEpochId: value.epochId,
          fixtureNamespace: options.fixtureNamespace,
          credentialProfileKey: frozen.profile.credentialProfileKey,
          projectKeyDigest: frozen.profile.projectKeyDigest,
          endpointClass: frozen.profile.endpointClass,
          approvedModelMappingDigest: approvedModelMappingDigest(
            frozen.profile,
          ),
          configFamilyKey: frozen.profile.configFamily.key,
          providerExecutionProfileDigest: frozen.digest,
          breakerClass: "base_transport",
          continuityProfileDigest: null,
          state: "closed",
          revision: 1,
          reasonCode: "qualification_probe_authorized",
          decisionDigest: value.decisionDigest,
          createdAt: now,
          updatedAt: now,
        });
        return {
          epochId: value.epochId,
          breakerId: value.breakerId,
          profileDigest: frozen.digest,
          scopeDigest: value.expectedScopeDigest,
        };
      });
    },
  };
}

export async function readSharedQualificationBindingUsing(
  database: Database,
  input: {
    namespace: string;
    epochId: string;
    profileDigest: string;
    scopeDigest: string;
    now: Date;
  },
) {
  const [row] = await database
    .select({
      epoch: providerSemanticQualificationEpochs,
      breaker: providerSemanticBreakers,
    })
    .from(providerSemanticQualificationEpochs)
    .innerJoin(
      providerSemanticBreakers,
      and(
        eq(
          providerSemanticBreakers.qualificationEpochId,
          providerSemanticQualificationEpochs.epochId,
        ),
        eq(providerSemanticBreakers.fixtureNamespace, input.namespace),
      ),
    )
    .where(
      and(
        eq(
          providerSemanticQualificationEpochs.fixtureNamespace,
          input.namespace,
        ),
        eq(providerSemanticQualificationEpochs.epochId, input.epochId),
        eq(
          providerSemanticQualificationEpochs.providerExecutionProfileDigest,
          input.profileDigest,
        ),
        eq(providerSemanticQualificationEpochs.scopeDigest, input.scopeDigest),
        eq(
          providerSemanticBreakers.providerExecutionProfileDigest,
          input.profileDigest,
        ),
        eq(providerSemanticBreakers.breakerClass, "base_transport"),
        eq(providerSemanticBreakers.state, "closed"),
        eq(providerSemanticBreakers.revision, 1),
      ),
    )
    .limit(1);
  if (
    !row ||
    row.epoch.notBefore > input.now ||
    row.epoch.expiresAt <= input.now
  )
    return null;
  return row;
}
