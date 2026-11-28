"use client";

import Link from "next/link";
import { type FormEvent, useEffect, useRef, useState } from "react";

import theme from "@/features/mental-support/mental-support.module.css";
import { ProfileChatPermission } from "@/features/support-memory/profile-chat-permission";
import {
  requestWorkspace,
  WorkspaceRequestError,
} from "@/features/support-memory/support-workspace-client";
import type {
  MemoryDocument,
  MemoryMutation,
} from "@/server/domain/support-workspace/contracts";
import {
  profileChatNoteLimit,
  type ProfileChatSelection,
} from "@/shared/contracts/profile-chat";

import {
  advanceInterview,
  buildInterviewProfileChange,
  interviewProfileRef,
  interviewQuestions,
  type InterviewScreen,
} from "./interview-flow";
import styles from "./personal-interview.module.css";

const noteLimit = profileChatNoteLimit;
const documentQuery = { view: "document" };

export function PersonalInterview({ principalId }: { principalId: string }) {
  const [screen, setScreen] = useState<InterviewScreen>({
    type: "questions",
    answers: [],
  });
  const [response, setResponse] = useState("");
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [savedNote, setSavedNote] = useState<ProfileChatSelection>();
  const [lastWrite, setLastWrite] = useState<{
    note: string;
    markdown: string;
  } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const step = screen.type === "questions" ? screen.answers.length : 0;

  useEffect(() => {
    if (screen.type !== "questions" || step > 0) heading.current?.focus();
  }, [screen.type, step]);

  function finish(selection?: ProfileChatSelection) {
    setResponse("");
    setDraft("");
    setError("");
    setLastWrite(null);
    setSavedNote(selection);
    setScreen({ type: "done", saved: selection !== undefined });
  }

  function advance(answer: string) {
    if (screen.type !== "questions") return;
    const next = advanceInterview(screen.answers, answer);
    setResponse("");
    if (next.type === "review") setDraft(next.suggestedNote);
    setScreen(next);
  }

  async function saveNote(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const note = draft.trim();
    if (saving || !note) return;

    setSaving(true);
    setError("");

    try {
      const profile = await requestWorkspace<MemoryDocument>(principalId, {
        ...documentQuery,
        ...interviewProfileRef,
      });
      if (
        lastWrite?.note === note &&
        (profile.markdown === lastWrite.markdown ||
          profile.markdown.startsWith(`${lastWrite.markdown}\n`))
      ) {
        finish({
          profileRevision: profile.revision,
          start: lastWrite.markdown.length - note.length - 1,
          text: note,
        });
        return;
      }

      const change = buildInterviewProfileChange(profile, note);
      if (!change) {
        setError("Your Profile is nearly full. Try a shorter note.");
        return;
      }

      setLastWrite({ note, markdown: change.markdown });
      const saved = await requestWorkspace<MemoryMutation>(
        principalId,
        documentQuery,
        change,
      );
      finish({
        profileRevision: saved.document.revision,
        start: change.markdown.length - note.length - 1,
        text: note,
      });
    } catch (failure) {
      if (
        failure instanceof WorkspaceRequestError &&
        failure.code === "stale_version"
      ) {
        setLastWrite(null);
        setError(
          "Your Profile changed while saving. Your note is here. Try saving again.",
        );
      } else {
        setError(
          "Couldn’t confirm the save. Your note is here if you want to try again.",
        );
      }
    } finally {
      setSaving(false);
    }
  }

  if (screen.type === "done") {
    return (
      <section className={styles.panel} aria-labelledby="interview-done">
        <h2 id="interview-done" ref={heading} tabIndex={-1}>
          {screen.saved ? "Note saved to your Profile" : "Interview finished"}
        </h2>
        {savedNote && (
          <ProfileChatPermission
            principalId={principalId}
            candidate={savedNote}
          />
        )}
        <Link className={theme.primary} href="/dashboard">
          Back to dashboard
        </Link>
      </section>
    );
  }

  if (screen.type === "review") {
    return (
      <form className={styles.panel} onSubmit={saveNote}>
        <h2 ref={heading} tabIndex={-1}>
          <label htmlFor="profile-note">Review your Profile note</label>
        </h2>
        <p id="profile-note-hint" className={styles.hint}>
          Only the note below will be added to your Profile if you save it.
        </p>
        <textarea
          id="profile-note"
          aria-describedby="profile-note-hint"
          autoComplete="off"
          spellCheck={false}
          maxLength={noteLimit}
          readOnly={saving}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <details className={styles.answers}>
          <summary>Review my answers</summary>
          <dl>
            {screen.answers.map((answer, index) =>
              answer ? (
                <div key={interviewQuestions[index]}>
                  <dt>{interviewQuestions[index]}</dt>
                  <dd>{answer}</dd>
                </div>
              ) : null,
            )}
          </dl>
        </details>
        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}
        <div className={styles.actions}>
          <button
            className={theme.primary}
            type="submit"
            disabled={saving || !draft.trim()}
          >
            {saving ? "Saving…" : "Save to Profile"}
          </button>
          <button
            className={styles.textButton}
            type="button"
            disabled={saving}
            onClick={() => finish()}
          >
            {lastWrite ? "End interview" : "Finish without saving"}
          </button>
        </div>
      </form>
    );
  }

  return (
    <>
      <p className={styles.intro}>
        Your answers stay on this page. You can choose what to save later.
      </p>
      <form
        className={styles.panel}
        onSubmit={(event) => {
          event.preventDefault();
          if (response.trim()) advance(response.trim());
        }}
      >
        <p className={styles.step}>
          Question {step + 1} of {interviewQuestions.length}
        </p>
        <h2 ref={heading} tabIndex={-1}>
          <label htmlFor="interview-answer">{interviewQuestions[step]}</label>
        </h2>
        <textarea
          id="interview-answer"
          autoComplete="off"
          spellCheck={false}
          maxLength={noteLimit}
          value={response}
          onChange={(event) => setResponse(event.target.value)}
        />
        <div className={styles.actions}>
          <button
            className={theme.primary}
            type="submit"
            disabled={!response.trim()}
          >
            Continue
          </button>
          <button
            className={theme.secondary}
            type="button"
            onClick={() => advance("")}
          >
            Skip
          </button>
          <button
            className={`${styles.textButton} ${styles.end}`}
            type="button"
            onClick={() => finish()}
          >
            End interview
          </button>
        </div>
      </form>
    </>
  );
}
