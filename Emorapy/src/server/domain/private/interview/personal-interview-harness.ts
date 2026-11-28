import { createHmac, randomUUID } from "node:crypto";

import { createConversationInputTokenCounter } from "@/server/ai/conversation-runtime/conversation-input-token-counter";
import { buildConversationInputCountProjection } from "@/server/ai/conversation-runtime/conversation-request-preflight";
import { createInitialConversationRequestPreview } from "@/server/ai/conversation-runtime/openai-conversation-replay";
import {
  buildConversationResponseRequest,
  type ConversationRequestInput,
} from "@/server/ai/conversation-runtime/openai-wire";
import { runOpenClawConversationTurn } from "@/server/ai/conversation-runtime/openclaw-loop-bridge";
import { createHardenedOpenAIInputTokenCountBoundary } from "@/server/ai/openai/hardened-openai-responses-boundary";
import { deriveOpenAISafetyIdentifier } from "@/server/ai/openai/openai-model-adapter";
import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  conversationRuntimeOutcomeMatchesFirstTerminal,
  createConversationRuntimeAttemptService,
} from "@/server/runtime/conversation-runtime-attempt-service";
import { createConversationRuntimeOperationService } from "@/server/runtime/conversation-runtime-operation-service";
import { readConversationRuntimeProviderProfileQualificationUsing } from "@/server/runtime/conversation-runtime-product-provider-planner";
import { ApplicationError } from "@/shared/contracts/application-error";
import {
  interviewModelActionSchema,
  type InterviewModelAction,
  type InterviewRound,
} from "@/shared/contracts/personal-interview";

import {
  createInterviewPolicy,
  interviewTask,
} from "./personal-interview-policy";

export type InterviewTurnInput = Readonly<{
  ownerId: string;
  authenticationSessionId: string;
  interviewSessionId: string;
  version: number;
  goal: string;
  excerpt: { profileRevision: string; text: string } | null;
  rounds: readonly InterviewRound[];
  allowQuestion: boolean;
  checkAuthority: () => Promise<void>;
}>;

export type InterviewTurnResult = InterviewModelAction | { kind: "safety" };

export function createInterviewHarness(options: {
  database: EmorapyDatabase;
  fixtureNamespace: string;
  environment: Readonly<Record<string, string | undefined>>;
  fetch: typeof globalThis.fetch;
}) {
  const { database, fixtureNamespace } = options;
  const {
    profile,
    boundary,
    boundaryOptions,
    deployment,
    policy,
    safetyIdentifierSecret,
  } = createInterviewPolicy(options.environment, options.fetch);
  const operation = createConversationRuntimeOperationService({
    database,
    fixtureNamespace,
  });
  const attempt = createConversationRuntimeAttemptService({
    database,
    fixtureNamespace,
  });
  const modelProfile = profile.profile.modelProfile;
  const countInput = createConversationInputTokenCounter({
    boundary: createHardenedOpenAIInputTokenCountBoundary(boundaryOptions),
    modelIds: [modelProfile.requestedModel],
  });

  return async function run(
    input: InterviewTurnInput,
  ): Promise<InterviewTurnResult> {
    const operationId = randomUUID();
    const snapshotId = randomUUID();
    const threadId = input.interviewSessionId;
    const sourceId = randomUUID();
    const sequence = String(input.version);
    const content = JSON.stringify({
      task: interviewTask,
      focus: input.goal,
      ...(input.excerpt ? { approvedProfileExcerpt: input.excerpt } : {}),
      rounds: input.rounds.map(
        ({ answerId, question, questionProfileRevision, answer }) => ({
          answerId,
          interviewerTopic: question.topic,
          // An earlier question may echo an excerpt the owner just stopped sharing.
          ...(questionProfileRevision === null ||
          questionProfileRevision === input.excerpt?.profileRevision
            ? { interviewerQuestion: question.question }
            : {}),
          ownerAnswer: answer,
        }),
      ),
      allowQuestion: input.allowQuestion,
    });
    const scopeKeyDigest = contentFreeCanonicalDigest(
      "emorapy.personal_interview_scope.v1",
      {
        fixtureNamespace,
        ownerId: input.ownerId,
        threadId,
        // Do not retain the authentication session reference in provider records.
        authScope: createHmac("sha256", safetyIdentifierSecret)
          .update(input.authenticationSessionId)
          .digest("hex"),
      },
    );
    const scopeDigest = contentFreeCanonicalDigest(
      "emorapy.personal_interview_turn_scope.v1",
      {
        scopeKeyDigest,
        sequence,
        profileRevision: input.excerpt?.profileRevision ?? null,
      },
    );
    const source = {
      threadId,
      sourceId,
      revision: "1",
      seq: sequence,
      author: { kind: "human" as const, actorId: input.ownerId },
      eligibilityRevision: sequence,
    };
    const conversation: ConversationRequestInput = {
      turn: {
        schemaVersion: "turn/1",
        operationId,
        operationKey: operationId,
        requestDigest: contentFreeCanonicalDigest(
          "emorapy.personal_interview_trigger.v1",
          { operationId, scopeDigest },
        ),
        threadId,
        mode: "personal",
        epoch: "1",
        trigger: { source, kind: "personal_send" },
        actorId: input.ownerId,
        participants: [input.ownerId],
        readThroughSeq: sequence,
        runtimeRevision: interviewTask,
        policyRevision: policy.revision,
        authority: {
          membershipRevision: "1",
          eligibilityRevision: sequence,
          continuityEpoch: "1",
          fence: sequence,
        },
      },
      scope: {
        schemaVersion: "scope/1",
        scopeId: threadId,
        threadId,
        epoch: "1",
        audience: [input.ownerId],
        relationshipId: null,
        purpose: "conversation",
        authorityRevisions: {
          membership: "1",
          eligibility: sequence,
          profilePolicies: [],
        },
        profileProjections: [],
        result: "allowed",
        dependencyRefs: [source],
        scopeDigest,
      },
      snapshot: {
        schemaVersion: "context/1",
        snapshotId,
        operationId,
        threadId,
        epoch: "1",
        scopeDigest,
        readThroughSeq: sequence,
        policy: {
          revision: policy.revision,
          mode: policy.mode,
          instructionsRef: policy.instructionsRef,
        },
        checkpoint: null,
        messages: [
          {
            id: sourceId,
            role: "user",
            sourceRef: source,
            speakerId: input.ownerId,
            content,
            toolCalls: [],
            toolCallId: null,
          },
        ],
        currentTriggerId: sourceId,
        blocks: { profiles: [], caseBrief: null, memories: [] },
        budget: {
          modelProfileRevision: modelProfile.revision,
          inputEstimate: 0,
          outputReserve: modelProfile.maxOutputTokens,
          safetyMargin: deployment.reply.capacity.safetyMargin,
          window: deployment.reply.capacity.window,
          estimateMethod: "provider_input_tokens",
          segments: [],
        },
        availability: "complete",
        gaps: [],
        dependencies: [source],
        manifestDigest: contentFreeCanonicalDigest(
          "emorapy.personal_interview_snapshot.v1",
          { snapshotId, scopeDigest },
        ),
      },
      policy,
      profile: modelProfile,
      safetyIdentifier: deriveOpenAISafetyIdentifier(
        input.ownerId,
        safetyIdentifierSecret,
      ),
    };

    const preview = createInitialConversationRequestPreview(
      buildConversationResponseRequest(conversation),
      "none",
    );
    const projection = buildConversationInputCountProjection(preview);
    const { availability, semantic } =
      await readConversationRuntimeProviderProfileQualificationUsing({
        database,
        fixtureNamespace,
        profile,
      });
    if (availability.status !== "available" || semantic.status !== "closed") {
      throw new ApplicationError("model_unavailable");
    }
    await input.checkAuthority();
    const counted = await countInput(projection);
    if (counted.status !== "counted")
      throw new ApplicationError("model_unavailable");
    const countEvidence = {
      inputTokens: counted.inputTokens,
      requestDigest: counted.requestDigest,
      projectionDigest: counted.projectionDigest,
      method: "provider_input_tokens" as const,
    };
    const { maxInputTokens, safetyMargin, window } = deployment.reply.capacity;
    const outputTokens = modelProfile.maxOutputTokens;
    if (
      countEvidence.inputTokens >
      Math.min(maxInputTokens, window - safetyMargin - outputTokens)
    ) {
      throw new ApplicationError("request_too_large");
    }

    const leaseExpiresAt = new Date(
      Date.now() + deployment.leaseDurationMs,
    ).toISOString();
    const nanoUsd =
      countEvidence.inputTokens *
        deployment.costExposure.inputNanoUsdCeilingPerToken +
      outputTokens * deployment.costExposure.outputNanoUsdCeilingPerToken;
    const worstCase = {
      inputTokens: countEvidence.inputTokens,
      outputTokens,
      nanoUsd,
    };
    const registration = await operation.register({
      operationId,
      scopeKeyDigest,
      runtimeRevision: interviewTask,
      authorization: {
        state: "authorized",
        revision: 1,
        decisionDigest: contentFreeCanonicalDigest(
          "emorapy.personal_interview_authorization.v1",
          {
            scopeDigest,
            profileDigest: profile.digest,
            requestDigest: projection.requestDigest,
          },
        ),
      },
      runPolicy: {
        schemaVersion: "ecr_runtime_run_policy/1",
        revision: policy.revision,
        maxProviderAttempts: 1,
        deadlineAt: leaseExpiresAt,
        approvedProfileDigests: [profile.digest],
      },
      reservation: worstCase,
      firstNode: {
        logicalNodeKey: interviewTask,
        snapshotId,
        purpose: "reply",
        requestKind: "conversation",
        profile,
        preview,
        worstCase,
        boundary,
      },
    });
    if (registration.status !== "registered")
      throw new ApplicationError("model_unavailable");
    const { receipt } = registration;
    const { nodeId } = receipt.firstNode;
    let lostAuthority: unknown;
    const dispatch = await attempt.beginDispatch({
      operationId,
      nodeId,
      snapshotId,
      profile,
      requestKind: "conversation",
      preview,
      boundary,
      expectedAuthorizationRevision: receipt.authorization.revision,
      expectedBudgetRevision: 1,
      availability: {
        gateId: availability.gateId,
        revision: availability.revision,
      },
      semantic: { breakerId: semantic.breakerId, revision: semantic.revision },
      costEvidence: {
        worstCase,
        countEvidence,
        costPolicyRef: profile.profile.costPolicyRef,
      },
      authorizeWithin: async (
        _transaction: unknown,
        identity: {
          operationId: string;
          scopeKeyDigest: string;
          snapshotId: string;
          requestDigest: string;
        },
      ) => {
        try {
          await input.checkAuthority();
        } catch (error) {
          lostAuthority = error;
          return { status: "denied" };
        }
        return {
          status: "authorized",
          proof: {
            operationId: identity.operationId,
            scopeKeyDigest: identity.scopeKeyDigest,
            snapshotId: identity.snapshotId,
            requestDigest: identity.requestDigest,
            executionFence: sequence,
            authorityDigest: scopeDigest,
            leaseExpiresAt,
          },
        };
      },
    });
    if (lostAuthority) throw lostAuthority;
    if (dispatch.status !== "issued")
      throw new ApplicationError("model_unavailable");

    let recorded = false;
    const result = await runOpenClawConversationTurn({
      conversation,
      attempt: {
        attemptId: dispatch.receipt.attemptId,
        ordinal: 1,
        purpose: "reply",
      },
      initialToolChoice: "none",
      allowedReturnedModels: profile.profile.allowedReturnedModels,
      boundary: {
        ...dispatch.boundary,
        async execute(request, executionOptions) {
          try {
            await input.checkAuthority();
          } catch (error) {
            lostAuthority = error;
            throw error;
          }
          return dispatch.boundary.execute(request, executionOptions);
        },
      },
      observedAt: () => new Date().toISOString(),
      now: Date.now,
      onProviderOutcome: async (outcome) => {
        const finish = await dispatch.finish(outcome);
        recorded =
          finish.status === "recorded" &&
          finish.disposition === "first_terminal" &&
          conversationRuntimeOutcomeMatchesFirstTerminal(
            outcome,
            finish.receipt,
            profile,
          );
        return { status: recorded ? "accepted" : "stopped" };
      },
    });
    if (lostAuthority) throw lostAuthority;
    if (!recorded) throw new ApplicationError("model_unavailable");
    if (result.providerOutcomeKind === "safety_signal")
      return { kind: "safety" };
    if (
      result.providerOutcomeKind !== "reply" ||
      result.core.status !== "completed" ||
      !result.nativeReplyCandidate
    ) {
      throw new ApplicationError(
        result.failureReason === "provider_invalid_response"
          ? "invalid_model_output"
          : "model_unavailable",
      );
    }

    const parsed = interviewModelActionSchema.safeParse(
      JSON.parse(result.nativeReplyCandidate.text),
    );
    if (!parsed.success) throw new ApplicationError("invalid_model_output");
    return parsed.data;
  };
}
