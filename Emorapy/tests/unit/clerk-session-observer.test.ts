import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({
  useAuth: vi.fn(),
  invalidate: vi.fn(),
  effects: [] as Array<() => void | (() => void)>,
  ref: { current: undefined as string | null | undefined },
}));

vi.mock("@clerk/nextjs", () => ({ useAuth: dependencies.useAuth }));
vi.mock("@/features/session/invalidate-authenticated-page", () => ({
  invalidateAuthenticatedPage: dependencies.invalidate,
}));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useEffect: (effect: () => void | (() => void)) => {
    dependencies.effects.push(effect);
  },
  useRef: () => dependencies.ref,
}));

import { ClerkSessionObserver } from "@/features/session/clerk-session-observer";

function render(isLoaded: boolean, userId: string | null | undefined) {
  dependencies.useAuth.mockReturnValue({ isLoaded, userId });
  ClerkSessionObserver();
  const effect = dependencies.effects.pop();
  if (!effect) throw new Error("Expected observer effect.");
  return effect();
}

beforeEach(() => {
  dependencies.effects = [];
  dependencies.ref.current = undefined;
  dependencies.useAuth.mockReset();
  dependencies.invalidate.mockReset();
});

afterEach(() => vi.restoreAllMocks());

describe("Clerk session observer", () => {
  it("does not clear drafts during initial loading, pending transitions, or same-user refresh", () => {
    render(false, undefined);
    render(true, "user_maya");
    render(false, undefined);
    render(true, "user_maya");

    expect(dependencies.invalidate).not.toHaveBeenCalled();
  });

  it.each([
    ["confirmed sign-out", null],
    ["confirmed account replacement", "user_daniel"],
  ])("invalidates the mounted page on %s", (_label, nextUserId) => {
    render(true, "user_maya");
    render(true, nextUserId);

    expect(dependencies.invalidate).toHaveBeenCalledOnce();
  });
});
