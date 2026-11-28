import { getApplicationRuntimeEnvironment } from "@/server/config/application-runtime-environment";
import { getRuntimeBudgetEnvironment } from "@/server/config/runtime-budget-environment";
import { getSharedAiSourceTimeEnvironment } from "@/server/config/shared-ai-source-time-environment";
import { parseSharedConversationRuntimeEnvironment } from "@/server/config/shared-conversation-runtime-environment";
import { parseSharedExactLongHistoryEnvironment } from "@/server/config/shared-exact-long-history-environment";
import { parseRepairPlanCoDesignEnvironment } from "@/server/config/repair-plan-co-design-environment";
import { getDatabaseConnection } from "@/server/data/database";
import { createDemoSessionService } from "@/server/auth/demo-session-service";
import { createModelRuntime } from "@/server/runtime/model-runtime";
import { getConversationRuntimeReplyUsageDispatchPortUsing } from "@/server/runtime/conversation-runtime-local-usage-port";
import { createEventStreamLeaseService } from "@/server/runtime-budget/event-stream-leases";
import { createAgreementDraftService } from "@/server/domain/room/agreement-draft-service";
import { createAgreementService } from "@/server/domain/room/agreement-service";
import { createActivityService } from "@/server/domain/room/activity-service";
import { createRoomEventService } from "@/server/domain/room/room-event-service";
import { createRoomMessageFutureAiUseService } from "@/server/domain/room/room-message-future-ai-use-service";
import { createPerspectiveExchangeActionService } from "@/server/domain/room/perspective-exchange-action-service";
import { createPerspectiveExchangeConsentService } from "@/server/domain/room/perspective-exchange-consent-service";
import { createRoomPreferenceService } from "@/server/domain/room/room-preference-service";
import { createRepairPlanDesignService } from "@/server/domain/room/repair-plan-design-service";
import { createRoomService } from "@/server/domain/room/room-service";
import { createSharedFrameService } from "@/server/domain/room/shared-frame-service";
import { createSharedGuideInterventionService } from "@/server/domain/room/shared-guide-intervention-service";
import { createSharedInterventionService } from "@/server/domain/room/shared-intervention-service";
import { createSharedConversationRuntimeDeployment } from "@/server/domain/room/shared-conversation-runtime-deployment";
import { createSharedRuntimeRoomAdmissionContext } from "@/server/domain/room/shared-runtime-room-admission";
import { createSharedRuntimeExecutionStore } from "@/server/domain/room/shared-runtime-execution-store";
import { createSharedLongHistoryExactSelector } from "@/server/domain/room/shared-long-history-exact-selector";
import {
  createSharedLongHistoryCharterService,
  readCurrentSharedLongHistoryCharterUsing,
} from "@/server/domain/room/shared-long-history-charter-service";
import { createSharedLongHistoryProductService } from "@/server/domain/room/shared-long-history-product-service";
import { createSharedSourceService } from "@/server/domain/room/shared-source-service";
import { invalidateLivingMemoryDependentsForSourceMutationUsing } from "@/server/domain/living-memory/living-memory-source-mutation";

let cachedRuntime: ReturnType<typeof createRuntime> | null = null;

function createRuntime() {
  const environment = getApplicationRuntimeEnvironment();
  const database = getDatabaseConnection().database;
  const sharedRuntimeStopStore = createSharedRuntimeExecutionStore({
    database,
    fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
    // The stop adapter uses the persisted operation lease; it does not create one.
    leaseDurationMs: 30_000,
  });
  const modelRuntime = createModelRuntime({
    database,
    fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
  });
  const sharedRuntimeEnvironment = Object.freeze({ ...process.env });
  const sharedRuntimeConfiguration = parseSharedConversationRuntimeEnvironment(
    sharedRuntimeEnvironment,
  );
  let sharedRuntimeDeployment: ReturnType<
    typeof createSharedConversationRuntimeDeployment
  > | null = null;
  if (sharedRuntimeConfiguration.mode === "ecr_v1") {
    try {
      const reserveReplyUsageWithin =
        getConversationRuntimeReplyUsageDispatchPortUsing(
          sharedRuntimeEnvironment,
        );
      sharedRuntimeDeployment = createSharedConversationRuntimeDeployment({
        configuration: sharedRuntimeConfiguration,
        database,
        environment: sharedRuntimeEnvironment,
        ...(reserveReplyUsageWithin === undefined
          ? {}
          : { reserveReplyUsageWithin }),
      });
    } catch {
      sharedRuntimeDeployment = null;
    }
  }
  const sharedConversationRuntime =
    sharedRuntimeDeployment?.allocations.length === 1
      ? (sharedRuntimeDeployment.allocations[0]?.runtime ?? null)
      : null;
  const sharedRuntimeRoomAdmissionContext =
    createSharedRuntimeRoomAdmissionContext({
      configuration: sharedRuntimeConfiguration,
      runtime: sharedConversationRuntime,
      ...(sharedRuntimeDeployment === null
        ? {}
        : { deployment: sharedRuntimeDeployment }),
    });
  const sourceTimeRuntime = {
    ...getSharedAiSourceTimeEnvironment(),
    modelProvider: modelRuntime.provider,
  } as const;
  const longHistoryCharterService = createSharedLongHistoryCharterService({
    database,
    fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
    sharedRuntimeRoomAdmissionContext,
    sourceTimeEnvironment: sourceTimeRuntime,
  });
  const longHistoryExactSelector = createSharedLongHistoryExactSelector({
    database,
    fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
  });
  const sharedExactLongHistoryEnvironment =
    parseSharedExactLongHistoryEnvironment(process.env);
  const repairPlanCoDesignEnvironment = parseRepairPlanCoDesignEnvironment(
    process.env,
  );
  return {
    stopPendingDirectMention: sharedRuntimeStopStore.stopPendingDirectMention,
    activityService: createActivityService({
      database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
    }),
    repairPlanDesignService: createRepairPlanDesignService({
      database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
      environment: repairPlanCoDesignEnvironment,
    }),
    agreementService: createAgreementService({
      database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
    }),
    agreementDraftService: createAgreementDraftService({
      database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
      sharedModelExecutionReadiness: modelRuntime.sharedModelExecutionReadiness,
      modelAdapterFactory: modelRuntime.modelAdapterFactory,
      modelInputVNextExecutionAdmission:
        modelRuntime.modelInputVNextExecutionAdmission,
    }),
    service: createRoomService({
      database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
      cursorSecret: environment.SESSION_SIGNING_SECRET,
      sourceTimeEnvironment: sourceTimeRuntime,
      sharedExactLongHistoryEnvironment,
      sharedExactLongHistoryModelProvider: modelRuntime.provider,
      sharedLongHistoryExactSelector: longHistoryExactSelector,
      sharedLongHistoryCharterReader: readCurrentSharedLongHistoryCharterUsing,
      sharedModelExecutionReadiness: modelRuntime.sharedModelExecutionReadiness,
      sharedRuntimeRoomAdmissionContext,
    }),
    eventService: createRoomEventService({
      database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
      cursorSecret: environment.SESSION_SIGNING_SECRET,
    }),
    eventStreamLeaseService: createEventStreamLeaseService({
      database,
      environment: getRuntimeBudgetEnvironment(),
    }),
    preferenceService: createRoomPreferenceService({
      database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
    }),
    messageFutureAiUseService: createRoomMessageFutureAiUseService({
      database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
      invalidateLivingMemoryDependents: (transaction, input) =>
        invalidateLivingMemoryDependentsForSourceMutationUsing(
          transaction,
          {
            fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
            now: () => input.changedAt,
            createId: randomUUID,
            recordEmptyMutation: false,
          },
          input.actorUserId,
          {
            sourceKind: "room_message",
            sourceId: input.messageId,
            previousVersion: input.messageVersion,
            previousContentHash: input.contentHash,
            mutation: "ineligible",
            idempotencyKey: `memsrc_${input.operationId.replaceAll("-", "")}`,
          },
        ),
    }),
    longHistoryCharterService,
    longHistoryProductService: createSharedLongHistoryProductService({
      database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
      charterService: longHistoryCharterService,
    }),
    longHistoryExactSelector,
    sharedFrameService: createSharedFrameService({
      database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
      modelAdapterFactory: modelRuntime.modelAdapterFactory,
      modelInputVNextExecutionAdmission:
        modelRuntime.modelInputVNextExecutionAdmission,
    }),
    sharedInterventionService: createSharedInterventionService({
      database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
      ...(modelRuntime.sharedDirectMentionProvider
        ? { directMentionProvider: modelRuntime.sharedDirectMentionProvider }
        : {}),
      modelAdapterFactory: modelRuntime.modelAdapterFactory,
      modelInputVNextExecutionAdmission:
        modelRuntime.modelInputVNextExecutionAdmission,
      sourceTimeRuntime,
      sharedRuntimeRoomAdmissionContext,
      sharedExactLongHistoryEnvironment,
      sharedLongHistoryExactSelector: longHistoryExactSelector,
    }),
    sharedGuideInterventionService: createSharedGuideInterventionService({
      database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
      modelAdapterFactory: modelRuntime.modelAdapterFactory,
      modelInputVNextExecutionAdmission:
        modelRuntime.modelInputVNextExecutionAdmission,
      sourceTimeRuntime,
    }),
    sharedSourceService: createSharedSourceService({
      database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
    }),
    perspectiveExchangeConsentService: createPerspectiveExchangeConsentService({
      database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
    }),
    perspectiveExchangeActionService: createPerspectiveExchangeActionService({
      database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
    }),
    sessionService: createDemoSessionService({ database, environment }),
    environment,
  };
}

export function getRoomRuntime() {
  cachedRuntime ??= createRuntime();
  return cachedRuntime;
}
import { randomUUID } from "node:crypto";
