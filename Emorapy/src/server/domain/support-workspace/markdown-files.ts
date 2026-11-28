import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readFile,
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

async function assertRailwayVolumeRoot(root: string) {
  const mountPath = process.env.RAILWAY_VOLUME_MOUNT_PATH;
  const uid = process.getuid?.();
  if (!uid || !mountPath || !path.isAbsolute(mountPath)) {
    throw new ApplicationError("retryable_failure");
  }

  const mount = await realpath(mountPath);
  if (
    mount === path.parse(mount).root ||
    root === mount ||
    !within(mount, root)
  ) {
    throw new ApplicationError("retryable_failure");
  }

  // Railway supplies the intended path at runtime. Linux mount info also
  // proves that it is mounted and that no nested mount owns the storage root.
  const mountInfo = await readFile("/proc/self/mountinfo", "utf8");
  const mountPoints = mountInfo.split("\n").flatMap((line) => {
    const mountPoint = line.split(" ")[4];
    return mountPoint
      ? [
          mountPoint.replace(/\\([0-7]{3})/g, (_, octal: string) =>
            String.fromCharCode(Number.parseInt(octal, 8)),
          ),
        ]
      : [];
  });
  if (
    !mountPoints.includes(mount) ||
    mountPoints.some(
      (point) => point !== mount && within(mount, point) && within(point, root),
    )
  ) {
    throw new ApplicationError("retryable_failure");
  }

  const info = await lstat(root);
  if (
    !info.isDirectory() ||
    info.uid !== uid ||
    (info.mode & 0o7777) !== 0o700
  ) {
    throw new ApplicationError("retryable_failure");
  }
  for (let parent = path.dirname(root); ; parent = path.dirname(parent)) {
    const info = await lstat(parent);
    if (
      !info.isDirectory() ||
      (info.uid !== 0 && info.uid !== uid) ||
      (info.mode & 0o022) !== 0
    ) {
      throw new ApplicationError("retryable_failure");
    }
    if (parent === mount) break;
  }
}

export async function getStorageRoot() {
  const configured = process.env.SUPPORT_WORKSPACE_ROOT;
  const appEnvironment = process.env.APP_ENV;
  const local = appEnvironment === "local" || appEnvironment === "test";
  const railwayVolume =
    appEnvironment === "production" &&
    process.env.SUPPORT_WORKSPACE_RAILWAY_VOLUME === "enabled";
  if (
    (!local && !railwayVolume) ||
    !configured ||
    !path.isAbsolute(configured)
  ) {
    throw new ApplicationError("retryable_failure");
  }

  const location = path.resolve(configured);
  if (!(await checkDirectory(location)))
    throw new ApplicationError("retryable_failure");
  const root = await realpath(location);
  if (railwayVolume) await assertRailwayVolumeRoot(root);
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

export async function readPrivateMarkdown(
  file: string,
  byteLimit = maxFileBytes,
) {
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
      info.size > byteLimit ||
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
