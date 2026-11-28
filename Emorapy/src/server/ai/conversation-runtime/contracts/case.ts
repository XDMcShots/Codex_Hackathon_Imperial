import { z } from "zod";

import { sourceRefSchema } from "@/server/ai/conversation-runtime/contracts/turn";

const idSchema = z.string().min(1);
const decimalStringSchema = z.string().regex(/^(0|[1-9][0-9]*)$/);
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const nonblankSchema = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0);

export const caseIssueGroupItemSchema = z
  .object({ issueId: nonblankSchema, contentDigest: digestSchema })
  .strict();

export const caseIssueGroupItemsSchema = z
  .array(caseIssueGroupItemSchema)
  .min(1)
  .superRefine((items, context) => {
    if (new Set(items.map(({ issueId }) => issueId)).size !== items.length) {
      context.addIssue({
        code: "custom",
        path: [],
        message: "Issue group identities must be unique.",
      });
    }
  });

const casePerspectiveSchema = z
  .object({
    actorId: idSchema,
    statement: z.string(),
    sourceRefs: z.array(sourceRefSchema),
  })
  .strict();

const caseHypothesisSchema = z
  .object({
    id: idSchema,
    statement: z.string(),
    uncertainty: z.enum(["tentative", "disputed"]),
    sourceRefs: z.array(sourceRefSchema),
  })
  .strict();

export const caseIssueSchema = z
  .object({
    id: idSchema,
    summary: z.string(),
    status: z.enum(["open", "resolved", "reopened", "disputed"]),
    perspectives: z.array(casePerspectiveSchema),
    hypotheses: z.array(caseHypothesisSchema),
    sourceRefs: z.array(sourceRefSchema),
    supersedes: z.array(idSchema),
  })
  .strict()
  .superRefine((issue, context) => {
    const actors = new Set<string>();
    for (const [index, perspective] of issue.perspectives.entries()) {
      if (actors.has(perspective.actorId)) {
        context.addIssue({
          code: "custom",
          path: ["perspectives", index, "actorId"],
          message: "Perspective actors must be unique within an issue.",
        });
      }
      actors.add(perspective.actorId);
    }
  });

export const caseQuestionSchema = z
  .object({
    id: idSchema,
    text: z.string(),
    askedBy: z.enum(["human", "assistant"]),
    sourceRefs: z.array(sourceRefSchema),
    status: z.enum(["unanswered", "answered", "withdrawn"]),
  })
  .strict();

export const caseProgressSchema = z
  .object({
    id: idSchema,
    description: z.string(),
    sourceRefs: z.array(sourceRefSchema),
    status: z.enum(["proposed", "user_confirmed", "superseded"]),
  })
  .strict();

function addDuplicateIdIssues<T extends { id: string }>(
  entries: readonly T[],
  path: (string | number)[],
  context: z.RefinementCtx,
) {
  const seen = new Set<string>();
  for (const [index, entry] of entries.entries()) {
    if (seen.has(entry.id)) {
      context.addIssue({
        code: "custom",
        path: [...path, index, "id"],
        message: "Ids must be unique within each CASE collection.",
      });
    }
    seen.add(entry.id);
  }
}

export const caseBriefSchema = z
  .object({
    schemaVersion: z.literal("case/1"),
    threadId: idSchema,
    revision: decimalStringSchema,
    epoch: decimalStringSchema,
    throughSeq: decimalStringSchema,
    issues: z.array(caseIssueSchema),
    openQuestions: z.array(caseQuestionSchema),
    progress: z.array(caseProgressSchema),
  })
  .strict()
  .superRefine((caseBrief, context) => {
    addDuplicateIdIssues(caseBrief.issues, ["issues"], context);
    addDuplicateIdIssues(caseBrief.openQuestions, ["openQuestions"], context);
    addDuplicateIdIssues(caseBrief.progress, ["progress"], context);
  });

const caseSupersedeValueSchema = z
  .object({
    replacementId: idSchema.nullable(),
    reason: z.string().min(1),
  })
  .strict();

export const caseDeltaChangeSchema = z.discriminatedUnion("op", [
  z
    .object({
      op: z.literal("upsert_issue"),
      targetId: idSchema,
      value: caseIssueSchema,
    })
    .strict(),
  z
    .object({
      op: z.literal("upsert_question"),
      targetId: idSchema,
      value: caseQuestionSchema,
    })
    .strict(),
  z
    .object({
      op: z.literal("upsert_progress"),
      targetId: idSchema,
      value: caseProgressSchema,
    })
    .strict(),
  z
    .object({
      op: z.literal("supersede"),
      targetId: idSchema,
      value: caseSupersedeValueSchema,
    })
    .strict(),
]);

export const caseDeltaSchema = z
  .object({
    baseRevision: decimalStringSchema,
    epoch: decimalStringSchema,
    throughSeq: decimalStringSchema,
    scopeDigest: digestSchema,
    sourceRefs: z.array(sourceRefSchema),
    changes: z.array(caseDeltaChangeSchema),
  })
  .strict()
  .superRefine((caseDelta, context) => {
    for (const [index, change] of caseDelta.changes.entries()) {
      if (change.op !== "supersede" && change.targetId !== change.value.id) {
        context.addIssue({
          code: "custom",
          path: ["changes", index, "targetId"],
          message: "An upsert target must equal the typed record id.",
        });
      }
    }
  });

export type CasePerspective = z.infer<typeof casePerspectiveSchema>;
export type CaseHypothesis = z.infer<typeof caseHypothesisSchema>;
export type CaseIssue = z.infer<typeof caseIssueSchema>;
export type CaseQuestion = z.infer<typeof caseQuestionSchema>;
export type CaseProgress = z.infer<typeof caseProgressSchema>;
export type CaseBrief = z.infer<typeof caseBriefSchema>;
export type CaseSupersedeValue = z.infer<typeof caseSupersedeValueSchema>;
export type CaseDeltaChange = z.infer<typeof caseDeltaChangeSchema>;
export type CaseDelta = z.infer<typeof caseDeltaSchema>;
export type CaseIssueGroupItem = z.infer<typeof caseIssueGroupItemSchema>;
