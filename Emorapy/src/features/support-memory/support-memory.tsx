"use client";

import {
  type FormEvent,
  type SyntheticEvent,
  useEffect,
  useState,
} from "react";

import {
  caseTitleFromMarkdown,
  caseTitleLimit,
  memoryCharacterLimit,
  type MemoryCatalog,
  type MemoryChange,
  type MemoryDocument,
  type MemoryMutation,
  type MemoryRef,
} from "@/server/domain/support-workspace/contracts";
import { personalChatExcerptLimit } from "@/shared/contracts/personal-chat-excerpt";
import {
  workspaceChatSelectionSchema,
  type WorkspaceChatSelection,
} from "@/shared/contracts/workspace-chat";
import { ProfileChatPermission } from "./profile-chat-permission";
import {
  requestWorkspace,
  WorkspaceRequestError,
} from "./support-workspace-client";
import { WorkspaceChatPermission } from "./workspace-chat-permission";
import styles from "./support-workspace.module.css";

const memoryRef = { kind: "memory" } as const;
const profileRef = { kind: "profile" } as const;
const catalogQuery = { view: "catalog" };
const documentQuery = { view: "document" };
const fileNames = {
  memory: "MEMORY.md",
  profile: "PROFILE.md",
  case: "CASE.md",
};
const placeholders = {
  memory: "What has helped before? What would you like to remember?",
  profile:
    "What would you like to remember about yourself and what matters to you?",
  case: "",
};

function readDocument(principalId: string, ref: MemoryRef) {
  return requestWorkspace<MemoryDocument>(principalId, {
    ...documentQuery,
    ...ref,
  });
}

function savedMarkdownOffset(markdown: string, offset: number) {
  // A textarea represents CRLF as LF. Map its offsets to the saved text.
  for (const match of markdown.matchAll(/\r\n/g)) {
    if (match.index >= offset) break;
    offset += 1;
  }
  return offset;
}

export function SupportMemory({ principalId }: { principalId: string }) {
  const [catalog, setCatalog] = useState<MemoryCatalog>();
  const [document, setDocument] = useState<MemoryDocument>();
  const [draft, setDraft] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [showNewTopic, setShowNewTopic] = useState(false);
  const [pending, setPending] = useState("Loading memory…");
  const [conflict, setConflict] = useState<"document" | "catalog">();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [candidate, setCandidate] = useState<WorkspaceChatSelection>();
  const [selectionError, setSelectionError] = useState("");
  const dirty = document !== undefined && document.markdown !== draft;
  const busy = pending.length > 0;

  useEffect(() => {
    let active = true;
    void Promise.all([
      requestWorkspace<MemoryCatalog>(principalId, catalogQuery),
      readDocument(principalId, memoryRef),
    ])
      .then(
        ([list, file]) => {
          if (!active) return;
          setCatalog(list);
          setDocument(file);
          setDraft(file.markdown);
        },
        () => {
          if (active)
            setError("Memory storage is unavailable. Try loading it again.");
        },
      )
      .finally(() => {
        if (active) setPending("");
      });
    return () => {
      active = false;
    };
  }, [principalId]);

  function begin(status: string) {
    setPending(status);
    setMessage("");
    setError("");
  }

  function selectDocument(file: MemoryDocument) {
    setDocument(file);
    setDraft(file.markdown);
    setCandidate(undefined);
    setSelectionError("");
  }

  function selectExcerpt(event: SyntheticEvent<HTMLTextAreaElement>) {
    if (!document || document.ref.kind === "profile" || dirty) return;
    const { selectionStart, selectionEnd } = event.currentTarget;
    // Clicking the approval button or tabbing to it should keep the preview visible.
    if (selectionStart === selectionEnd) return;

    const markdown = document.markdown;
    const start = savedMarkdownOffset(markdown, selectionStart);
    const end = savedMarkdownOffset(markdown, selectionEnd);
    const selected = markdown.slice(start, end);
    const text = selected.trim();
    const isEntireFile = text.length > 0 && text === markdown.trim();
    const parsed = workspaceChatSelectionSchema.safeParse({
      ref: document.ref,
      documentRevision: document.revision,
      start: start + selected.length - selected.trimStart().length,
      text,
    });
    setCandidate(!isEntireFile && parsed.success ? parsed.data : undefined);
    setSelectionError(
      isEntireFile
        ? "Select part of the file to share an excerpt."
        : text.length > personalChatExcerptLimit
          ? `Select up to ${personalChatExcerptLimit} characters.`
          : "",
    );
  }

  async function reload() {
    begin("Loading memory…");
    try {
      const [list, file] = await Promise.all([
        requestWorkspace<MemoryCatalog>(principalId, catalogQuery),
        readDocument(principalId, memoryRef),
      ]);
      setCatalog(list);
      selectDocument(file);
    } catch {
      setError("Memory storage is unavailable. Try loading it again.");
    } finally {
      setPending("");
    }
  }

  function isSelected(ref: MemoryRef) {
    return (
      document?.ref.kind === ref.kind &&
      (ref.kind !== "case" ||
        (document.ref.kind === "case" && document.ref.id === ref.id))
    );
  }

  async function openDocument(ref: MemoryRef, replaceDraft = false) {
    if (busy || (!replaceDraft && (dirty || isSelected(ref)))) return;
    begin("Loading file…");
    try {
      const file = await readDocument(principalId, ref);
      selectDocument(file);
      if (conflict === "document") setConflict(undefined);
      if (replaceDraft) setMessage("Latest file loaded.");
    } catch {
      setError("Couldn’t open that file. Try again.");
    } finally {
      setPending("");
    }
  }

  async function refreshTopics() {
    begin("Loading topics…");
    try {
      setCatalog(
        await requestWorkspace<MemoryCatalog>(principalId, catalogQuery),
      );
      setConflict(undefined);
      setMessage("Topics refreshed.");
    } catch {
      setError("Couldn’t refresh topics. Try again.");
    } finally {
      setPending("");
    }
  }

  async function change(input: MemoryChange) {
    const creating = input.operation === "create_case";
    begin(creating ? "Creating topic…" : "Saving file…");
    try {
      const result = await requestWorkspace<MemoryMutation>(
        principalId,
        documentQuery,
        input,
      );
      selectDocument(result.document);
      if (result.catalog) setCatalog(result.catalog);
      const ref = result.document.ref;
      if (!creating && ref.kind === "case") {
        setCatalog(
          (list) =>
            list && {
              ...list,
              cases: list.cases.map((item) =>
                item.id === ref.id
                  ? { ...item, title: result.document.title }
                  : item,
              ),
            },
        );
      }
      if (creating) {
        setNewTitle("");
        setShowNewTopic(false);
      }
      setMessage(creating ? "Topic created." : "File saved.");
    } catch (failure) {
      const code =
        failure instanceof WorkspaceRequestError ? failure.code : undefined;
      if (code === "stale_version") {
        setConflict(creating ? "catalog" : "document");
        setError(
          creating
            ? "The topic list changed in another window. Refresh it to continue."
            : "This file changed in another window. Your draft is still here. Copy it before loading the latest file if you want to keep it.",
        );
      } else if (code === "request_too_large") {
        setError(
          creating
            ? "You’ve reached the topic limit."
            : "This file is too long to save.",
        );
      } else {
        setError(
          creating
            ? "Couldn’t confirm the new topic. Try again."
            : "Couldn’t confirm the save. Your draft is still here.",
        );
      }
    } finally {
      setPending("");
    }
  }

  function addTopic(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!catalog || dirty || busy || conflict || !newTitle.trim()) return;
    void change({
      operation: "create_case",
      title: newTitle,
      revision: catalog.revision,
    });
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!document || !dirty || busy || conflict === "document") return;
    if (document.ref.kind === "case" && !caseTitleFromMarkdown(draft)) {
      setMessage("");
      setError(
        "Start the first line with # followed by a topic title of up to 120 characters.",
      );
      return;
    }
    void change({
      operation: "save",
      ref: document.ref,
      revision: document.revision,
      markdown: draft,
    });
  }

  function fileButton(ref: MemoryRef, title: string) {
    return (
      <button
        type="button"
        className={styles.fileButton}
        aria-current={isSelected(ref) ? "true" : undefined}
        disabled={busy || (dirty && !isSelected(ref))}
        onClick={() => void openDocument(ref)}
      >
        {title}
      </button>
    );
  }

  return (
    <div className={styles.surface}>
      {catalog && document && (
        <div className={styles.memory}>
          <aside className={styles.rail} aria-label="Memory files">
            <ul className={styles.files}>
              <li>{fileButton(memoryRef, "Long-term memory")}</li>
              <li>{fileButton(profileRef, "Profile")}</li>
            </ul>
            <div className={styles.railHeader}>
              <h2>Topics</h2>
              <button
                type="button"
                className={styles.textButton}
                aria-expanded={showNewTopic}
                disabled={busy || dirty}
                onClick={() => setShowNewTopic(!showNewTopic)}
              >
                {showNewTopic ? "Cancel" : "New topic"}
              </button>
            </div>
            {showNewTopic && (
              <form className={styles.inlineForm} onSubmit={addTopic}>
                <label
                  htmlFor="support-case-title"
                  className={styles.fieldLabel}
                >
                  Topic title
                </label>
                <input
                  className={styles.field}
                  id="support-case-title"
                  value={newTitle}
                  onChange={(event) => setNewTitle(event.target.value)}
                  maxLength={caseTitleLimit}
                  autoComplete="off"
                  spellCheck={false}
                  required
                />
                <button
                  type="submit"
                  className={styles.secondary}
                  disabled={
                    busy || dirty || Boolean(conflict) || !newTitle.trim()
                  }
                >
                  Create topic
                </button>
              </form>
            )}
            {catalog.cases.length ? (
              <ul className={styles.files} aria-label="Topics">
                {catalog.cases.map((entry) => (
                  <li key={entry.id}>
                    {fileButton({ kind: "case", id: entry.id }, entry.title)}
                  </li>
                ))}
              </ul>
            ) : (
              <p className={styles.empty}>No topics yet.</p>
            )}
          </aside>

          <form className={styles.editor} onSubmit={save}>
            <div>
              <h2 className={styles.documentTitle} id="support-memory-document">
                {document.title}
              </h2>
              <p className={styles.fileName}>{fileNames[document.ref.kind]}</p>
            </div>
            <textarea
              className={styles.markdown}
              aria-labelledby="support-memory-document"
              aria-describedby={dirty ? "support-memory-dirty" : undefined}
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                setCandidate(undefined);
                setSelectionError("");
              }}
              onSelect={selectExcerpt}
              maxLength={memoryCharacterLimit}
              placeholder={placeholders[document.ref.kind]}
              readOnly={busy}
              autoComplete="off"
              spellCheck={false}
            />
            <div className={styles.editorActions}>
              <button
                className={styles.primary}
                type="submit"
                disabled={busy || !dirty || conflict === "document"}
              >
                Save changes
              </button>
              {conflict === "document" ? (
                <button
                  className={styles.secondary}
                  type="button"
                  disabled={busy}
                  onClick={() => void openDocument(document.ref, true)}
                >
                  Discard draft and load latest
                </button>
              ) : (
                dirty && (
                  <button
                    className={styles.secondary}
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setDraft(document.markdown);
                      setError("");
                      setMessage("Changes discarded.");
                    }}
                  >
                    Discard changes
                  </button>
                )
              )}
            </div>
            {dirty && (
              <p className={styles.hint} id="support-memory-dirty">
                Save or discard your changes to switch files.
              </p>
            )}
            {document.ref.kind === "profile" ? (
              <ProfileChatPermission
                key={`${principalId}:${document.revision}`}
                principalId={principalId}
                disabled={busy}
              />
            ) : (
              <WorkspaceChatPermission
                key={`${principalId}:${document.ref.kind === "case" ? document.ref.id : "memory"}:${document.revision}`}
                principalId={principalId}
                candidate={candidate}
                selectionError={selectionError}
                disabled={busy}
                dirty={dirty}
              />
            )}
          </form>
        </div>
      )}
      <div className={styles.feedback}>
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
        {!catalog && !busy && (
          <button
            type="button"
            className={styles.secondary}
            onClick={() => void reload()}
          >
            Try again
          </button>
        )}
        {conflict === "catalog" && (
          <button
            type="button"
            className={styles.secondary}
            disabled={busy}
            onClick={() => void refreshTopics()}
          >
            Refresh topics
          </button>
        )}
        <p className={styles.status} role="status">
          {pending || message}
        </p>
      </div>
    </div>
  );
}
