import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

import type { ConversationContextCountInput } from "@/server/ai/conversation-runtime/conversation-context-assembler";
import { assessCanonicalSourceView } from "@/server/ai/conversation-runtime/canonical-source-reader";
import {
  canonicalSourceInspectResultSchema,
  type CanonicalSourceReadPort,
} from "@/server/ai/conversation-runtime/contracts/source-access";
import type { ScopeProjection } from "@/server/ai/conversation-runtime/contracts/context";
import type { TurnIdentity } from "@/server/ai/conversation-runtime/contracts/turn";

export const freshContextCountCaseBriefCoordinateSchema = z
  .object({
    revision: z.string().regex(/^(0|[1-9][0-9]*)$/),
    contentDigest: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

export type FreshContextCountCaseBriefCoordinate = z.infer<
  typeof freshContextCountCaseBriefCoordinateSchema
>;

type DeepReadonly<T> = T extends readonly (infer Item)[]
  ? readonly DeepReadonly<Item>[]
  : T extends object
    ? { readonly [Key in keyof T]: DeepReadonly<T[Key]> }
    : T;

export type FreshContextCountContext = Readonly<{
  principalId: string;
  turn: DeepReadonly<TurnIdentity>;
  scope: DeepReadonly<ScopeProjection>;
  caseBrief?: DeepReadonly<FreshContextCountCaseBriefCoordinate> | null;
}>;

export type FreshContextCountSourceCheck = Readonly<{
  status: "current" | "changed" | "unavailable";
}>;

export function createFreshConversationContextCountInput(
  input: Readonly<{
    countInput: ConversationContextCountInput;
    sourcePort: CanonicalSourceReadPort;
    principalId: string;
    turn: TurnIdentity;
    scope: ScopeProjection;
    readStamp: Readonly<{ viewDigest: string; readThroughSeq: string }>;
    caseBrief?: FreshContextCountCaseBriefCoordinate | null;
    checkContextSources: (
      context: FreshContextCountContext,
    ) => Promise<FreshContextCountSourceCheck> | FreshContextCountSourceCheck;
  }>,
): ConversationContextCountInput {
  let principalId: string;
  let turn: TurnIdentity;
  let scope: ScopeProjection;
  let readStamp: Readonly<{ viewDigest: string; readThroughSeq: string }>;
  let inspect: CanonicalSourceReadPort["inspect"];
  let count: ConversationContextCountInput;
  let caseBrief: FreshContextCountContext["caseBrief"] = undefined;
  let checkContextSources: typeof input.checkContextSources;

  try {
    principalId = input.principalId;
    turn = structuredClone(input.turn);
    deepFreeze(turn);
    scope = structuredClone(input.scope);
    deepFreeze(scope);
    readStamp = structuredClone(input.readStamp);
    deepFreeze(readStamp);
    if (input.caseBrief !== undefined) {
      const parsedCaseBrief = freshContextCountCaseBriefCoordinateSchema
        .nullable()
        .safeParse(structuredClone(input.caseBrief));
      if (!parsedCaseBrief.success) {
        return async () => ({ status: "unavailable" });
      }
      caseBrief = parsedCaseBrief.data;
      deepFreeze(caseBrief);
    }
    inspect = input.sourcePort.inspect.bind(input.sourcePort);
    count = input.countInput;
    checkContextSources = input.checkContextSources;
  } catch {
    return async () => ({ status: "unavailable" });
  }

  return async (projection, signal) => {
    if (isAborted(signal)) return { status: "unavailable" };

    let inspectedRaw: unknown;
    try {
      const inspectTurn = structuredClone(turn);
      deepFreeze(inspectTurn);
      inspectedRaw = await inspect({
        principalId,
        turn: inspectTurn,
      });
    } catch {
      return { status: "unavailable" };
    }
    if (isAborted(signal)) return { status: "unavailable" };

    const inspected =
      canonicalSourceInspectResultSchema.safeParse(inspectedRaw);
    if (!inspected.success || inspected.data.status !== "available") {
      return { status: "unavailable" };
    }

    let assessment: ReturnType<typeof assessCanonicalSourceView>;
    try {
      assessment = assessCanonicalSourceView(
        { principalId, turn },
        inspected.data.view,
      );
    } catch {
      return { status: "unavailable" };
    }
    if (assessment.status !== "ready") return { status: "unavailable" };

    const currentView = inspected.data.view;
    if (
      readStamp.viewDigest !== assessment.viewDigest ||
      readStamp.readThroughSeq !== turn.readThroughSeq ||
      scope.scopeDigest !== readStamp.viewDigest ||
      scope.threadId !== turn.threadId ||
      scope.epoch !== turn.epoch ||
      !isDeepStrictEqual(scope.audience, [...turn.participants].sort()) ||
      scope.relationshipId !== currentView.relationshipId ||
      scope.purpose !== "conversation" ||
      scope.result !== "allowed" ||
      scope.authorityRevisions.membership !==
        turn.authority.membershipRevision ||
      scope.authorityRevisions.eligibility !==
        turn.authority.eligibilityRevision ||
      !isDeepStrictEqual(scope.dependencyRefs, assessment.eligibleRefs)
    ) {
      return { status: "unavailable" };
    }

    if (isAborted(signal)) return { status: "unavailable" };
    let contextCheck: unknown;
    try {
      const context = {
        principalId,
        turn: structuredClone(turn),
        scope: structuredClone(scope),
        ...(caseBrief === undefined
          ? {}
          : { caseBrief: structuredClone(caseBrief) }),
      };
      deepFreeze(context);
      contextCheck = await checkContextSources(context);
    } catch {
      return { status: "unavailable" };
    }
    if (
      isAborted(signal) ||
      !isRecord(contextCheck) ||
      contextCheck.status !== "current"
    ) {
      return { status: "unavailable" };
    }

    if (isAborted(signal)) return { status: "unavailable" };
    try {
      const result = await count(projection, signal);
      return isAborted(signal) ? { status: "unavailable" } : result;
    } catch {
      return { status: "unavailable" };
    }
  };
}

function isAborted(signal: AbortSignal | undefined): boolean {
  if (signal === undefined) return false;
  try {
    return signal.aborted;
  } catch {
    return true;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepFreeze<T>(value: T): asserts value is T & DeepReadonly<T> {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return;
  }
  Object.freeze(value);
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item);
  } else {
    for (const item of Object.values(value as Record<string, unknown>)) {
      deepFreeze(item);
    }
  }
}
