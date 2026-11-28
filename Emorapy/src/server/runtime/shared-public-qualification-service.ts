import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import {
  approvedModelMappingDigest,
  freezeProviderExecutionProfile,
  type ProviderExecutionProfile,
} from "@/server/ai/provider-control/provider-execution-profile";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  providerPublicQualifications,
  providerSemanticBreakers,
} from "@/server/data/schema/provider-operation";
import { ApplicationError } from "@/shared/contracts/application-error";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const registration = z
  .object({
    qualificationId: z.uuid(),
    breakerId: z.uuid(),
    predecessorBreakerId: z.uuid(),
    expectedPredecessorRevision: z
      .number()
      .int()
      .positive()
      .max(Number.MAX_SAFE_INTEGER),
    expectedPredecessorProfileDigest: digest,
    reviewedProfileDigest: digest,
    decisionDigest: digest,
  })
  .strict();
export type SharedPublicQualificationRegistration = z.infer<
  typeof registration
>;

function deny(): never {
  throw new ApplicationError("model_unavailable", {
    currentState: "shared_ai_not_available",
  });
}

// Operator-only. Request admission never creates, resets or renews a breaker.
export function createSharedPublicQualificationService(options: {
  database: EmorapyDatabase;
  fixtureNamespace: string;
}) {
  return {
    async register(
      input: SharedPublicQualificationRegistration,
      profile: ProviderExecutionProfile,
    ) {
      const value = registration.parse(input);
      const frozen = freezeProviderExecutionProfile(profile);
      if (
        value.reviewedProfileDigest !== frozen.digest ||
        frozen.profile.configFamily.key !== "shared_direct_mention_v1"
      )
        deny();
      return options.database.transaction(async (tx) => {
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
          predecessor.qualificationEpochId !== null ||
          predecessor.continuityProfileDigest !== null ||
          predecessor.revision !== value.expectedPredecessorRevision ||
          predecessor.providerExecutionProfileDigest !==
            value.expectedPredecessorProfileDigest ||
          predecessor.credentialProfileKey !==
            frozen.profile.credentialProfileKey ||
          predecessor.projectKeyDigest !== frozen.profile.projectKeyDigest ||
          predecessor.endpointClass !== frozen.profile.endpointClass ||
          predecessor.approvedModelMappingDigest !==
            approvedModelMappingDigest(frozen.profile) ||
          predecessor.configFamilyKey !== frozen.profile.configFamily.key
        )
          deny();
        const [qualification] = await tx
          .insert(providerPublicQualifications)
          .values({
            id: value.qualificationId,
            fixtureNamespace: options.fixtureNamespace,
            predecessorBreakerId: predecessor.breakerId,
            predecessorRevision: predecessor.revision,
            predecessorProfileDigest:
              predecessor.providerExecutionProfileDigest,
            providerExecutionProfileDigest: frozen.digest,
            decisionDigest: value.decisionDigest,
          })
          .onConflictDoNothing()
          .returning();
        if (!qualification) deny();
        const [breaker] = await tx
          .insert(providerSemanticBreakers)
          .values({
            breakerId: value.breakerId,
            publicQualificationId: qualification.id,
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
            state: "closed",
            revision: 1,
            reasonCode: "public_profile_qualified",
            decisionDigest: value.decisionDigest,
          })
          .returning();
        if (!breaker) deny();
        return {
          qualificationId: qualification.id,
          breakerId: breaker.breakerId,
          profileDigest: frozen.digest,
          decisionDigest: value.decisionDigest,
        };
      });
    },
  };
}

export async function readSharedPublicQualificationUsing(
  database: EmorapyDatabase,
  input: {
    namespace: string;
    qualificationId: string;
    profileDigest: string;
    decisionDigest: string;
  },
) {
  const [row] = await database
    .select({
      qualification: providerPublicQualifications,
      breaker: providerSemanticBreakers,
    })
    .from(providerPublicQualifications)
    .innerJoin(
      providerSemanticBreakers,
      and(
        eq(
          providerSemanticBreakers.publicQualificationId,
          providerPublicQualifications.id,
        ),
        eq(providerSemanticBreakers.fixtureNamespace, input.namespace),
      ),
    )
    .where(
      and(
        eq(providerPublicQualifications.fixtureNamespace, input.namespace),
        eq(providerPublicQualifications.id, input.qualificationId),
        eq(
          providerPublicQualifications.providerExecutionProfileDigest,
          input.profileDigest,
        ),
        eq(providerPublicQualifications.decisionDigest, input.decisionDigest),
        eq(
          providerSemanticBreakers.providerExecutionProfileDigest,
          input.profileDigest,
        ),
        eq(providerSemanticBreakers.decisionDigest, input.decisionDigest),
        eq(providerSemanticBreakers.breakerClass, "base_transport"),
        eq(providerSemanticBreakers.state, "closed"),
        eq(providerSemanticBreakers.revision, 1),
        isNull(providerSemanticBreakers.qualificationEpochId),
      ),
    )
    .limit(1);
  return row ?? null;
}
