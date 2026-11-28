import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  rmdir,
  unlink,
} from "node:fs/promises";
import path from "node:path";

import { ApplicationError } from "@/shared/contracts/application-error";

const maxFileBytes = 128 * 1024;

function hasCode(error: unknown, code: string) {
  return error instanceof Error && "code" in error && error.code === code;
}

function isPrivateOwnerFile(info: { uid: number; mode: number }) {
  return info.uid === process.getuid?.() && (info.mode & 0o077) === 0;
}

function within(parent: string, candidate: string) {
  const relative = path.relative(parent, candidate);
  return (
    relative === "" ||
    (!path.isAbsolute(relative) &&
      relative !== ".." &&
      !relative.startsWith(`..${path.sep}`))
  );
}

export async function checkDirectory(directory: string, create = false) {
  if (create) {
    try {
      await mkdir(directory, { mode: 0o700 });
    } catch (error) {
      if (!hasCode(error, "EEXIST")) throw error;
    }
  }

  const info = await lstat(directory).catch((error: unknown) => {
    if (hasCode(error, "ENOENT")) return null;
    throw error;
  });
  if (!info) return false;
  if (!info.isDirectory() || !isPrivateOwnerFile(info)) {
    throw new ApplicationError("retryable_failure");
  }
  return true;
}

export async function getStorageRoot() {
  const configured = process.env.SUPPORT_WORKSPACE_ROOT;
  if (
    (process.env.APP_ENV !== "local" && process.env.APP_ENV !== "test") ||
    !configured ||
    !path.isAbsolute(configured)
  ) {
    throw new ApplicationError("retryable_failure");
  }

  const location = path.resolve(configured);
  if (!(await checkDirectory(location)))
    throw new ApplicationError("retryable_failure");
  const root = await realpath(location);
  const cwd = await realpath(process.cwd());
  if (within(cwd, root) || within(root, cwd)) {
    throw new ApplicationError("retryable_failure");
  }
  for (let directory = root; ; directory = path.dirname(directory)) {
    const gitEntry = await lstat(path.join(directory, ".git")).catch(
      (error: unknown) => {
        if (hasCode(error, "ENOENT")) return null;
        throw error;
      },
    );
    if (gitEntry) throw new ApplicationError("retryable_failure");
    if (directory === path.dirname(directory)) break;
  }
  return root;
}

export async function readPrivateMarkdown(file: string) {
  const handle = await open(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch((error: unknown) => {
    if (hasCode(error, "ENOENT")) return null;
    throw error;
  });
  if (!handle) return null;

  try {
    const info = await handle.stat();
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      info.size > maxFileBytes ||
      !isPrivateOwnerFile(info)
    ) {
      throw new ApplicationError("retryable_failure");
    }
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      await handle.readFile(),
    );
  } finally {
    await handle.close();
  }
}

export async function replacePrivateMarkdown(file: string, markdown: string) {
  const stage = path.join(path.dirname(file), `.write-${randomUUID()}`);
  const handle = await open(stage, "wx", 0o600);
  try {
    try {
      await handle.writeFile(markdown, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(stage, file);
  } catch (error) {
    await unlink(stage).catch(() => undefined);
    throw error;
  }
}

export async function withWriteLock<Result>(
  directory: string,
  write: () => Promise<Result>,
) {
  const lock = path.join(directory, ".write-lock");
  // Atomic mkdir serializes writers across server processes sharing this root.
  // A killed writer leaves the lock in place for operator recovery.
  await mkdir(lock, { mode: 0o700 });
  try {
    return await write();
  } finally {
    await rmdir(lock);
  }
}
