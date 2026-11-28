import type { CaseBrief } from "@/server/ai/conversation-runtime/contracts/case";
import type { ConversationRequestInput } from "@/server/ai/conversation-runtime/openai-wire";

export function caseBriefFor(input: ConversationRequestInput): CaseBrief {
  const sourceRef = input.snapshot.messages.find(
    (message) => message.sourceRef !== null,
  )?.sourceRef;
  if (!sourceRef)
    throw new Error("CASE wire fixture requires a canonical message source.");

  return {
    schemaVersion: "case/1",
    threadId: input.turn.threadId,
    revision: "8",
    epoch: input.turn.epoch,
    throughSeq: input.turn.readThroughSeq,
    issues: [
      {
        id: "issue-1",
        summary: "case-summary-canary",
        status: "open",
        perspectives: input.turn.participants.map((actorId) => ({
          actorId,
          statement: `perspective-${actorId}-canary`,
          sourceRefs: [sourceRef],
        })),
        hypotheses: [
          {
            id: "hypothesis-1",
            statement: "case-hypothesis-canary",
            uncertainty: "tentative",
            sourceRefs: [sourceRef],
          },
        ],
        sourceRefs: [sourceRef],
        supersedes: [],
      },
    ],
    openQuestions: [
      {
        id: "question-1",
        text: "case-question-canary",
        askedBy: "assistant",
        sourceRefs: [sourceRef],
        status: "unanswered",
      },
    ],
    progress: [
      {
        id: "progress-1",
        description: "case-progress-canary",
        sourceRefs: [sourceRef],
        status: "proposed",
      },
    ],
  };
}
