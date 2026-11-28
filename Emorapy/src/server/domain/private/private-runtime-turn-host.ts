import { z } from "zod";

import type {
  ConversationContextAssemblerInput,
  ConversationContextCountInput,
} from "@/server/ai/conversation-runtime/conversation-context-assembler";
import type { ConversationPolicy } from "@/server/ai/conversation-runtime/contracts/context";
import {
  personalTodoResultLimit,
  type PersonalTodoToolResult,
  type ScopedReadServerContext,
} from "@/server/ai/conversation-runtime/contracts/read-tools";
import type { HardenedOpenAIResponsesRawBoundary } from "@/server/ai/openai/hardened-openai-responses-boundary";
import type { FrozenConversationRuntimeProviderProfile } from "@/server/ai/conversation-runtime/provider-request-binding";
import type { RuntimeBudgetEnvironment } from "@/server/config/runtime-budget-environment";
import type { EmorapyDatabase } from "@/server/data/database";
import { createPrivateRuntimeCheckpointPort } from "@/server/domain/private/private-runtime-checkpoint-port";
import { createPrivateRuntimeAuthorityPort } from "@/server/domain/private/private-runtime-authority-port";
import {
  createPrivateRuntimeContextPort,
  isPrivateRuntimeMemoryCapacityValid,
} from "@/server/domain/private/private-runtime-context-port";
import { createPrivateRuntimeExecutionPort } from "@/server/domain/private/private-runtime-execution-port";
import type { PrivateRuntimePublication } from "@/server/domain/private/private-runtime-source-mapping";
import { createPrivateRuntimePublicationPort } from "@/server/domain/private/private-runtime-publication-port";
import { getSupportWorkspace } from "@/server/domain/support-workspace/support-workspace";
import { allowsPrivateRuntimeWorkspaceRead } from "./private-runtime-workspace-authority";
import {
  createInvalidConversationRuntimeTurnHost,
  createConversationRuntimeTurnHost,
  type ConversationRuntimeTurnHost,
  type ConversationRuntimeTurnHostCompaction,
  type ConversationRuntimeTurnHostDomainBundle,
  type ConversationRuntimeTurnHostPrepareContinuationPlan,
  type ConversationRuntimeTurnHostPrepareProviderPlan,
  type ConversationRuntimeTurnHostProviderPlan,
  type ConversationRuntimeTurnHostResult,
  type ConversationRuntimeTurnHostTools,
  type CreateConversationRuntimeTurnHostOptions,
} from "@/server/runtime/conversation-runtime-turn-host";

const identifierSchema = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0);
const positiveSafeIntegerSchema = z
  .number()
  .int()
  .positive()
  .refine(Number.isSafeInteger);
const privateDomainConfigSchema = z
  .object({
    fixtureNamespace: identifierSchema.max(128),
    leaseDurationMs: z.number().int().min(1_000).max(300_000).safe(),
    sourceContentReadBatchSize: positiveSafeIntegerSchema,
    maxMemorySourceRows: positiveSafeIntegerSchema.optional(),
    supportedPublicationRuntimeRevisions: z
      .array(identifierSchema)
      .min(1)
      .superRefine((revisions, context) => {
        for (let index = 1; index < revisions.length; index += 1) {
          const previous = revisions[index - 1];
          const current = revisions[index];
          if (
            previous === undefined ||
            current === undefined ||
            previous >= current
          ) {
            context.addIssue({ code: "custom", path: [index] });
          }
        }
      }),
    runtimeRevision: identifierSchema,
  })
  .strict();

type PrivateRuntimeContextPort = ReturnType<
  typeof createPrivateRuntimeContextPort
>;
type PrivateCapturedContext = Extract<
  ReturnType<PrivateRuntimeContextPort["captureForReload"]>,
  { status: "captured" }
>["capturedContext"];
type PrivateDomainConfig = Omit<
  z.infer<typeof privateDomainConfigSchema>,
  "supportedPublicationRuntimeRevisions"
> &
  Readonly<{
    supportedPublicationRuntimeRevisions: readonly string[];
  }>;
type CommonHostOptions = Omit<
  CreateConversationRuntimeTurnHostOptions<
    PrivateCapturedContext,
    PrivateRuntimePublication
  >,
  "database" | "domain"
>;

export type PrivateRuntimeTurnHostProviderPlan =
  ConversationRuntimeTurnHostProviderPlan;
export type PrivateRuntimeTurnHostPrepareProviderPlan =
  ConversationRuntimeTurnHostPrepareProviderPlan;
export type PrivateRuntimeTurnHostPrepareContinuationPlan =
  ConversationRuntimeTurnHostPrepareContinuationPlan;
export type PrivateRuntimeTurnHostTools = ConversationRuntimeTurnHostTools;
export type PrivateRuntimeTurnHostCompaction =
  ConversationRuntimeTurnHostCompaction;
export type PrivateRuntimeTurnHostResult =
  ConversationRuntimeTurnHostResult<PrivateRuntimePublication>;
export type PrivateRuntimeTurnHost =
  ConversationRuntimeTurnHost<PrivateRuntimePublication>;

export type CreatePrivateRuntimeTurnHostOptions = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  reserveReplyUsageWithin?: CommonHostOptions["reserveReplyUsageWithin"];
  operationalBudget?: Exclude<
    RuntimeBudgetEnvironment,
    { profileId: "disabled" }
  >;
  omitModelRequestCountLimits?: CommonHostOptions["omitModelRequestCountLimits"];
  leaseDurationMs: number;
  sourceContentReadBatchSize: number;
  maxMemorySourceRows?: number;
  supportedPublicationRuntimeRevisions: readonly string[];
  runtimeRevision: string;
  policy: ConversationPolicy;
  providerProfile: FrozenConversationRuntimeProviderProfile;
  boundary: HardenedOpenAIResponsesRawBoundary;
  budgetProfile: ConversationContextAssemblerInput["budgetProfile"];
  compaction: PrivateRuntimeTurnHostCompaction;
  countInput: ConversationContextCountInput;
  prepareProviderPlan: PrivateRuntimeTurnHostPrepareProviderPlan;
  prepareContinuationPlan: PrivateRuntimeTurnHostPrepareContinuationPlan;
  tools: PrivateRuntimeTurnHostTools;
}>;

export function createPrivateRuntimeTurnHost(
  options: CreatePrivateRuntimeTurnHostOptions,
): PrivateRuntimeTurnHost {
  const database = options.database;
  const boundary = options.boundary;
  const countInput = options.countInput;
  const prepareProviderPlan = options.prepareProviderPlan;
  const prepareContinuationPlan = options.prepareContinuationPlan;
  let commonOptions: CommonHostOptions | null = null;
  try {
    const operationalBudget = options.operationalBudget;
    commonOptions = {
      ...(options.reserveReplyUsageWithin === undefined
        ? {}
        : { reserveReplyUsageWithin: options.reserveReplyUsageWithin }),
      ...(operationalBudget === undefined ? {} : { operationalBudget }),
      ...(options.omitModelRequestCountLimits === undefined
        ? {}
        : { omitModelRequestCountLimits: options.omitModelRequestCountLimits }),
      policy: options.policy,
      providerProfile: options.providerProfile,
      boundary,
      budgetProfile: options.budgetProfile,
      compaction: options.compaction,
      countInput,
      prepareProviderPlan,
      prepareContinuationPlan,
      tools: options.tools,
    };
  } catch {
    return createInvalidConversationRuntimeTurnHost<PrivateRuntimePublication>();
  }

  let domain: ConversationRuntimeTurnHostDomainBundle<
    PrivateCapturedContext,
    PrivateRuntimePublication
  > = Object.freeze({ status: "invalid" });
  let config: PrivateDomainConfig | null = null;

  try {
    const parsed = privateDomainConfigSchema.safeParse({
      fixtureNamespace: options.fixtureNamespace,
      leaseDurationMs: options.leaseDurationMs,
      sourceContentReadBatchSize: options.sourceContentReadBatchSize,
      maxMemorySourceRows: options.maxMemorySourceRows,
      supportedPublicationRuntimeRevisions: [
        ...options.supportedPublicationRuntimeRevisions,
      ],
      runtimeRevision: options.runtimeRevision,
    });
    if (
      parsed.success &&
      isPrivateRuntimeMemoryCapacityValid(
        parsed.data.runtimeRevision,
        parsed.data.maxMemorySourceRows,
      )
    ) {
      config = Object.freeze({
        ...parsed.data,
        supportedPublicationRuntimeRevisions: Object.freeze([
          ...parsed.data.supportedPublicationRuntimeRevisions,
        ]),
      });
    }
  } catch {
    config = null;
  }

  if (config !== null) {
    const fixtureNamespace = config.fixtureNamespace;
    const personalTodoRead =
      commonOptions?.policy.personalTodoRead === "owner_todo_v1";
    async function readPersonalTodo(
      principalId: string,
      { turn, scope, callId }: ScopedReadServerContext,
    ): Promise<PersonalTodoToolResult> {
      const unavailable: PersonalTodoToolResult = {
        kind: "personal_todo",
        callId,
        status: "not_available",
        tasks: [],
        truncated: false,
      };
      if (
        !scope.personalTodoRead ||
        scope.result !== "allowed" ||
        scope.purpose !== "conversation" ||
        scope.relationshipId !== null ||
        scope.threadId !== turn.threadId ||
        scope.epoch !== turn.epoch ||
        scope.audience.length !== 1 ||
        scope.audience[0] !== principalId
      ) {
        return unavailable;
      }
      try {
        return await database.transaction(async (transaction) => {
          if (
            !(await allowsPrivateRuntimeWorkspaceRead(
              transaction,
              fixtureNamespace,
              principalId,
              turn,
            ))
          ) {
            return unavailable;
          }
          const { items } = await getSupportWorkspace({
            id: principalId,
          }).readTodo();
          return {
            kind: "personal_todo",
            callId,
            status: items.length === 0 ? "empty" : "ok",
            tasks: items
              .slice(0, personalTodoResultLimit)
              .map(({ title, completed }) => ({ title, completed })),
            truncated: items.length > personalTodoResultLimit,
          };
        });
      } catch {
        return unavailable;
      }
    }

    const executionPort = createPrivateRuntimeExecutionPort({
      database,
      fixtureNamespace: config.fixtureNamespace,
      leaseDurationMs: config.leaseDurationMs,
    });
    const contextPort = createPrivateRuntimeContextPort({
      database,
      fixtureNamespace: config.fixtureNamespace,
      supportedPublicationRuntimeRevisions:
        config.supportedPublicationRuntimeRevisions,
      sourceContentReadBatchSize: config.sourceContentReadBatchSize,
      ...(personalTodoRead ? { personalTodoRead: true } : {}),
      ...(config.maxMemorySourceRows === undefined
        ? {}
        : { maxMemorySourceRows: config.maxMemorySourceRows }),
    });
    const checkpointPort = createPrivateRuntimeCheckpointPort({
      database,
      fixtureNamespace: config.fixtureNamespace,
      supportedPublicationRuntimeRevisions:
        config.supportedPublicationRuntimeRevisions,
    });
    const authorityPort = createPrivateRuntimeAuthorityPort({
      fixtureNamespace: config.fixtureNamespace,
      supportedPublicationRuntimeRevisions:
        config.supportedPublicationRuntimeRevisions,
    });
    const publicationPort = createPrivateRuntimePublicationPort({
      database,
      fixtureNamespace: config.fixtureNamespace,
      supportedPublicationRuntimeRevisions:
        config.supportedPublicationRuntimeRevisions,
    });
    domain = Object.freeze({
      status: "ready",
      fixtureNamespace: config.fixtureNamespace,
      runtimeRevision: config.runtimeRevision,
      executionPort,
      contextPort,
      checkpointPort,
      authorityPort,
      publicationPort,
      ...(personalTodoRead ? { readPersonalTodo } : {}),
    });
  }

  if (commonOptions === null) {
    return createInvalidConversationRuntimeTurnHost<PrivateRuntimePublication>();
  }
  return createConversationRuntimeTurnHost({
    database,
    domain,
    ...commonOptions,
  });
}
