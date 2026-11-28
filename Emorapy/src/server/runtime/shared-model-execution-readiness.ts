import type { SharedRolloutRoomReference } from "@/server/ai/provider-control/shared-scoped-rollout-contract";
import type { ModelTaskId } from "@/server/ai/contracts/task-registry";
import type { SharedAiSourceTimeEnvironment } from "@/server/config/shared-ai-source-time-environment";
import type { EmorapyDatabase } from "@/server/data/database";
import { isSharedAiSourceTimeSelectionEnabledUsing } from "@/server/domain/room/shared-ai-source-time-authority";
import type { ModelProcessingProvider } from "@/shared/contracts/model-processing";

export type SharedModelExecutionReadiness =
  | Readonly<{ ready: true }>
  | Readonly<{
      ready: false;
      reason:
        | "source_time_not_enforced"
        | "provider_handoff_disabled"
        | "database_authority_unavailable"
        | "database_authority_disabled";
    }>;

export type SharedModelExecutionReadinessResolver = (
  taskId?: ModelTaskId,
  room?: SharedRolloutRoomReference,
) => Promise<SharedModelExecutionReadiness>;

export function createSharedModelExecutionReadinessResolver(options: {
  provider: ModelProcessingProvider;
  sourceTimeEnvironment: SharedAiSourceTimeEnvironment;
  fixtureNamespace: string;
  database?: EmorapyDatabase;
  directMentionProviderReadiness?: (
    room?: SharedRolloutRoomReference,
  ) => Promise<SharedModelExecutionReadiness>;
}): SharedModelExecutionReadinessResolver {
  return async (taskId, room) => {
    if (options.sourceTimeEnvironment.mode !== "enforced") {
      return { ready: false, reason: "source_time_not_enforced" };
    }
    if (!options.database) {
      return { ready: false, reason: "database_authority_unavailable" };
    }
    if (
      !(await isSharedAiSourceTimeSelectionEnabledUsing(options.database, {
        fixtureNamespace: options.fixtureNamespace,
        runtime: options.sourceTimeEnvironment,
      }))
    ) {
      return { ready: false, reason: "database_authority_disabled" };
    }
    if (options.provider === "openai") {
      if (
        taskId !== "AI-SHR-CONVERSE-001" ||
        !room ||
        !options.directMentionProviderReadiness
      ) {
        return { ready: false, reason: "provider_handoff_disabled" };
      }
      return options.directMentionProviderReadiness(room);
    }
    return { ready: true };
  };
}

export function sharedModelExecutionDenialMessage(
  reason: Exclude<SharedModelExecutionReadiness, { ready: true }>["reason"],
) {
  switch (reason) {
    case "source_time_not_enforced":
      return "Shared model execution is disabled by the source-time authority gate.";
    case "provider_handoff_disabled":
      return "Shared provider handoff is unavailable for this task and execution profile.";
    case "database_authority_unavailable":
    case "database_authority_disabled":
      return "Shared model execution is disabled by the database authority gate.";
  }
}
