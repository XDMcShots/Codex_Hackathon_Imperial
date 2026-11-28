import {
  chmod,
  mkdir,
  mkdtempDisposable,
  open,
  readdir,
  realpath,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CurrentPrincipal } from "@/server/auth/current-principal-contract";
import { taskDescriptionLimit } from "@/server/domain/support-workspace/contracts";
import { getSupportWorkspace } from "@/server/domain/support-workspace/support-workspace";

const readMountInfo = vi.hoisted(() => vi.fn<() => Promise<string>>());

vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs/promises")>()),
  readFile: readMountInfo,
}));

const first: CurrentPrincipal = {
  id: "fictional-first",
  displayName: "First",
  avatarKey: "first",
  fictional: true,
  authProvider: "clerk",
  connectionCode: null,
  sessionExpiresAt: null,
  availableActions: ["sign_out"],
};
const second = { ...first, id: "fictional-second" };
const unavailable = { code: "retryable_failure" };

function mountInfo(...mountPoints: string[]) {
  readMountInfo.mockResolvedValue(
    ["/", ...mountPoints]
      .map(
        (point, index) =>
          `${100 + index} 50 0:42 / ${point.replaceAll(" ", "\\040")} rw - ext4 /dev/fixture rw`,
      )
      .join("\n"),
  );
}

let fixture: Awaited<ReturnType<typeof mkdtempDisposable>>;
let base: string;
let mount: string;
let root: string;

beforeEach(async () => {
  fixture = await mkdtempDisposable(path.join(tmpdir(), "support-volume-"));
  base = await realpath(fixture.path);
  mount = path.join(base, "railway volume");
  root = path.join(mount, "workspace");
  await mkdir(mount, { mode: 0o700 });
  await mkdir(root, { mode: 0o700 });
  vi.stubEnv("APP_ENV", "production");
  vi.stubEnv("SUPPORT_WORKSPACE_ROOT", root);
  vi.stubEnv("RAILWAY_VOLUME_MOUNT_PATH", mount);
  vi.stubEnv("SUPPORT_WORKSPACE_RAILWAY_VOLUME", undefined);
  mountInfo(mount);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  readMountInfo.mockReset();
  await fixture.remove();
});

it("keeps production off by default even with a private mounted directory", async () => {
  await expect(getSupportWorkspace(first).readTodo()).rejects.toMatchObject(
    unavailable,
  );
  expect(readMountInfo).not.toHaveBeenCalled();
});

it("opens a legacy To-do file and changes its revision when the old contents return", async () => {
  vi.stubEnv("APP_ENV", "local");
  const ownerKey = createHash("sha256")
    .update(`personal-support\0${first.id}`)
    .digest("hex");
  const ownerDirectory = path.join(root, ownerKey);
  await mkdir(ownerDirectory, { mode: 0o700 });
  const id = randomUUID();
  await writeFile(
    path.join(ownerDirectory, "TODO.md"),
    `- [ ] Existing task <!-- ${id} -->\n`,
    { flag: "wx", mode: 0o600 },
  );
  const workspace = getSupportWorkspace(first);
  const legacy = await workspace.readTodo();
  expect(legacy.items).toEqual([
    { id, title: "Existing task", completed: false },
  ]);
  const completed = await workspace.changeTodo({
    operation: "complete",
    id,
    completed: true,
    revision: legacy.revision,
  });
  const restored = await workspace.changeTodo({
    operation: "complete",
    id,
    completed: false,
    revision: completed.revision,
  });
  expect(restored.items).toEqual(legacy.items);
  expect(restored.revision).not.toBe(legacy.revision);
  expect(await workspace.readTodo()).toEqual(restored);
});

it("round-trips rich checklist records and fences stale changes", async () => {
  vi.stubEnv("APP_ENV", "local");
  const workspace = getSupportWorkspace(first);
  const rich = {
    title: `Read the plan <!-- ${randomUUID()} -->`,
    description:
      "Bring a notebook.\n- [x] This stays part of the description.\r\n<!-- todo-write:fictional --> 📚",
    date: "2028-02-29",
    time: "00:15",
  };
  const legacy = await workspace.changeTodo({
    operation: "add",
    title: "Unscheduled task",
    revision: "missing",
  });
  const added = await workspace.changeTodo({
    ...rich,
    operation: "add",
    revision: legacy.revision,
  });
  const item = added.items[1]!;
  expect(item).toMatchObject(rich);
  expect(await workspace.readTodo()).toEqual(added);
  await expect(
    workspace.changeTodo({
      operation: "edit",
      id: item.id,
      title: "Stale edit",
      revision: legacy.revision,
    }),
  ).rejects.toMatchObject({ code: "stale_version" });
  const completed = await workspace.changeTodo({
    operation: "complete",
    id: item.id,
    completed: true,
    revision: added.revision,
  });
  const afterDelete = await workspace.changeTodo({
    operation: "delete",
    id: legacy.items[0]!.id,
    revision: completed.revision,
  });
  expect(await workspace.readTodo()).toEqual(afterDelete);
  expect(afterDelete.items).toEqual([{ ...item, completed: true }]);
  const edited = await workspace.changeTodo({
    operation: "edit",
    id: item.id,
    title: "Read the plan",
    time: "23:59",
    revision: afterDelete.revision,
  });
  expect(await workspace.readTodo()).toEqual(edited);
  expect(edited.items).toEqual([
    { id: item.id, title: "Read the plan", completed: true, time: "23:59" },
  ]);
});

it("rejects invalid scheduling fields before writing Markdown", async () => {
  vi.stubEnv("APP_ENV", "local");
  const workspace = getSupportWorkspace(first);
  const invalidFields = [
    { date: "2027-02-29" },
    { date: "0000-01-01" },
    { date: "2028-2-29" },
    { time: "24:00" },
    { time: "12:60" },
    { time: "08:00Z" },
    { description: "Invalid\0text" },
    { description: "a".repeat(taskDescriptionLimit + 1) },
  ];
  for (const fields of invalidFields) {
    await expect(
      workspace.changeTodo({
        operation: "add",
        title: "Invalid details",
        revision: "missing",
        ...fields,
      }),
    ).rejects.toMatchObject({ code: "invalid_request" });
  }
  expect(await workspace.readTodo()).toEqual({
    items: [],
    revision: "missing",
  });
});

describe.skipIf(!process.getuid?.())("non-root Railway storage", () => {
  beforeEach(() => {
    vi.stubEnv("SUPPORT_WORKSPACE_RAILWAY_VOLUME", "enabled");
  });

  it("reopens existing Markdown and new writes for only the owning account", async () => {
    const ref = { kind: "profile" } as const;
    const markdown = "# Profile\n\nI prefer quiet afternoons.\n";
    vi.stubEnv("APP_ENV", "local");
    const { document } = await getSupportWorkspace(first).changeMemory({
      operation: "save",
      ref,
      markdown,
      revision: "missing",
    });

    vi.stubEnv("APP_ENV", "production");
    const workspace = getSupportWorkspace(first);
    await expect(workspace.readMemory(ref)).resolves.toEqual(document);
    const added = await workspace.changeTodo({
      operation: "add",
      title: "Take a short walk",
      revision: "missing",
    });
    const updatedMarkdown = `${markdown}\nShort walks help.\n`;
    const updated = await workspace.changeMemory({
      operation: "save",
      ref,
      markdown: updatedMarkdown,
      revision: document.revision,
    });

    expect(readMountInfo).toHaveBeenCalledWith("/proc/self/mountinfo", "utf8");
    const reloaded = getSupportWorkspace(first);
    await expect(reloaded.readTodo()).resolves.toEqual(added);
    await expect(reloaded.readMemory(ref)).resolves.toEqual(updated.document);
    await expect(
      reloaded.changeMemory({
        operation: "save",
        ref,
        markdown: "# Stale edit",
        revision: "missing",
      }),
    ).rejects.toMatchObject({ code: "stale_version" });
    const [owner] = await readdir(root);
    if (!owner) throw new Error("Expected an owner directory");
    const file = await open(path.join(root, owner, "PROFILE.md"));
    try {
      expect(await file.readFile("utf8")).toBe(updatedMarkdown);
    } finally {
      await file.close();
    }

    const unrelated = getSupportWorkspace(second);
    await expect(unrelated.readTodo()).resolves.toEqual({
      items: [],
      revision: "missing",
    });
    await expect(unrelated.readMemory(ref)).resolves.toMatchObject({
      markdown: "",
      revision: "missing",
    });
  });

  it("rejects a missing mount record and storage on a nested mount", async () => {
    const workspace = getSupportWorkspace(first);
    mountInfo();
    await expect(workspace.readTodo()).rejects.toMatchObject(unavailable);
    mountInfo(mount, root);
    await expect(workspace.readTodo()).rejects.toMatchObject(unavailable);
  });

  it("rejects the mount itself, a sibling directory and a symlink escape", async () => {
    const workspace = getSupportWorkspace(first);
    const sibling = `${mount}-sibling`;
    await mkdir(sibling, { mode: 0o700 });
    await mkdir(path.join(sibling, "workspace"), { mode: 0o700 });
    const link = path.join(mount, "redirect");
    await symlink(sibling, link);

    for (const directory of [mount, sibling, path.join(link, "workspace")]) {
      vi.stubEnv("SUPPORT_WORKSPACE_ROOT", directory);
      await expect(workspace.readTodo()).rejects.toMatchObject(unavailable);
    }
  });

  it("requires mode 0700 on the workspace and owner-only writes on its mount", async () => {
    const workspace = getSupportWorkspace(first);
    await chmod(root, 0o500);
    await expect(workspace.readTodo()).rejects.toMatchObject(unavailable);

    await chmod(root, 0o700);
    await chmod(mount, 0o770);
    await expect(workspace.readTodo()).rejects.toMatchObject(unavailable);
  });
});
