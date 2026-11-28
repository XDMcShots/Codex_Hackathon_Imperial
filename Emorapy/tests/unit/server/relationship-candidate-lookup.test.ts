import { beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({ select: vi.fn() }));
vi.mock("@/server/domain/relationship/relationship-runtime", () => ({
  getRelationshipRuntime: () => ({
    database: { select: dependencies.select },
    fixtureNamespace: "synthetic-candidate-format",
  }),
}));

import { findRelationshipCandidateByCode } from "@/server/domain/relationship/relationship-overview";

beforeEach(() => {
  dependencies.select.mockReset().mockImplementation(() => {
    throw new Error("Malformed codes must not query account data.");
  });
});

describe("relationship candidate malformed-code isolation", () => {
  it.each([
    "",
    "   ",
    "ABCD2345EFG",
    "ABCD2345EFGHJ",
    "ABCD2345EFG0",
    "ABCD2345EFG!",
    "ABCD 2345EFG",
  ])("returns no match without querying principals for %j", async (code) => {
    await expect(
      findRelationshipCandidateByCode(
        "00000000-0000-4000-8000-000000000001",
        code,
      ),
    ).resolves.toBeNull();
    expect(dependencies.select).not.toHaveBeenCalled();
  });
});
