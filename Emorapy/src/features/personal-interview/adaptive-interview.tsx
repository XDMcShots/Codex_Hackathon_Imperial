"use client";

import Link from "next/link";
import { type SyntheticEvent, useEffect, useRef, useState } from "react";

import theme from "@/features/mental-support/mental-support.module.css";
import { invalidateAuthenticatedPage } from "@/features/session/invalidate-authenticated-page";
import { ProfileChatPermission } from "@/features/support-memory/profile-chat-permission";
import {
  requestWorkspace,
  WorkspaceRequestError,
} from "@/features/support-memory/support-workspace-client";
import type { MemoryDocument } from "@/server/domain/support-workspace/contracts";
import type { ApplicationErrorCode } from "@/shared/contracts/application-error";
import { personalChatExcerptLimit } from "@/shared/contracts/personal-chat-excerpt";
import {
  interviewAnswerLimit,
  interviewGoalLimit,
  interviewNoteLimit,
  type InterviewCommand,
  type InterviewStart,
  type InterviewView,
} from "@/shared/contracts/personal-interview";
import { profileChatSelectionSchema } from "@/shared/contracts/profile-chat";

import styles from "./personal-interview.module.css";

type Excerpt = InterviewStart["excerpt"];
type TurnIntent =
  | { operation: "answer"; answer: string; dropProfile?: boolean }
  | { operation: "skip" | "finish"; dropProfile?: boolean };
type Intent =
  | Omit<InterviewStart, "requestId" | "sessionId">
  | TurnIntent
  | { operation: "discard" | "review_latest" }
  | { operation: "save"; note: string };

function markdownOffset(markdown: string, offset: number) {
  // Textarea normalizes CRLF to one character, even though the saved offset counts both.
  for (const match of markdown.matchAll(/\r\n/g)) {
    if (match.index >= offset) break;
    offset += 1;
  }
  return offset;
}

async function requestInterview(
  principalId: string,
  command: InterviewCommand,
) {
  const response = await fetch("/api/interview", {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    headers: {
      "Content-Type": "application/json",
      "X-Emorapy-Expected-Principal": principalId,
    },
    body: JSON.stringify(command),
  });
  if (response.status === 401) invalidateAuthenticatedPage();
  const payload = (await response.json()) as {
    data?: InterviewView;
    error?: { code: ApplicationErrorCode };
  };
  if (!response.ok || !payload.data)
    throw new WorkspaceRequestError(payload.error?.code ?? "retryable_failure");
  return payload.data;
}

type Feedback = {
  message: string;
  reviewLatest?: boolean;
  staleTurn?: TurnIntent;
  restart?: boolean;
};

function errorFeedback(code: ApplicationErrorCode, intent: Intent): Feedback {
  if (code === "stale_version") {
    if (intent.operation === "save" || intent.operation === "review_latest") {
      return {
        message:
          "Your Profile or Chat permission changed. Review the latest Profile before saving.",
        reviewLatest: true,
      };
    }
    if (intent.operation === "start") {
      return {
        message:
          "Your Profile changed. Select an excerpt again or start without it.",
      };
    }
    if (
      intent.operation === "answer" ||
      intent.operation === "skip" ||
      intent.operation === "finish"
    ) {
      return {
        message: "Your Profile changed. You can continue without the excerpt.",
        staleTurn: intent,
      };
    }
  }
  if (code === "expired" || code === "not_found") {
    return {
      message:
        "This interview is no longer available. You can start a new one.",
      restart: true,
    };
  }
  if (code === "request_too_large")
    return {
      message:
        intent.operation === "save"
          ? "Your Profile is nearly full. Try a shorter note."
          : "This interview has reached its context limit. Try a shorter answer or finish without saving.",
    };
  if (code === "rate_limited")
    return {
      message: "Finish your open interview or try again in a few minutes.",
    };
  if (code === "conflict")
    return {
      message: "An interview request is still in progress. Try again shortly.",
    };
  if (intent.operation === "save")
    return {
      message:
        "Couldn’t confirm the save. Your note is here if you want to try again.",
    };
  if (intent.operation === "review_latest")
    return { message: "Couldn’t load the latest Profile.", reviewLatest: true };
  return {
    message: "Couldn’t continue the interview. Try again when you’re ready.",
  };
}

export function AdaptiveInterview({ principalId }: { principalId: string }) {
  const [view, setView] = useState<InterviewView>();
  const [goal, setGoal] = useState("");
  const [answer, setAnswer] = useState("");
  const [note, setNote] = useState("");
  const [useProfile, setUseProfile] = useState(false);
  const [profile, setProfile] = useState<MemoryDocument>();
  const [excerpt, setExcerpt] = useState<Excerpt>();
  const [profileStatus, setProfileStatus] = useState("");
  const [loadingProfile, setLoadingProfile] = useState(false);
  const [working, setWorking] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>();
  const running = useRef(false);
  const currentSession = useRef("");
  const lastRequest = useRef<{ key: string; requestId: string }>(undefined);
  const heading = useRef<HTMLHeadingElement>(null);
  const stage = view?.stage;

  useEffect(() => {
    if (view) heading.current?.focus();
  }, [view]);

  async function loadProfile() {
    setLoadingProfile(true);
    setProfile(undefined);
    setExcerpt(undefined);
    setProfileStatus("");
    try {
      const saved = await requestWorkspace<MemoryDocument>(principalId, {
        view: "document",
        kind: "profile",
      });
      setProfile(saved);
      setProfileStatus(
        saved.markdown.trim()
          ? ""
          : "There’s no saved Profile text to use yet.",
      );
    } catch {
      setProfileStatus(
        "Couldn’t load the Profile. Try again or start without it.",
      );
    } finally {
      setLoadingProfile(false);
    }
  }

  function selectExcerpt(event: SyntheticEvent<HTMLTextAreaElement>) {
    if (!profile) return;
    const { selectionStart, selectionEnd } = event.currentTarget;
    if (selectionStart === selectionEnd) return;
    const start = markdownOffset(profile.markdown, selectionStart);
    const end = markdownOffset(profile.markdown, selectionEnd);
    const selection = profile.markdown.slice(start, end);
    const parsed = profileChatSelectionSchema.safeParse({
      profileRevision: profile.revision,
      start: start + selection.length - selection.trimStart().length,
      text: selection.trim(),
    });
    setExcerpt(parsed.success ? parsed.data : undefined);
    setProfileStatus(
      parsed.success
        ? ""
        : `Select up to ${personalChatExcerptLimit} characters to share.`,
    );
  }

  async function send(intent: Intent) {
    if (running.current) return;
    const version = view?.version;
    if (intent.operation !== "start" && version === undefined) return;
    currentSession.current ||= crypto.randomUUID();
    const sessionId = currentSession.current;
    const key = JSON.stringify({ intent, version });
    if (lastRequest.current?.key !== key)
      lastRequest.current = { key, requestId: crypto.randomUUID() };
    const { requestId } = lastRequest.current;
    const command =
      intent.operation === "start"
        ? { ...intent, sessionId, requestId }
        : { ...intent, sessionId, requestId, version: version! };
    running.current = true;
    setWorking(true);
    setFeedback(undefined);
    try {
      const next = await requestInterview(principalId, command);
      setView(next);
      setAnswer("");
      if (next.stage.kind === "review") {
        if (intent.operation !== "review_latest") setNote(next.stage.note);
      } else {
        setNote("");
      }
      if (intent.operation === "start") {
        setGoal("");
        setProfile(undefined);
        setExcerpt(undefined);
      }
    } catch (error) {
      const code =
        error instanceof WorkspaceRequestError
          ? error.code
          : "retryable_failure";
      setFeedback(errorFeedback(code, intent));
      if (code === "stale_version" && intent.operation === "start")
        await loadProfile();
    } finally {
      running.current = false;
      setWorking(false);
    }
  }

  function restart() {
    currentSession.current = "";
    lastRequest.current = undefined;
    setView(undefined);
    setFeedback(undefined);
    setUseProfile(false);
    setProfile(undefined);
    setExcerpt(undefined);
    setAnswer("");
    setNote("");
  }

  const alert = feedback && (
    <div className={styles.feedback}>
      <p className={styles.error} role="alert">
        {feedback.message}
      </p>
      {feedback.staleTurn && (
        <button
          className={theme.secondary}
          type="button"
          disabled={working}
          onClick={() => {
            if (feedback.staleTurn)
              void send({ ...feedback.staleTurn, dropProfile: true });
          }}
        >
          Continue without the excerpt
        </button>
      )}
      {feedback.reviewLatest && (
        <button
          className={theme.secondary}
          type="button"
          disabled={working}
          onClick={() => void send({ operation: "review_latest" })}
        >
          Review latest Profile
        </button>
      )}
      {feedback.restart && (
        <button className={theme.secondary} type="button" onClick={restart}>
          Start a new interview
        </button>
      )}
    </div>
  );
  const discard = (
    <button
      className={styles.textButton}
      type="button"
      disabled={working}
      onClick={() => void send({ operation: "discard" })}
    >
      Finish without saving
    </button>
  );

  if (stage?.kind === "done" || stage?.kind === "safety") {
    const saved = stage.kind === "done" ? stage.savedNote : null;
    return (
      <section className={styles.panel}>
        <h2 ref={heading} tabIndex={-1}>
          {stage.kind === "safety"
            ? "Let’s pause the interview"
            : saved
              ? "Note saved to your Profile"
              : "Interview finished"}
        </h2>
        {stage.kind === "safety" && (
          <>
            <p className={styles.hint}>
              If you need help now, you can reach out to someone you trust or
              find immediate support.
            </p>
            <Link className={theme.primary} href="/support-around-you">
              Find support
            </Link>
          </>
        )}
        {saved && (
          <ProfileChatPermission principalId={principalId} candidate={saved} />
        )}
        <Link
          className={stage.kind === "safety" ? theme.secondary : theme.primary}
          href="/dashboard"
        >
          Back to dashboard
        </Link>
      </section>
    );
  }

  if (stage?.kind === "review") {
    return (
      <form
        className={styles.panel}
        onSubmit={(event) => {
          event.preventDefault();
          if (note.trim()) void send({ operation: "save", note: note.trim() });
        }}
      >
        <h2 ref={heading} tabIndex={-1}>
          Review your Profile note
        </h2>
        {stage.oldText !== null && (
          <div>
            <strong>Replace this saved text</strong>
            <blockquote className={styles.excerpt}>{stage.oldText}</blockquote>
          </div>
        )}
        {stage.latestProfile !== undefined && (
          <details className={styles.answers} open>
            <summary>Latest Profile text</summary>
            <pre className={styles.excerpt}>
              {stage.latestProfile || "Your Profile is empty."}
            </pre>
          </details>
        )}
        {stage.correctionUnavailable && (
          <p className={styles.error}>
            The old text no longer has one clear match in your Profile. This
            correction can’t be saved.
          </p>
        )}
        {stage.activeChatGrant && (
          <p className={styles.hint}>
            Saving ends the current permission for Personal Chat to use a
            Profile note.
          </p>
        )}
        <label htmlFor="adaptive-note">
          {stage.oldText !== null ? "New text" : "Add this note"}
        </label>
        <input
          id="adaptive-note"
          className={styles.field}
          autoComplete="off"
          maxLength={interviewNoteLimit}
          readOnly={working}
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
        <details className={styles.answers}>
          <summary>Review my answers</summary>
          <dl>
            {stage.answers.map(({ question, answer }, index) => (
              <div key={index}>
                <dt>{question}</dt>
                <dd>{answer}</dd>
              </div>
            ))}
          </dl>
        </details>
        {alert}
        <div className={styles.actions}>
          <button
            className={theme.primary}
            type="submit"
            disabled={
              working ||
              !note.trim() ||
              stage.correctionUnavailable ||
              feedback?.reviewLatest ||
              feedback?.restart
            }
          >
            {working ? "Working…" : "Save to Profile"}
          </button>
          {discard}
        </div>
      </form>
    );
  }

  if (stage?.kind === "ask") {
    return (
      <form
        className={styles.panel}
        onSubmit={(event) => {
          event.preventDefault();
          if (answer.trim())
            void send({ operation: "answer", answer: answer.trim() });
        }}
      >
        <p className={styles.step}>Question {stage.questionNumber}</p>
        <h2 ref={heading} tabIndex={-1}>
          <label htmlFor="adaptive-answer">{stage.question}</label>
        </h2>
        <textarea
          id="adaptive-answer"
          autoComplete="off"
          maxLength={interviewAnswerLimit}
          readOnly={working}
          value={answer}
          onChange={(event) => setAnswer(event.target.value)}
        />
        {alert}
        <div className={styles.actions}>
          <button
            className={theme.primary}
            type="submit"
            disabled={working || !answer.trim() || feedback?.restart}
          >
            {working ? "Working…" : "Continue"}
          </button>
          <button
            className={theme.secondary}
            type="button"
            disabled={working || feedback?.restart}
            onClick={() => void send({ operation: "skip" })}
          >
            Skip
          </button>
          <button
            className={styles.textButton}
            type="button"
            disabled={working || feedback?.restart}
            onClick={() => void send({ operation: "finish" })}
          >
            End interview
          </button>
          {discard}
        </div>
      </form>
    );
  }

  return (
    <form
      className={styles.panel}
      onSubmit={(event) => {
        event.preventDefault();
        if (!useProfile || excerpt)
          void send({
            operation: "start",
            goal: goal.trim(),
            ...(useProfile && excerpt ? { excerpt } : {}),
          });
      }}
    >
      <h2>What would you like support with?</h2>
      <label htmlFor="adaptive-goal">Focus (optional)</label>
      <input
        id="adaptive-goal"
        className={styles.field}
        autoComplete="off"
        maxLength={interviewGoalLimit}
        readOnly={working}
        value={goal}
        onChange={(event) => setGoal(event.target.value)}
      />
      <p className={styles.hint}>
        AI uses your answers to choose questions. You review any change before
        it’s saved to your Profile.
      </p>
      <label>
        <input
          type="checkbox"
          checked={useProfile}
          disabled={working || loadingProfile}
          onChange={(event) => {
            setUseProfile(event.target.checked);
            setExcerpt(undefined);
            if (event.target.checked) void loadProfile();
          }}
        />{" "}
        Use a saved Profile excerpt
      </label>
      {useProfile && (
        <>
          {loadingProfile && (
            <p className={styles.hint} role="status">
              Loading your Profile…
            </p>
          )}
          {profileStatus && (
            <p className={styles.hint} role="status">
              {profileStatus}
            </p>
          )}
          {!loadingProfile && !profile && (
            <button
              className={theme.secondary}
              type="button"
              disabled={working}
              onClick={() => void loadProfile()}
            >
              Load Profile
            </button>
          )}
          {profile?.markdown.trim() && (
            <>
              <label htmlFor="adaptive-profile">
                Select the text you want to share
              </label>
              <textarea
                id="adaptive-profile"
                readOnly
                value={profile.markdown}
                onSelect={selectExcerpt}
              />
            </>
          )}
          {excerpt && (
            <div>
              <strong>Exact text sent for this interview</strong>
              <blockquote className={styles.excerpt}>{excerpt.text}</blockquote>
            </div>
          )}
        </>
      )}
      {alert}
      <div className={styles.actions}>
        <button
          className={theme.primary}
          type="submit"
          disabled={working || loadingProfile || (useProfile && !excerpt)}
        >
          {working ? "Starting…" : "Start interview"}
        </button>
      </div>
    </form>
  );
}
