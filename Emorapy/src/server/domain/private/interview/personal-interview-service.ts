import { createHash } from "node:crypto";

import type { CurrentSession } from "@/server/auth/current-principal-contract";
import {
  memoryCharacterLimit,
  type MemoryDocument,
} from "@/server/domain/support-workspace/contracts";
import { getSupportWorkspace } from "@/server/domain/support-workspace/support-workspace";
import { ApplicationError } from "@/shared/contracts/application-error";
import {
  interviewQuestionLimit,
  type InterviewAsk,
  type InterviewCommand,
  type InterviewRound,
  type InterviewStart,
  type InterviewView,
} from "@/shared/contracts/personal-interview";
import { profileChatSelectionSchema } from "@/shared/contracts/profile-chat";

import type {
  InterviewTurnInput,
  InterviewTurnResult,
} from "./personal-interview-harness";

const lifetimeMs = 20 * 60 * 1000;
const maxSessions = 128;
const profileRef = { kind: "profile" } as const;

type Excerpt = NonNullable<InterviewStart["excerpt"]>;
type Draft = {
  note: string;
  oldText: string | null;
  start: number | null;
  profileRevision: string;
  activeChatGrant: boolean;
  latestProfile?: string;
  correctionUnavailable?: boolean;
};
type VoiceAttempt = {
  id: string;
  expiresAt: number;
  claimed: boolean;
};

type InterviewSession = {
  sessionId: string;
  version: number;
  ownerId: string;
  authenticationSessionId: string;
  expiresAt: number;
  busy: boolean;
  goal: string;
  excerpt?: Excerpt | undefined;
  rounds: readonly InterviewRound[];
  question?:
    | {
        ask: InterviewAsk;
        profileRevision: string | null;
        voiceAttempt?: VoiceAttempt;
      }
    | undefined;
  draft?: Draft | undefined;
  last?: { requestId: string; digest: string; view: InterviewView };
};

type Workspace = Pick<
  ReturnType<typeof getSupportWorkspace>,
  "readMemory" | "readProfileChatPermission" | "changeMemory"
>;

function questionComparisonText(question: string) {
  return question
    .normalize("NFC")
    .trim()
    .replace(/[\s.!?。！？…]+$/u, "")
    .replace(/\s+/gu, " ")
    .toLowerCase();
}

function uniqueOffset(markdown: string, text: string) {
  const start = markdown.indexOf(text);
  return start >= 0 && markdown.indexOf(text, start + 1) === -1 ? start : null;
}

function assertExcerpt(profile: MemoryDocument, excerpt: Excerpt) {
  if (profile.revision !== excerpt.profileRevision)
    throw new ApplicationError("stale_version");
  if (
    profile.markdown.slice(
      excerpt.start,
      excerpt.start + excerpt.text.length,
    ) !== excerpt.text
  ) {
    throw new ApplicationError("invalid_request");
  }
}

function reviewView(
  draft: Draft,
  rounds: readonly InterviewRound[],
): InterviewView["stage"] {
  return {
    kind: "review",
    note: draft.note,
    oldText: draft.oldText,
    activeChatGrant: draft.activeChatGrant,
    ...(draft.latestProfile === undefined
      ? {}
      : { latestProfile: draft.latestProfile }),
    ...(draft.correctionUnavailable ? { correctionUnavailable: true } : {}),
    answers: rounds.flatMap(({ question, answer }) =>
      answer ? [{ question: question.question, answer }] : [],
    ),
  };
}

async function profileReview(workspace: Workspace) {
  const profile = await workspace.readMemory(profileRef);
  const grant = await workspace.readProfileChatPermission();
  if (profile.revision !== grant.profileRevision)
    throw new ApplicationError("stale_version");
  return { profile, activeChatGrant: grant.selection !== null };
}

function clearContent(session: InterviewSession) {
  session.goal = "";
  session.excerpt = undefined;
  session.question = undefined;
  session.draft = undefined;
  session.rounds = [];
}

export function createInterviewService(options: {
  runTurn: (input: InterviewTurnInput) => Promise<InterviewTurnResult>;
  getWorkspace?: (principal: CurrentSession["principal"]) => Workspace;
}) {
  const sessions = new Map<string, InterviewSession>();
  const getWorkspace = options.getWorkspace ?? getSupportWorkspace;

  async function command(
    auth: CurrentSession,
    input: InterviewCommand,
  ): Promise<InterviewView> {
    const ownerId = auth.principal.id;
    const authenticationSessionId = auth.sessionId;
    const digest = createHash("sha256")
      .update(JSON.stringify(input))
      .digest("hex");
    let session = sessions.get(input.sessionId);
    if (
      session &&
      (session.ownerId !== ownerId ||
        session.authenticationSessionId !== authenticationSessionId)
    ) {
      throw new ApplicationError("not_found");
    }
    if (session && session.expiresAt <= Date.now()) {
      sessions.delete(session.sessionId);
      throw new ApplicationError("expired");
    }
    if (session?.busy) throw new ApplicationError("conflict");
    if (session?.last?.requestId === input.requestId) {
      if (session.last.digest !== digest)
        throw new ApplicationError("duplicate_mismatch");
      return session.last.view;
    }

    if (input.operation === "start") {
      if (session) throw new ApplicationError("conflict");
      if (
        sessions.size >= maxSessions ||
        [...sessions.values()].filter(
          (candidate) =>
            candidate.ownerId === ownerId &&
            (candidate.busy || candidate.question || candidate.draft),
        ).length >= 3
      )
        throw new ApplicationError("rate_limited");
      session = {
        ownerId,
        authenticationSessionId,
        sessionId: input.sessionId,
        version: 0,
        expiresAt: Date.now() + lifetimeMs,
        busy: false,
        goal: input.goal,
        excerpt: input.excerpt,
        rounds: [],
      };
      sessions.set(session.sessionId, session);
      const started = session;
      const expires = setTimeout(() => {
        if (sessions.get(started.sessionId) === started)
          sessions.delete(started.sessionId);
      }, lifetimeMs);
      expires.unref();
    } else {
      if (!session) throw new ApplicationError("not_found");
      if (session.version !== input.version)
        throw new ApplicationError("stale_version");
    }

    const active = session;
    const workspace = getWorkspace(auth.principal);
    active.busy = true;
    try {
      const stage = await progress(active, workspace, auth, input);
      active.version += 1;
      if (stage.kind === "done" || stage.kind === "safety")
        clearContent(active);
      const view = {
        sessionId: active.sessionId,
        version: active.version,
        stage,
      };
      active.last = { requestId: input.requestId, digest, view };
      return view;
    } catch (error) {
      if (input.operation === "start") sessions.delete(active.sessionId);
      throw error;
    } finally {
      active.busy = false;
    }
  }

  function readVoiceQuestion(
    auth: CurrentSession,
    selection: { sessionId: string; version: number; questionNumber: number },
  ) {
    const session = sessions.get(selection.sessionId);
    if (
      !session ||
      session.ownerId !== auth.principal.id ||
      session.authenticationSessionId !== auth.sessionId ||
      session.expiresAt <= Date.now() ||
      session.busy ||
      session.version !== selection.version ||
      session.rounds.length + 1 !== selection.questionNumber ||
      session.question?.profileRevision !== null
    ) {
      return undefined;
    }
    return session.question;
  }

  async function progress(
    session: InterviewSession,
    workspace: Workspace,
    auth: CurrentSession,
    input: InterviewCommand,
  ): Promise<InterviewView["stage"]> {
    if (input.operation === "discard") {
      if (!session.question && !session.draft)
        throw new ApplicationError("invalid_transition");
      return { kind: "done", savedNote: null };
    }
    if (input.operation === "save" || input.operation === "review_latest") {
      const draft = session.draft;
      if (!draft) throw new ApplicationError("invalid_transition");
      const { profile, activeChatGrant } = await profileReview(workspace);
      if (input.operation === "review_latest") {
        const start =
          draft.oldText === null
            ? null
            : uniqueOffset(profile.markdown, draft.oldText);
        session.draft = {
          ...draft,
          start,
          profileRevision: profile.revision,
          activeChatGrant,
          latestProfile: profile.markdown,
          correctionUnavailable: draft.oldText !== null && start === null,
        };
        return reviewView(session.draft, session.rounds);
      }
      if (
        profile.revision !== draft.profileRevision ||
        (activeChatGrant && !draft.activeChatGrant)
      ) {
        throw new ApplicationError("stale_version");
      }
      if (draft.correctionUnavailable)
        throw new ApplicationError("invalid_transition");
      const prefix = profile.markdown ? `${profile.markdown}\n\n` : "";
      const additionPrefix = `${prefix}## Personal interview\n\n`;
      const start = draft.start ?? additionPrefix.length;
      if (
        draft.oldText !== null &&
        profile.markdown.slice(start, start + draft.oldText.length) !==
          draft.oldText
      ) {
        throw new ApplicationError("stale_version");
      }
      const markdown =
        draft.oldText === null
          ? `${additionPrefix}${input.note}\n`
          : `${profile.markdown.slice(0, start)}${input.note}${profile.markdown.slice(start + draft.oldText.length)}`;
      if (markdown.length > memoryCharacterLimit)
        throw new ApplicationError("request_too_large");
      if (markdown === profile.markdown)
        throw new ApplicationError("invalid_request");
      const saved = await workspace.changeMemory({
        operation: "save",
        ref: profileRef,
        revision: profile.revision,
        markdown,
      });
      return {
        kind: "done",
        savedNote: profileChatSelectionSchema.parse({
          profileRevision: saved.document.revision,
          start,
          text: input.note,
        }),
      };
    }

    if (input.operation !== "start" && !session.question)
      throw new ApplicationError("invalid_transition");
    if (input.operation !== "start" && input.dropProfile)
      session.excerpt = undefined;
    const rounds = [...session.rounds];
    if (
      (input.operation === "answer" || input.operation === "skip") &&
      session.question
    ) {
      rounds.push({
        question: session.question.ask,
        questionProfileRevision: session.question.profileRevision,
        answerId: rounds.length + 1,
        answer: input.operation === "answer" ? input.answer : null,
      });
    }
    const allowQuestion =
      input.operation !== "finish" && rounds.length < interviewQuestionLimit;
    if (!allowQuestion && !rounds.some(({ answer }) => answer !== null)) {
      return { kind: "done", savedNote: null };
    }
    const excerpt = session.excerpt;
    const checkAuthority = async () => {
      const now = Date.now();
      if (
        sessions.get(session.sessionId) !== session ||
        !session.busy ||
        session.expiresAt <= now
      ) {
        throw new ApplicationError("expired");
      }
      if (
        auth.authenticationExpiresAt !== null &&
        auth.authenticationExpiresAt <= now
      ) {
        throw new ApplicationError("unauthenticated");
      }
      if (excerpt)
        assertExcerpt(await workspace.readMemory(profileRef), excerpt);
    };
    await checkAuthority();
    const next = await options.runTurn({
      ownerId: session.ownerId,
      authenticationSessionId: session.authenticationSessionId,
      interviewSessionId: session.sessionId,
      version: session.version + 1,
      goal: session.goal,
      excerpt: excerpt
        ? { text: excerpt.text, profileRevision: excerpt.profileRevision }
        : null,
      rounds,
      allowQuestion,
      checkAuthority,
    });
    if (next.kind === "safety") return next;
    await checkAuthority();
    if (next.kind === "ask") {
      const questionText = questionComparisonText(next.question);
      if (
        !allowQuestion ||
        !questionText ||
        !/[?？]$/u.test(next.question) ||
        /[?？].*[?？]/u.test(next.question) ||
        rounds.some(
          ({ question, answer }) =>
            (answer === null && question.topic === next.topic) ||
            questionComparisonText(question.question) === questionText,
        )
      ) {
        throw new ApplicationError("invalid_model_output");
      }
      session.rounds = rounds;
      session.question = {
        ask: next,
        profileRevision: excerpt?.profileRevision ?? null,
      };
      return {
        kind: "ask",
        question: next.question,
        questionNumber: rounds.length + 1,
      };
    }
    if (next.kind === "finish") return { kind: "done", savedNote: null };

    const answerIds = new Set(next.answerIds);
    if (
      answerIds.size !== next.answerIds.length ||
      next.answerIds.some(
        (answerId) =>
          !rounds.some(
            (round) => round.answerId === answerId && round.answer !== null,
          ),
      )
    ) {
      throw new ApplicationError("invalid_model_output");
    }
    const { profile, activeChatGrant } = await profileReview(workspace);
    if (excerpt) assertExcerpt(profile, excerpt);
    const oldText = next.change === "correct" ? excerpt?.text : undefined;
    const start = oldText ? uniqueOffset(profile.markdown, oldText) : null;
    if (
      next.change === "correct" &&
      (!oldText || start !== excerpt?.start || next.note === oldText)
    ) {
      throw new ApplicationError("invalid_model_output");
    }
    session.question = undefined;
    session.rounds = rounds;
    session.draft = {
      note: next.note,
      oldText: oldText ?? null,
      start,
      profileRevision: profile.revision,
      activeChatGrant,
    };
    return reviewView(session.draft, rounds);
  }

  return Object.assign(command, { readVoiceQuestion });
}
