import { randomUUID } from "node:crypto";

import { createSharedSpeakerProjection } from "@/server/ai/conversation-runtime/shared-speaker-projection";
import type { HardenedOpenAIProviderProfile } from "@/server/ai/openai/hardened-openai-responses-boundary";
import { parseOpenAIEnvironment } from "@/server/config/openai-environment";
import { parseSharedConversationRuntimeDeploymentPolicy } from "@/server/config/shared-conversation-runtime-policy";
import type { DatabaseConnection } from "@/server/data/database";
import {
  createEcr001Wp15SharedLongHistorySetup,
  createEcr001Wp15SharedNativeConfiguration,
} from "./ecr001-wp15-short-batch-setup";
import type {
  Ecr001Wp15ShortBatchConfiguration,
} from "./ecr001-wp15-short-batch-setup";
import type {
  Ecr001Wp15BudgetGate,
  Ecr001Wp15BudgetSnapshot,
} from "./ecr001-wp15-budget";
import type { Ecr001Wp15BatchReceipt } from "./ecr001-wp15-batch-receipt";
import type {
  Ecr001Wp15NativeAdmission,
} from "./ecr001-wp15-native-admission";
import type { Ecr001Wp15SharedVerifiedNativeCount } from "./ecr001-wp15-shared-pair";
import { ecr001Wp15SharedLongCandidatePolicy } from "./ecr001-wp15-shared-long-case-material";

export type Ecr001Wp15SharedLongHistoryRole = "maya" | "daniel";

export type Ecr001Wp15SharedLongHistoryMaterial = Readonly<{
  proposal: Readonly<{ role: "maya"; text: string }>;
  alternative: Readonly<{ role: "daniel"; text: string }>;
  followups: readonly Readonly<{
    role: Ecr001Wp15SharedLongHistoryRole;
    text: string;
  }>[];
  mention: Readonly<{ role: "daniel"; text: string }>;
}>;

export type Ecr001Wp15SharedLongGuardContext = Readonly<{
  speakerLabels: Readonly<{ maya: "participant_a" | "participant_b"; daniel: "participant_a" | "participant_b" }>;
  replyFormatName: string;
}>;

export type Ecr001Wp15SharedLongSourceEvidence = Readonly<{
  role: Ecr001Wp15SharedLongHistoryRole;
  purpose: "proposal" | "alternative" | "followup" | "mention";
  sourceId: string;
  revision: string;
  authorUserId: string;
  text: string;
}>;

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

export type Ecr001Wp15LiveSharedLongConfiguration =
  Ecr001Wp15ShortBatchConfiguration["sharedLongNative"];

export function createEcr001Wp15LiveSharedLongConfiguration(input: Readonly<{
  databaseUrl: string;
  suffix: string;
  providerProfile: HardenedOpenAIProviderProfile;
  historySearchGuidance?: "literal_lookup_v1";
}>): Ecr001Wp15LiveSharedLongConfiguration {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{3,15}$/.test(input.suffix)) {
    throw new Error("ecr001_wp15_shared_long_configuration_suffix_invalid");
  }
  const policy = ecr001Wp15SharedLongCandidatePolicy;
  const fixtureNamespace = `wp15batchsharedlong${input.suffix}`;
  const base = createEcr001Wp15SharedNativeConfiguration({
    databaseUrl: input.databaseUrl,
    fixtureNamespace,
    suffix: `${input.suffix}l`,
    longHistory: true,
    model: policy.model,
    reasoningEffort: policy.reasoningEffort,
    providerProfile: input.providerProfile,
  });
  const openAI = parseOpenAIEnvironment(base.runtimeEnvironment);
  if (
    input.providerProfile.timeoutMs !== policy.requestTimeoutMs ||
    openAI.MODEL_TIMEOUT_MS !== policy.requestTimeoutMs
  ) {
    throw new Error("ecr001_wp15_shared_long_provider_timeout_mismatch");
  }
  if (
    openAI.OPENAI_ATTESTED_ORGANIZATION === null ||
    openAI.OPENAI_ATTESTED_PROJECT === null
  ) {
    throw new Error("ecr001_wp15_shared_long_provider_scope_required");
  }
  if (
    openAI.OPENAI_MODEL_SHARED !== policy.model ||
    openAI.OPENAI_REASONING_EFFORT !== policy.reasoningEffort
  ) {
    throw new Error("ecr001_wp15_shared_long_model_profile_mismatch");
  }

  const basePolicy = parseSharedConversationRuntimeDeploymentPolicy(
    base.deploymentPolicy,
  );
  const deploymentPolicy = parseSharedConversationRuntimeDeploymentPolicy({
    ...basePolicy,
    revision: `ecr001-wp15-shared-long-${input.suffix}`,
    expectedSharedModel: policy.model,
    sharedSpeakerProjection: "room_participant_v1",
    ...(input.historySearchGuidance === undefined
      ? {}
      : { historySearchGuidance: input.historySearchGuidance }),
    allowedReturnedModels: [policy.model],
    reply: {
      ...basePolicy.reply,
      maxOutputTokens: policy.replyOutputTokenLimit,
      capacity: {
        ...basePolicy.reply.capacity,
        maxInputTokens: policy.generationInputTokenLimit,
        compactionTriggerTokens: policy.compactionSoftTriggerTokens,
      },
    },
    summary: {
      ...basePolicy.summary,
      maxOutputTokens: policy.summaryOutputTokenLimit,
      capacity: {
        ...basePolicy.summary.capacity,
        maxInputTokens: policy.generationInputTokenLimit,
        compactionTriggerTokens: policy.generationInputTokenLimit,
      },
    },
    retention: {
      ...basePolicy.retention,
      reserveTokens: policy.retentionReserveTokens,
    },
    maxCompactionPasses: 1,
    maxProviderAttempts: policy.maxGenerations,
    leaseDurationMs: policy.leaseMs,
    tools: { ...basePolicy.tools, maxToolCalls: 2 },
  });

  return Object.freeze({
    fixtureNamespace,
    runtimeEnvironment: base.runtimeEnvironment,
    deploymentPolicy,
  });
}

export async function executeEcr001Wp15SharedLongHistoryTurn(
  input: Readonly<{
    connection: DatabaseConnection;
    environmentSource: EnvironmentSource;
    suffix: string;
    clock: Date;
    sharedLongNative: Ecr001Wp15ShortBatchConfiguration["sharedLongNative"];
    budget: Ecr001Wp15BudgetGate;
    receipt: Ecr001Wp15BatchReceipt;
    material: Ecr001Wp15SharedLongHistoryMaterial;
    onVerifiedCount?: (count: Ecr001Wp15SharedVerifiedNativeCount) => void;
    createGuardedFetch: (
      context: Ecr001Wp15SharedLongGuardContext,
    ) => typeof globalThis.fetch;
  }>,
) {
  let guardedFetch: typeof globalThis.fetch | null = null;
  const setupFetch: typeof globalThis.fetch = async (request, init) => {
    if (!guardedFetch) {
      throw new Error("ecr001_wp15_shared_long_transport_not_configured");
    }
    return guardedFetch(request, init);
  };
  const { fixture, lane } = await createEcr001Wp15SharedLongHistorySetup({
    connection: input.connection,
    environmentSource: input.environmentSource,
    suffix: input.suffix,
    clock: input.clock,
    sharedLongNative: input.sharedLongNative,
    guardedFetch: setupFetch,
  });

  const speakerProjection = createSharedSpeakerProjection([
    fixture.maya.id,
    fixture.daniel.id,
  ]);
  const mayaSpeaker = speakerProjection?.get(fixture.maya.id);
  const danielSpeaker = speakerProjection?.get(fixture.daniel.id);
  const replyFormatName =
    lane.runtime.descriptor.providerProfiles.reply.profile.modelProfile
      .responseFormat;
  if (!mayaSpeaker || !danielSpeaker || !replyFormatName) {
    throw new Error("ecr001_wp15_shared_long_runtime_projection_unavailable");
  }
  guardedFetch = input.createGuardedFetch({
    speakerLabels: { maya: mayaSpeaker, daniel: danielSpeaker },
    replyFormatName,
  });

  const actorIdForRole = (role: Ecr001Wp15SharedLongHistoryRole) =>
    role === "maya" ? fixture.maya.id : fixture.daniel.id;
  const orderedMaterial = [
    { purpose: "proposal" as const, ...input.material.proposal },
    { purpose: "alternative" as const, ...input.material.alternative },
    ...input.material.followups.map((entry) => ({
      purpose: "followup" as const,
      ...entry,
    })),
  ];
  const appendedSourceIds: string[] = [];
  for (const [index, item] of orderedMaterial.entries()) {
    const actorId = actorIdForRole(item.role);
    const canonicalText = item.text.trim();
    if (canonicalText.length === 0) {
      throw new Error("ecr001_wp15_shared_long_history_material_empty");
    }
    const currentRoom = await lane.roomService.getRoom(actorId, fixture.caseId);
    const sourceId = randomUUID();
    const appended = await lane.roomService.sendMessage(
      actorId,
      fixture.caseId,
      {
        text: item.text,
        clientMessageId: sourceId,
        expectedRoomVersion: currentRoom.roomVersion,
        idempotencyKey: `wp15-shared-long-${item.purpose}-${index}-${input.suffix}`,
      },
    );
    if (
      appended.receipt.idempotencyStatus !== "created" ||
      appended.receipt.targetId !== sourceId
    ) {
      throw new Error("ecr001_wp15_shared_long_history_append_unverified");
    }
    appendedSourceIds.push(sourceId);
  }

  const preTurnRoom = await lane.roomService.getRoom(
    fixture.maya.id,
    fixture.caseId,
  );
  const sourceEvidence = orderedMaterial.map((item, index) => {
    const sourceId = appendedSourceIds[index];
    const message = preTurnRoom.messages.find(({ id }) => id === sourceId);
    const actorId = actorIdForRole(item.role);
    const canonicalText = item.text.trim();
    if (
      !sourceId ||
      !message ||
      message.authorType !== "human" ||
      message.authorUserId !== actorId ||
      message.text !== canonicalText
    ) {
      throw new Error("ecr001_wp15_shared_long_history_source_unverified");
    }
    return Object.freeze({
      role: item.role,
      purpose: item.purpose,
      sourceId,
      revision: String(message.version),
      authorUserId: actorId,
      text: message.text,
    });
  });
  const mentionActorId = actorIdForRole(input.material.mention.role);
  const canonicalMentionText = input.material.mention.text.trim();
  if (canonicalMentionText.length === 0) {
    throw new Error("ecr001_wp15_shared_long_mention_empty");
  }
  const admissions: Ecr001Wp15NativeAdmission[] = [];
  const turn = await lane.executeTurn({
    actorId: mentionActorId,
    triggerText: canonicalMentionText,
    slotId: "shared_long_history_1",
    budget: input.budget,
    receipt: input.receipt,
    onVerifiedAdmission: (admission) => admissions.push(admission),
    ...(input.onVerifiedCount === undefined
      ? {}
      : {
          onVerifiedCount: (count: Ecr001Wp15SharedVerifiedNativeCount) => {
            if (
              count.scope.fixtureNamespace !== fixture.fixtureNamespace ||
              count.scope.roomId !== preTurnRoom.roomId ||
              count.scope.caseId !== fixture.caseId ||
              count.scope.actorId !== mentionActorId ||
              count.scope.sourceMessageId.trim().length === 0 ||
              count.scope.operationId.trim().length === 0 ||
              count.scope.operationKey.trim().length === 0
            ) {
              throw new Error("ecr001_wp15_shared_long_count_scope_invalid");
            }
            input.onVerifiedCount?.(count);
          },
        }),
  });

  const readbacks = Object.freeze({
    maya: await lane.roomService.getRoom(fixture.maya.id, fixture.caseId),
    daniel: await lane.roomService.getRoom(fixture.daniel.id, fixture.caseId),
  });
  const triggerId =
    turn.status === "published"
      ? turn.triggerId
      : (turn.triggerId ?? null);
  let triggerSource: Ecr001Wp15SharedLongSourceEvidence | null = null;
  if (triggerId !== null) {
    const trigger = readbacks.maya.messages.find(({ id }) => id === triggerId);
    const pairedTrigger = readbacks.daniel.messages.find(
      ({ id }) => id === trigger?.id,
    );
    if (
      trigger &&
      trigger.authorType === "human" &&
      trigger.authorUserId === mentionActorId &&
      trigger.text === canonicalMentionText &&
      pairedTrigger?.authorType === "human" &&
      pairedTrigger.authorUserId === mentionActorId &&
      pairedTrigger.text === canonicalMentionText
    ) {
      triggerSource = Object.freeze({
        role: input.material.mention.role,
        purpose: "mention",
        sourceId: trigger.id,
        revision: String(trigger.version),
        authorUserId: mentionActorId,
        text: canonicalMentionText,
      });
    }
  }

  const budgetSnapshot: Ecr001Wp15BudgetSnapshot = input.budget.snapshot();
  const room = preTurnRoom;
  return Object.freeze({
    fixtureNamespace: fixture.fixtureNamespace,
    room: Object.freeze({
      roomId: room.roomId,
      caseId: fixture.caseId,
      roomVersionBeforeMention: room.roomVersion,
    }),
    participants: Object.freeze({
      maya: Object.freeze({ userId: fixture.maya.id, speaker: mayaSpeaker }),
      daniel: Object.freeze({ userId: fixture.daniel.id, speaker: danielSpeaker }),
    }),
    admission: Object.freeze({
      runtimeRevision: lane.runtime.admission.runtimeRevision,
      policyRevision: lane.runtime.admission.policyRevision,
    }),
    sources: Object.freeze(sourceEvidence),
    mention: Object.freeze({
      role: input.material.mention.role,
      source: triggerSource,
      text: canonicalMentionText,
    }),
    turn,
    budget: budgetSnapshot,
    verifiedAdmissions: Object.freeze(admissions),
    readbacks,
  });
}
