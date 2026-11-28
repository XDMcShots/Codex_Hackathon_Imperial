"use client";

import { type FormEvent, useEffect, useState } from "react";

import {
  requestWorkspace,
  WorkspaceRequestError,
} from "@/features/support-memory/support-workspace-client";
import styles from "@/features/support-memory/support-workspace.module.css";
import {
  taskTitleLimit,
  type TodoChange,
  type TodoSnapshot,
} from "@/server/domain/support-workspace/contracts";

const query = { view: "todo" };

export function SupportTodo({ principalId }: { principalId: string }) {
  const [snapshot, setSnapshot] = useState<TodoSnapshot>();
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(true);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void requestWorkspace<TodoSnapshot>(principalId, query)
      .then(
        (result) => {
          if (active) setSnapshot(result);
        },
        () => {
          if (active)
            setError(
              "To-do storage is unavailable. Try loading the list again.",
            );
        },
      )
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [principalId]);

  async function reload() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      setSnapshot(await requestWorkspace<TodoSnapshot>(principalId, query));
      setNeedsRefresh(false);
      setMessage("List refreshed.");
    } catch {
      setError("To-do storage is unavailable. Try loading the list again.");
    } finally {
      setBusy(false);
    }
  }

  async function change(input: TodoChange, success: string) {
    if (!snapshot || busy || needsRefresh) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      setSnapshot(
        await requestWorkspace<TodoSnapshot>(principalId, query, input),
      );
      if (input.operation === "add") setTitle("");
      setMessage(success);
    } catch (failure) {
      const code =
        failure instanceof WorkspaceRequestError ? failure.code : undefined;
      if (code === "stale_version" || code === "not_found") {
        setNeedsRefresh(true);
        setError("The list changed in another window. Refresh it to continue.");
      } else if (code === "request_too_large") {
        setError("Your list is full. Delete a task before adding another.");
      } else {
        setError("Couldn’t confirm the change. Try again.");
      }
    } finally {
      setBusy(false);
    }
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (snapshot && title.trim()) {
      void change(
        { operation: "add", title, revision: snapshot.revision },
        "Task added.",
      );
    }
  }

  return (
    <div className={`${styles.surface} ${styles.todo}`}>
      {snapshot && (
        <>
          <form className={styles.inlineForm} onSubmit={add}>
            <label htmlFor="support-task-title" className={styles.fieldLabel}>
              New task
            </label>
            <div className={styles.formRow}>
              <input
                className={styles.field}
                id="support-task-title"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                maxLength={taskTitleLimit}
                autoComplete="off"
                spellCheck={false}
                required
              />
              <button
                className={styles.primary}
                type="submit"
                disabled={busy || needsRefresh || !title.trim()}
              >
                Add task
              </button>
            </div>
          </form>
          {snapshot.items.length ? (
            <ul className={styles.tasks} aria-label="Tasks">
              {snapshot.items.map((item) => (
                <li className={styles.task} key={item.id}>
                  <label className={styles.taskLabel}>
                    <input
                      className={styles.check}
                      type="checkbox"
                      checked={item.completed}
                      disabled={busy || needsRefresh}
                      onChange={() =>
                        void change(
                          {
                            operation: "complete",
                            id: item.id,
                            completed: !item.completed,
                            revision: snapshot.revision,
                          },
                          item.completed
                            ? "Task marked incomplete."
                            : "Task completed.",
                        )
                      }
                    />
                    <span className={item.completed ? styles.done : undefined}>
                      {item.title}
                    </span>
                  </label>
                  <button
                    type="button"
                    className={styles.textButton}
                    disabled={busy || needsRefresh}
                    aria-label={`Delete ${item.title}`}
                    onClick={() =>
                      void change(
                        {
                          operation: "delete",
                          id: item.id,
                          revision: snapshot.revision,
                        },
                        "Task deleted.",
                      )
                    }
                  >
                    Delete
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.empty}>No tasks yet.</p>
          )}
        </>
      )}
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      {((!snapshot && !busy) || needsRefresh) && (
        <button
          type="button"
          className={styles.secondary}
          disabled={busy}
          onClick={() => void reload()}
        >
          Refresh list
        </button>
      )}
      <p className={styles.status} role="status">
        {busy ? (snapshot ? "Updating list…" : "Loading tasks…") : message}
      </p>
    </div>
  );
}
