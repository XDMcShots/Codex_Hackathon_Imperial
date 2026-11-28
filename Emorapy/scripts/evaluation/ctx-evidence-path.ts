import { resolve } from "node:path";

const relocatedControls = new Set([
  "122-ctx-006a7-compact-necessity-go-no-go-decision.md",
  "129-ctx-fnd-001c4-chatroom-foundation-closure-decision.md",
  "136-ctx-fnd-002e6-provider-cutover-readiness-scoped-parent-closure-verification.md",
  "154-ctx-fnd-002e5a-explicit-no-breakpoint-cache-posture-contract-repair-verification.md",
]);
const originalDirectory = "docs/90-evidence-and-inventory/";

// Keep the original identity in signed-off reports and resolve only the bytes
// used by verification to their current repository location.
export function resolveCtxEvidencePath(root: string, canonicalPath: string) {
  const name = canonicalPath.slice(originalDirectory.length);
  return canonicalPath.startsWith(originalDirectory) && relocatedControls.has(name)
    ? resolve(root, "tests/fixtures/ctx-evaluation-controls", name)
    : resolve(root, canonicalPath);
}
