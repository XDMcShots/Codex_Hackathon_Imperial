import { and, eq } from "drizzle-orm";
import type { z } from "zod";

import { getDatabaseEnvironment } from "@/server/config/database-environment";
import {
  getDatabaseConnection,
  type EmorapyDatabase,
} from "@/server/data/database";
import { privateMessages, privateThreads } from "@/server/data/schema/private";
import { getSupportWorkspace } from "@/server/domain/support-workspace/support-workspace";
import { ApplicationError } from "@/shared/contracts/application-error";
import type {
  PersonalTodoAction,
  personalTodoDecisionSchema,
} from "@/shared/contracts/personal-chat-todo";

import {
  readCurrentPersonalReplyUsing,
  type PersonalReplySelection,
} from "./private-current-personal-reply";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

export async function readPersonalTodoActionUsing(
  database: EmorapyDatabase | Transaction,
  namespace: string,
  selection: PersonalReplySelection & { principalId: string },
): Promise<PersonalTodoAction | undefined> {
  const reply = await readCurrentPersonalReplyUsing(
    database,
    namespace,
    selection,
    "todo",
  );
  if (reply?.todoAction?.kind === "invite") return reply.todoAction;
  if (!reply?.todoAction) return undefined;
  const todo = await getSupportWorkspace({ id: selection.principalId })
    .readTodo()
    .catch(() => null);
  return todo?.revision === reply.todoAction.workspaceRevision
    ? reply.todoAction
    : undefined;
}

export async function decidePersonalChatTodo(
  principalId: string,
  selection: PersonalReplySelection,
  decision: z.infer<typeof personalTodoDecisionSchema>,
) {
  const { DEMO_FIXTURE_NAMESPACE: namespace } = getDatabaseEnvironment();
  const { database } = getDatabaseConnection();
  return database.transaction(async (transaction) => {
    // Serialize this decision with publication, lifecycle, and future-use changes.
    const [thread] = await transaction
      .select({ id: privateThreads.id })
      .from(privateThreads)
      .where(
        and(
          eq(privateThreads.fixtureNamespace, namespace),
          eq(privateThreads.ownerUserId, principalId),
          eq(privateThreads.id, selection.threadId),
        ),
      )
      .for("update")
      .limit(1);
    if (!thread) throw new ApplicationError("not_found");
    const reply = await readCurrentPersonalReplyUsing(
      transaction,
      namespace,
      { ...selection, principalId },
      "todo",
      true,
    );
    if (!reply?.todoAction) throw new ApplicationError("not_found");
    if (decision.operation === "dismiss") {
      await transaction
        .update(privateMessages)
        .set({ personalTodoAction: null })
        .where(
          and(
            eq(privateMessages.fixtureNamespace, namespace),
            eq(privateMessages.ownerUserId, principalId),
            eq(privateMessages.id, reply.id),
          ),
        );
      return { status: "dismissed" } as const;
    }
    if (reply.todoAction.kind !== "suggestion")
      throw new ApplicationError("not_found");
    if (decision.workspaceRevision !== reply.todoAction.workspaceRevision) {
      throw new ApplicationError("stale_version");
    }
    await getSupportWorkspace({ id: principalId }).saveChatTodoSuggestion({
      id: reply.id,
      title: reply.todoAction.title,
      revision: decision.workspaceRevision,
    });
    return { status: "saved" } as const;
  });
}
