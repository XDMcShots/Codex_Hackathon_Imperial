import { z } from "zod";

import {
  sharedExactLongHistorySelectorBackedCandidateProfileId,
  sharedExactLongHistorySelectorBackedCandidateProfileVersion,
  sharedExactLongHistorySelectorBackedCandidateSchema,
  type SharedExactLongHistorySelectorBackedCandidate,
} from "@/server/ai/contracts/model-input-vnext-shared-long-history-candidate";
import {
  modelTaskRequestSchema,
  type ModelTaskRequest,
} from "@/server/ai/contracts/model-task-request";
import {
  canonicalDigest,
  sha256Schema,
} from "@/server/ai/contracts/model-input-vnext-primitives";
import { sharedExactLongHistoryIntegrationRevision } from "@/server/config/shared-exact-long-history-environment";

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    if (!Object.isFrozen(value)) Object.freeze(value);
  }
  return value;
}

export const sharedExactLongHistoryRuntimeProjectionVersion =
  "shared_exact_long_history_runtime_projection.v1" as const;

const runtimeProjectionBaseSchema = z
  .object({
    projectionVersion: z.literal(
      sharedExactLongHistoryRuntimeProjectionVersion,
    ),
    integrationRevision: z.literal(sharedExactLongHistoryIntegrationRevision),
    state: z.literal("default_off_fake_runtime_only"),
    sourceCandidateProfileVersion: z.literal(
      sharedExactLongHistorySelectorBackedCandidateProfileVersion,
    ),
    sourceCandidateProfileId: z.literal(
      sharedExactLongHistorySelectorBackedCandidateProfileId,
    ),
    candidateDigest: sha256Schema,
    authorityDigest: sha256Schema,
    selectionDigest: sha256Schema,
    runtimePolicy: z
      .object({
        defaultEnabled: z.literal(false),
        allowedModelProviders: z.tuple([z.literal("fake")]),
        openAIProviderAllowed: z.literal(false),
        providerProjectionImplemented: z.literal(false),
        productionDispatchAuthorized: z.literal(false),
      })
      .strict(),
    request: modelTaskRequestSchema,
    projectionDigest: sha256Schema,
  })
  .strict();

export const sharedExactLongHistoryRuntimeProjectionSchema =
  runtimeProjectionBaseSchema.superRefine((projection, context) => {
    const { projectionDigest, ...unsigned } = projection;
    if (projectionDigest !== canonicalDigest(unsigned)) {
      context.addIssue({
        code: "custom",
        path: ["projectionDigest"],
        message: "Shared exact runtime projection digest is invalid.",
      });
    }
  });

export type SharedExactLongHistoryRuntimeProjection = z.infer<
  typeof sharedExactLongHistoryRuntimeProjectionSchema
>;

export function projectSharedExactLongHistoryCandidateToModelTaskRequest(
  rawCandidate: SharedExactLongHistorySelectorBackedCandidate,
  input: Readonly<{
    caseId: string;
    charterMode: "mention" | "guide";
  }>,
): SharedExactLongHistoryRuntimeProjection {
  const candidate =
    sharedExactLongHistorySelectorBackedCandidateSchema.parse(rawCandidate);
  const request: ModelTaskRequest = modelTaskRequestSchema.parse({
    taskId: candidate.taskId,
    taskVersion: candidate.taskVersion,
    promptVersion: candidate.promptVersion,
    schemaVersion: candidate.schemaVersion,
    operationId: candidate.operationId,
    principalScope: `case:${input.caseId}`,
    purpose: candidate.purpose,
    locale: "en",
    sourceManifest: candidate.sources.map((source) => ({
      sourceId: source.sourceId,
      sourceVersion: source.sourceVersion,
      authority: source.authority,
    })),
    content: candidate.sources.map((source) => ({
      sourceId: source.sourceId,
      text: source.text,
    })),
    requestedIntervention: {
      triggerId: "explicit_mention",
      charterRuleId: "direct_mention_v1",
      timing: "direct_request",
      evidenceSourceIds: candidate.sources.map((source) => source.sourceId),
      allowedModuleOffer: null,
    },
    currentState: {
      authorityVersion: candidate.authority.roomAuthorityVersion,
      contextStatus: "active",
      charterMode: input.charterMode,
    },
    constraints: {
      allowedProposedActions: ["continue_without_ai"],
      prohibitedEffects: [
        "authorize",
        "consent",
        "share",
        "diagnose",
        "transition_state",
        "notify",
      ],
    },
  });
  const unsigned = {
    projectionVersion: sharedExactLongHistoryRuntimeProjectionVersion,
    integrationRevision: sharedExactLongHistoryIntegrationRevision,
    state: "default_off_fake_runtime_only" as const,
    sourceCandidateProfileVersion: candidate.profileVersion,
    sourceCandidateProfileId: candidate.profileId,
    candidateDigest: candidate.candidateDigest,
    authorityDigest: candidate.authority.authorityDigest,
    selectionDigest: candidate.selectionReceipt.selectionDigest,
    runtimePolicy: {
      defaultEnabled: false as const,
      allowedModelProviders: ["fake"] as const,
      openAIProviderAllowed: false as const,
      providerProjectionImplemented: false as const,
      productionDispatchAuthorized: false as const,
    },
    request,
  };
  return deepFreeze(
    sharedExactLongHistoryRuntimeProjectionSchema.parse({
      ...unsigned,
      projectionDigest: canonicalDigest(unsigned),
    }),
  );
}
