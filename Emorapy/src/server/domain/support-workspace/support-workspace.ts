import { createHash, randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

import type { CurrentPrincipal } from "@/server/auth/current-principal-contract";
import { ApplicationError } from "@/shared/contracts/application-error";
import type { CompanionPreference } from "@/shared/contracts/companion";
import {
  personalChatExcerptLengthSchema,
  personalChatExcerptStartSchema,
} from "@/shared/contracts/personal-chat-excerpt";
import {
  profileChatChangeSchema,
  profileChatRevisionSchema,
  profileChatSelectionSchema,
  type ProfileChatPermission,
} from "@/shared/contracts/profile-chat";
import {
  sameWorkspaceChatRef,
  workspaceChatChangeSchema,
  workspaceChatSelectionSchema,
  type WorkspaceChatPermission,
} from "@/shared/contracts/workspace-chat";

import {
  caseTitleFromMarkdown,
  companionChangeSchema,
  companionPetSchema,
  memoryChangeSchema,
  memoryRefSchema,
  taskDetailsSchema,
  taskSchema,
  todoChangeSchema,
  type MemoryCatalog,
  type MemoryChange,
  type MemoryDocument,
  type MemoryMutation,
  type MemoryRef,
  type SupportTask,
  type TodoChange,
  type TodoSnapshot,
} from "./contracts";
import {
  checkDirectory,
  getStorageRoot,
  readPrivateMarkdown,
  replacePrivateMarkdown,
  withWriteLock,
} from "./markdown-files";

const maxTasks = 100;
// This allows 100 maximum-length UTF-8 tasks with Base64-encoded details.
const maxTodoFileBytes = 512 * 1024;
const todoFile = "TODO.md";
const todoWriteMarker = /^<!-- todo-write:[a-f0-9-]{36} -->\n/u;
const maxCases = 40;
const caseIdSchema = z.uuidv4();
const companionFilename = "COMPANION.md";
const profileRef = { kind: "profile" } as const;
const profileChatFilename = "PROFILE-CHAT.md";
const profileChatHeading = "# Personal Chat Profile permission\n\n";
const workspaceChatFilename = "WORKSPACE-CHAT.md";
const workspaceChatHeading = "# Personal Chat workspace permission\n\n";
const storedProfileChatPermissionSchema = z.strictObject({
  id: z.uuidv4(),
  selection: z
    .strictObject({
      profileRevision: profileChatRevisionSchema,
      start: personalChatExcerptStartSchema,
      length: personalChatExcerptLengthSchema,
    })
    .nullable(),
});
type StoredProfileChatPermission = z.infer<
  typeof storedProfileChatPermissionSchema
>;

const storedWorkspaceChatPermissionSchema = z.strictObject({
  id: z.uuidv4(),
  selection: workspaceChatSelectionSchema
    .omit({ text: true })
    .extend({ length: personalChatExcerptLengthSchema })
    .nullable(),
});
type StoredWorkspaceChatPermission = z.infer<
  typeof storedWorkspaceChatPermissionSchema
>;

function revision(markdown: string | null) {
  return markdown === null
    ? "missing"
    : createHash("sha256").update(markdown).digest("hex");
}

function assertRevision(expected: string, current: string) {
  if (expected !== current) throw new ApplicationError("stale_version");
}

function validated<Schema extends z.ZodType>(
  schema: Schema,
  input: unknown,
): z.output<Schema> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new ApplicationError("invalid_request");
  return parsed.data;
}

function taskDetailsFromMarkdown(encoded: string | undefined) {
  if (encoded === undefined) return {};
  try {
    const bytes = Buffer.from(encoded, "base64");
    if (bytes.toString("base64") !== encoded) throw new Error();
    const json = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return taskDetailsSchema.parse(JSON.parse(json));
  } catch (cause) {
    throw new ApplicationError("retryable_failure", { cause });
  }
}

function tasksFromMarkdown(markdown: string | null): SupportTask[] {
  const tasks = markdown?.replace(todoWriteMarker, "");
  if (!tasks) return [];
  const lines = tasks.replace(/\n$/, "").split("\n");
  if (lines.length > maxTasks) throw new ApplicationError("retryable_failure");

  const ids = new Set<string>();
  return lines.map((line) => {
    const item =
      /^- \[([ x])\] (.+) <!-- ([a-f0-9-]+) -->(?: <!-- todo-v1:([A-Za-z0-9+/]+={0,2}) -->)?$/u.exec(
        line,
      );
    const task = taskSchema.safeParse({
      id: item?.[3],
      title: item?.[2],
      completed: item?.[1] === "x",
      ...taskDetailsFromMarkdown(item?.[4]),
    });
    if (!task.success || ids.has(task.data.id))
      throw new ApplicationError("retryable_failure");
    ids.add(task.data.id);
    return task.data;
  });
}

async function readTodo(directory: string): Promise<TodoSnapshot> {
  const markdown = await readPrivateMarkdown(
    path.join(directory, todoFile),
    maxTodoFileBytes,
  );
  return { items: tasksFromMarkdown(markdown), revision: revision(markdown) };
}

async function writeTodo(directory: string, items: readonly SupportTask[]) {
  // Every write changes the revision, even when the list returns to prior contents.
  const tasks = items.map(({ completed, id, title, ...details }) => {
    const encoded = Buffer.from(JSON.stringify(details), "utf8").toString(
      "base64",
    );
    // Base64 keeps arbitrary user text inside a single Markdown comment.
    const metadata =
      Object.keys(details).length > 0 ? ` <!-- todo-v1:${encoded} -->` : "";
    return `- [${completed ? "x" : " "}] ${title} <!-- ${id} -->${metadata}\n`;
  });
  const markdown = `<!-- todo-write:${randomUUID()} -->\n${tasks.join("")}`;
  await replacePrivateMarkdown(path.join(directory, todoFile), markdown);
  return { items, revision: revision(markdown) };
}

function appendTodo(items: readonly SupportTask[], task: SupportTask) {
  if (items.length >= maxTasks) throw new ApplicationError("request_too_large");
  return [...items, task];
}

async function readCompanion(directory: string): Promise<CompanionPreference> {
  const markdown = await readPrivateMarkdown(
    path.join(directory, companionFilename),
  );
  if (markdown === null) return { pet: null };

  const pet = companionPetSchema.safeParse(markdown.trim());
  if (!pet.success) throw new ApplicationError("retryable_failure");
  return { pet: pet.data };
}

async function readDocument(
  directory: string,
  ref: MemoryRef,
): Promise<MemoryDocument> {
  if (ref.kind !== "case") {
    const fixed =
      ref.kind === "memory"
        ? { name: "MEMORY.md", title: "Long-term memory" }
        : { name: "PROFILE.md", title: "Profile" };
    const markdown = await readPrivateMarkdown(
      path.join(directory, fixed.name),
    );
    return {
      ref,
      title: fixed.title,
      markdown: markdown ?? "",
      revision: revision(markdown),
    };
  }

  const cases = path.join(directory, "cases");
  const folder = path.join(cases, ref.id);
  if (!(await checkDirectory(cases)) || !(await checkDirectory(folder))) {
    throw new ApplicationError("not_found");
  }
  const markdown = await readPrivateMarkdown(path.join(folder, "CASE.md"));
  if (markdown === null) throw new ApplicationError("not_found");
  const title = caseTitleFromMarkdown(markdown);
  if (!title) throw new ApplicationError("retryable_failure");
  return { ref, title, markdown, revision: revision(markdown) };
}

async function readStoredProfileChatPermission(directory: string) {
  const markdown = await readPrivateMarkdown(
    path.join(directory, profileChatFilename),
  );
  if (markdown === null) return null;
  if (!markdown.startsWith(profileChatHeading))
    throw new ApplicationError("retryable_failure");
  return storedProfileChatPermissionSchema.parse(
    JSON.parse(markdown.slice(profileChatHeading.length)),
  );
}

async function writeProfileChatPermission(
  directory: string,
  selection: StoredProfileChatPermission["selection"],
) {
  const permission = { id: randomUUID(), selection };
  await replacePrivateMarkdown(
    path.join(directory, profileChatFilename),
    `${profileChatHeading}${JSON.stringify(permission)}\n`,
  );
  return permission;
}

function profileChatPermission(
  profile: MemoryDocument,
  stored: StoredProfileChatPermission | null,
): ProfileChatPermission {
  const range = stored?.selection;
  const selected =
    range?.profileRevision === profile.revision
      ? profileChatSelectionSchema.safeParse({
          profileRevision: range.profileRevision,
          start: range.start,
          text: profile.markdown.slice(range.start, range.start + range.length),
        })
      : null;
  return {
    revision: stored?.id ?? "missing",
    profileRevision: profile.revision,
    selection:
      selected?.success && selected.data.text.length === range?.length
        ? selected.data
        : null,
  };
}

async function readStoredWorkspaceChatPermission(directory: string) {
  const markdown = await readPrivateMarkdown(
    path.join(directory, workspaceChatFilename),
  );
  if (markdown === null) return null;
  if (!markdown.startsWith(workspaceChatHeading))
    throw new ApplicationError("retryable_failure");
  return storedWorkspaceChatPermissionSchema.parse(
    JSON.parse(markdown.slice(workspaceChatHeading.length)),
  );
}

async function writeWorkspaceChatPermission(
  directory: string,
  selection: StoredWorkspaceChatPermission["selection"],
) {
  const id = randomUUID();
  await replacePrivateMarkdown(
    path.join(directory, workspaceChatFilename),
    `${workspaceChatHeading}${JSON.stringify({ id, selection })}\n`,
  );
  return id;
}

async function readWorkspaceChatPermission(
  directory: string,
): Promise<WorkspaceChatPermission> {
  const stored = await readStoredWorkspaceChatPermission(directory);
  const range = stored?.selection;
  if (!range) return { revision: stored?.id ?? "missing", selection: null };

  const document = await readDocument(directory, range.ref).catch(
    (error: unknown) => {
      if (error instanceof ApplicationError && error.code === "not_found")
        return null;
      throw error;
    },
  );
  const after = await readStoredWorkspaceChatPermission(directory);
  if (stored.id !== after?.id) throw new ApplicationError("retryable_failure");
  if (document?.revision !== range.documentRevision)
    return { revision: stored.id, selection: null };

  const { ref, documentRevision, start, length } = range;
  const text = document.markdown.slice(start, start + length);
  const selection = workspaceChatSelectionSchema.safeParse({
    ref,
    documentRevision,
    start,
    text,
  });
  return {
    revision: stored.id,
    selection:
      selection.success &&
      text.length === length &&
      text !== document.markdown.trim()
        ? { ...selection.data, title: document.title }
        : null,
  };
}

async function readCatalog(directory: string): Promise<MemoryCatalog> {
  const folder = path.join(directory, "cases");
  const caseIds = (await checkDirectory(folder))
    ? (await readdir(folder)).filter(
        (name) => caseIdSchema.safeParse(name).success,
      )
    : [];
  const cases = [];
  for (const id of caseIds) {
    try {
      const document = await readDocument(directory, { kind: "case", id });
      cases.push({ id, title: document.title });
    } catch (error) {
      // A freshly created directory becomes visible once its CASE.md is committed.
      if (!(error instanceof ApplicationError) || error.code !== "not_found")
        throw error;
    }
    if (cases.length > maxCases)
      throw new ApplicationError("retryable_failure");
  }
  return catalogOf(cases);
}

function catalogOf(cases: MemoryCatalog["cases"]): MemoryCatalog {
  return {
    cases: [...cases].sort(
      (left, right) =>
        left.title.localeCompare(right.title) ||
        left.id.localeCompare(right.id),
    ),
    revision: revision(
      cases
        .map((entry) => entry.id)
        .sort()
        .join("\n"),
    ),
  };
}

/** Bind an already verified server principal. Request bodies never supply an owner or path. */
export function getSupportWorkspace(principal: Pick<CurrentPrincipal, "id">) {
  if (!principal?.id) throw new ApplicationError("unauthenticated");
  const ownerKey = createHash("sha256")
    .update(`personal-support\0${principal.id}`)
    .digest("hex");

  async function access<Result>(
    operation: (directory: string) => Promise<Result>,
    write = false,
  ) {
    try {
      const directory = path.join(await getStorageRoot(), ownerKey);
      await checkDirectory(directory, write);
      return await (write
        ? withWriteLock(directory, () => operation(directory))
        : operation(directory));
    } catch (error) {
      if (error instanceof ApplicationError) throw error;
      throw new ApplicationError("retryable_failure", { cause: error });
    }
  }

  return {
    readProfileChatPermission: () =>
      access(async (directory) => {
        const before = await readStoredProfileChatPermission(directory);
        const profile = await readDocument(directory, profileRef);
        const after = await readStoredProfileChatPermission(directory);
        // Each grant, revocation, and invalidation changes the id. Comparing both
        // reads prevents combining a Profile with a permission that changed mid-read.
        if (before?.id !== after?.id)
          throw new ApplicationError("retryable_failure");
        return profileChatPermission(profile, after);
      }),
    async changeProfileChatPermission(
      input: unknown,
    ): Promise<ProfileChatPermission> {
      const change = validated(profileChatChangeSchema, input);
      return await access(async (directory) => {
        const profile = await readDocument(directory, profileRef);
        const stored = await readStoredProfileChatPermission(directory);
        assertRevision(change.revision, stored?.id ?? "missing");
        if (change.operation === "revoke") {
          return profileChatPermission(
            profile,
            await writeProfileChatPermission(directory, null),
          );
        }
        const { profileRevision, start, text } = change.selection;
        assertRevision(profileRevision, profile.revision);
        if (profile.markdown.slice(start, start + text.length) !== text) {
          throw new ApplicationError("invalid_request");
        }
        return profileChatPermission(
          profile,
          await writeProfileChatPermission(directory, {
            profileRevision,
            start,
            length: text.length,
          }),
        );
      }, true);
    },
    readWorkspaceChatPermission: () => access(readWorkspaceChatPermission),
    async changeWorkspaceChatPermission(
      input: unknown,
    ): Promise<WorkspaceChatPermission> {
      const change = validated(workspaceChatChangeSchema, input);
      return await access(async (directory) => {
        const stored = await readStoredWorkspaceChatPermission(directory);
        assertRevision(change.revision, stored?.id ?? "missing");
        if (change.operation === "revoke") {
          return {
            revision: await writeWorkspaceChatPermission(directory, null),
            selection: null,
          };
        }

        const { ref, documentRevision, start, text } = change.selection;
        const document = await readDocument(directory, ref);
        assertRevision(documentRevision, document.revision);
        if (
          document.markdown.slice(start, start + text.length) !== text ||
          text === document.markdown.trim()
        ) {
          throw new ApplicationError("invalid_request");
        }
        const revision = await writeWorkspaceChatPermission(directory, {
          ref,
          documentRevision,
          start,
          length: text.length,
        });
        return {
          revision,
          selection: { ...change.selection, title: document.title },
        };
      }, true);
    },
    readCompanion: () => access(readCompanion),
    async changeCompanion(input: unknown): Promise<CompanionPreference> {
      const { pet } = validated(companionChangeSchema, input);
      return await access(async (directory) => {
        const file = path.join(directory, companionFilename);
        const current = await readPrivateMarkdown(file);
        const markdown = `${pet}\n`;
        if (current !== markdown) await replacePrivateMarkdown(file, markdown);
        return { pet };
      }, true);
    },
    readTodo: () => access(readTodo),
    async saveChatTodoSuggestion(
      input: Readonly<{ id: string; title: string; revision: string }>,
    ) {
      const task = validated(taskSchema, {
        id: input.id,
        title: input.title,
        completed: false,
      });
      return await access(async (directory) => {
        const current = await readTodo(directory);
        const existing = current.items.find((item) => item.id === task.id);
        if (existing?.title === task.title) return;
        assertRevision(input.revision, current.revision);
        if (existing) throw new ApplicationError("conflict");
        await writeTodo(directory, appendTodo(current.items, task));
      }, true);
    },
    async changeTodo(input: TodoChange): Promise<TodoSnapshot> {
      const change = validated(todoChangeSchema, input);
      return await access(async (directory) => {
        const current = await readTodo(directory);
        assertRevision(change.revision, current.revision);
        if (change.operation === "add" || change.operation === "edit") {
          const { title, description, date, time } = change;
          const fields = {
            title,
            ...(description !== undefined && { description }),
            ...(date !== undefined && { date }),
            ...(time !== undefined && { time }),
          };
          if (change.operation === "add") {
            return writeTodo(
              directory,
              appendTodo(current.items, {
                ...fields,
                id: randomUUID(),
                completed: false,
              }),
            );
          }
          const index = current.items.findIndex(
            (item) => item.id === change.id,
          );
          const existing = current.items[index];
          if (!existing) throw new ApplicationError("not_found");
          const items = [...current.items];
          items[index] = {
            ...fields,
            id: existing.id,
            completed: existing.completed,
          };
          return writeTodo(directory, items);
        }
        const items = [...current.items];
        const index = items.findIndex((item) => item.id === change.id);
        const item = items[index];
        if (!item) throw new ApplicationError("not_found");
        if (change.operation === "delete") items.splice(index, 1);
        else items[index] = { ...item, completed: change.completed };
        return writeTodo(directory, items);
      }, true);
    },
    listMemory: () => access(readCatalog),
    async readMemory(ref: MemoryRef) {
      const target = validated(memoryRefSchema, ref);
      return await access((directory) => readDocument(directory, target));
    },
    async changeMemory(input: MemoryChange): Promise<MemoryMutation> {
      const change = validated(memoryChangeSchema, input);
      return await access(async (directory) => {
        if (change.operation === "create_case") {
          const catalog = await readCatalog(directory);
          assertRevision(change.revision, catalog.revision);
          if (catalog.cases.length >= maxCases)
            throw new ApplicationError("request_too_large");
          const ref = { kind: "case", id: randomUUID() } as const;
          const cases = path.join(directory, "cases");
          const folder = path.join(cases, ref.id);
          await checkDirectory(cases, true);
          await checkDirectory(folder, true);
          const markdown = `# ${change.title}\n\n`;
          await replacePrivateMarkdown(path.join(folder, "CASE.md"), markdown);
          return {
            document: {
              ref,
              title: change.title,
              markdown,
              revision: revision(markdown),
            },
            catalog: catalogOf([
              ...catalog.cases,
              { id: ref.id, title: change.title },
            ]),
          };
        }

        const { ref, markdown } = change;
        const current = await readDocument(directory, ref);
        assertRevision(change.revision, current.revision);
        const title =
          ref.kind === "case" ? caseTitleFromMarkdown(markdown) : current.title;
        if (!title) throw new ApplicationError("invalid_request");
        const file =
          ref.kind === "case"
            ? path.join(directory, "cases", ref.id, "CASE.md")
            : path.join(
                directory,
                ref.kind === "memory" ? "MEMORY.md" : "PROFILE.md",
              );
        const nextRevision = revision(markdown);
        if (current.revision !== nextRevision) {
          // Invalidate before the edit so restoring identical Markdown cannot restore permission.
          if (ref.kind === "profile") {
            const permission = await readStoredProfileChatPermission(directory);
            if (permission?.selection)
              await writeProfileChatPermission(directory, null);
          } else {
            const permission =
              await readStoredWorkspaceChatPermission(directory);
            if (
              permission?.selection &&
              sameWorkspaceChatRef(permission.selection.ref, ref)
            )
              await writeWorkspaceChatPermission(directory, null);
          }
        }
        await replacePrivateMarkdown(file, markdown);
        return {
          document: { ref, title, markdown, revision: nextRevision },
        };
      }, true);
    },
  };
}
