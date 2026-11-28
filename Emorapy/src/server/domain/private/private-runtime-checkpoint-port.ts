import type { EmorapyDatabase } from "@/server/data/database";
import { createPrivateRuntimeCheckpointStore } from "@/server/domain/private/private-runtime-checkpoint-store";
import type { ConversationRuntimeCheckpointPort } from "@/server/runtime/conversation-runtime-checkpoint-port";

type CreatePrivateRuntimeCheckpointPortOptions = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  supportedPublicationRuntimeRevisions: readonly string[];
}>;

export function createPrivateRuntimeCheckpointPort(
  options: CreatePrivateRuntimeCheckpointPortOptions,
): ConversationRuntimeCheckpointPort {
  const database = options.database;
  const fixtureNamespace = options.fixtureNamespace;
  const supportedPublicationRuntimeRevisions = Object.freeze([
    ...options.supportedPublicationRuntimeRevisions,
  ]);
  const checkpointStore = createPrivateRuntimeCheckpointStore({
    database,
    fixtureNamespace,
    supportedPublicationRuntimeRevisions,
  });

  async function prepareGenerated(
    input: Parameters<ConversationRuntimeCheckpointPort["prepareGenerated"]>[0],
  ): Promise<
    Awaited<ReturnType<ConversationRuntimeCheckpointPort["prepareGenerated"]>>
  > {
    return checkpointStore.prepareGenerated(input);
  }

  async function commitGenerated(
    input: Parameters<ConversationRuntimeCheckpointPort["commitGenerated"]>[0],
  ): Promise<
    Awaited<ReturnType<ConversationRuntimeCheckpointPort["commitGenerated"]>>
  > {
    const result = await checkpointStore.commitGenerated(input);
    if (result.status === "committed" || result.status === "noop") {
      return {
        status: result.status,
        checkpoint: result.checkpoint,
      };
    }
    return { status: result.status };
  }

  return Object.freeze({ prepareGenerated, commitGenerated });
}
