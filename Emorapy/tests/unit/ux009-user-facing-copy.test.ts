import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

const root = join(__dirname, "..", "..");

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(entry) && !/\.test\.tsx?$/.test(entry)
      ? [path]
      : [];
  });
}

// Code comments may name internal concepts; only product strings are checked.
function withoutComments(source: string) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

// Wording that must not reach authenticated product UI. Each entry names the
// UX-008 finding it guards. Object.prototype access is code, not copy.
const forbiddenUserFacingCopy: readonly Readonly<{
  finding: string;
  pattern: RegExp;
}>[] = [
  { finding: "CL-02/SF-04", pattern: /(?<!Object\.)\bprototype\b/i },
  { finding: "RPL-02", pattern: /Actor-relative/ },
  { finding: "CL-03", pattern: /Permission-filtered/i },
  { finding: "RL-04", pattern: /Relationship authority/ },
  { finding: "RL-04", pattern: /current authority/i },
  { finding: "M-01", pattern: /verified class|Other retained data may exist/ },
  { finding: "IV-01", pattern: /Relationship activity/ },
];

// Displaying a stored enum by replacing underscores leaks internal state
// values (X2-04). Existing occurrences are a ratchet: remove an entry when its
// surface is rewritten; never add one.
const rawEnumDisplayRatchet: Readonly<Record<string, number>> = {
  "src/features/private-case/context-capsule-panel.tsx": 1,
  "src/features/context-memory/context-registry.tsx": 1,
  "src/features/room/repair-plan-design-experience.tsx": 1,
  "src/features/outcome/shared-memory-private-panel.tsx": 4,
};

// Internal AI role and charter names stay in contracts, prompts and records
// (Terminology), but rendered UI uses the adopted user-facing names (UX-009C).
const internalAiNamesInUi: readonly Readonly<{
  finding: string;
  pattern: RegExp;
}>[] = [
  { finding: "P-01/X2-01", pattern: /Private Companion/ },
  { finding: "RM-06/X2-01", pattern: /Shared Facilitator/ },
  { finding: "RM-05/X2-02", pattern: /Human Only|Mention Only|Listen mode/ },
  { finding: "RM-03", pattern: /Decision Core|Shared Frame|exact charter/ },
  {
    finding: "RM-03",
    pattern: /Room authority|charter action|Pending charter/i,
  },
];

describe("[EMO-TASK-UX-009] user-facing copy guard", () => {
  const productFiles = ["src/app", "src/features", "src/server/domain"].flatMap(
    (directory) => sourceFiles(join(root, directory)),
  );

  it.each(forbiddenUserFacingCopy)(
    "keeps $finding wording out of product source ($pattern)",
    ({ pattern }) => {
      const offenders = productFiles.filter((file) =>
        pattern.test(withoutComments(readFileSync(file, "utf8"))),
      );
      expect(offenders.map((file) => relative(root, file))).toEqual([]);
    },
  );

  it.each(internalAiNamesInUi)(
    "renders $finding with adopted AI names ($pattern)",
    ({ pattern }) => {
      // Public brand pages are outside UX-009 and follow the public-page task.
      const uiFiles = ["src/app", "src/features"]
        .flatMap((directory) => sourceFiles(join(root, directory)))
        .filter(
          (file) => !relative(root, file).startsWith("src/features/brand/"),
        );
      const offenders = uiFiles.filter((file) => {
        const code = withoutComments(readFileSync(file, "utf8"));
        // The direct-mention response validator reads this API contract value.
        // The Room message renderer has separate coverage for its visible name.
        const copy =
          relative(root, file) === "src/features/room/repair-room.tsx"
            ? code.replace(
                /\bauthorDisplayName:\s*z\.literal\("Shared Facilitator"\)/g,
                "",
              )
            : code;
        return pattern.test(copy);
      });
      expect(offenders.map((file) => relative(root, file))).toEqual([]);
    },
  );

  it("never adds raw enum display and shrinks the existing ratchet", () => {
    const uiFiles = ["src/app", "src/features"].flatMap((directory) =>
      sourceFiles(join(root, directory)),
    );
    const counts = Object.fromEntries(
      uiFiles
        .map((file) => [
          relative(root, file),
          readFileSync(file, "utf8").split('replaceAll("_", " ")').length - 1,
        ])
        .filter(([, count]) => (count as number) > 0),
    );
    expect(counts).toEqual(rawEnumDisplayRatchet);
  });
});
