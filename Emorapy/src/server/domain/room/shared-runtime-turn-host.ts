import { z } from "zod";

import { conversationPolicySchema } from "@/server/ai/conversation-runtime/contracts/context";
import type { SharedAiSourceTimeEnvironment } from "@/server/config/shared-ai-source-time-environment";
import type { SharedRuntimePublicationReceipt } from "@/server/domain/room/shared-runtime-publication-contract";
import { createSharedRuntimeAuthorityPort } from "@/server/domain/room/shared-runtime-authority-port";
import type { SharedRuntimeRelationshipSupportDigestReader } from "@/server/domain/room/shared-runtime-relationship-support-authority";
import { createSharedRuntimeCheckpointStore } from "@/server/domain/room/shared-runtime-checkpoint-store";
import { createSharedRuntimeContextPort } from "@/server/domain/room/shared-runtime-context-port";
import { createSharedRuntimeExecutionPort } from "@/server/domain/room/shared-runtime-execution-port";
import { createSharedRuntimePublicationPort } from "@/server/domain/room/shared-runtime-publication-port";
import {
  sharedRuntimeRequiresCaseBrief,
  sharedRuntimeRequiresCaseMemory,
} from "@/server/domain/room/shared-runtime-revisions";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  createInvalidConversationRuntimeTurnHost,
  createConversationRuntimeTurnHost,
  type ConversationRuntimeTurnHost,
  type CreateConversationRuntimeTurnHostOptions,
} from "@/server/runtime/conversation-runtime-turn-host";

const nonblankSchema = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0);
const positiveSafeIntegerSchema = z
  .number()
  .int()
  .positive()
  .refine(Number.isSafeInteger);
const supportedPublicationRevisionsSchema = z
  .array(nonblankSchema)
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
  });
const sharedRuntimeHostConfigurationSchema = z
  .object({
    fixtureNamespace: nonblankSchema.max(128),
    leaseDurationMs: z.number().int().min(1_000).max(300_000).safe(),
    sourceContentReadBatchSize: positiveSafeIntegerSchema,
    runtimeRevision: nonblankSchema,
    supportedPublicationRuntimeRevisions: supportedPublicationRevisionsSchema,
  })
  .strict();
type SharedRuntimeHostConfiguration = z.infer<
  typeof sharedRuntimeHostConfigurationSchema
>;
type CapturedSharedRuntimeHostConfiguration = Readonly<
  Omit<
    SharedRuntimeHostConfiguration,
    "supportedPublicationRuntimeRevisions"
  > & {
    supportedPublicationRuntimeRevisions: readonly string[];
  }
>;

type SharedContextPort = ReturnType<typeof createSharedRuntimeContextPort>;
type SharedCapturedContext = Extract<
  ReturnType<SharedContextPort["captureForReload"]>,
  { status: "captured" }
>["capturedContext"];
type SharedCommonHostOptions = Omit<
  CreateConversationRuntimeTurnHostOptions<
    SharedCapturedContext,
    SharedRuntimePublicationReceipt
  >,
  "database" | "domain"
>;

export type CreateSharedRuntimeTurnHostOptions = SharedCommonHostOptions &
  Readonly<{
    database: EmorapyDatabase;
    fixtureNamespace: string;
    leaseDurationMs: number;
    sourceContentReadBatchSize: number;
    runtimeRevision: string;
    supportedPublicationRuntimeRevisions: readonly string[];
    sourceTimeEnvironment?: SharedAiSourceTimeEnvironment;
    readRelationshipSupportDigestUsing?: SharedRuntimeRelationshipSupportDigestReader;
  }>;

export type SharedRuntimeTurnHost =
  ConversationRuntimeTurnHost<SharedRuntimePublicationReceipt>;

export function createSharedRuntimeTurnHost(
  options: CreateSharedRuntimeTurnHostOptions,
): SharedRuntimeTurnHost {
  let database: EmorapyDatabase | null = null;
  let rawConfiguration: unknown;
  let commonOptions: SharedCommonHostOptions | null = null;
  let sourceTimeEnvironment: SharedAiSourceTimeEnvironment | undefined;
  try {
    database = options.database;
    const policy = conversationPolicySchema.parse(options.policy);
    sourceTimeEnvironment =
      options.sourceTimeEnvironment === undefined
        ? undefined
        : Object.freeze({ ...options.sourceTimeEnvironment });
    rawConfiguration = {
      fixtureNamespace: options.fixtureNamespace,
      leaseDurationMs: options.leaseDurationMs,
      sourceContentReadBatchSize: options.sourceContentReadBatchSize,
      runtimeRevision: options.runtimeRevision,
      supportedPublicationRuntimeRevisions: [
        ...options.supportedPublicationRuntimeRevisions,
      ],
    };
    const operationalBudget = options.operationalBudget;
    commonOptions = {
      ...(options.reserveReplyUsageWithin === undefined
        ? {}
        : { reserveReplyUsageWithin: options.reserveReplyUsageWithin }),
      ...(operationalBudget === undefined ? {} : { operationalBudget }),
      policy,
      providerProfile: options.providerProfile,
      boundary: options.boundary,
      budgetProfile: options.budgetProfile,
      compaction: options.compaction,
      countInput: options.countInput,
      prepareProviderPlan: options.prepareProviderPlan,
      prepareContinuationPlan: options.prepareContinuationPlan,
      tools: options.tools,
    };
  } catch {
    return createInvalidConversationRuntimeTurnHost<SharedRuntimePublicationReceipt>();
  }
  if (database === null || commonOptions === null) {
    return createInvalidConversationRuntimeTurnHost<SharedRuntimePublicationReceipt>();
  }

  let configuration: CapturedSharedRuntimeHostConfiguration | null = null;
  try {
    const parsed =
      sharedRuntimeHostConfigurationSchema.safeParse(rawConfiguration);
    if (!parsed.success) {
      return createInvalidConversationRuntimeTurnHost<SharedRuntimePublicationReceipt>();
    }
    configuration = Object.freeze({
      ...parsed.data,
      supportedPublicationRuntimeRevisions: Object.freeze([
        ...parsed.data.supportedPublicationRuntimeRevisions,
      ]),
    });
  } catch {
    return createInvalidConversationRuntimeTurnHost<SharedRuntimePublicationReceipt>();
  }

  if (configuration === null) {
    return createInvalidConversationRuntimeTurnHost<SharedRuntimePublicationReceipt>();
  }

  const caseMemoryProjection = commonOptions.policy.sharedCaseMemoryProjection;
  const caseMemoryEnabled =
    caseMemoryProjection === "case_approved_perspectives_v1";
  const caseBriefEnabled =
    commonOptions.policy.sharedCaseBriefProjection ===
    "case_brief_room_participants_v1";
  const relationshipSupportProjection =
    commonOptions.policy.sharedRelationshipSupportProjection;
  const relationshipSupportEnabled =
    relationshipSupportProjection !== undefined;
  const caseMemoryRequired = sharedRuntimeRequiresCaseMemory(
    configuration.runtimeRevision,
  );
  const caseBriefRequired = sharedRuntimeRequiresCaseBrief(
    configuration.runtimeRevision,
  );
  if (
    caseMemoryEnabled !== caseMemoryRequired ||
    caseBriefEnabled !== caseBriefRequired ||
    (relationshipSupportEnabled &&
      (commonOptions.policy.sharedSpeakerProjection !== "room_participant_v1" ||
        typeof options.readRelationshipSupportDigestUsing !== "function")) ||
    ((caseMemoryRequired || caseBriefRequired) &&
      commonOptions.policy.sharedSpeakerProjection !== "room_participant_v1")
  ) {
    return createInvalidConversationRuntimeTurnHost<SharedRuntimePublicationReceipt>();
  }

  const { readRelationshipSupportDigestUsing } = options;
  const relationshipSupportAuthority =
    readRelationshipSupportDigestUsing === undefined
      ? {}
      : { readRelationshipSupportDigestUsing };
  const executionPort = createSharedRuntimeExecutionPort({
    database,
    fixtureNamespace: configuration.fixtureNamespace,
    leaseDurationMs: configuration.leaseDurationMs,
    ...relationshipSupportAuthority,
  });
  const contextPort = createSharedRuntimeContextPort({
    database,
    fixtureNamespace: configuration.fixtureNamespace,
    sourceContentReadBatchSize: configuration.sourceContentReadBatchSize,
    ...(caseMemoryEnabled
      ? { sharedCaseMemoryProjection: "case_approved_perspectives_v1" }
      : {}),
    ...(caseBriefEnabled ? { loadCaseBrief: true } : {}),
    ...(relationshipSupportProjection === undefined
      ? {}
      : { sharedRelationshipSupportProjection: relationshipSupportProjection }),
  });
  const checkpointPort = createSharedRuntimeCheckpointStore({
    database,
    fixtureNamespace: configuration.fixtureNamespace,
  });
  const authorityPort = createSharedRuntimeAuthorityPort({
    fixtureNamespace: configuration.fixtureNamespace,
    ...(sourceTimeEnvironment === undefined ? {} : { sourceTimeEnvironment }),
    ...relationshipSupportAuthority,
  });
  const publicationPort = createSharedRuntimePublicationPort({
    database,
    fixtureNamespace: configuration.fixtureNamespace,
    supportedPublicationRuntimeRevisions:
      configuration.supportedPublicationRuntimeRevisions,
    ...relationshipSupportAuthority,
  });
  const domain = Object.freeze({
    status: "ready" as const,
    fixtureNamespace: configuration.fixtureNamespace,
    runtimeRevision: configuration.runtimeRevision,
    executionPort,
    contextPort,
    checkpointPort,
    authorityPort,
    publicationPort,
  });

  return createConversationRuntimeTurnHost({
    database,
    domain,
    ...commonOptions,
  });
}
