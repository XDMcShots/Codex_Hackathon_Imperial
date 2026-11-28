import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import {
  caseIssueGroupItemsSchema,
  caseBriefSchema,
  caseDeltaSchema,
  type CaseBrief,
  type CaseIssueGroupItem,
  type CaseDelta,
  type CaseIssue,
} from "@/server/ai/conversation-runtime/contracts/case";
import {
  sourceRefSchema,
  type SourceRef,
} from "@/server/ai/conversation-runtime/contracts/turn";
import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";
import {
  createSharedSpeakerProjection,
  type SharedParticipantSpeaker,
} from "@/server/ai/conversation-runtime/shared-speaker-projection";

const decimalStringSchema = z.string().regex(/^(0|[1-9][0-9]*)$/);
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);

const maintenanceInputsSchema = z
  .object({
    status: z.literal("available"),
    threadId: z.string().min(1),
    epoch: decimalStringSchema,
    scopeDigest: digestSchema,
    briefRevision: decimalStringSchema,
    minimumThroughSeq: decimalStringSchema,
    readThroughSeq: decimalStringSchema,
    participantUserIds: z.array(z.string().min(1)).length(2),
    sources: z
      .array(
        z
          .object({
            ref: sourceRefSchema,
            text: z.string(),
            replyTarget: sourceRefSchema.nullable().optional(),
          })
          .strict(),
      )
      .min(1),
    caseBrief: caseBriefSchema.nullable(),
  })
  .strict()
  .superRefine((input, context) => {
    const participants = new Set(input.participantUserIds);
    if (participants.size !== 2) {
      context.addIssue({
        code: "custom",
        path: ["participantUserIds"],
        message: "Maintenance requires two distinct Room participants.",
      });
    }
    if (
      decimalStringSchema.safeParse(input.minimumThroughSeq).success &&
      decimalStringSchema.safeParse(input.readThroughSeq).success &&
      BigInt(input.minimumThroughSeq) > BigInt(input.readThroughSeq)
    ) {
      context.addIssue({
        code: "custom",
        path: ["minimumThroughSeq"],
        message: "The maintenance waterline must not exceed the publication.",
      });
    }
    const sourceIds = new Set<string>();
    for (const [index, source] of input.sources.entries()) {
      const validSourceSequence = decimalStringSchema.safeParse(
        source.ref.seq,
      ).success;
      const validReadThroughSequence = decimalStringSchema.safeParse(
        input.readThroughSeq,
      ).success;
      const replyTarget = source.replyTarget;
      if (
        source.ref.threadId !== input.threadId ||
        source.ref.author.kind !== "human" ||
        source.ref.author.actorId === null ||
        !participants.has(source.ref.author.actorId) ||
        (validSourceSequence &&
          validReadThroughSequence &&
          BigInt(source.ref.seq) > BigInt(input.readThroughSeq)) ||
        (replyTarget !== undefined &&
          replyTarget !== null &&
          (replyTarget.threadId !== input.threadId ||
            replyTarget.author.kind !== "human" ||
            replyTarget.author.actorId === null ||
            !participants.has(replyTarget.author.actorId) ||
            replyTarget.sourceId === source.ref.sourceId ||
            (validSourceSequence &&
              decimalStringSchema.safeParse(replyTarget.seq).success &&
              BigInt(replyTarget.seq) >= BigInt(source.ref.seq)) ||
            (decimalStringSchema.safeParse(replyTarget.seq).success &&
              validReadThroughSequence &&
              BigInt(replyTarget.seq) > BigInt(input.readThroughSeq)))) ||
        sourceIds.has(source.ref.sourceId)
      ) {
        context.addIssue({
          code: "custom",
          path: ["sources", index],
          message: "Maintenance sources must be unique, scoped human refs.",
        });
      }
      sourceIds.add(source.ref.sourceId);
    }
    const brief = input.caseBrief;
    if (brief !== null) {
      const validBriefSequence = decimalStringSchema.safeParse(
        brief.throughSeq,
      ).success;
      const validReadThroughSequence = decimalStringSchema.safeParse(
        input.readThroughSeq,
      ).success;
      if (
        brief.threadId !== input.threadId ||
        brief.epoch !== input.epoch ||
        brief.revision !== input.briefRevision ||
        brief.throughSeq !== input.minimumThroughSeq ||
        (validBriefSequence &&
          validReadThroughSequence &&
          BigInt(brief.throughSeq) > BigInt(input.readThroughSeq))
      ) {
        context.addIssue({
          code: "custom",
          path: ["caseBrief"],
          message:
            "The loaded Brief must match the verified maintenance scope.",
        });
      }
    }
  });

export const sharedCaseBriefMaintenanceOutputSchema = z
  .object({
    action: z.enum(["no_change", "upsert_issue"]),
    issueAlias: z.string().min(1).nullable(),
    summary: z.string().nullable(),
    sourceAliases: z.array(z.string().min(1)),
    perspectives: z.array(
      z
        .object({
          speakerId: z.enum(["participant_a", "participant_b"]),
          statement: z.string(),
          sourceAliases: z.array(z.string().min(1)),
        })
        .strict(),
    ),
  })
  .strict();

export const sharedCaseBriefMaintenanceModelInputSchema = z
  .object({
    schemaVersion: z.literal("case_brief_maintenance_input/1"),
    mode: z.enum(["ordinary", "rebuild"]),
    issues: z.array(
      z
        .object({
          issueAlias: z.string().regex(/^issue_[1-9][0-9]*$/),
          summary: z.string(),
          status: z.enum(["open", "resolved", "reopened", "disputed"]),
          perspectives: z.array(
            z
              .object({
                speakerId: z.enum(["participant_a", "participant_b"]),
                statement: z.string(),
              })
              .strict(),
          ),
          hypotheses: z.array(
            z
              .object({
                statement: z.string(),
                uncertainty: z.enum(["tentative", "disputed"]),
              })
              .strict(),
          ),
        })
        .strict(),
    ),
    sources: z.array(
      z
        .object({
          sourceAlias: z.string().regex(/^source_[1-9][0-9]*$/),
          speakerId: z.enum(["participant_a", "participant_b"]),
          text: z.string(),
        })
        .strict(),
    ),
  })
  .strict();

export const sharedCaseBriefMaintenanceIssueIndexModelInputSchema = z
  .object({
    schemaVersion: z.literal("case_brief_maintenance_input/2"),
    projection: z.literal("issue_index"),
    mode: z.literal("ordinary"),
    issues: z.array(
      z
        .object({
          issueAlias: z.string().regex(/^issue_[1-9][0-9]*$/),
          summary: z.string(),
          status: z.enum(["open", "resolved", "reopened", "disputed"]),
        })
        .strict(),
    ),
    sources: z.array(
      z
        .object({
          sourceAlias: z.string().regex(/^source_[1-9][0-9]*$/),
          speakerId: z.enum(["participant_a", "participant_b"]),
          text: z.string(),
        })
        .strict(),
    ),
  })
  .strict();

export const sharedCaseBriefMaintenanceIssueGroupModelInputSchema = z
  .object({
    schemaVersion: z.literal("case_brief_maintenance_input/3"),
    projection: z.literal("issue_group"),
    mode: z.literal("ordinary"),
    issues: z.array(
      z
        .object({
          issueAlias: z.string().regex(/^issue_[1-9][0-9]*$/),
          summary: z.string(),
          status: z.enum(["open", "resolved", "reopened", "disputed"]),
          distinguishingPerspective: z
            .object({
              speakerId: z.enum(["participant_a", "participant_b"]),
              statement: z.string(),
            })
            .strict()
            .optional(),
        })
        .strict(),
    ),
    sources: z
      .array(
        z
          .object({
            sourceAlias: z.string().regex(/^source_[1-9][0-9]*$/),
            speakerId: z.enum(["participant_a", "participant_b"]),
            text: z.string(),
          })
          .strict(),
      )
      .length(1),
  })
  .strict();

type MaintenanceMode = "ordinary" | "rebuild";
type MaintenanceProjection = "full" | "issue_index";

type DeepReadonly<T> = T extends readonly (infer Value)[]
  ? readonly DeepReadonly<Value>[]
  : T extends object
    ? { readonly [Key in keyof T]: DeepReadonly<T[Key]> }
    : T;

type SharedCaseBriefMaintenanceFullModelInput = DeepReadonly<
  z.infer<typeof sharedCaseBriefMaintenanceModelInputSchema>
>;

type SharedCaseBriefMaintenanceIssueIndexModelInput = DeepReadonly<
  z.infer<typeof sharedCaseBriefMaintenanceIssueIndexModelInputSchema>
>;
type SharedCaseBriefMaintenanceIssueGroupModelInput = DeepReadonly<
  z.infer<typeof sharedCaseBriefMaintenanceIssueGroupModelInputSchema>
>;

export type SharedCaseBriefMaintenanceModelInput =
  | SharedCaseBriefMaintenanceFullModelInput
  | SharedCaseBriefMaintenanceIssueIndexModelInput
  | SharedCaseBriefMaintenanceIssueGroupModelInput;

export type SharedCaseBriefMaintenanceProposalResult =
  Readonly<{ status: "invalid_input" }> | SharedCaseBriefMaintenanceReadyPlan;

export type SharedCaseBriefMaintenanceIndexFocus = Readonly<{
  issueId: string;
  proofDigest: string;
}>;

export type SharedCaseBriefMaintenanceReadyPlan = Readonly<{
  status: "ready";
  modelInput: SharedCaseBriefMaintenanceModelInput;
  issueItems?: readonly CaseIssueGroupItem[];
  indexFocus?: SharedCaseBriefMaintenanceIndexFocus;
  decodeProposal: (
    rawProposal: unknown,
  ) =>
    | Readonly<{ status: "no_change" }>
    | Readonly<{ status: "invalid_input" }>
    | Readonly<{ status: "proposal"; delta: CaseDelta }>;
}>;

const issueGroupItemDigestDomain =
  "emorapy.shared_case_brief_maintenance_issue_group_item.v1";

export function createSharedCaseBriefMaintenanceIssueGroupItem(
  untrustedBrief: CaseBrief,
  issueId: string,
): CaseIssueGroupItem | null {
  const parsedBrief = caseBriefSchema.safeParse(untrustedBrief);
  if (!parsedBrief.success) return null;
  const issue = parsedBrief.data.issues.find(
    (candidate) => candidate.id === issueId,
  );
  if (!issue || issue.status === "resolved") return null;
  const sameSummaryIssues = activeSameSummaryIssues(
    issue,
    parsedBrief.data.issues,
  ).sort((left, right) =>
    left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
  );
  return {
    issueId: issue.id,
    contentDigest: contentFreeCanonicalDigest(issueGroupItemDigestDomain, {
      issue,
      sameSummaryIssues,
    }),
  };
}

const readyPlans = new WeakSet<object>();

function sourceRefKey(ref: SourceRef): string {
  return JSON.stringify([
    ref.threadId,
    ref.sourceId,
    ref.revision,
    ref.seq,
    ref.author.kind,
    ref.author.actorId,
    ref.eligibilityRevision,
  ]);
}

function uniqueRefs(refs: readonly SourceRef[]): SourceRef[] {
  const seen = new Set<string>();
  return refs.filter((ref) => {
    const key = sourceRefKey(ref);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function hasDuplicate(values: readonly string[]): boolean {
  return new Set(values).size !== values.length;
}

function activeSameSummaryIssues(
  issue: CaseIssue,
  issues: readonly CaseIssue[],
): CaseIssue[] {
  return issues.filter(
    (candidate) =>
      candidate.status !== "resolved" && candidate.summary === issue.summary,
  );
}

function findDistinguishingPerspective(
  issue: CaseIssue,
  issues: readonly CaseIssue[],
  speakers: ReadonlyMap<string, SharedParticipantSpeaker>,
): Readonly<{
  speakerId: SharedParticipantSpeaker;
  statement: string;
}> | null {
  const sameSummaryIssues = activeSameSummaryIssues(issue, issues);
  if (sameSummaryIssues.length < 2) return null;

  for (const perspective of issue.perspectives) {
    if (
      perspective.statement.trim().length === 0 ||
      !perspective.sourceRefs.some(
        (ref) =>
          ref.author.kind === "human" &&
          ref.author.actorId === perspective.actorId,
      )
    ) {
      continue;
    }
    const isDistinct = sameSummaryIssues.every(
      (candidate) =>
        candidate.id === issue.id ||
        !candidate.perspectives.some(
          (other) =>
            other.actorId === perspective.actorId &&
            other.statement === perspective.statement,
        ),
    );
    const speakerId = speakers.get(perspective.actorId);
    if (isDistinct && speakerId) {
      return { speakerId, statement: perspective.statement };
    }
  }
  return null;
}

function cloneInput(
  value: unknown,
): Readonly<{ ok: true; value: unknown }> | Readonly<{ ok: false }> {
  try {
    return { ok: true, value: structuredClone(value) };
  } catch {
    return { ok: false };
  }
}

function freezeProjection<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return value;
  }
  for (const child of Object.values(value)) freezeProjection(child);
  return Object.freeze(value);
}

export function isSharedCaseBriefMaintenanceReadyPlan(
  value: unknown,
): value is SharedCaseBriefMaintenanceReadyPlan {
  if (typeof value !== "object" || value === null || !readyPlans.has(value)) {
    return false;
  }
  const candidate = value as SharedCaseBriefMaintenanceReadyPlan;
  return (
    candidate.status === "ready" &&
    typeof candidate.decodeProposal === "function"
  );
}

export function createSharedCaseBriefMaintenanceProposal(
  input: Readonly<{
    mode: MaintenanceMode;
    maintenanceInputs: unknown;
    newIssueId: string;
    projection?: MaintenanceProjection;
    issueItems?: readonly CaseIssueGroupItem[];
    prepareMode?: "reply_issue";
    continuationSourceIds?: readonly string[];
  }>,
): SharedCaseBriefMaintenanceProposalResult {
  const mode = input.mode;
  const newIssueId = input.newIssueId;
  const prepareMode = input.prepareMode;
  const requestedProjection = input.projection;
  const clonedIssueItems =
    input.issueItems === undefined ? null : cloneInput(input.issueItems);
  const parsedIssueItems =
    clonedIssueItems === null
      ? null
      : clonedIssueItems.ok
        ? caseIssueGroupItemsSchema.safeParse(clonedIssueItems.value)
        : null;
  if (
    input.issueItems !== undefined &&
    (!parsedIssueItems || !parsedIssueItems.success)
  ) {
    return { status: "invalid_input" };
  }
  const issueItems =
    parsedIssueItems?.success === true
      ? freezeProjection(parsedIssueItems.data)
      : undefined;
  const rawContinuationSourceIds = input.continuationSourceIds ?? [];
  const clonedContinuationSourceIds = cloneInput(rawContinuationSourceIds);
  const parsedContinuationSourceIds = clonedContinuationSourceIds.ok
    ? z.array(z.uuid()).safeParse(clonedContinuationSourceIds.value)
    : null;
  if (
    parsedContinuationSourceIds === null ||
    !parsedContinuationSourceIds.success ||
    hasDuplicate(parsedContinuationSourceIds.data)
  ) {
    return { status: "invalid_input" };
  }
  const continuationSourceIds = new Set(parsedContinuationSourceIds.data);
  const projection =
    prepareMode === "reply_issue"
      ? "issue_index"
      : issueItems !== undefined
        ? "issue_index"
        : (requestedProjection ?? "full");
  if (
    (mode !== "ordinary" && mode !== "rebuild") ||
    (projection !== "full" && projection !== "issue_index") ||
    (projection === "issue_index" && mode !== "ordinary") ||
    (issueItems !== undefined &&
      (requestedProjection === "full" || prepareMode !== undefined)) ||
    (prepareMode !== undefined &&
      (prepareMode !== "reply_issue" ||
        mode !== "ordinary" ||
        requestedProjection === "full"))
  ) {
    return { status: "invalid_input" };
  }
  const clonedInputs = cloneInput(input.maintenanceInputs);
  if (!clonedInputs.ok) return { status: "invalid_input" };
  const parsedInputs = maintenanceInputsSchema.safeParse(clonedInputs.value);
  if (
    !parsedInputs.success ||
    !z.string().uuid().safeParse(newIssueId).success
  ) {
    return { status: "invalid_input" };
  }
  const maintenance = parsedInputs.data;
  const brief = maintenance.caseBrief;
  if (issueItems !== undefined && maintenance.sources.length !== 1) {
    return { status: "invalid_input" };
  }
  if (mode === "rebuild" && brief !== null) {
    return { status: "invalid_input" };
  }
  if (
    mode === "ordinary" &&
    brief === null &&
    (maintenance.briefRevision !== "0" || maintenance.minimumThroughSeq !== "0")
  ) {
    return { status: "invalid_input" };
  }
  if (mode === "rebuild" && BigInt(maintenance.briefRevision) === 0n) {
    return { status: "invalid_input" };
  }

  const speakers = createSharedSpeakerProjection(
    maintenance.participantUserIds,
  );
  if (!speakers) return { status: "invalid_input" };
  if (
    brief &&
    [
      ...brief.issues.flatMap((issue) => [
        ...issue.sourceRefs,
        ...issue.perspectives.flatMap(({ sourceRefs }) => sourceRefs),
        ...issue.hypotheses.flatMap(({ sourceRefs }) => sourceRefs),
      ]),
      ...brief.openQuestions.flatMap(({ sourceRefs }) => sourceRefs),
      ...brief.progress.flatMap(({ sourceRefs }) => sourceRefs),
    ].some(
      (ref) =>
        decimalStringSchema.safeParse(ref.seq).success &&
        decimalStringSchema.safeParse(maintenance.minimumThroughSeq).success &&
        BigInt(ref.seq) > BigInt(maintenance.minimumThroughSeq),
    )
  ) {
    return { status: "invalid_input" };
  }

  const sourceAliases = new Map<
    string,
    Readonly<{ ref: SourceRef; text: string }>
  >();
  const projectedSources: SharedCaseBriefMaintenanceFullModelInput["sources"][number][] =
    [];
  for (const [index, source] of maintenance.sources.entries()) {
    const actorId = source.ref.author.actorId;
    if (actorId === null) return { status: "invalid_input" };
    const speakerId = speakers.get(actorId);
    if (!speakerId) return { status: "invalid_input" };
    const sourceAlias = `source_${index + 1}`;
    sourceAliases.set(sourceAlias, source);
    projectedSources.push({ sourceAlias, speakerId, text: source.text });
  }

  const issueAliases = new Map<string, CaseIssue>();
  const issueAliasById = new Map<string, string>();
  const projectedIssues: SharedCaseBriefMaintenanceFullModelInput["issues"][number][] =
    [];
  for (const [index, issue] of (brief?.issues ?? []).entries()) {
    const issueAlias = `issue_${index + 1}`;
    issueAliases.set(issueAlias, issue);
    issueAliasById.set(issue.id, issueAlias);
    const perspectives: SharedCaseBriefMaintenanceFullModelInput["issues"][number]["perspectives"][number][] =
      [];
    for (const perspective of issue.perspectives) {
      const speakerId = speakers.get(perspective.actorId);
      if (!speakerId) return { status: "invalid_input" };
      perspectives.push({ speakerId, statement: perspective.statement });
    }
    projectedIssues.push({
      issueAlias,
      summary: issue.summary,
      status: issue.status,
      perspectives,
      hypotheses: issue.hypotheses.map(({ statement, uncertainty }) => ({
        statement,
        uncertainty,
      })),
    });
  }

  const selectedGroupIssues: Array<
    Readonly<{ issue: CaseIssue; issueAlias: string }>
  > = [];
  if (issueItems !== undefined) {
    if (!brief || prepareMode !== undefined) {
      return { status: "invalid_input" };
    }
    let previousIssueIndex = -1;
    for (const item of issueItems) {
      const issueIndex = brief.issues.findIndex(
        ({ id }) => id === item.issueId,
      );
      const issue = brief.issues[issueIndex];
      const issueAlias = issueAliasById.get(item.issueId);
      const expectedGroupItem =
        issue &&
        createSharedCaseBriefMaintenanceIssueGroupItem(brief, item.issueId);
      if (
        !issue ||
        issue.status === "resolved" ||
        issueIndex <= previousIssueIndex ||
        !issueAlias ||
        !expectedGroupItem ||
        expectedGroupItem.contentDigest !== item.contentDigest
      ) {
        return { status: "invalid_input" };
      }
      previousIssueIndex = issueIndex;
      selectedGroupIssues.push({ issue, issueAlias });
    }
  }

  let replyFocus: Readonly<{
    issueAlias: string;
    sourceAlias: string;
    speakerId: SharedParticipantSpeaker;
  }> | null = null;
  let indexFocus: SharedCaseBriefMaintenanceIndexFocus | undefined;
  if (prepareMode === "reply_issue") {
    if (!brief || maintenance.sources.length === 0) {
      return { status: "invalid_input" };
    }
    let earliestSourceIndex = 0;
    for (let index = 1; index < maintenance.sources.length; index += 1) {
      const candidate = maintenance.sources[index];
      const earliest = maintenance.sources[earliestSourceIndex];
      if (!candidate || !earliest) return { status: "invalid_input" };
      if (BigInt(candidate.ref.seq) < BigInt(earliest.ref.seq)) {
        earliestSourceIndex = index;
      }
    }
    const earliestSource = maintenance.sources[earliestSourceIndex];
    const replyTarget = earliestSource?.replyTarget;
    if (!replyTarget) return { status: "invalid_input" };
    const sourceActorId = earliestSource.ref.author.actorId;
    if (sourceActorId === null) return { status: "invalid_input" };
    const matches = brief.issues.flatMap((issue, index) =>
      issue.status !== "resolved" &&
      [
        ...issue.sourceRefs,
        ...issue.perspectives.flatMap(({ sourceRefs }) => sourceRefs),
        ...issue.hypotheses.flatMap(({ sourceRefs }) => sourceRefs),
      ].some((ref) => sourceRefKey(ref) === sourceRefKey(replyTarget))
        ? [{ issue, index }]
        : [],
    );
    if (
      matches.length !== 1 ||
      !matches[0]?.issue.perspectives.some(
        ({ actorId }) => actorId === sourceActorId,
      )
    ) {
      return { status: "invalid_input" };
    }
    const focusedIssue = matches[0].issue;
    const sourceTextDigest = contentFreeCanonicalDigest(
      "emorapy.shared_case_brief_maintenance_index_focus_source.v1",
      earliestSource.text,
    );
    indexFocus = Object.freeze({
      issueId: focusedIssue.id,
      proofDigest: contentFreeCanonicalDigest(
        "emorapy.shared_case_brief_maintenance_index_focus.v1",
        {
          threadId: maintenance.threadId,
          epoch: maintenance.epoch,
          scopeDigest: maintenance.scopeDigest,
          briefRevision: maintenance.briefRevision,
          minimumThroughSeq: maintenance.minimumThroughSeq,
          readThroughSeq: maintenance.readThroughSeq,
          participantUserIds: maintenance.participantUserIds,
          sourceRef: earliestSource.ref,
          sourceTextDigest,
          replyTarget,
          issue: focusedIssue,
        },
      ),
    });
    const speakerId = speakers.get(sourceActorId);
    const sourceAlias = `source_${earliestSourceIndex + 1}`;
    const issueAlias = `issue_${matches[0].index + 1}`;
    const projectedSource = projectedSources[earliestSourceIndex];
    const projectedIssue = projectedIssues[matches[0].index];
    if (
      !speakerId ||
      !projectedSource ||
      projectedSource.sourceAlias !== sourceAlias ||
      !projectedIssue ||
      projectedIssue.issueAlias !== issueAlias
    ) {
      return { status: "invalid_input" };
    }
    replyFocus = { issueAlias, sourceAlias, speakerId };
  }
  const modelIssues = replyFocus
    ? projectedIssues.filter(
        ({ issueAlias }) => issueAlias === replyFocus.issueAlias,
      )
    : projectedIssues;
  const modelSources = replyFocus
    ? projectedSources.filter(
        ({ sourceAlias }) => sourceAlias === replyFocus.sourceAlias,
      )
    : projectedSources;
  const groupedModelIssues =
    issueItems === undefined
      ? undefined
      : selectedGroupIssues.map(({ issue, issueAlias }) => {
          const duplicateSummaryCount = activeSameSummaryIssues(
            issue,
            brief?.issues ?? [],
          ).length;
          const distinguishingPerspective = findDistinguishingPerspective(
            issue,
            brief?.issues ?? [],
            speakers,
          );
          if (duplicateSummaryCount > 1 && !distinguishingPerspective) {
            return null;
          }
          return {
            issueAlias,
            summary: issue.summary,
            status: issue.status,
            ...(distinguishingPerspective === null
              ? {}
              : { distinguishingPerspective }),
          };
        });
  if (groupedModelIssues?.some((issue) => issue === null)) {
    return { status: "invalid_input" };
  }
  const modelInput: SharedCaseBriefMaintenanceModelInput =
    issueItems !== undefined
      ? freezeProjection(
          sharedCaseBriefMaintenanceIssueGroupModelInputSchema.parse({
            schemaVersion: "case_brief_maintenance_input/3",
            projection: "issue_group",
            mode: "ordinary",
            issues: groupedModelIssues,
            sources: modelSources,
          }),
        )
      : projection === "issue_index"
        ? freezeProjection(
            sharedCaseBriefMaintenanceIssueIndexModelInputSchema.parse({
              schemaVersion: "case_brief_maintenance_input/2",
              projection: "issue_index",
              mode: "ordinary",
              issues: modelIssues.map(({ issueAlias, summary, status }) => ({
                issueAlias,
                summary,
                status,
              })),
              sources: modelSources,
            }),
          )
        : freezeProjection(
            sharedCaseBriefMaintenanceModelInputSchema.parse({
              schemaVersion: "case_brief_maintenance_input/1",
              mode,
              issues: modelIssues,
              sources: modelSources,
            }),
          );

  const decodeProposal = (rawProposal: unknown) => {
    const clonedProposal = cloneInput(rawProposal);
    if (!clonedProposal.ok) return { status: "invalid_input" as const };
    const parsedProposal = sharedCaseBriefMaintenanceOutputSchema.safeParse(
      clonedProposal.value,
    );
    if (!parsedProposal.success) return { status: "invalid_input" as const };
    const proposal = parsedProposal.data;
    if (proposal.action === "no_change") {
      return proposal.issueAlias === null &&
        proposal.summary === null &&
        proposal.sourceAliases.length === 0 &&
        proposal.perspectives.length === 0
        ? { status: "no_change" as const }
        : { status: "invalid_input" as const };
    }

    if (replyFocus) {
      const focusedIssue = issueAliases.get(replyFocus.issueAlias);
      const proposedPerspective = proposal.perspectives[0];
      if (
        proposal.issueAlias !== replyFocus.issueAlias ||
        !focusedIssue ||
        focusedIssue.status === "resolved" ||
        proposal.summary !== null ||
        proposal.sourceAliases.length !== 0 ||
        proposal.perspectives.length !== 1 ||
        !proposedPerspective ||
        proposedPerspective.speakerId !== replyFocus.speakerId ||
        proposedPerspective.statement.trim().length === 0 ||
        proposedPerspective.sourceAliases.length !== 1 ||
        proposedPerspective.sourceAliases[0] !== replyFocus.sourceAlias
      ) {
        return { status: "invalid_input" as const };
      }
    }

    if (projection === "issue_index" || issueItems !== undefined) {
      const existingIssue =
        proposal.issueAlias === null
          ? undefined
          : issueAliases.get(proposal.issueAlias);
      const proposedPerspective = proposal.perspectives[0];
      if (
        !existingIssue ||
        (issueItems !== undefined &&
          !issueItems.some(({ issueId }) => issueId === existingIssue.id)) ||
        existingIssue.status === "resolved" ||
        proposal.summary !== null ||
        proposal.sourceAliases.length !== 0 ||
        proposal.perspectives.length !== 1 ||
        !proposedPerspective ||
        proposedPerspective.statement.trim().length === 0 ||
        proposedPerspective.sourceAliases.length === 0 ||
        hasDuplicate(proposedPerspective.sourceAliases)
      ) {
        return { status: "invalid_input" as const };
      }
      const participantId = [...speakers.entries()].find(
        ([, speakerId]) => speakerId === proposedPerspective.speakerId,
      )?.[0];
      if (!participantId) return { status: "invalid_input" as const };
      const previousPerspective = existingIssue.perspectives.find(
        ({ actorId }) => actorId === participantId,
      );
      if (!previousPerspective) return { status: "invalid_input" as const };
      for (const sourceAlias of proposedPerspective.sourceAliases) {
        const source = sourceAliases.get(sourceAlias);
        if (
          !source ||
          source.ref.author.kind !== "human" ||
          source.ref.author.actorId !== participantId ||
          (BigInt(source.ref.seq) <= BigInt(maintenance.minimumThroughSeq) &&
            !continuationSourceIds.has(source.ref.sourceId))
        ) {
          return { status: "invalid_input" as const };
        }
      }
      if (previousPerspective.statement === proposedPerspective.statement) {
        return { status: "no_change" as const };
      }
    }

    const existingIssue =
      proposal.issueAlias === null
        ? undefined
        : issueAliases.get(proposal.issueAlias);
    if (
      (proposal.issueAlias !== null && !existingIssue) ||
      (proposal.issueAlias === null &&
        brief?.issues.some(({ id }) => id === newIssueId)) ||
      hasDuplicate(proposal.sourceAliases) ||
      hasDuplicate(proposal.perspectives.map(({ speakerId }) => speakerId))
    ) {
      return { status: "invalid_input" as const };
    }

    const carryAliases = [
      ...proposal.sourceAliases,
      ...proposal.perspectives.flatMap(({ sourceAliases }) => sourceAliases),
    ];
    const carrySources =
      mode === "ordinary"
        ? carryAliases.flatMap((sourceAlias) => {
            const source = sourceAliases.get(sourceAlias);
            return source &&
              BigInt(source.ref.seq) <= BigInt(maintenance.minimumThroughSeq)
              ? [source]
              : [];
          })
        : [];
    let validatedWaterlineCarry = false;
    if (carrySources.length > 0) {
      const carryPerspective = proposal.perspectives[0];
      const carryIssue = existingIssue;
      const carryActorId = carryPerspective
        ? [...speakers.entries()].find(
            ([, speakerId]) => speakerId === carryPerspective.speakerId,
          )?.[0]
        : undefined;
      const previousPerspective =
        carryIssue && carryActorId
          ? carryIssue.perspectives.find(
              ({ actorId }) => actorId === carryActorId,
            )
          : undefined;
      const citedRefs = carryPerspective?.sourceAliases.map(
        (sourceAlias) => sourceAliases.get(sourceAlias)?.ref,
      );
      if (
        mode !== "ordinary" ||
        !carryIssue ||
        carryIssue.status === "resolved" ||
        proposal.summary !== null ||
        proposal.sourceAliases.length !== 0 ||
        proposal.perspectives.length !== 1 ||
        !carryPerspective ||
        !carryActorId ||
        !previousPerspective ||
        previousPerspective.statement === carryPerspective.statement ||
        !citedRefs ||
        citedRefs.some((ref) => !ref) ||
        citedRefs.some((ref) => {
          if (!ref || ref.author.kind !== "human") return true;
          const latestPreviousEvidence = previousPerspective.sourceRefs.reduce(
            (latest, previousRef) =>
              BigInt(previousRef.seq) > latest
                ? BigInt(previousRef.seq)
                : latest,
            0n,
          );
          return (
            ref.author.actorId !== carryActorId ||
            BigInt(ref.seq) <= latestPreviousEvidence
          );
        }) ||
        carrySources.some(({ ref }) => !continuationSourceIds.has(ref.sourceId))
      ) {
        return { status: "invalid_input" as const };
      }
      validatedWaterlineCarry = true;
    }

    const rootRefs: SourceRef[] = [];
    const citedRefs: SourceRef[] = [];
    const addCited = (aliases: readonly string[], target: SourceRef[]) => {
      const resolved: SourceRef[] = [];
      for (const alias of aliases) {
        const selected = sourceAliases.get(alias);
        if (!selected) return null;
        resolved.push(selected.ref);
      }
      if (hasDuplicate(aliases)) return null;
      target.push(...resolved);
      return resolved;
    };
    const resolvedRoot = addCited(proposal.sourceAliases, rootRefs);
    if (resolvedRoot === null) return { status: "invalid_input" as const };
    citedRefs.push(...resolvedRoot);

    const currentBySpeaker = new Map<
      SharedParticipantSpeaker,
      CaseIssue["perspectives"][number]
    >();
    if (existingIssue) {
      for (const perspective of existingIssue.perspectives) {
        const speakerId = speakers.get(perspective.actorId);
        if (!speakerId) return { status: "invalid_input" as const };
        currentBySpeaker.set(speakerId, perspective);
      }
    }
    const nextPerspectives = existingIssue
      ? [...existingIssue.perspectives]
      : [];
    for (const proposalPerspective of proposal.perspectives) {
      if (proposalPerspective.statement.trim().length === 0) {
        return { status: "invalid_input" as const };
      }
      const sourceRefs: SourceRef[] = [];
      const resolved = addCited(proposalPerspective.sourceAliases, sourceRefs);
      if (!resolved || resolved.length === 0) {
        return { status: "invalid_input" as const };
      }
      const participantId = [...speakers.entries()].find(
        ([, speakerId]) => speakerId === proposalPerspective.speakerId,
      )?.[0];
      if (!participantId) return { status: "invalid_input" as const };
      if (
        resolved.some(
          (ref) =>
            ref.author.kind !== "human" || ref.author.actorId !== participantId,
        )
      ) {
        return { status: "invalid_input" as const };
      }
      const previous = currentBySpeaker.get(proposalPerspective.speakerId);
      if (
        mode === "ordinary" &&
        (!previous || previous.statement !== proposalPerspective.statement) &&
        !resolved.some(
          (ref) => BigInt(ref.seq) > BigInt(maintenance.minimumThroughSeq),
        ) &&
        !validatedWaterlineCarry
      ) {
        return { status: "invalid_input" as const };
      }
      citedRefs.push(...resolved);
      const nextPerspective = {
        actorId: participantId,
        statement: proposalPerspective.statement,
        sourceRefs:
          previous?.statement === proposalPerspective.statement
            ? uniqueRefs([...previous.sourceRefs, ...resolved])
            : uniqueRefs(resolved),
      };
      const previousIndex = nextPerspectives.findIndex(
        ({ actorId }) => actorId === participantId,
      );
      if (previousIndex < 0) nextPerspectives.push(nextPerspective);
      else nextPerspectives[previousIndex] = nextPerspective;
    }

    if (proposal.summary !== null && proposal.summary.trim().length === 0) {
      return { status: "invalid_input" as const };
    }
    const nextSummary = proposal.summary ?? existingIssue?.summary ?? null;
    if (nextSummary === null) return { status: "invalid_input" as const };
    if (
      existingIssue &&
      proposal.summary !== null &&
      proposal.summary !== existingIssue.summary &&
      (resolvedRoot.length === 0 ||
        (mode === "ordinary" &&
          !resolvedRoot.some(
            (ref) => BigInt(ref.seq) > BigInt(maintenance.minimumThroughSeq),
          ) &&
          !validatedWaterlineCarry))
    ) {
      return { status: "invalid_input" as const };
    }
    if (
      !existingIssue &&
      (proposal.summary === null || resolvedRoot.length === 0)
    ) {
      return { status: "invalid_input" as const };
    }

    const nextIssue: CaseIssue = existingIssue
      ? {
          ...existingIssue,
          summary: nextSummary,
          status:
            existingIssue.status === "resolved"
              ? "reopened"
              : existingIssue.status,
          perspectives: nextPerspectives,
          sourceRefs: validatedWaterlineCarry
            ? existingIssue.sourceRefs
            : uniqueRefs([...existingIssue.sourceRefs, ...citedRefs]),
        }
      : {
          id: newIssueId,
          summary: nextSummary,
          status: "open",
          perspectives: nextPerspectives,
          hypotheses: [],
          sourceRefs: uniqueRefs(citedRefs),
          supersedes: [],
        };
    const targetId = existingIssue?.id ?? newIssueId;
    if (existingIssue && isDeepStrictEqual(nextIssue, existingIssue)) {
      return { status: "invalid_input" as const };
    }
    const allCitedRefs = uniqueRefs(citedRefs);
    if (
      allCitedRefs.length === 0 ||
      (mode === "ordinary" &&
        !allCitedRefs.some(
          (ref) => BigInt(ref.seq) > BigInt(maintenance.minimumThroughSeq),
        ) &&
        !validatedWaterlineCarry)
    ) {
      return { status: "invalid_input" as const };
    }
    const throughSeq = allCitedRefs.reduce(
      (current, ref) => (BigInt(ref.seq) > BigInt(current) ? ref.seq : current),
      maintenance.minimumThroughSeq,
    );
    const delta = caseDeltaSchema.safeParse({
      baseRevision: maintenance.briefRevision,
      epoch: maintenance.epoch,
      throughSeq,
      scopeDigest: maintenance.scopeDigest,
      sourceRefs: uniqueRefs([
        ...nextIssue.sourceRefs,
        ...nextIssue.perspectives.flatMap(({ sourceRefs }) => sourceRefs),
        ...nextIssue.hypotheses.flatMap(({ sourceRefs }) => sourceRefs),
      ]),
      changes: [
        {
          op: "upsert_issue",
          targetId,
          value: nextIssue,
        },
      ],
    });
    if (!delta.success) return { status: "invalid_input" as const };
    return { status: "proposal" as const, delta: delta.data };
  };

  const readyPlan: SharedCaseBriefMaintenanceReadyPlan = Object.freeze({
    status: "ready",
    modelInput,
    ...(issueItems === undefined ? {} : { issueItems }),
    ...(indexFocus === undefined ? {} : { indexFocus }),
    decodeProposal,
  });
  readyPlans.add(readyPlan);
  return readyPlan;
}

export function selectSharedCaseBriefMaintenanceIssueGroupItems(
  input: Readonly<{
    maintenanceInputs: unknown;
    newIssueId: string;
    continuationSourceIds?: readonly string[];
  }>,
): readonly CaseIssueGroupItem[] {
  const clonedInputs = cloneInput(input.maintenanceInputs);
  if (!clonedInputs.ok) return [];
  const parsedInputs = maintenanceInputsSchema.safeParse(clonedInputs.value);
  if (!parsedInputs.success || parsedInputs.data.caseBrief === null) return [];

  const eligibleIssueItems: CaseIssueGroupItem[] = [];
  for (const issue of parsedInputs.data.caseBrief.issues) {
    if (issue.status === "resolved") continue;
    const item = createSharedCaseBriefMaintenanceIssueGroupItem(
      parsedInputs.data.caseBrief,
      issue.id,
    );
    if (!item) continue;
    const eligible = createSharedCaseBriefMaintenanceProposal({
      mode: "ordinary",
      maintenanceInputs: parsedInputs.data,
      newIssueId: input.newIssueId,
      projection: "issue_index",
      issueItems: [item],
      ...(input.continuationSourceIds === undefined
        ? {}
        : { continuationSourceIds: input.continuationSourceIds }),
    });
    if (eligible.status === "ready" && eligible.issueItems?.[0]) {
      eligibleIssueItems.push(eligible.issueItems[0]);
    }
  }
  return Object.freeze(eligibleIssueItems);
}

export function excludeCompletedSharedCaseBriefMaintenanceIssueGroupItems(
  issueItems: readonly CaseIssueGroupItem[],
  completedIssueItems: readonly CaseIssueGroupItem[],
): readonly CaseIssueGroupItem[] {
  return issueItems.filter(
    (issueItem) =>
      !completedIssueItems.some((completedItem) =>
        isDeepStrictEqual(issueItem, completedItem),
      ),
  );
}
