import { and, eq, sql } from "drizzle-orm";

import type { ConversationRuntimeCountEvidence } from "@/server/ai/conversation-runtime/contracts/attempt-admission";
import type { ConversationRuntimeRunPolicy } from "@/server/ai/conversation-runtime/contracts/operation-registration";
import type { TurnIdentity } from "@/server/ai/conversation-runtime/contracts/turn";
import {
  conversationRuntimeModelMappingDigest,
  type FrozenConversationRuntimeProviderProfile,
} from "@/server/ai/conversation-runtime/provider-request-binding";
import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  providerAvailabilityGates,
  providerSemanticBreakers,
} from "@/server/data/schema/provider-operation";

type ConversationRuntimeProductPlannerTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];
type ConversationRuntimeProductPlannerDatabase =
  EmorapyDatabase | ConversationRuntimeProductPlannerTransaction;
type ConversationRuntimeProductProviderPlannerDeployment = Readonly<{
  reply: Readonly<{
    maxOutputTokens: number;
    capacity: Readonly<{ maxInputTokens: number }>;
  }>;
  summary: Readonly<{
    maxOutputTokens: number;
    capacity: Readonly<{ maxInputTokens: number }>;
  }>;
  maxProviderAttempts: number;
  costExposure: Readonly<{
    inputNanoUsdCeilingPerToken: number;
    outputNanoUsdCeilingPerToken: number;
  }>;
}>;

export type ConversationRuntimeProductProviderPlannerPolicy = Readonly<{
  mode: "personal" | "shared";
  authorizationDigestDomain: string;
  runtimeRevision: string;
  policyRevision: string;
  configDigest: string;
  deployment: ConversationRuntimeProductProviderPlannerDeployment;
  providerProfiles: Readonly<{
    reply: FrozenConversationRuntimeProviderProfile;
    summary: FrozenConversationRuntimeProviderProfile;
  }>;
}>;

type PlannerInput = Readonly<{
  turn: TurnIdentity;
  purpose: "reply" | "compaction" | "tool_continuation";
  requestKind: "conversation" | "summary";
  profile: FrozenConversationRuntimeProviderProfile;
  maxOutputTokens: number;
  countEvidence: ConversationRuntimeCountEvidence;
}>;

type InitialPlannerInput = PlannerInput & Readonly<{ leaseExpiresAt: string }>;

type PlannerResult =
  | Readonly<{ status: "unavailable" }>
  | Readonly<{
      status: "ready";
      authorization: Readonly<{
        state: "authorized";
        revision: 1;
        decisionDigest: string;
      }>;
      runPolicy: ConversationRuntimeRunPolicy;
      reservation: Readonly<{
        inputTokens: number;
        outputTokens: number;
        nanoUsd: number;
      }>;
      worstCase: Readonly<{
        inputTokens: number;
        outputTokens: number;
        nanoUsd: number;
      }>;
      availability: Readonly<{ gateId: string; revision: number }>;
      semantic: Readonly<{ breakerId: string; revision: number }>;
    }>;

type ContinuationPlannerInput = PlannerInput &
  Readonly<{
    runPolicy: ConversationRuntimeRunPolicy;
    reservation: Readonly<{
      inputTokens: number;
      outputTokens: number;
      nanoUsd: number;
    }>;
    nextOrdinal: number;
  }>;

export type ConversationRuntimeProviderAvailabilityQualification =
  | Readonly<{ status: "absent" | "conflict" }>
  | Readonly<{
      status: "available" | "blocked";
      gateId: string;
      revision: number;
      notBefore?: string;
    }>
  | Readonly<{
      status: "not-yet-available";
      gateId: string;
      revision: number;
      notBefore: string;
    }>;

export type ConversationRuntimeProviderSemanticQualification =
  | Readonly<{ status: "absent" | "conflict" }>
  | Readonly<{
      status: "closed" | "open";
      breakerId: string;
      revision: number;
    }>;

export type ConversationRuntimeProviderProfileQualification = Readonly<{
  availability: ConversationRuntimeProviderAvailabilityQualification;
  semantic: ConversationRuntimeProviderSemanticQualification;
}>;

const maxSafeInteger = BigInt(Number.MAX_SAFE_INTEGER);

function safePositiveInteger(value: bigint): number | null {
  return value > 0n && value <= maxSafeInteger ? Number(value) : null;
}

function worstCaseUsing(
  inputTokens: number,
  outputTokens: number,
  policy: ConversationRuntimeProductProviderPlannerPolicy,
) {
  if (
    !Number.isSafeInteger(inputTokens) ||
    inputTokens <= 0 ||
    !Number.isSafeInteger(outputTokens) ||
    outputTokens <= 0
  ) {
    return null;
  }
  const nanoUsd = safePositiveInteger(
    BigInt(inputTokens) *
      BigInt(policy.deployment.costExposure.inputNanoUsdCeilingPerToken) +
      BigInt(outputTokens) *
        BigInt(policy.deployment.costExposure.outputNanoUsdCeilingPerToken),
  );
  return nanoUsd === null ? null : { inputTokens, outputTokens, nanoUsd };
}

async function readDatabaseNowUsing(
  database: ConversationRuntimeProductPlannerDatabase,
): Promise<Date | null> {
  const result = await database.execute<{ milliseconds: string }>(
    sql`select floor(extract(epoch from date_trunc('milliseconds', clock_timestamp())) * 1000)::bigint::text as milliseconds`,
  );
  const milliseconds = result.rows[0]?.milliseconds;
  if (
    typeof milliseconds !== "string" ||
    !/^(0|[1-9]\d{0,15})$/.test(milliseconds)
  ) {
    return null;
  }
  const numericMilliseconds = Number(milliseconds);
  const now = new Date(numericMilliseconds);
  return Number.isSafeInteger(numericMilliseconds) &&
    now.getTime() === numericMilliseconds
    ? now
    : null;
}

function profileRole(
  policy: ConversationRuntimeProductProviderPlannerPolicy,
  input: PlannerInput,
): "reply" | "summary" | null {
  const role = input.purpose === "compaction" ? "summary" : "reply";
  const expectedRequestKind = role === "summary" ? "summary" : "conversation";
  if (
    input.requestKind !== expectedRequestKind ||
    input.profile.digest !== policy.providerProfiles[role].digest
  ) {
    return null;
  }
  return role;
}

async function readQualificationAtUsing(
  database: ConversationRuntimeProductPlannerDatabase,
  fixtureNamespace: string,
  profile: FrozenConversationRuntimeProviderProfile,
  now: Date,
): Promise<ConversationRuntimeProviderProfileQualification> {
  const [availabilityRows, semanticRows] = await Promise.all([
    database
      .select({
        gateId: providerAvailabilityGates.gateId,
        fixtureNamespace: providerAvailabilityGates.fixtureNamespace,
        credentialProfileKey: providerAvailabilityGates.credentialProfileKey,
        projectKeyDigest: providerAvailabilityGates.projectKeyDigest,
        endpointClass: providerAvailabilityGates.endpointClass,
        state: providerAvailabilityGates.state,
        revision: providerAvailabilityGates.revision,
        notBefore: providerAvailabilityGates.notBefore,
      })
      .from(providerAvailabilityGates)
      .where(
        and(
          eq(providerAvailabilityGates.fixtureNamespace, fixtureNamespace),
          eq(
            providerAvailabilityGates.credentialProfileKey,
            profile.profile.credentialProfileKey,
          ),
          eq(
            providerAvailabilityGates.projectKeyDigest,
            profile.profile.projectKeyDigest,
          ),
          eq(providerAvailabilityGates.endpointClass, "responses"),
        ),
      )
      .limit(2),
    database
      .select({
        breakerId: providerSemanticBreakers.breakerId,
        fixtureNamespace: providerSemanticBreakers.fixtureNamespace,
        credentialProfileKey: providerSemanticBreakers.credentialProfileKey,
        projectKeyDigest: providerSemanticBreakers.projectKeyDigest,
        endpointClass: providerSemanticBreakers.endpointClass,
        approvedModelMappingDigest:
          providerSemanticBreakers.approvedModelMappingDigest,
        configFamilyKey: providerSemanticBreakers.configFamilyKey,
        providerExecutionProfileDigest:
          providerSemanticBreakers.providerExecutionProfileDigest,
        breakerClass: providerSemanticBreakers.breakerClass,
        continuityProfileDigest:
          providerSemanticBreakers.continuityProfileDigest,
        qualificationEpochId: providerSemanticBreakers.qualificationEpochId,
        publicQualificationId: providerSemanticBreakers.publicQualificationId,
        state: providerSemanticBreakers.state,
        revision: providerSemanticBreakers.revision,
      })
      .from(providerSemanticBreakers)
      .where(
        and(
          eq(providerSemanticBreakers.fixtureNamespace, fixtureNamespace),
          eq(
            providerSemanticBreakers.credentialProfileKey,
            profile.profile.credentialProfileKey,
          ),
          eq(
            providerSemanticBreakers.projectKeyDigest,
            profile.profile.projectKeyDigest,
          ),
          eq(providerSemanticBreakers.endpointClass, "responses"),
          eq(providerSemanticBreakers.configFamilyKey, profile.digest),
        ),
      )
      .limit(2),
  ]);

  const availabilityRow = availabilityRows[0];
  let availability: ConversationRuntimeProviderAvailabilityQualification;
  if (availabilityRows.length === 0) {
    availability = { status: "absent" };
  } else if (availabilityRows.length !== 1 || !availabilityRow) {
    availability = { status: "conflict" };
  } else if (
    availabilityRow.fixtureNamespace !== fixtureNamespace ||
    availabilityRow.credentialProfileKey !==
      profile.profile.credentialProfileKey ||
    availabilityRow.projectKeyDigest !== profile.profile.projectKeyDigest ||
    availabilityRow.endpointClass !== "responses" ||
    !Number.isSafeInteger(availabilityRow.revision) ||
    availabilityRow.revision <= 0 ||
    (availabilityRow.notBefore !== null &&
      !Number.isFinite(availabilityRow.notBefore.getTime()))
  ) {
    availability = { status: "conflict" };
  } else if (availabilityRow.state === "blocked") {
    availability = {
      status: "blocked",
      gateId: availabilityRow.gateId,
      revision: availabilityRow.revision,
    };
  } else if (availabilityRow.state !== "available") {
    availability = { status: "conflict" };
  } else if (
    availabilityRow.notBefore !== null &&
    availabilityRow.notBefore.getTime() > now.getTime()
  ) {
    availability = {
      status: "not-yet-available",
      gateId: availabilityRow.gateId,
      revision: availabilityRow.revision,
      notBefore: availabilityRow.notBefore.toISOString(),
    };
  } else {
    availability = {
      status: "available",
      gateId: availabilityRow.gateId,
      revision: availabilityRow.revision,
      ...(availabilityRow.notBefore === null
        ? {}
        : { notBefore: availabilityRow.notBefore.toISOString() }),
    };
  }

  const semanticRow = semanticRows[0];
  let semantic: ConversationRuntimeProviderSemanticQualification;
  if (semanticRows.length === 0) {
    semantic = { status: "absent" };
  } else if (semanticRows.length !== 1 || !semanticRow) {
    semantic = { status: "conflict" };
  } else if (
    semanticRow.fixtureNamespace !== fixtureNamespace ||
    semanticRow.credentialProfileKey !== profile.profile.credentialProfileKey ||
    semanticRow.projectKeyDigest !== profile.profile.projectKeyDigest ||
    semanticRow.endpointClass !== "responses" ||
    semanticRow.providerExecutionProfileDigest !== profile.digest ||
    semanticRow.approvedModelMappingDigest !==
      conversationRuntimeModelMappingDigest(profile) ||
    semanticRow.configFamilyKey !== profile.digest ||
    semanticRow.breakerClass !== "base_transport" ||
    semanticRow.qualificationEpochId !== null ||
    semanticRow.publicQualificationId !== null ||
    semanticRow.continuityProfileDigest !== null ||
    !Number.isSafeInteger(semanticRow.revision) ||
    semanticRow.revision <= 0
  ) {
    semantic = { status: "conflict" };
  } else if (semanticRow.state === "closed" || semanticRow.state === "open") {
    semantic = {
      status: semanticRow.state,
      breakerId: semanticRow.breakerId,
      revision: semanticRow.revision,
    };
  } else {
    semantic = { status: "conflict" };
  }

  return { availability, semantic };
}

function readyQualificationGatesUsing(
  qualification: ConversationRuntimeProviderProfileQualification,
) {
  if (
    qualification.availability.status !== "available" ||
    qualification.semantic.status !== "closed"
  ) {
    return null;
  }
  return {
    availability: {
      gateId: qualification.availability.gateId,
      revision: qualification.availability.revision,
    },
    semantic: {
      breakerId: qualification.semantic.breakerId,
      revision: qualification.semantic.revision,
    },
  };
}

export async function readConversationRuntimeProviderProfileQualificationUsing(
  input: Readonly<{
    database: ConversationRuntimeProductPlannerDatabase;
    fixtureNamespace: string;
    profile: FrozenConversationRuntimeProviderProfile;
    snapshotTime?: Date;
  }>,
): Promise<ConversationRuntimeProviderProfileQualification> {
  const now =
    input.snapshotTime ?? (await readDatabaseNowUsing(input.database));
  if (!now || !Number.isFinite(now.getTime())) {
    throw new Error("provider_profile_qualification_clock_unavailable");
  }
  return readQualificationAtUsing(
    input.database,
    input.fixtureNamespace,
    input.profile,
    now,
  );
}

export async function isConversationRuntimeProviderProfileReadyUsing(
  input: Readonly<{
    database: ConversationRuntimeProductPlannerDatabase;
    fixtureNamespace: string;
    profile: FrozenConversationRuntimeProviderProfile;
  }>,
): Promise<boolean> {
  try {
    return (
      readyQualificationGatesUsing(
        await readConversationRuntimeProviderProfileQualificationUsing(input),
      ) !== null
    );
  } catch {
    return false;
  }
}

function countIsCurrent(input: PlannerInput) {
  return (
    input.countEvidence.method === "provider_input_tokens" &&
    Number.isSafeInteger(input.countEvidence.inputTokens) &&
    input.countEvidence.inputTokens > 0 &&
    /^[a-f0-9]{64}$/.test(input.countEvidence.requestDigest) &&
    /^[a-f0-9]{64}$/.test(input.countEvidence.projectionDigest)
  );
}

export function createConversationRuntimeProductProviderPlanner(
  input: Readonly<{
    database: EmorapyDatabase;
    fixtureNamespace: string;
    product: ConversationRuntimeProductProviderPlannerPolicy;
  }>,
): Readonly<{
  prepareProviderPlan: (value: InitialPlannerInput) => Promise<PlannerResult>;
  prepareContinuationPlan: (value: ContinuationPlannerInput) => Promise<
    | Readonly<{ status: "unavailable" }>
    | Readonly<{
        status: "ready";
        worstCase: Readonly<{
          inputTokens: number;
          outputTokens: number;
          nanoUsd: number;
        }>;
        availability: Readonly<{ gateId: string; revision: number }>;
        semantic: Readonly<{ breakerId: string; revision: number }>;
      }>
  >;
}> {
  const fixtureNamespace = input.fixtureNamespace;
  const product = input.product;
  const database = input.database;

  async function selectedGates(value: PlannerInput) {
    const participantsMatch =
      product.mode === "personal"
        ? value.turn.participants.length === 1 &&
          value.turn.participants[0] === value.turn.actorId
        : value.turn.participants.length === 2 &&
          value.turn.participants[0] !== value.turn.participants[1] &&
          value.turn.participants.includes(value.turn.actorId);
    if (
      value.turn.mode !== product.mode ||
      value.turn.runtimeRevision !== product.runtimeRevision ||
      value.turn.policyRevision !== product.policyRevision ||
      !participantsMatch ||
      !countIsCurrent(value)
    ) {
      return null;
    }
    const role = profileRole(product, value);
    if (!role) return null;
    const cap = product.deployment[role].maxOutputTokens;
    const inputCapacity = product.deployment[role].capacity.maxInputTokens;
    if (
      !Number.isSafeInteger(value.maxOutputTokens) ||
      value.maxOutputTokens <= 0 ||
      value.maxOutputTokens > cap ||
      value.countEvidence.inputTokens > inputCapacity ||
      (value.purpose !== "compaction" && value.maxOutputTokens !== cap)
    ) {
      return null;
    }
    const now = await readDatabaseNowUsing(database);
    if (now === null) return null;
    const gates = readyQualificationGatesUsing(
      await readQualificationAtUsing(
        database,
        fixtureNamespace,
        value.profile,
        now,
      ),
    );
    return gates ? { role, now, gates } : null;
  }

  async function prepareProviderPlan(
    value: InitialPlannerInput,
  ): Promise<PlannerResult> {
    try {
      const selected = await selectedGates(value);
      const leaseExpiresAt = new Date(value.leaseExpiresAt);
      if (
        !selected ||
        !Number.isFinite(leaseExpiresAt.getTime()) ||
        leaseExpiresAt.getTime() <= selected.now.getTime()
      ) {
        return { status: "unavailable" };
      }
      const worstCase = worstCaseUsing(
        value.countEvidence.inputTokens,
        value.maxOutputTokens,
        product,
      );
      const reservation = reservationUsing(product);
      if (!worstCase || !reservation) return { status: "unavailable" };
      const approvedProfileDigests = [
        product.providerProfiles.reply.digest,
        product.providerProfiles.summary.digest,
      ].sort();
      return {
        status: "ready",
        authorization: {
          state: "authorized",
          revision: 1,
          decisionDigest: contentFreeCanonicalDigest(
            product.authorizationDigestDomain,
            {
              turn: value.turn,
              runtimeRevision: product.runtimeRevision,
              policyRevision: product.policyRevision,
              configDigest: product.configDigest,
              approvedProfileDigests,
              profileDigest: value.profile.digest,
              countEvidence: value.countEvidence,
              maxOutputTokens: value.maxOutputTokens,
              availability: selected.gates.availability,
              semantic: selected.gates.semantic,
            },
          ),
        },
        runPolicy: {
          schemaVersion: "ecr_runtime_run_policy/1",
          revision: `${product.policyRevision}:run`,
          maxProviderAttempts: product.deployment.maxProviderAttempts,
          deadlineAt: value.leaseExpiresAt,
          approvedProfileDigests,
        },
        reservation,
        worstCase,
        availability: selected.gates.availability,
        semantic: selected.gates.semantic,
      };
    } catch {
      return { status: "unavailable" };
    }
  }

  async function prepareContinuationPlan(value: ContinuationPlannerInput) {
    try {
      const selected = await selectedGates(value);
      const deadline = new Date(value.runPolicy.deadlineAt);
      const approved = value.runPolicy.approvedProfileDigests;
      if (
        !selected ||
        !Number.isSafeInteger(value.nextOrdinal) ||
        value.nextOrdinal < 2 ||
        !Number.isFinite(deadline.getTime()) ||
        deadline.getTime() <= selected.now.getTime() ||
        value.runPolicy.revision !== `${product.policyRevision}:run` ||
        value.runPolicy.maxProviderAttempts !==
          product.deployment.maxProviderAttempts ||
        approved.length !== 2 ||
        !approved.includes(product.providerProfiles.reply.digest) ||
        !approved.includes(product.providerProfiles.summary.digest) ||
        !Number.isSafeInteger(value.reservation.inputTokens) ||
        value.reservation.inputTokens <= 0 ||
        !Number.isSafeInteger(value.reservation.outputTokens) ||
        value.reservation.outputTokens <= 0 ||
        !Number.isSafeInteger(value.reservation.nanoUsd) ||
        value.reservation.nanoUsd <= 0
      ) {
        return { status: "unavailable" as const };
      }
      const worstCase = worstCaseUsing(
        value.countEvidence.inputTokens,
        value.maxOutputTokens,
        product,
      );
      return worstCase
        ? {
            status: "ready" as const,
            worstCase,
            availability: selected.gates.availability,
            semantic: selected.gates.semantic,
          }
        : { status: "unavailable" as const };
    } catch {
      return { status: "unavailable" as const };
    }
  }

  return Object.freeze({ prepareProviderPlan, prepareContinuationPlan });
}

function reservationUsing(
  product: ConversationRuntimeProductProviderPlannerPolicy,
) {
  const policy = product.deployment;
  const inputTokens = safePositiveInteger(
    BigInt(
      Math.max(
        policy.reply.capacity.maxInputTokens,
        policy.summary.capacity.maxInputTokens,
      ),
    ) * BigInt(policy.maxProviderAttempts),
  );
  const outputTokens = safePositiveInteger(
    BigInt(
      Math.max(policy.reply.maxOutputTokens, policy.summary.maxOutputTokens),
    ) * BigInt(policy.maxProviderAttempts),
  );
  const replyCost =
    BigInt(policy.reply.capacity.maxInputTokens) *
      BigInt(policy.costExposure.inputNanoUsdCeilingPerToken) +
    BigInt(policy.reply.maxOutputTokens) *
      BigInt(policy.costExposure.outputNanoUsdCeilingPerToken);
  const summaryCost =
    BigInt(policy.summary.capacity.maxInputTokens) *
      BigInt(policy.costExposure.inputNanoUsdCeilingPerToken) +
    BigInt(policy.summary.maxOutputTokens) *
      BigInt(policy.costExposure.outputNanoUsdCeilingPerToken);
  const maxProfileCost = replyCost > summaryCost ? replyCost : summaryCost;
  const nanoUsd = safePositiveInteger(
    maxProfileCost * BigInt(policy.maxProviderAttempts),
  );
  return inputTokens === null || outputTokens === null || nanoUsd === null
    ? null
    : { inputTokens, outputTokens, nanoUsd };
}
