import { describe, expect, it } from "vitest";
import { parseSharedScopedRolloutEnvironment } from "@/server/config/shared-scoped-rollout-environment";
import { sharedRolloutScopeDigest } from "@/server/ai/provider-control/shared-scoped-rollout-contract";
const scope = {
  roomId: "00000000-0000-4000-8000-000000000001",
  caseId: "00000000-0000-4000-8000-000000000002",
  relationshipId: "00000000-0000-4000-8000-000000000003",
  relationshipVersion: 1,
  participants: [
    {
      principalId: "00000000-0000-4000-8000-000000000004",
      caseVersion: 1,
      relationshipVersion: 1,
    },
    {
      principalId: "00000000-0000-4000-8000-000000000005",
      caseVersion: 1,
      relationshipVersion: 1,
    },
  ],
};
describe("Shared scoped rollout contract", () => {
  it.each([undefined, "disabled", "all", "public", "SCOPED", " scoped ", ""])(
    "fails closed for %s without disabling unrelated runtime",
    (value) => {
      expect(
        parseSharedScopedRolloutEnvironment({
          CTX_SHARED_AI_ROLLOUT_MODE: value,
        }),
      ).toEqual({ mode: "disabled" });
    },
  );
  it("requires the explicit scoped configuration", () =>
    expect(
      parseSharedScopedRolloutEnvironment({
        CTX_SHARED_AI_ROLLOUT_MODE: "scoped",
      }),
    ).toEqual({ mode: "scoped" }));
  it("does not depend on participant enumeration order", () =>
    expect(sharedRolloutScopeDigest("fixture", scope)).toBe(
      sharedRolloutScopeDigest("fixture", {
        ...scope,
        participants: [...scope.participants].reverse(),
      }),
    ));
  it("binds the Room, case, namespace and membership revisions independently", () => {
    const digest = sharedRolloutScopeDigest("fixture", scope);
    for (const changed of [
      { ...scope, roomId: "00000000-0000-4000-8000-000000000006" },
      { ...scope, caseId: "00000000-0000-4000-8000-000000000006" },
      { ...scope, relationshipVersion: 2 },
      {
        ...scope,
        participants: scope.participants.map((p) => ({ ...p, caseVersion: 2 })),
      },
      {
        ...scope,
        participants: scope.participants.map((p) => ({
          ...p,
          relationshipVersion: 2,
        })),
      },
    ])
      expect(sharedRolloutScopeDigest("fixture", changed)).not.toBe(digest);
    expect(sharedRolloutScopeDigest("other", scope)).not.toBe(digest);
  });
  it("rejects duplicate, singleton and malformed participant identities", () => {
    expect(() =>
      sharedRolloutScopeDigest("fixture", {
        ...scope,
        participants: [scope.participants[0]!, scope.participants[0]!],
      }),
    ).toThrow();
    expect(() =>
      sharedRolloutScopeDigest("fixture", {
        ...scope,
        participants: [scope.participants[0]!],
      }),
    ).toThrow();
    expect(() =>
      sharedRolloutScopeDigest("fixture", {
        ...scope,
        roomId: "client-forged",
      }),
    ).toThrow();
  });
});

describe("Shared public rollout configuration", () => {
  const profile = "a".repeat(64);
  const qualification = "b".repeat(64);
  it("admits public mode only with exact profile and qualification evidence bindings", () => {
    expect(
      parseSharedScopedRolloutEnvironment({
        CTX_SHARED_AI_ROLLOUT_MODE: "public",
        CTX_SHARED_AI_PUBLIC_PROFILE_DIGEST: profile,
        CTX_SHARED_AI_PUBLIC_QUALIFICATION_DIGEST: qualification,
      }),
    ).toEqual({
      mode: "public",
      profileDigest: profile,
      qualificationDigest: qualification,
    });
  });
  it.each([
    {},
    { CTX_SHARED_AI_PUBLIC_PROFILE_DIGEST: profile },
    { CTX_SHARED_AI_PUBLIC_QUALIFICATION_DIGEST: qualification },
    {
      CTX_SHARED_AI_PUBLIC_PROFILE_DIGEST: "invalid",
      CTX_SHARED_AI_PUBLIC_QUALIFICATION_DIGEST: qualification,
    },
  ])("denies unbound public activation", (binding) => {
    expect(
      parseSharedScopedRolloutEnvironment({
        CTX_SHARED_AI_ROLLOUT_MODE: "public",
        ...binding,
      }),
    ).toEqual({ mode: "disabled" });
  });
});
