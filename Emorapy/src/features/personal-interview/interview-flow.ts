import {
  memoryCharacterLimit,
  type MemoryChange,
  type MemoryDocument,
} from "@/server/domain/support-workspace/contracts";

export const interviewQuestions = [
  "What would you like me to know before we start?",
  "Has anything been especially difficult lately?",
  "Is there anything from earlier in your life that still shapes how you feel today?",
  "What kind of support feels helpful to you?",
] as const;

export const interviewProfileRef = { kind: "profile" } as const;

export type InterviewScreen =
  | { type: "questions"; answers: readonly string[] }
  | { type: "review"; answers: readonly string[]; suggestedNote: string }
  | { type: "done"; saved: boolean };

export function advanceInterview(
  previousAnswers: readonly string[],
  answer: string,
): InterviewScreen {
  const answers = [...previousAnswers, answer.trim()];
  if (answers.length < interviewQuestions.length) {
    return { type: "questions", answers };
  }
  if (!answers.some(Boolean)) return { type: "done", saved: false };

  return { type: "review", answers, suggestedNote: answer.trim() };
}

export function buildInterviewProfileChange(
  profile: MemoryDocument,
  note: string,
): Extract<MemoryChange, { operation: "save" }> | null {
  const separator = profile.markdown ? "\n\n" : "";
  const markdown = `${profile.markdown}${separator}## Personal interview\n\n${note}\n`;
  if (markdown.length > memoryCharacterLimit) return null;

  return {
    operation: "save",
    ref: interviewProfileRef,
    revision: profile.revision,
    markdown,
  };
}
