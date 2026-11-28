"use client";

import { useEffect, useState } from "react";

import { personalChatExcerptLimit } from "@/shared/contracts/personal-chat-excerpt";
import {
  sameWorkspaceChatRef,
  type WorkspaceChatChange,
  type WorkspaceChatSelection,
  type WorkspaceChatSetting,
} from "@/shared/contracts/workspace-chat";

import {
  requestWorkspace,
  WorkspaceRequestError,
} from "./support-workspace-client";
import styles from "./support-workspace.module.css";

const query = { view: "workspace-chat" };

export function WorkspaceChatPermission({
  principalId,
  candidate,
  selectionError,
  disabled,
  dirty,
}: {
  principalId: string;
  candidate: WorkspaceChatSelection | undefined;
  selectionError: string;
  disabled: boolean;
  dirty: boolean;
}) {
  const [permission, setPermission] = useState<WorkspaceChatSetting>();
  const [working, setWorking] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void requestWorkspace<WorkspaceChatSetting>(principalId, query)
      .then(
        (value) => {
          if (active) setPermission(value);
        },
        () => {
          if (active) setError("Couldn’t check Chat permission.");
        },
      )
      .finally(() => {
        if (active) setWorking(false);
      });
    return () => {
      active = false;
    };
  }, [principalId, refresh]);

  async function change(input: WorkspaceChatChange) {
    setWorking(true);
    setError("");
    try {
      setPermission(
        await requestWorkspace<WorkspaceChatSetting>(principalId, query, input),
      );
    } catch (failure) {
      setPermission(undefined);
      setError(
        failure instanceof WorkspaceRequestError &&
          failure.code === "stale_version"
          ? "The file or permission changed. Load the latest file if needed and select the excerpt again."
          : "Couldn’t confirm the permission change.",
      );
    } finally {
      setWorking(false);
    }
  }

  const approved = permission?.selection;
  const sameExcerpt =
    approved &&
    candidate &&
    sameWorkspaceChatRef(approved.ref, candidate.ref) &&
    approved.documentRevision === candidate.documentRevision &&
    approved.start === candidate.start &&
    approved.text === candidate.text;
  const preview = !dirty && !sameExcerpt ? candidate : undefined;

  return (
    <section
      className={styles.profileChat}
      aria-labelledby="workspace-chat-heading"
    >
      <h3 className={styles.documentTitle} id="workspace-chat-heading">
        Excerpt for Personal Chat
      </h3>
      <p className={styles.hint} role="status">
        {working
          ? "Checking Chat permission…"
          : permission?.chatAvailable
            ? approved
              ? `Personal Chat can use one excerpt from ${approved.title}. Editing that file stops future use of the excerpt.`
              : "Personal Chat has no permission to use a Memory or topic excerpt."
            : permission
              ? "Memory and topic excerpts are unavailable in Personal Chat on this setup."
              : ""}
      </p>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      {!working && !permission && (
        <button
          className={styles.secondary}
          type="button"
          disabled={disabled}
          onClick={() => {
            setError("");
            setWorking(true);
            setRefresh((value) => value + 1);
          }}
        >
          Refresh Chat permission
        </button>
      )}
      {approved && permission && (
        <>
          <blockquote className={styles.notePreview}>
            {approved.text}
          </blockquote>
          <button
            className={styles.secondary}
            type="button"
            disabled={disabled || working}
            onClick={() =>
              void change({
                operation: "revoke",
                revision: permission.revision,
              })
            }
          >
            Stop using this excerpt
          </button>
        </>
      )}
      {permission?.chatAvailable &&
        (preview ? (
          <>
            <p className={styles.hint}>
              Review the selected text before allowing Personal Chat to use it
              in future replies.
            </p>
            <blockquote className={styles.notePreview}>
              {preview.text}
            </blockquote>
            <button
              className={styles.secondary}
              type="button"
              disabled={disabled || working}
              onClick={() =>
                void change({
                  operation: "allow",
                  revision: permission.revision,
                  selection: preview,
                })
              }
            >
              {approved
                ? "Use this excerpt instead"
                : "Allow Personal Chat to use this excerpt"}
            </button>
          </>
        ) : (
          <p className={styles.hint} role="status">
            {dirty
              ? "Save your changes before selecting an excerpt."
              : selectionError ||
                `Select up to ${personalChatExcerptLimit} characters in the saved file to preview an excerpt.`}
          </p>
        ))}
    </section>
  );
}
