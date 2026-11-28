"use client";

import { Plus } from "@phosphor-icons/react";
import {
  type FormEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import {
  requestWorkspace,
  WorkspaceRequestError,
} from "@/features/support-memory/support-workspace-client";
import workspace from "@/features/support-memory/support-workspace.module.css";
import {
  taskDescriptionLimit,
  taskTitleLimit,
  type SupportTask,
  type TodoChange,
  type TodoSnapshot,
} from "@/server/domain/support-workspace/contracts";

import styles from "./support-todo.module.css";
import { formatTaskDate, TodoCalendar } from "./todo-calendar";

const query = { view: "todo" };

type Draft = {
  id?: string;
  title: string;
  description: string;
  date: string;
  time: string;
};

export function SupportTodo({ principalId }: { principalId: string }) {
  const [snapshot, setSnapshot] = useState<TodoSnapshot>();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const editorOpener = useRef<HTMLButtonElement>(null);
  const newTaskButton = useRef<HTMLButtonElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const restoreListFocus = useRef(false);
  const editorOpen = draft !== null;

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

  useLayoutEffect(() => {
    if (editorOpen) {
      nameInput.current?.focus();
    } else if (editorOpener.current) {
      const opener = editorOpener.current;
      (opener.isConnected && !opener.disabled
        ? opener
        : newTaskButton.current
      )?.focus();
      editorOpener.current = null;
    }
  }, [editorOpen]);

  useLayoutEffect(() => {
    if (selectedDate === null && restoreListFocus.current) {
      listHeading.current?.focus();
      restoreListFocus.current = false;
    }
  }, [selectedDate]);

  async function reload() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      setSnapshot(await requestWorkspace<TodoSnapshot>(principalId, query));
      setNeedsRefresh(false);
      if (draft?.id) {
        setDraft(null);
        setMessage("List refreshed. Reopen the task to edit it.");
      } else {
        setMessage("List refreshed.");
      }
    } catch {
      setError("To-do storage is unavailable. Try loading the list again.");
    } finally {
      setBusy(false);
    }
  }

  async function change(input: TodoChange, success: string) {
    if (!snapshot || busy || needsRefresh) return false;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      setSnapshot(
        await requestWorkspace<TodoSnapshot>(principalId, query, input),
      );
      setMessage(success);
      return true;
    } catch (failure) {
      const code =
        failure instanceof WorkspaceRequestError ? failure.code : undefined;
      if (code === "stale_version" || code === "not_found") {
        setNeedsRefresh(true);
        setError("The list changed in another window. Refresh it to continue.");
      } else if (code === "request_too_large") {
        setError("Your list is full. Delete a task before adding another.");
      } else if (code === "invalid_request") {
        setError("Check the task name, description, date and time.");
      } else {
        setError("Couldn’t confirm the change. Try again.");
      }
      return false;
    } finally {
      setBusy(false);
    }
  }

  function openEditor(opener: HTMLButtonElement, task?: SupportTask) {
    editorOpener.current = opener;
    setError("");
    setMessage("");
    setDraft({
      ...(task && { id: task.id }),
      title: task?.title ?? "",
      description: task?.description ?? "",
      date: task ? (task.date ?? "") : (selectedDate ?? ""),
      time: task?.time ?? "",
    });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!snapshot || !draft?.title.trim()) return;
    const fields = {
      title: draft.title,
      description: draft.description || undefined,
      date: draft.date || undefined,
      time: draft.time || undefined,
      revision: snapshot.revision,
    };
    const saved = await change(
      draft.id
        ? { ...fields, operation: "edit", id: draft.id }
        : { ...fields, operation: "add" },
      draft.id ? "Task updated." : "Task added.",
    );
    if (saved) {
      setDraft(null);
      setSelectedDate((current) => (current === fields.date ? current : null));
    }
  }

  const readOnly = busy || needsRefresh;
  const visibleTasks = snapshot?.items.filter(
    (item) => !selectedDate || item.date === selectedDate,
  );

  return (
    <div className={styles.todo}>
      {snapshot && (
        <TodoCalendar
          items={snapshot.items}
          selectedDate={selectedDate}
          onSelect={setSelectedDate}
        />
      )}
      <section
        className={`${workspace.surface} ${styles.list}`}
        aria-labelledby="support-todo-list"
      >
        <div className={styles.listHeader}>
          <div>
            <h2
              className={styles.listTitle}
              id="support-todo-list"
              ref={listHeading}
              tabIndex={-1}
              aria-live="polite"
            >
              {selectedDate ? formatTaskDate(selectedDate) : "All tasks"}
            </h2>
            {selectedDate && (
              <button
                type="button"
                className={styles.allTasks}
                onClick={() => {
                  restoreListFocus.current = true;
                  setSelectedDate(null);
                }}
              >
                Show all tasks
              </button>
            )}
          </div>
          {snapshot && (
            <button
              type="button"
              className={`${workspace.primary} ${styles.newTask}`}
              ref={newTaskButton}
              disabled={readOnly || editorOpen}
              onClick={(event) => openEditor(event.currentTarget)}
            >
              <Plus size={17} weight="bold" aria-hidden="true" />
              New task
            </button>
          )}
        </div>
        {draft && (
          <form
            className={styles.editor}
            aria-labelledby="support-todo-editor"
            onSubmit={(event) => void save(event)}
          >
            <h3 id="support-todo-editor">
              {draft.id ? "Edit task" : "New task"}
            </h3>
            <label className={styles.fieldLabel}>
              <span>Name</span>
              <input
                className={workspace.field}
                ref={nameInput}
                value={draft.title}
                onChange={(event) =>
                  setDraft({ ...draft, title: event.target.value })
                }
                maxLength={taskTitleLimit}
                autoComplete="off"
                readOnly={readOnly}
                required
              />
            </label>
            <label className={styles.fieldLabel}>
              <span>
                Description <small>(optional)</small>
              </span>
              <textarea
                className={workspace.field}
                value={draft.description}
                onChange={(event) =>
                  setDraft({ ...draft, description: event.target.value })
                }
                maxLength={taskDescriptionLimit}
                readOnly={readOnly}
                rows={3}
              />
            </label>
            <div className={styles.scheduleFields}>
              <label className={styles.fieldLabel}>
                <span>
                  Date <small>(optional)</small>
                </span>
                <input
                  className={workspace.field}
                  type="date"
                  min="0001-01-01"
                  max="9999-12-31"
                  value={draft.date}
                  onChange={(event) =>
                    setDraft({ ...draft, date: event.target.value })
                  }
                  readOnly={readOnly}
                />
              </label>
              <label className={styles.fieldLabel}>
                <span>
                  Time <small>(optional)</small>
                </span>
                <input
                  className={workspace.field}
                  type="time"
                  value={draft.time}
                  onChange={(event) =>
                    setDraft({ ...draft, time: event.target.value })
                  }
                  readOnly={readOnly}
                />
              </label>
            </div>
            <div className={workspace.editorActions}>
              <button
                className={workspace.primary}
                type="submit"
                disabled={readOnly || !draft.title.trim()}
              >
                {draft.id ? "Save changes" : "Add task"}
              </button>
              <button
                className={workspace.secondary}
                type="button"
                disabled={busy}
                onClick={() => {
                  setDraft(null);
                  if (!needsRefresh) setError("");
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        )}
        {snapshot && visibleTasks?.length ? (
          <ul className={styles.tasks} aria-label="Tasks">
            {visibleTasks.map((item) => (
              <li className={styles.task} key={item.id}>
                <div className={styles.taskContent}>
                  <label className={styles.taskLabel}>
                    <input
                      className={styles.check}
                      type="checkbox"
                      checked={item.completed}
                      disabled={readOnly || editorOpen}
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
                  {item.description && (
                    <p className={styles.description}>{item.description}</p>
                  )}
                  <div className={styles.taskSchedule}>
                    {item.date ? (
                      <time dateTime={item.date}>
                        {formatTaskDate(item.date)}
                      </time>
                    ) : (
                      <span>No date</span>
                    )}
                    {item.time && <time dateTime={item.time}>{item.time}</time>}
                  </div>
                </div>
                <div className={styles.taskActions}>
                  <button
                    type="button"
                    className={workspace.textButton}
                    disabled={readOnly || editorOpen}
                    aria-label={`Edit ${item.title}`}
                    onClick={(event) => openEditor(event.currentTarget, item)}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className={workspace.textButton}
                    disabled={readOnly || editorOpen}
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
                </div>
              </li>
            ))}
          </ul>
        ) : snapshot ? (
          <p className={workspace.empty}>
            {selectedDate ? "No tasks on this date." : "No tasks yet."}
          </p>
        ) : null}
        {error && (
          <p className={workspace.error} role="alert">
            {error}
          </p>
        )}
        {((!snapshot && !busy) || needsRefresh) && (
          <button
            type="button"
            className={workspace.secondary}
            disabled={busy}
            onClick={() => void reload()}
          >
            Refresh list
          </button>
        )}
        <p className={styles.status} role="status">
          {busy ? (snapshot ? "Updating list…" : "Loading tasks…") : message}
        </p>
      </section>
    </div>
  );
}
