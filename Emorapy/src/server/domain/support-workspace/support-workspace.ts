import { createHash, randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

import type { CurrentPrincipal } from "@/server/auth/current-principal-contract";
import { ApplicationError } from "@/shared/contracts/application-error";
import type { CompanionPreference } from "@/shared/contracts/companion";

import {
  caseTitleFromMarkdown,
  companionChangeSchema,
  companionPetSchema,
  memoryChangeSchema,
  memoryRefSchema,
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
const maxCases = 40;
const caseIdSchema = z.uuidv4();
const companionFilename = "COMPANION.md";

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

function tasksFromMarkdown(markdown: string | null): SupportTask[] {
  if (markdown === null || markdown === "") return [];
  const lines = markdown.replace(/\n$/, "").split("\n");
  if (lines.length > maxTasks) throw new ApplicationError("retryable_failure");

  const ids = new Set<string>();
  return lines.map((line) => {
    const item = /^- \[([ x])\] (.+) <!-- ([a-f0-9-]+) -->$/.exec(line);
    const task = taskSchema.safeParse({
      id: item?.[3],
      title: item?.[2],
      completed: item?.[1] === "x",
    });
    if (!task.success || ids.has(task.data.id))
      throw new ApplicationError("retryable_failure");
    ids.add(task.data.id);
    return task.data;
  });
}

async function readTodo(directory: string): Promise<TodoSnapshot> {
  const markdown = await readPrivateMarkdown(path.join(directory, "TODO.md"));
  return { items: tasksFromMarkdown(markdown), revision: revision(markdown) };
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
export function getSupportWorkspace(principal: CurrentPrincipal) {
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
    async changeTodo(input: TodoChange): Promise<TodoSnapshot> {
      const change = validated(todoChangeSchema, input);
      return await access(async (directory) => {
        const current = await readTodo(directory);
        assertRevision(change.revision, current.revision);
        const items = [...current.items];
        if (change.operation === "add") {
          if (items.length >= maxTasks)
            throw new ApplicationError("request_too_large");
          items.push({
            id: randomUUID(),
            title: change.title,
            completed: false,
          });
        } else {
          const index = items.findIndex((item) => item.id === change.id);
          const item = items[index];
          if (!item) throw new ApplicationError("not_found");
          if (change.operation === "delete") items.splice(index, 1);
          else items[index] = { ...item, completed: change.completed };
        }
        const markdown = items
          .map(
            (item) =>
              `- [${item.completed ? "x" : " "}] ${item.title} <!-- ${item.id} -->\n`,
          )
          .join("");
        await replacePrivateMarkdown(path.join(directory, "TODO.md"), markdown);
        return { items, revision: revision(markdown) };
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
        await replacePrivateMarkdown(file, markdown);
        return {
          document: { ref, title, markdown, revision: revision(markdown) },
        };
      }, true);
    },
  };
}
