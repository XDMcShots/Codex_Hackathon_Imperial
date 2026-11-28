import { readdirSync, readFileSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";

import { describe, expect, it } from "vitest";

const sourceRoot = resolve(process.cwd(), "src");
const kernelPath =
  "server/ai/provider-control/count-assisted-recovery-projection.ts";
const publicAdapterPath =
  "server/ai/provider-control/count-assisted-recovery-application-error.ts";

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return [".ts", ".tsx"].includes(extname(entry.name)) ? [path] : [];
  });
}

describe("count-assisted recovery runtime reachability", () => {
  it("[EMO-CTX-PROVIDER-061] keeps the recovery kernel unreachable from every other source module", () => {
    const consumers = sourceFiles(sourceRoot)
      .filter((path) => relative(sourceRoot, path) !== kernelPath)
      .filter((path) => {
        const source = readFileSync(path, "utf8");
        return (
          source.includes("count-assisted-recovery-projection") ||
          source.includes("projectCountAssistedAttemptRecovery") ||
          source.includes("projectCountAssistedParentRunRecovery")
        );
      })
      .map((path) => relative(sourceRoot, path));

    expect(consumers).toEqual([publicAdapterPath]);
  });

  it("[EMO-CTX-PROVIDER-068] keeps the public recovery adapter unreachable from product runtime modules", () => {
    const consumers = sourceFiles(sourceRoot)
      .filter((path) => relative(sourceRoot, path) !== publicAdapterPath)
      .filter((path) =>
        readFileSync(path, "utf8").includes(
          "count-assisted-recovery-application-error",
        ),
      )
      .map((path) => relative(sourceRoot, path));

    expect(consumers).toEqual([]);
  });
});
