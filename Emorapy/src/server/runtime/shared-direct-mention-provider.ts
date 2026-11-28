import { randomUUID } from "node:crypto";
import type { SharedRolloutRoomReference } from "@/server/ai/provider-control/shared-scoped-rollout-contract";
import { sharedRolloutScopeDigest } from "@/server/ai/provider-control/shared-scoped-rollout-contract";
import { parseSharedScopedRolloutEnvironment } from "@/server/config/shared-scoped-rollout-environment";
import { createSharedScopedRolloutService } from "@/server/runtime/shared-scoped-rollout-service";

import { and, eq, isNull } from "drizzle-orm";
import { readSharedQualificationBindingUsing } from "./shared-semantic-qualification-service";
import { readSharedPublicQualificationUsing } from "./shared-public-qualification-service";

import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import {
  isRetryableModelTaskFailure,
  type ModelTaskFailureKind,
} from "@/server/ai/contracts/model-task-failure";
import {
  createHardenedOpenAIResponsesBoundary,
  type HardenedOpenAIResponsesBoundary,
} from "@/server/ai/openai/hardened-openai-responses-boundary";
import {
  createOpenAIModelAdapter,
  OpenAICompletedResponseRejectedError,
} from "@/server/ai/openai/openai-model-adapter";
import { createOpenAIResponsesTransport } from "@/server/ai/provider-control/openai-responses-transport";
import {
  contentFreeCanonicalDigest,
  extractProviderSemanticEvidence,
} from "@/server/ai/provider-control/provider-execution-profile";
import {
  buildSharedDirectMentionProviderRequest,
  createSharedDirectMentionProviderProfile,
} from "@/server/ai/provider-control/shared-direct-mention-provider-profile";
import { createRecordedModelAdapter } from "@/server/ai/runtime/model-execution-receipt";
import {
  openAISharedConversationReasoningEffort,
  type OpenAIEnvironment,
} from "@/server/config/openai-environment";
import type { RuntimeBudgetEnvironment } from "@/server/config/runtime-budget-environment";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  providerAvailabilityGates,
  providerExposureAttempts,
  providerOperationGraphs,
  providerOperationNodes,
  providerOperationSemanticBindings,
  providerSemanticBreakers,
} from "@/server/data/schema";
import { ModelBudgetExhaustedError } from "@/server/runtime-budget/budgeted-model-adapter";
import { resolveRuntimeBudgetProfile } from "@/server/runtime-budget/budget-profiles";
import { createModelBudgetRepository } from "@/server/runtime-budget/model-budget-repository";
import {
  completedModelCostNanoUsd,
  conservativeModelExposureNanoUsd,
} from "@/server/runtime-budget/model-pricing";
import { createDatabaseModelExecutionReceiptWriter } from "@/server/runtime/model-execution-repository";
import {
  createProviderOperationService,
  ProviderOperationInvariantError,
  type ProviderOperationTransaction,
} from "@/server/runtime/provider-operation-service";
import type { SharedModelExecutionReadiness } from "@/server/runtime/shared-model-execution-readiness";
import { ApplicationError } from "@/shared/contracts/application-error";

type Database = EmorapyDatabase | ProviderOperationTransaction;
type Options = Readonly<{
  readRolloutScopeUsing: (
    database: Database,
    reference: SharedRolloutRoomReference,
  ) => Promise<
    | import("@/server/ai/provider-control/shared-scoped-rollout-contract").SharedRolloutScope
    | null
  >;
  database: EmorapyDatabase;
  fixtureNamespace: string;
  configuration: OpenAIEnvironment;
  environment: Readonly<Record<string, string | undefined>>;
  budgetEnvironment: Exclude<
    RuntimeBudgetEnvironment,
    { profileId: "disabled" }
  >;
  fetch?: typeof globalThis.fetch;
  now?: () => Date;
}>;

function digest(value: unknown) {
  return contentFreeCanonicalDigest("emorapy.shared_direct_mention.v1", value);
}

export type SharedDirectMentionProvider = ReturnType<
  typeof createSharedDirectMentionProvider
>;

export function createSharedDirectMentionProvider(options: Options) {
  const now = options.now ?? (() => new Date());
  const budgetProfile = resolveRuntimeBudgetProfile(
    options.budgetEnvironment.profileId,
  )!;
  const pricing = budgetProfile.model.pricing;
  const boundary = createHardenedOpenAIResponsesBoundary({
    environment: options.environment,
    profile: {
      credentialProfileKey: options.configuration.OPENAI_CREDENTIAL_PROFILE_KEY,
      apiKey: options.configuration.OPENAI_API_KEY,
      organization: options.configuration.OPENAI_ATTESTED_ORGANIZATION,
      project: options.configuration.OPENAI_ATTESTED_PROJECT,
      timeoutMs: options.configuration.MODEL_TIMEOUT_MS,
    },
    fetch: options.fetch ?? globalThis.fetch,
  });
  const frozen = createSharedDirectMentionProviderProfile({
    configuration: options.configuration,
    boundary,
    pricing,
  });
  const rolloutConfiguration = parseSharedScopedRolloutEnvironment(
    options.environment,
  );
  const rolloutMode = rolloutConfiguration.mode;
  const rollout = createSharedScopedRolloutService({
    database: options.database,
    fixtureNamespace: options.fixtureNamespace,
    profileDigest: frozen.digest,
    mode: rolloutMode === "scoped" ? "scoped" : "disabled",
    now,
  });
  const kernel = createProviderOperationService({
    database: options.database,
    fixtureNamespace: options.fixtureNamespace,
    now,
  });
  const budgets = createModelBudgetRepository({
    database: options.database,
    environment: options.budgetEnvironment,
    now,
  });

  async function readGates(reference: SharedRolloutRoomReference) {
    const scope = await options.readRolloutScopeUsing(
      options.database,
      reference,
    );
    if (!scope || scope.participants.length !== 2) return null;
    let scopeDigest: string;
    try {
      scopeDigest = sharedRolloutScopeDigest(options.fixtureNamespace, scope);
    } catch {
      return null;
    }
    const authority = await rollout.resolve(scope);
    if (rolloutConfiguration.mode === "public") {
      if (rolloutConfiguration.profileDigest !== frozen.digest) return null;
    } else if (!authority) return null;
    const [availability] = await options.database
      .select()
      .from(providerAvailabilityGates)
      .where(
        and(
          eq(
            providerAvailabilityGates.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(
            providerAvailabilityGates.credentialProfileKey,
            boundary.credentialProfileKey,
          ),
          eq(
            providerAvailabilityGates.projectKeyDigest,
            boundary.projectKeyDigest,
          ),
          eq(providerAvailabilityGates.endpointClass, "responses"),
        ),
      )
      .limit(1);
    const semanticCandidates = authority?.qualificationEpochId
      ? []
      : await options.database
          .select()
          .from(providerSemanticBreakers)
          .where(
            and(
              eq(
                providerSemanticBreakers.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(
                providerSemanticBreakers.providerExecutionProfileDigest,
                frozen.digest,
              ),
              eq(providerSemanticBreakers.breakerClass, "base_transport"),
              isNull(providerSemanticBreakers.qualificationEpochId),
              rolloutConfiguration.mode === "public"
                ? eq(
                    providerSemanticBreakers.decisionDigest,
                    rolloutConfiguration.qualificationDigest,
                  )
                : isNull(providerSemanticBreakers.publicQualificationId),
            ),
          )
          .limit(2);
    if (semanticCandidates.length > 1) return null;
    const legacySemantic = semanticCandidates[0];
    const publicQualification =
      rolloutConfiguration.mode === "public" &&
      legacySemantic?.publicQualificationId
        ? await readSharedPublicQualificationUsing(options.database, {
            namespace: options.fixtureNamespace,
            qualificationId: legacySemantic.publicQualificationId,
            profileDigest: frozen.digest,
            decisionDigest: rolloutConfiguration.qualificationDigest,
          })
        : null;
    if (legacySemantic?.publicQualificationId && !publicQualification)
      return null;
    const qualification = authority?.qualificationEpochId
      ? await readSharedQualificationBindingUsing(options.database, {
          namespace: options.fixtureNamespace,
          epochId: authority.qualificationEpochId,
          profileDigest: frozen.digest,
          scopeDigest: authority.scopeDigest,
          now: now(),
        })
      : null;
    const semantic =
      qualification?.breaker ?? publicQualification?.breaker ?? legacySemantic;
    if (
      !availability ||
      availability.state !== "available" ||
      (availability.notBefore && availability.notBefore > now()) ||
      !semantic ||
      semantic.state !== "closed"
    )
      return null;
    if (
      rolloutConfiguration.mode === "public" &&
      semantic.decisionDigest !== rolloutConfiguration.qualificationDigest
    )
      return null;
    return { availability, semantic, authority, scopeDigest };
  }

  async function readAttemptUsing(database: Database, operationId: string) {
    const [attempt] = await database
      .select({
        attemptId: providerExposureAttempts.attemptId,
        providerOutcome: providerExposureAttempts.providerOutcome,
        publicationOutcome: providerExposureAttempts.publicationOutcome,
        actualNanoUsd: providerExposureAttempts.actualNanoUsd,
      })
      .from(providerExposureAttempts)
      .innerJoin(
        providerOperationGraphs,
        and(
          eq(providerOperationGraphs.graphId, providerExposureAttempts.graphId),
          eq(
            providerOperationGraphs.fixtureNamespace,
            options.fixtureNamespace,
          ),
        ),
      )
      .where(
        and(
          eq(
            providerExposureAttempts.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(providerOperationGraphs.operationId, operationId),
          eq(providerOperationGraphs.taskId, "AI-SHR-CONVERSE-001"),
        ),
      )
      .limit(1);
    return attempt ?? null;
  }

  async function readReplayFailureUsing(
    database: Database,
    operationId: string,
  ) {
    const attempt = await readAttemptUsing(database, operationId);
    if (!attempt) return null;
    return attempt.providerOutcome === "dispatched" ||
      attempt.providerOutcome === "delivery_unknown"
      ? ("delivery_unknown" as const)
      : ("provider_attempt_terminal" as const);
  }

  return {
    profile: frozen,
    async readiness(
      reference?: SharedRolloutRoomReference,
    ): Promise<SharedModelExecutionReadiness> {
      if (rolloutMode === "disabled" || !reference)
        return { ready: false, reason: "provider_handoff_disabled" };
      return (await readGates(reference))
        ? { ready: true }
        : { ready: false, reason: "provider_handoff_disabled" };
    },
    readReplayFailureUsing,
    async normalizeFailure(
      operationId: string,
      failure: ModelTaskFailureKind | "safety_signal",
    ) {
      let attempt = await readAttemptUsing(options.database, operationId);
      if (attempt?.providerOutcome === "dispatched") {
        try {
          await kernel.recoverDispatchedAttempt({
            attemptId: attempt.attemptId,
            failureClass: "shared_result_not_observed",
          });
        } catch (error) {
          if (
            !(error instanceof ProviderOperationInvariantError) ||
            error.code !== "provider_outcome_terminal"
          )
            throw error;
        }
        attempt = await readAttemptUsing(options.database, operationId);
      }
      if (attempt?.providerOutcome === "delivery_unknown")
        return "delivery_unknown" as const;
      return attempt && isRetryableModelTaskFailure(failure)
        ? ("provider_attempt_terminal" as const)
        : failure;
    },
    async publishWithin(
      transaction: ProviderOperationTransaction,
      operationId: string,
    ) {
      const attempt = await readAttemptUsing(transaction, operationId);
      if (!attempt) throw new ApplicationError("model_unavailable");
      await kernel.publishValidatedAttempt(
        { attemptId: attempt.attemptId },
        transaction,
      );
    },
    createAdapter(
      input: Readonly<{
        request: ModelTaskRequest;
        roomReference: SharedRolloutRoomReference;
        authorizeWithin: (
          transaction: ProviderOperationTransaction,
        ) => Promise<void>;
      }>,
    ): ModelAdapter {
      if (input.request.principalScope !== `case:${input.roomReference.caseId}`)
        throw new ApplicationError("model_unavailable", {
          currentState: "shared_ai_not_available",
        });
      const wireRequest = buildSharedDirectMentionProviderRequest(
        input.request,
        options.configuration,
      );
      const requestDigest = digest({
        request: input.request,
        wireRequest,
        profileDigest: frozen.digest,
      });
      const bytes = new TextEncoder().encode(
        JSON.stringify(wireRequest),
      ).length;
      const reservedNanoUsd = conservativeModelExposureNanoUsd({
        serializedRequestBytes: bytes,
        maxOutputTokens: wireRequest.max_output_tokens!,
        pricing,
      });

      async function existingGraph() {
        const [row] = await options.database
          .select({
            graphId: providerOperationGraphs.graphId,
            decisionDigest: providerOperationGraphs.authorizationDecisionDigest,
            projectionHash: providerOperationNodes.projectionHash,
            nodeId: providerOperationNodes.nodeId,
            inputProfileId: providerOperationGraphs.inputProfileId,
            semanticBreakerId: providerOperationSemanticBindings.breakerId,
          })
          .from(providerOperationGraphs)
          .innerJoin(
            providerOperationNodes,
            eq(providerOperationNodes.graphId, providerOperationGraphs.graphId),
          )
          .leftJoin(
            providerOperationSemanticBindings,
            and(
              eq(
                providerOperationSemanticBindings.graphId,
                providerOperationGraphs.graphId,
              ),
              eq(
                providerOperationSemanticBindings.nodeId,
                providerOperationNodes.nodeId,
              ),
              eq(
                providerOperationSemanticBindings.fixtureNamespace,
                options.fixtureNamespace,
              ),
            ),
          )
          .where(
            and(
              eq(
                providerOperationGraphs.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(
                providerOperationGraphs.operationId,
                input.request.operationId,
              ),
            ),
          )
          .limit(1);
        if (
          row &&
          (row.decisionDigest !== requestDigest ||
            row.projectionHash !== requestDigest)
        )
          throw new ApplicationError("conflict");
        return row;
      }
      async function prepareGraph() {
        const gates = await readGates(input.roomReference);
        if (!gates) throw new ApplicationError("model_unavailable");
        // Source selection retains the registered bounded-exact profile;
        // task v3 and provider config v5 bind the new speaker representation.
        const inputProfileId = "shared_direct_mention_v2";
        let graph = await existingGraph();
        if (
          graph &&
          (graph.semanticBreakerId !== gates.semantic.breakerId ||
            graph.inputProfileId !== inputProfileId)
        )
          throw new ApplicationError("conflict");
        if (!graph) {
          const nodeId = randomUUID();
          try {
            await kernel.registerGraph({
              graphId: input.request.operationId,
              operationId: input.request.operationId,
              taskId: "AI-SHR-CONVERSE-001",
              inputProfileId,
              scopeKeyDigest: digest(input.request.principalScope),
              authorization: {
                state: "authorized",
                revision: 1,
                decisionDigest: requestDigest,
              },
              budget: {
                reservationId: randomUUID(),
                revision: 1,
                reservedInputTokens: bytes,
                reservedOutputTokens: wireRequest.max_output_tokens!,
                reservedNanoUsd,
              },
              nodes: [
                {
                  nodeId,
                  logicalNodeKey: "generation",
                  endpointClass: "responses",
                  purpose: "generation",
                  projectionHash: requestDigest,
                  worstCaseInputTokens: bytes,
                  worstCaseOutputTokens: wireRequest.max_output_tokens!,
                  worstCaseNanoUsd: reservedNanoUsd,
                  predecessorNodeId: null,
                  allowedPredecessorOutcome: null,
                  branchGroupKey: null,
                },
              ],
              branches: [],
              availabilityBindings: [
                {
                  nodeId,
                  gateId: gates.availability.gateId,
                  observedRevision: gates.availability.revision,
                },
              ],
              semanticBindings: [
                {
                  nodeId,
                  breakerId: gates.semantic.breakerId,
                  observedRevision: gates.semantic.revision,
                  providerExecutionProfileDigest: frozen.digest,
                },
              ],
            });
          } catch (error) {
            if (
              !(error instanceof ProviderOperationInvariantError) ||
              error.code !== "graph_registration_conflict"
            )
              throw error;
          }
          graph = await existingGraph();
        }
        if (!graph) throw new ApplicationError("internal_failure");
        return { ...graph, gates };
      }

      const invoke: ModelAdapter["invoke"] = async (
        request,
        signal,
        invocation,
      ) => {
        if (
          digest({ request, wireRequest, profileDigest: frozen.digest }) !==
            requestDigest ||
          (invocation &&
            (invocation.attemptNumber !== 1 ||
              invocation.maxOutputTokens !== wireRequest.max_output_tokens))
        )
          throw new ApplicationError("invalid_request");
        if (signal?.aborted) throw new ApplicationError("retryable_failure");
        const prior = await readReplayFailureUsing(
          options.database,
          request.operationId,
        );
        if (prior) {
          // Terminal replay remains bound to the original immutable request/projection.
          await existingGraph();
          throw new ApplicationError(
            prior === "delivery_unknown"
              ? "delivery_unknown"
              : "model_unavailable",
          );
        }
        if (rolloutMode === "disabled")
          throw new ApplicationError("model_unavailable", {
            currentState: "shared_ai_not_available",
          });
        const scope = await options.readRolloutScopeUsing(
          options.database,
          input.roomReference,
        );
        if (rolloutMode === "scoped" && !(await rollout.available(scope)))
          throw new ApplicationError("model_unavailable", {
            currentState: "shared_ai_not_available",
          });
        const graph = await prepareGraph();
        const budget = await budgets.reserve({
          operationId: request.operationId,
          attemptNumber: 1,
          principalScope: request.principalScope,
          reservedNanoUsd,
        });
        if (budget.status === "denied") throw new ModelBudgetExhaustedError();
        // Reuse a reservation only for this immutable graph without exposure.
        // The kernel serializes its single handoff.
        const controlledBoundary: HardenedOpenAIResponsesBoundary = {
          ...boundary,
          async execute(_request, invocation) {
            if (invocation.abortSignal?.aborted)
              throw new ApplicationError("retryable_failure");
            let response:
              | Awaited<ReturnType<HardenedOpenAIResponsesBoundary["execute"]>>
              | undefined;
            const capturingBoundary: HardenedOpenAIResponsesBoundary = {
              ...boundary,
              async execute(request, invocationOptions) {
                response = await boundary.execute(request, invocationOptions);
                return response;
              },
            };
            const result = await kernel.executeWithProviderTransport(
              {
                graphId: graph.graphId,
                nodeId: graph.nodeId,
                expectedAuthorizationRevision: 1,
                expectedBudgetRevision: 1,
                expectedAvailabilityRevision: graph.gates.availability.revision,
                expectedSemanticBreakerRevision: graph.gates.semantic.revision,
                expectedProviderExecutionProfileDigest: frozen.digest,
                providerExecutionProfile: frozen.profile,
                authorizeWithin: async (transaction) => {
                  await input.authorizeWithin(transaction);
                  if (rolloutMode === "scoped")
                    await rollout.claimWithin(
                      transaction,
                      await options.readRolloutScopeUsing(
                        transaction,
                        input.roomReference,
                      ),
                      request.operationId,
                      reservedNanoUsd,
                      graph.gates.authority?.qualificationEpochId
                        ? {
                            epochId: graph.gates.authority.qualificationEpochId,
                            breakerId: graph.gates.semantic.breakerId,
                            projectionHash: requestDigest,
                          }
                        : undefined,
                    );
                  else {
                    // Public qualification is profile-wide, while every dispatch
                    // remains bound to this exact current Room membership.
                    // The kernel locks/rechecks availability and the qualified
                    // breaker revision; normal budgets and one-shot graph rules
                    // still apply to each operation.
                    const currentScope = await options.readRolloutScopeUsing(
                      transaction,
                      input.roomReference,
                    );
                    if (
                      !currentScope ||
                      currentScope.participants.length !== 2 ||
                      sharedRolloutScopeDigest(
                        options.fixtureNamespace,
                        currentScope,
                      ) !== graph.gates.scopeDigest
                    )
                      throw new ApplicationError("model_unavailable");
                  }
                  if (invocation.abortSignal?.aborted)
                    throw new ApplicationError("retryable_failure");
                },
              },
              createOpenAIResponsesTransport({
                boundary: capturingBoundary,
                providerExecutionProfile: frozen.profile,
                request: wireRequest,
                ...(invocation.abortSignal
                  ? { abortSignal: invocation.abortSignal }
                  : {}),
                calculateNanoUsd: () => {
                  if (!response) return Number.NaN;
                  const evidence = extractProviderSemanticEvidence(
                    response.data,
                    frozen.digest,
                    frozen.profile.responseCompatibility,
                  );
                  return evidence
                    ? completedModelCostNanoUsd(evidence, pricing)
                    : Number.NaN;
                },
                now: () => now().getTime(),
              }),
            );
            if (
              result.receipt.providerOutcome === "completed" &&
              result.receipt.validationOutcome === "rejected"
            ) {
              const evidence = response
                ? extractProviderSemanticEvidence(
                    response.data,
                    frozen.digest,
                    frozen.profile.responseCompatibility,
                  )
                : undefined;
              throw new OpenAICompletedResponseRejectedError(
                evidence && response?.requestId
                  ? {
                      returnedModel: evidence.returnedModel,
                      providerRequestId: response.requestId,
                      usage: {
                        inputTokens: evidence.inputTokens,
                        cachedInputTokens: evidence.cachedInputTokens,
                        cacheWriteTokens: evidence.cacheWriteTokens,
                        outputTokens: evidence.outputTokens,
                        reasoningTokens: evidence.reasoningTokens,
                        totalTokens: evidence.totalTokens,
                      },
                    }
                  : undefined,
              );
            }
            if (
              result.disposition !== "dispatched" ||
              result.receipt.providerOutcome !== "completed" ||
              result.receipt.validationOutcome !== "validated" ||
              !response
            ) {
              throw new ApplicationError(
                result.receipt.providerOutcome === "delivery_unknown"
                  ? "delivery_unknown"
                  : "model_unavailable",
              );
            }
            return response;
          },
        };
        const recorded = createRecordedModelAdapter({
          adapter: createOpenAIModelAdapter({
            configuration: options.configuration,
            boundary: controlledBoundary,
            now: () => now().getTime(),
          }),
          profile: {
            provider: "openai",
            requestedModelForTask: () =>
              options.configuration.OPENAI_MODEL_SHARED,
            reasoningEffortForTask: () =>
              openAISharedConversationReasoningEffort(
                options.configuration,
                "medium",
              ),
            store: false,
          },
          fixtureNamespace: options.fixtureNamespace,
          writer: createDatabaseModelExecutionReceiptWriter(options.database),
          now,
        });
        const result = await recorded.invoke(request, signal, invocation);
        const attempt = await readAttemptUsing(
          options.database,
          request.operationId,
        );
        if (
          attempt?.providerOutcome === "completed" &&
          attempt.actualNanoUsd !== null
        ) {
          await budgets
            .settle({
              operationId: request.operationId,
              attemptNumber: 1,
              actualNanoUsd: attempt.actualNanoUsd,
            })
            .catch(() => undefined);
        }
        return result;
      };
      return { invoke };
    },
  };
}
