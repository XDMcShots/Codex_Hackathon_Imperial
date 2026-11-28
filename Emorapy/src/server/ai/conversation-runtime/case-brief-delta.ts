import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import {
  caseBriefSchema,
  caseDeltaSchema,
  type CaseDelta,
  type CaseBrief,
  type CaseIssue,
} from "@/server/ai/conversation-runtime/contracts/case";
import {
  scopeProjectionSchema,
  type ScopeProjection,
} from "@/server/ai/conversation-runtime/contracts/context";
import {
  sourceRefSchema,
  turnIdentitySchema,
  type SourceRef,
  type TurnIdentity,
} from "@/server/ai/conversation-runtime/contracts/turn";

export type CaseBriefIssueDeltaResult =
  | { status: "candidate"; candidate: CaseBrief }
  | { status: "noop" }
  | { status: "stale" }
  | { status: "invalid" }
  | { status: "unavailable" };

export interface ReduceCaseBriefIssueDeltaInput {
  brief: CaseBrief;
  delta: unknown;
  turn: TurnIdentity;
  scope: ScopeProjection;
  eligibleRefs: readonly SourceRef[];
}

export interface ReducePublishedSharedCaseBriefIssueDeltaInput {
  brief: CaseBrief;
  delta: unknown;
  scope: ScopeProjection;
  eligibleRefs: readonly SourceRef[];
  threadId: string;
  epoch: string;
  participantUserIds: readonly string[];
  readThroughSeq: string;
  waterlineContinuationRefs?: readonly SourceRef[];
}

type CaseBriefReductionCoordinate = Readonly<{
  threadId: string;
  epoch: string;
  participantUserIds: readonly string[];
  readThroughSeq: string;
}>;

const publishedCoordinateSchema = z
  .object({
    threadId: z.string().min(1),
    epoch: z.string().regex(/^(0|[1-9][0-9]*)$/),
    participantUserIds: z.array(z.string().min(1)).length(2),
    readThroughSeq: z.string().regex(/^(0|[1-9][0-9]*)$/),
  })
  .strict()
  .superRefine((coordinate, context) => {
    if (new Set(coordinate.participantUserIds).size !== 2) {
      context.addIssue({
        code: "custom",
        path: ["participantUserIds"],
        message: "Published CaseBrief participants must be distinct.",
      });
    }
  });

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

function issueRefs(issue: CaseIssue): SourceRef[] {
  return [
    ...issue.sourceRefs,
    ...issue.perspectives.flatMap((perspective) => perspective.sourceRefs),
    ...issue.hypotheses.flatMap((hypothesis) => hypothesis.sourceRefs),
  ];
}

function isWithinParticipants(
  participants: readonly string[],
  audience: readonly string[],
): boolean {
  const participantSet = new Set(participants);
  return (
    participantSet.size === audience.length &&
    audience.every((actorId) => participantSet.has(actorId))
  );
}

export function reduceCaseBriefIssueDelta(
  input: ReduceCaseBriefIssueDeltaInput,
): CaseBriefIssueDeltaResult {
  const parsedScope = scopeProjectionSchema.safeParse(input.scope);
  if (!parsedScope.success) return { status: "invalid" };
  if (parsedScope.data.result === "unavailable") {
    return { status: "unavailable" };
  }
  if (parsedScope.data.result !== "allowed") return { status: "invalid" };

  const parsedBrief = caseBriefSchema.safeParse(input.brief);
  const parsedTurn = turnIdentitySchema.safeParse(input.turn);
  const parsedDelta = caseDeltaSchema.safeParse(input.delta);
  if (!parsedBrief.success || !parsedTurn.success || !parsedDelta.success) {
    return { status: "invalid" };
  }

  return reduceParsedCaseBriefIssueDelta({
    brief: parsedBrief.data,
    delta: parsedDelta.data,
    scope: parsedScope.data,
    eligibleRefs: input.eligibleRefs,
    coordinate: {
      threadId: parsedTurn.data.threadId,
      epoch: parsedTurn.data.epoch,
      participantUserIds: parsedTurn.data.participants,
      readThroughSeq: parsedTurn.data.readThroughSeq,
    },
    allowedPurposes: ["conversation", "case_maintenance"],
  });
}

export function reducePublishedSharedCaseBriefIssueDelta(
  input: ReducePublishedSharedCaseBriefIssueDeltaInput,
): CaseBriefIssueDeltaResult {
  const parsedScope = scopeProjectionSchema.safeParse(input.scope);
  if (!parsedScope.success) return { status: "invalid" };
  if (parsedScope.data.result === "unavailable") {
    return { status: "unavailable" };
  }
  if (parsedScope.data.result !== "allowed") return { status: "invalid" };

  const parsedBrief = caseBriefSchema.safeParse(input.brief);
  const parsedDelta = caseDeltaSchema.safeParse(input.delta);
  const parsedCoordinate = publishedCoordinateSchema.safeParse({
    threadId: input.threadId,
    epoch: input.epoch,
    participantUserIds: input.participantUserIds,
    readThroughSeq: input.readThroughSeq,
  });
  if (
    !parsedBrief.success ||
    !parsedDelta.success ||
    !parsedCoordinate.success
  ) {
    return { status: "invalid" };
  }

  return reduceParsedCaseBriefIssueDelta({
    brief: parsedBrief.data,
    delta: parsedDelta.data,
    scope: parsedScope.data,
    eligibleRefs: input.eligibleRefs,
    coordinate: parsedCoordinate.data,
    allowedPurposes: ["case_maintenance"],
    ...(input.waterlineContinuationRefs === undefined
      ? {}
      : { waterlineContinuationRefs: input.waterlineContinuationRefs }),
  });
}

function reduceParsedCaseBriefIssueDelta(
  input: Readonly<{
    brief: CaseBrief;
    delta: CaseDelta;
    scope: ScopeProjection;
    eligibleRefs: readonly SourceRef[];
    coordinate: CaseBriefReductionCoordinate;
    allowedPurposes: readonly ScopeProjection["purpose"][];
    waterlineContinuationRefs?: readonly SourceRef[];
  }>,
): CaseBriefIssueDeltaResult {
  const { brief, delta, scope, coordinate } = input;

  if (
    scope.threadId !== coordinate.threadId ||
    scope.epoch !== coordinate.epoch ||
    !isWithinParticipants(coordinate.participantUserIds, scope.audience) ||
    !input.allowedPurposes.includes(scope.purpose) ||
    brief.threadId !== coordinate.threadId
  ) {
    return { status: "invalid" };
  }

  if (
    brief.epoch !== coordinate.epoch ||
    delta.epoch !== brief.epoch ||
    delta.baseRevision !== brief.revision ||
    delta.scopeDigest !== scope.scopeDigest
  ) {
    return { status: "stale" };
  }

  const briefThroughSeq = BigInt(brief.throughSeq);
  const deltaThroughSeq = BigInt(delta.throughSeq);
  const readThroughSeq = BigInt(coordinate.readThroughSeq);
  if (
    briefThroughSeq > readThroughSeq ||
    deltaThroughSeq < briefThroughSeq ||
    deltaThroughSeq > readThroughSeq
  ) {
    return { status: "invalid" };
  }

  const eligibleKeys = new Set<string>();
  for (const untrustedRef of input.eligibleRefs) {
    const parsedRef = sourceRefSchema.safeParse(untrustedRef);
    if (!parsedRef.success) return { status: "invalid" };
    const ref = parsedRef.data;
    if (
      ref.threadId !== coordinate.threadId ||
      ref.author.kind !== "human" ||
      ref.author.actorId === null ||
      !scope.audience.includes(ref.author.actorId) ||
      BigInt(ref.seq) > readThroughSeq
    ) {
      return { status: "invalid" };
    }
    eligibleKeys.add(sourceRefKey(ref));
  }

  const waterlineContinuationKeys = new Set<string>();
  for (const untrustedRef of input.waterlineContinuationRefs ?? []) {
    const parsedRef = sourceRefSchema.safeParse(untrustedRef);
    if (!parsedRef.success) return { status: "invalid" };
    const ref = parsedRef.data;
    if (
      ref.threadId !== coordinate.threadId ||
      ref.author.kind !== "human" ||
      ref.author.actorId === null ||
      !scope.audience.includes(ref.author.actorId) ||
      BigInt(ref.seq) > briefThroughSeq ||
      !eligibleKeys.has(sourceRefKey(ref))
    ) {
      return { status: "invalid" };
    }
    waterlineContinuationKeys.add(sourceRefKey(ref));
  }

  for (const ref of delta.sourceRefs) {
    if (
      ref.threadId !== coordinate.threadId ||
      ref.author.kind !== "human" ||
      ref.author.actorId === null ||
      !scope.audience.includes(ref.author.actorId) ||
      BigInt(ref.seq) > deltaThroughSeq ||
      !eligibleKeys.has(sourceRefKey(ref))
    ) {
      return { status: "invalid" };
    }
  }

  if (delta.changes.length === 0) {
    if (delta.sourceRefs.some((ref) => BigInt(ref.seq) > briefThroughSeq)) {
      return { status: "invalid" };
    }
    return { status: "noop" };
  }

  if (delta.changes.length !== 1 || delta.changes[0]?.op !== "upsert_issue") {
    return { status: "invalid" };
  }

  const change = delta.changes[0];
  const issue = change.value;
  const originalIssue = brief.issues.find(({ id }) => id === change.targetId);
  const isNewIssue = originalIssue === undefined;

  const deltaKeys = new Set(delta.sourceRefs.map(sourceRefKey));
  const referencedIssueRefs = issueRefs(issue);
  if (referencedIssueRefs.some((ref) => !deltaKeys.has(sourceRefKey(ref)))) {
    return { status: "invalid" };
  }

  if (
    originalIssue !== undefined &&
    originalIssue.perspectives.some(
      (previous) =>
        !issue.perspectives.some(
          (current) => current.actorId === previous.actorId,
        ),
    )
  ) {
    return { status: "invalid" };
  }

  const participantIds = new Set(coordinate.participantUserIds);
  for (const perspective of issue.perspectives) {
    if (
      !participantIds.has(perspective.actorId) ||
      !scope.audience.includes(perspective.actorId) ||
      perspective.sourceRefs.length === 0 ||
      perspective.sourceRefs.some(
        (ref) =>
          ref.author.kind !== "human" ||
          ref.author.actorId !== perspective.actorId,
      )
    ) {
      return { status: "invalid" };
    }

    const previousPerspective = originalIssue?.perspectives.find(
      ({ actorId }) => actorId === perspective.actorId,
    );
    if (
      (previousPerspective === undefined ||
        previousPerspective.statement !== perspective.statement) &&
      !perspective.sourceRefs.some(
        (ref) =>
          BigInt(ref.seq) > briefThroughSeq ||
          waterlineContinuationKeys.has(sourceRefKey(ref)),
      )
    ) {
      return { status: "invalid" };
    }
  }

  if (!isNewIssue && isDeepStrictEqual(issue, originalIssue)) {
    if (delta.sourceRefs.some((ref) => BigInt(ref.seq) > briefThroughSeq)) {
      return { status: "invalid" };
    }
    return { status: "noop" };
  }

  if (isNewIssue) {
    if (
      (issue.status !== "open" && issue.status !== "disputed") ||
      issue.supersedes.length !== 0
    ) {
      return { status: "invalid" };
    }
  } else {
    if (!isDeepStrictEqual(issue.supersedes, originalIssue.supersedes)) {
      return { status: "invalid" };
    }
    if (
      (originalIssue.status === "resolved" && issue.status !== "reopened") ||
      ((originalIssue.status === "open" ||
        originalIssue.status === "disputed") &&
        issue.status !== originalIssue.status) ||
      (originalIssue.status === "reopened" && issue.status !== "reopened")
    ) {
      return { status: "invalid" };
    }
  }

  const newRefs = delta.sourceRefs.filter(
    (ref) => BigInt(ref.seq) > briefThroughSeq,
  );
  const issueRefKeys = new Set(referencedIssueRefs.map(sourceRefKey));
  if (
    (!issue.sourceRefs.some(
      (ref) =>
        ref.author.kind === "human" &&
        BigInt(ref.seq) > briefThroughSeq &&
        eligibleKeys.has(sourceRefKey(ref)),
    ) &&
      !issue.perspectives.some((perspective) =>
        perspective.sourceRefs.some((ref) =>
          waterlineContinuationKeys.has(sourceRefKey(ref)),
        ),
      )) ||
    newRefs.some((ref) => !issueRefKeys.has(sourceRefKey(ref)))
  ) {
    return { status: "invalid" };
  }

  const issues = isNewIssue
    ? [...brief.issues, issue]
    : brief.issues.map((current) =>
        current.id === issue.id ? issue : current,
      );

  return {
    status: "candidate",
    candidate: {
      ...brief,
      revision: delta.baseRevision,
      throughSeq: delta.throughSeq,
      issues,
    },
  };
}
