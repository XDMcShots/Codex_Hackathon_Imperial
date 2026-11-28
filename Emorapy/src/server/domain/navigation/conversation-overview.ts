import { getPrivateCaseRuntime } from "@/server/domain/case/private-case-runtime";
import { getPrivateConversationRuntime } from "@/server/domain/private/private-conversation-runtime";
import { getRelationshipOverview } from "@/server/domain/relationship/relationship-overview";
import { ApplicationError } from "@/shared/contracts/application-error";
import type { ConversationIndex } from "@/shared/contracts/conversation-index";

export async function getConversationOverview(
  actorUserId: string,
): Promise<ConversationIndex> {
  const [privateRead, caseRead, relationshipRead] = await Promise.allSettled([
    Promise.resolve().then(() =>
      getPrivateConversationRuntime().service.listThreadPages(
        actorUserId,
        "all",
      ),
    ),
    Promise.resolve().then(() =>
      getPrivateCaseRuntime().service.listActiveCaseSummaries(actorUserId),
    ),
    Promise.resolve().then(() => getRelationshipOverview(actorUserId)),
  ]);
  for (const read of [privateRead, caseRead, relationshipRead]) {
    if (
      read.status === "rejected" &&
      read.reason instanceof ApplicationError &&
      read.reason.code === "unauthenticated"
    )
      throw read.reason;
  }
  const sharedUnavailable =
    caseRead.status === "rejected" || relationshipRead.status === "rejected";
  return {
    privatePage:
      privateRead.status === "fulfilled"
        ? privateRead.value
        : { threads: [], olderCursor: null },
    cases:
      !sharedUnavailable && caseRead.status === "fulfilled"
        ? caseRead.value
        : [],
    relationship:
      !sharedUnavailable && relationshipRead.status === "fulfilled"
        ? relationshipRead.value
        : null,
    privateUnavailable: privateRead.status === "rejected",
    sharedUnavailable,
  };
}
