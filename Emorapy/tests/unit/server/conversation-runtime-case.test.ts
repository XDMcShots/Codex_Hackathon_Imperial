import { describe, expect, it } from "vitest";

import {
  caseBriefSchema,
  caseDeltaSchema,
  type CaseDelta,
  type CaseIssue,
} from "@/server/ai/conversation-runtime/contracts/case";
import type { ScopeProjection } from "@/server/ai/conversation-runtime/contracts/context";
import type {
  SourceRef,
  TurnIdentity,
} from "@/server/ai/conversation-runtime/contracts/turn";
import {
  reduceCaseBriefIssueDelta,
  reducePublishedSharedCaseBriefIssueDelta,
} from "@/server/ai/conversation-runtime/case-brief-delta";
import { caseBriefFor } from "../../fixtures/conversation-runtime/case";
import { personalWireInput } from "../../fixtures/conversation-runtime/wire";

describe("conversation runtime C5 CASE schemas", () => {
  it("accepts a typed CaseBrief and a valid empty CaseBrief", () => {
    const brief = caseBriefFor(personalWireInput());
    expect(caseBriefSchema.safeParse(brief).success).toBe(true);
    expect(
      caseBriefSchema.safeParse({
        ...brief,
        issues: [],
        openQuestions: [],
        progress: [],
      }).success,
    ).toBe(true);
  });

  it("rejects unsupported versions, noncanonical metadata, and unknown fields", () => {
    const brief = caseBriefFor(personalWireInput());
    const candidates = [
      { ...brief, schemaVersion: "case/2" },
      { ...brief, revision: "08" },
      { ...brief, epoch: "-1" },
      { ...brief, throughSeq: "1.0" },
      { ...brief, extra: "not-in-contract" },
      {
        ...brief,
        issues: [
          {
            ...brief.issues[0]!,
            hypotheses: [
              { ...brief.issues[0]!.hypotheses[0]!, rawThought: "forbidden" },
            ],
          },
        ],
      },
    ];
    for (const candidate of candidates) {
      expect(caseBriefSchema.safeParse(candidate).success).toBe(false);
    }
  });

  it("requires unique issue/question/progress ids and unique perspective actors per issue", () => {
    const brief = caseBriefFor(personalWireInput());
    const issue = brief.issues[0]!;
    const candidates = [
      { ...brief, issues: [issue, issue] },
      {
        ...brief,
        openQuestions: [brief.openQuestions[0]!, brief.openQuestions[0]!],
      },
      { ...brief, progress: [brief.progress[0]!, brief.progress[0]!] },
      {
        ...brief,
        issues: [
          {
            ...issue,
            perspectives: [issue.perspectives[0]!, issue.perspectives[0]!],
          },
        ],
      },
    ];
    for (const candidate of candidates) {
      expect(caseBriefSchema.safeParse(candidate).success).toBe(false);
    }
  });

  it("accepts each typed CaseDelta operation and forbids arbitrary patches", () => {
    const brief = caseBriefFor(personalWireInput());
    const issue = brief.issues[0]!;
    const question = brief.openQuestions[0]!;
    const progress = brief.progress[0]!;
    const base: Omit<CaseDelta, "changes"> = {
      baseRevision: "7",
      epoch: brief.epoch,
      throughSeq: brief.throughSeq,
      scopeDigest: "a".repeat(64),
      sourceRefs: issue.sourceRefs,
    };
    const changes: CaseDelta["changes"] = [
      { op: "upsert_issue", targetId: issue.id, value: issue },
      { op: "upsert_question", targetId: question.id, value: question },
      { op: "upsert_progress", targetId: progress.id, value: progress },
      {
        op: "supersede",
        targetId: issue.id,
        value: {
          replacementId: null,
          reason: "The prior issue no longer applies.",
        },
      },
    ];
    expect(caseDeltaSchema.safeParse({ ...base, changes }).success).toBe(true);
    expect(
      caseDeltaSchema.safeParse({
        ...base,
        changes: [
          {
            op: "upsert_issue",
            targetId: issue.id,
            value: {
              ...issue,
              perspectives: [
                issue.perspectives[0]!,
                {
                  ...issue.perspectives[0]!,
                  statement: "duplicate actor is not a second perspective",
                },
              ],
            },
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      caseDeltaSchema.safeParse({
        ...base,
        changes: [
          { op: "upsert_issue", targetId: "different-id", value: issue },
        ],
      }).success,
    ).toBe(false);
    expect(
      caseDeltaSchema.safeParse({
        ...base,
        arbitraryPatch: { ownerId: "third-party" },
        changes: [],
      }).success,
    ).toBe(false);
    expect(
      caseDeltaSchema.safeParse({
        ...base,
        changes: [
          {
            op: "supersede",
            targetId: issue.id,
            value: { replacementId: null, reason: "" },
          },
        ],
      }).success,
    ).toBe(false);
  });

  it("applies only a same-thread issue update supported by its own speaker", () => {
    const threadId = "shared-case-room-a0";
    const actorA = "shared-member-a";
    const actorB = "shared-member-b";
    const source = (
      sourceId: string,
      seq: string,
      actorId: string,
    ): SourceRef => ({
      threadId,
      sourceId,
      revision: "1",
      seq,
      author: { kind: "human", actorId },
      eligibilityRevision: "9",
    });
    const aPrior = source("message-a-prior", "1", actorA);
    const bPrior = source("message-b-prior", "2", actorB);
    const bNew = source("message-b-new", "3", actorB);
    const aTrigger = source("message-a-trigger", "4", actorA);
    const eligibleRefs = [aPrior, bPrior, bNew, aTrigger];
    const turn: TurnIdentity = {
      schemaVersion: "turn/1",
      operationId: "operation-a0",
      operationKey: "operation-key-a0",
      requestDigest: "a".repeat(64),
      threadId,
      mode: "shared",
      epoch: "5",
      trigger: { source: aTrigger, kind: "shared_direct_mention" },
      actorId: actorA,
      participants: [actorA, actorB],
      readThroughSeq: "4",
      runtimeRevision: "runtime-a0",
      policyRevision: "policy-a0",
      authority: {
        membershipRevision: "3",
        eligibilityRevision: "9",
        continuityEpoch: "5",
        fence: "7",
      },
    };
    const scope: ScopeProjection = {
      schemaVersion: "scope/1",
      scopeId: "scope-a0",
      threadId,
      epoch: "5",
      audience: [actorA, actorB].sort(),
      relationshipId: "relationship-a0",
      purpose: "conversation",
      authorityRevisions: {
        membership: "3",
        eligibility: "9",
        profilePolicies: [],
      },
      profileProjections: [],
      result: "allowed",
      dependencyRefs: eligibleRefs,
      scopeDigest: "b".repeat(64),
    };
    const originalIssue: CaseIssue = {
      id: "issue-meeting-time",
      summary: "They need to agree on a meeting time.",
      status: "resolved",
      perspectives: [
        {
          actorId: actorA,
          statement: "Wednesday evening works.",
          sourceRefs: [aPrior],
        },
        {
          actorId: actorB,
          statement: "Saturday morning works.",
          sourceRefs: [bPrior],
        },
      ],
      hypotheses: [
        {
          id: "hypothesis-outdoors",
          statement: "An outdoor meeting may be easier.",
          uncertainty: "tentative",
          sourceRefs: [bPrior],
        },
      ],
      sourceRefs: [aPrior, bPrior],
      supersedes: ["issue-earlier-time"],
    };
    const original = {
      schemaVersion: "case/1" as const,
      threadId,
      revision: "8",
      epoch: "5",
      throughSeq: "2",
      issues: [originalIssue],
      openQuestions: [
        {
          id: "question-transport",
          text: "How will they get there?",
          askedBy: "assistant" as const,
          sourceRefs: [bPrior],
          status: "unanswered" as const,
        },
      ],
      progress: [
        {
          id: "progress-agreed-location",
          description: "The park is the preferred location.",
          sourceRefs: [bPrior],
          status: "proposed" as const,
        },
      ],
    };
    const candidateIssue: CaseIssue = {
      ...originalIssue,
      summary:
        "A can only meet Wednesday evening, while B prefers Saturday morning; they still need to choose a time.",
      status: "reopened",
      perspectives: [
        {
          actorId: actorA,
          statement: "I can only meet Wednesday evening.",
          sourceRefs: [aTrigger],
        },
        {
          actorId: actorB,
          statement: "Saturday morning works for me.",
          sourceRefs: [bNew],
        },
      ],
      sourceRefs: [aTrigger, bNew],
    };
    const delta: CaseDelta = {
      baseRevision: original.revision,
      epoch: original.epoch,
      throughSeq: "4",
      scopeDigest: scope.scopeDigest,
      sourceRefs: [bPrior, bNew, aTrigger],
      changes: [
        {
          op: "upsert_issue",
          targetId: candidateIssue.id,
          value: candidateIssue,
        },
      ],
    };

    const before = structuredClone(original);
    const applied = reduceCaseBriefIssueDelta({
      brief: original,
      delta,
      turn,
      scope,
      eligibleRefs,
    });
    expect(applied).toMatchObject({ status: "candidate" });
    if (applied.status !== "candidate")
      throw new Error("Expected a candidate.");
    expect(applied.candidate).toEqual({
      ...original,
      throughSeq: "4",
      issues: [candidateIssue],
    });
    expect(original).toEqual(before);

    const omittedExistingPerspective = reduceCaseBriefIssueDelta({
      brief: original,
      delta: {
        ...delta,
        changes: [
          {
            op: "upsert_issue",
            targetId: candidateIssue.id,
            value: {
              ...candidateIssue,
              perspectives: [candidateIssue.perspectives[0]!],
            },
          },
        ],
      },
      turn,
      scope,
      eligibleRefs,
    });
    expect(omittedExistingPerspective).toEqual({ status: "invalid" });

    const misattributedIssue: CaseIssue = {
      ...candidateIssue,
      perspectives: candidateIssue.perspectives.map((perspective) =>
        perspective.actorId === actorA
          ? { ...perspective, sourceRefs: [bNew] }
          : perspective,
      ),
    };
    const misattributed = reduceCaseBriefIssueDelta({
      brief: original,
      delta: {
        ...delta,
        sourceRefs: [bPrior, bNew, aTrigger],
        changes: [
          {
            op: "upsert_issue",
            targetId: misattributedIssue.id,
            value: misattributedIssue,
          },
        ],
      },
      turn,
      scope,
      eligibleRefs,
    });
    expect(misattributed).toEqual({ status: "invalid" });

    const changedAWithoutNewAEvidence: CaseIssue = {
      ...candidateIssue,
      perspectives: [
        {
          actorId: actorA,
          statement: "I can only meet Wednesday evening.",
          sourceRefs: [aPrior],
        },
        candidateIssue.perspectives[1]!,
      ],
      sourceRefs: [aPrior, bNew],
    };
    const changedAWithoutEvidence = reduceCaseBriefIssueDelta({
      brief: original,
      delta: {
        ...delta,
        sourceRefs: [aPrior, bNew],
        changes: [
          {
            op: "upsert_issue",
            targetId: changedAWithoutNewAEvidence.id,
            value: changedAWithoutNewAEvidence,
          },
        ],
      },
      turn,
      scope,
      eligibleRefs,
    });
    expect(changedAWithoutEvidence).toEqual({ status: "invalid" });

    const outsider = source("message-outsider", "3", "shared-member-c");
    const outsiderIssue: CaseIssue = {
      ...candidateIssue,
      hypotheses: [
        ...candidateIssue.hypotheses,
        {
          id: "hypothesis-outsider",
          statement: "An unsupported outsider claim.",
          uncertainty: "tentative",
          sourceRefs: [outsider],
        },
      ],
      sourceRefs: [...candidateIssue.sourceRefs, outsider],
    };
    const outsiderSource = reduceCaseBriefIssueDelta({
      brief: original,
      delta: {
        ...delta,
        sourceRefs: [bPrior, bNew, aTrigger, outsider],
        changes: [
          {
            op: "upsert_issue",
            targetId: outsiderIssue.id,
            value: outsiderIssue,
          },
        ],
      },
      turn,
      scope,
      eligibleRefs: [...eligibleRefs, outsider],
    });
    expect(outsiderSource).toEqual({ status: "invalid" });

    const stale = reduceCaseBriefIssueDelta({
      brief: original,
      delta: { ...delta, baseRevision: "7" },
      turn,
      scope,
      eligibleRefs,
    });
    expect(stale).toEqual({ status: "stale" });

    const staleScope = reduceCaseBriefIssueDelta({
      brief: original,
      delta: { ...delta, scopeDigest: "c".repeat(64) },
      turn,
      scope,
      eligibleRefs,
    });
    expect(staleScope).toEqual({ status: "stale" });

    const beyondRead = reduceCaseBriefIssueDelta({
      brief: original,
      delta: { ...delta, throughSeq: "5" },
      turn,
      scope,
      eligibleRefs,
    });
    expect(beyondRead).toEqual({ status: "invalid" });

    const denied = reduceCaseBriefIssueDelta({
      brief: original,
      delta,
      turn,
      scope: { ...scope, result: "denied", reason: "not_allowed" },
      eligibleRefs,
    });
    expect(denied).toEqual({ status: "invalid" });
    const unavailable = reduceCaseBriefIssueDelta({
      brief: original,
      delta,
      turn,
      scope: { ...scope, result: "unavailable", reason: "scope_unavailable" },
      eligibleRefs,
    });
    expect(unavailable).toEqual({ status: "unavailable" });

    const empty = reduceCaseBriefIssueDelta({
      brief: original,
      delta: {
        ...delta,
        throughSeq: original.throughSeq,
        sourceRefs: [],
        changes: [],
      },
      turn,
      scope,
      eligibleRefs,
    });
    expect(empty).toEqual({ status: "noop" });

    const identicalIssue = reduceCaseBriefIssueDelta({
      brief: original,
      delta: {
        ...delta,
        throughSeq: original.throughSeq,
        sourceRefs: [aPrior, bPrior],
        changes: [
          {
            op: "upsert_issue",
            targetId: originalIssue.id,
            value: originalIssue,
          },
        ],
      },
      turn,
      scope,
      eligibleRefs,
    });
    expect(identicalIssue).toEqual({ status: "noop" });

    const resolvedAgain = reduceCaseBriefIssueDelta({
      brief: original,
      delta: {
        ...delta,
        changes: [
          {
            op: "upsert_issue",
            targetId: candidateIssue.id,
            value: { ...candidateIssue, status: "resolved" },
          },
        ],
      },
      turn,
      scope,
      eligibleRefs,
    });
    expect(resolvedAgain).toEqual({ status: "invalid" });

    const unsupported = reduceCaseBriefIssueDelta({
      brief: original,
      delta: {
        ...delta,
        changes: [
          delta.changes[0]!,
          {
            op: "upsert_progress",
            targetId: "progress-other",
            value: {
              id: "progress-other",
              description: "Unsupported in the first reducer slice.",
              sourceRefs: [aTrigger],
              status: "proposed",
            },
          },
        ],
      },
      turn,
      scope,
      eligibleRefs,
    });
    expect(unsupported).toEqual({ status: "invalid" });

    const maintenanceScope: ScopeProjection = {
      ...scope,
      purpose: "case_maintenance",
    };
    const publishedCoordinate = {
      threadId,
      epoch: "5",
      participantUserIds: [actorA, actorB].sort(),
      readThroughSeq: "4",
    };
    const publishedInput = {
      brief: original,
      delta,
      scope: maintenanceScope,
      eligibleRefs,
      ...publishedCoordinate,
    };
    const publishedApplied =
      reducePublishedSharedCaseBriefIssueDelta(publishedInput);
    const existingApplied = reduceCaseBriefIssueDelta({
      brief: original,
      delta,
      turn,
      scope: maintenanceScope,
      eligibleRefs,
    });
    expect(publishedApplied).toEqual(existingApplied);

    expect(
      reducePublishedSharedCaseBriefIssueDelta({
        ...publishedInput,
        scope,
      }),
    ).toEqual({ status: "invalid" });
    expect(
      reducePublishedSharedCaseBriefIssueDelta({
        ...publishedInput,
        participantUserIds: [actorA, actorA],
      }),
    ).toEqual({ status: "invalid" });
    expect(
      reducePublishedSharedCaseBriefIssueDelta({
        ...publishedInput,
        readThroughSeq: "3",
      }),
    ).toEqual({ status: "invalid" });
    expect(
      reducePublishedSharedCaseBriefIssueDelta({
        ...publishedInput,
        delta: { ...delta, baseRevision: "7" },
      }),
    ).toEqual({ status: "stale" });
    expect(
      reducePublishedSharedCaseBriefIssueDelta({
        ...publishedInput,
        threadId: "",
        scope: {
          ...maintenanceScope,
          result: "unavailable",
          reason: "scope_unavailable",
        },
      }),
    ).toEqual({ status: "unavailable" });
    expect(original).toEqual(before);
  });
});
