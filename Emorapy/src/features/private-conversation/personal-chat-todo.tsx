"use client";

import { useRef, useState } from "react";

import {
  requestWorkspace,
  WorkspaceRequestError,
} from "@/features/support-memory/support-workspace-client";
import type { z } from "zod";
import {
  type PersonalTodoAction,
  type personalTodoReplySelectionSchema,
} from "@/shared/contracts/personal-chat-todo";

import styles from "./private-conversation.module.css";

export function PersonalChatTodo({
  action,
  principalId,
  reply,
  canRespond,
  requestSuggestion,
  focusComposer,
}: Readonly<{
  action: PersonalTodoAction;
  principalId: string;
  reply: z.infer<typeof personalTodoReplySelectionSchema>;
  canRespond: boolean;
  requestSuggestion: () => void;
  focusComposer: () => void;
}>) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<"saved" | "dismissed" | "unavailable">();
  const [error, setError] = useState("");
  const pending = useRef(false);

  async function decide(operation: "save" | "dismiss") {
    if (!canRespond || pending.current) return;
    if (operation === "save" && action.kind !== "suggestion") return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const decision =
        operation === "save" && action.kind === "suggestion"
          ? { operation, workspaceRevision: action.workspaceRevision }
          : { operation: "dismiss" };
      const response = await requestWorkspace<{
        status: "saved" | "dismissed";
      }>(principalId, { view: "chat-todo" }, { reply, decision });
      setResult(response.status);
      focusComposer();
    } catch (failure) {
      const code =
        failure instanceof WorkspaceRequestError ? failure.code : null;
      if (code === "not_found" || code === "stale_version") {
        setResult("unavailable");
        focusComposer();
      } else if (code === "request_too_large") {
        setError("Your To-do list is full.");
      } else {
        setError("Couldn’t confirm your choice. Try again.");
      }
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  if (result === "dismissed") return null;
  if (result) {
    return (
      <p className={styles.chatModule} role="status">
        {result === "saved"
          ? "Saved to To-do."
          : "This suggestion is no longer available."}
      </p>
    );
  }

  return (
    <div className={styles.chatModule}>
      {action.kind === "suggestion" && <p>{action.title}</p>}
      <div
        className={styles.chatModuleChoices}
        role="group"
        aria-label={
          action.kind === "invite" ? "Activity suggestion" : "To-do suggestion"
        }
      >
        <button
          type="button"
          disabled={!canRespond || busy}
          onClick={() =>
            action.kind === "invite" ? requestSuggestion() : void decide("save")
          }
        >
          {action.kind === "invite" ? "Suggest an activity" : "Save to To-do"}
        </button>
        <button
          type="button"
          disabled={!canRespond || busy}
          onClick={() => void decide("dismiss")}
        >
          {action.kind === "invite" ? "No thanks" : "Dismiss"}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
