"use client";

import { useEffect, useState } from "react";

import type {
  ProfileChatChange,
  ProfileChatSelection,
  ProfileChatSetting,
} from "@/shared/contracts/profile-chat";

import { requestWorkspace } from "./support-workspace-client";
import styles from "./support-workspace.module.css";

const query = { view: "profile-chat" };

export function ProfileChatPermission({
  principalId,
  candidate,
  disabled = false,
}: {
  principalId: string;
  candidate?: ProfileChatSelection;
  disabled?: boolean;
}) {
  const [permission, setPermission] = useState<ProfileChatSetting>();
  const [working, setWorking] = useState(true);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let active = true;
    void requestWorkspace<ProfileChatSetting>(principalId, query)
      .then(
        (value) => {
          if (active) setPermission(value);
        },
        () => {
          if (active) setPermission(undefined);
        },
      )
      .finally(() => {
        if (active) setWorking(false);
      });
    return () => {
      active = false;
    };
  }, [principalId, refresh]);

  async function change(input: ProfileChatChange) {
    setWorking(true);
    try {
      setPermission(
        await requestWorkspace<ProfileChatSetting>(principalId, query, input),
      );
    } catch {
      setPermission(undefined);
    } finally {
      setWorking(false);
    }
  }

  const approved = permission?.selection;
  const canAllow =
    candidate &&
    permission?.chatAvailable &&
    permission?.profileRevision === candidate.profileRevision &&
    (candidate.start !== approved?.start || candidate.text !== approved?.text);

  return (
    <section
      className={styles.profileChat}
      aria-label="Profile note for Personal Chat"
    >
      <h3 className={styles.documentTitle}>Profile note for Personal Chat</h3>
      <p className={styles.hint} role="status">
        {working
          ? "Checking Chat permission…"
          : !permission
            ? "Couldn’t verify Chat permission. Refresh to see the current setting."
            : permission.chatAvailable
              ? approved
                ? "Personal Chat can use this note in future replies. Saving a Profile edit stops future sharing of this note."
                : "Personal Chat has no permission to use a Profile note."
              : "Profile notes are unavailable in Personal Chat on this setup."}
      </p>
      {!working && !permission && (
        <button
          className={styles.secondary}
          type="button"
          disabled={disabled}
          onClick={() => {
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
            Stop using this note
          </button>
        </>
      )}
      {canAllow && candidate && permission && (
        <>
          <p className={styles.hint}>
            Allow Personal Chat to use only the note below as background for
            future replies.
          </p>
          <blockquote className={styles.notePreview}>
            {candidate.text}
          </blockquote>
          <button
            className={styles.secondary}
            type="button"
            disabled={disabled || working}
            onClick={() =>
              void change({
                operation: "allow",
                revision: permission.revision,
                selection: candidate,
              })
            }
          >
            {approved
              ? "Use this note instead"
              : "Allow Personal Chat to use this note"}
          </button>
        </>
      )}
      {!working &&
        candidate &&
        permission &&
        candidate.profileRevision !== permission.profileRevision && (
          <p className={styles.hint}>
            Your Profile changed after this note was saved. Save a new Interview
            note to enable it for Chat.
          </p>
        )}
    </section>
  );
}
