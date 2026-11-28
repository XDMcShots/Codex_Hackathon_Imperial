import { z } from "zod";

import {
  personalChatDocumentRevisionSchema,
  personalChatExcerptStartSchema,
  personalChatExcerptTextSchema,
} from "./personal-chat-excerpt";
import type { ProfileChatSelection } from "./profile-chat";

export const personalInterviewOutputFormatName =
  "emorapy_personal_interview_v1";

export const interviewQuestionLimit = 4;
export const interviewGoalLimit = 240;
export const interviewAnswerLimit = 600;
export const interviewNoteLimit = 400;

function singleLine(maximum: number) {
  return z
    .string()
    .trim()
    .min(1)
    .max(maximum)
    .refine(
      (text) => text.isWellFormed() && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(text),
    );
}

const interviewTopicSchema = z.enum([
  "focus",
  "support_style",
  "advice_timing",
  "boundaries",
  "routines",
  "strengths",
  "practical_constraints",
  "check_ins",
  "communication",
  "correction",
]);

const interviewNoteSchema = singleLine(interviewNoteLimit);
const interviewExcerptSchema = z.strictObject({
  profileRevision: personalChatDocumentRevisionSchema,
  start: personalChatExcerptStartSchema,
  text: personalChatExcerptTextSchema,
});

export const interviewAskSchema = z.strictObject({
  kind: z.literal("ask"),
  topic: interviewTopicSchema,
  question: singleLine(280),
});
export const interviewDraftSchema = z.strictObject({
  kind: z.literal("draft"),
  change: z.enum(["add", "correct"]),
  note: interviewNoteSchema,
  answerIds: z
    .array(z.number().int().min(1).max(interviewQuestionLimit))
    .min(1)
    .max(interviewQuestionLimit),
});
const interviewFinishSchema = z.strictObject({ kind: z.literal("finish") });

export const interviewModelActionSchema = z.discriminatedUnion("kind", [
  interviewAskSchema,
  interviewDraftSchema,
  interviewFinishSchema,
]);

const requestId = z.uuidv4();
const versionedRequest = {
  sessionId: z.uuidv4(),
  requestId,
  version: z.number().int().positive(),
};
const allowEmptyBackground = { dropProfile: z.boolean().optional() };

export const interviewCommandSchema = z.discriminatedUnion("operation", [
  z.strictObject({
    operation: z.literal("start"),
    sessionId: z.uuidv4(),
    requestId,
    goal: z.union([z.literal(""), singleLine(interviewGoalLimit)]),
    excerpt: interviewExcerptSchema.optional(),
  }),
  z.strictObject({
    operation: z.literal("answer"),
    ...versionedRequest,
    ...allowEmptyBackground,
    answer: z
      .string()
      .trim()
      .min(1)
      .max(interviewAnswerLimit)
      .refine((text) => text.isWellFormed() && !text.includes("\0")),
  }),
  z.strictObject({
    operation: z.literal("skip"),
    ...versionedRequest,
    ...allowEmptyBackground,
  }),
  z.strictObject({
    operation: z.literal("finish"),
    ...versionedRequest,
    ...allowEmptyBackground,
  }),
  z.strictObject({ operation: z.literal("discard"), ...versionedRequest }),
  z.strictObject({
    operation: z.literal("review_latest"),
    ...versionedRequest,
  }),
  z.strictObject({
    operation: z.literal("save"),
    ...versionedRequest,
    note: interviewNoteSchema,
  }),
]);

export type InterviewAsk = z.infer<typeof interviewAskSchema>;
export type InterviewDraft = z.infer<typeof interviewDraftSchema>;
export type InterviewModelAction = z.infer<typeof interviewModelActionSchema>;
export type InterviewCommand = z.infer<typeof interviewCommandSchema>;
export type InterviewStart = Extract<InterviewCommand, { operation: "start" }>;

export type InterviewRound = Readonly<{
  question: InterviewAsk;
  questionProfileRevision: string | null;
  answerId: number;
  answer: string | null;
}>;

export type InterviewView = Readonly<{
  sessionId: string;
  version: number;
  stage:
    | { kind: "ask"; question: string; questionNumber: number }
    | {
        kind: "review";
        note: string;
        oldText: string | null;
        activeChatGrant: boolean;
        latestProfile?: string;
        correctionUnavailable?: boolean;
        answers: readonly { question: string; answer: string }[];
      }
    | { kind: "safety" }
    | { kind: "done"; savedNote: ProfileChatSelection | null };
}>;
