import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { createDatabaseConnection } from "@/server/data/database";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";

// This worker is used only by the isolated crash regression. Its adapter
// never performs a provider request; the parent terminates this exact child.
async function main() {
  const [ownerUserId, threadId, sourceMessageId, idempotencyKey] =
    process.argv.slice(2);
  if (
    !ownerUserId ||
    !threadId ||
    !sourceMessageId ||
    !idempotencyKey ||
    !process.send
  ) {
    throw new Error(
      "The fictional crash worker requires an IPC parent and exact scope.",
    );
  }
  const environment = parseTestDatabaseEnvironment(process.env);
  const connection = createDatabaseConnection(environment);
  process.once("disconnect", () => process.exit(1));
  try {
    const adapter: ModelAdapter = {
      invoke: async (request) => {
        process.send?.({
          kind: "fake-adapter-entered",
          operationId: request.operationId,
        });
        return new Promise(() => {});
      },
    };
    const service = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
      privateLifecycleEnabled: true,
      cursorSecret: "active062-child-cursor-secret-000000000000000000",
      modelAdapterFactory: () => adapter,
    });
    await service.runPrivateConversation(
      ownerUserId,
      threadId,
      sourceMessageId,
      "success",
      idempotencyKey,
    );
    throw new Error("The held fictional adapter unexpectedly completed.");
  } finally {
    await connection.close();
  }
}

void main().catch(() => {
  process.send?.({ kind: "worker-failed" });
  process.exitCode = 1;
});
