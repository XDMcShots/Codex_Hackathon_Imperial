import { type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({
  signOut: vi.fn(),
  state: [] as unknown[],
  cursor: 0,
}));

vi.mock("@clerk/nextjs", () => ({
  ClerkProvider: "synthetic-clerk-provider",
  useClerk: () => ({ signOut: dependencies.signOut }),
}));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  // A local event-contract seam, not a DOM renderer or live Clerk simulation.
  useState: (initial: unknown) => {
    const index = dependencies.cursor++;
    if (dependencies.state.length <= index) dependencies.state.push(initial);
    return [
      dependencies.state[index],
      (value: unknown) => {
        dependencies.state[index] = value;
      },
    ];
  },
}));

import { ClerkLogoutButton } from "@/features/session/clerk-logout-button";
import { roomDraftStorageKey } from "@/features/room/room-draft-storage";

type ControlTree = ReactElement<{
  children: [
    ReactElement<{ disabled: boolean; onClick: () => void }>,
    ReactElement<{ children: string }> | null,
  ];
}>;

const draftKey = roomDraftStorageKey("synthetic-actor", "synthetic-room");
let entries: Map<string, string>;
let replace: ReturnType<typeof vi.fn>;

function control() {
  dependencies.cursor = 0;
  const provider = ClerkLogoutButton({ publishableKey: "pk_test_synthetic" });
  const child = provider.props.children as ReactElement;
  const render = child.type as () => ControlTree;
  const tree = render();
  return {
    button: tree.props.children[0].props,
    error: tree.props.children[1]?.props.children,
  };
}

beforeEach(() => {
  dependencies.signOut.mockReset();
  dependencies.state = [];
  entries = new Map([
    [draftKey, "synthetic private draft"],
    [roomDraftStorageKey("synthetic-other-actor", "other-room"), "other draft"],
    ["unrelated-setting", "preserved"],
  ]);
  replace = vi.fn(() => {
    expect(entries.has(draftKey)).toBe(false);
    expect(entries.size).toBe(1);
  });
  vi.stubGlobal("window", {
    location: { replace },
    sessionStorage: {
      get length() {
        return entries.size;
      },
      key: (index: number) => [...entries.keys()][index] ?? null,
      removeItem: (key: string) => entries.delete(key),
    },
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("Clerk logout completion contract", () => {
  it("keeps drafts while pending and clears all Room drafts before navigation on completion", async () => {
    const pending = Promise.withResolvers<void>();
    let completed: (() => void) | undefined;
    dependencies.signOut.mockImplementation((callback: () => void) => {
      completed = callback;
      return pending.promise;
    });

    control().button.onClick();
    expect(control().button.disabled).toBe(true);
    expect(entries.get(draftKey)).toBe("synthetic private draft");
    expect(replace).not.toHaveBeenCalled();

    completed!();
    pending.resolve();
    await pending.promise;
    expect(replace).toHaveBeenCalledExactlyOnceWith("/");
    expect([...entries]).toEqual([["unrelated-setting", "preserved"]]);
  });

  it("retains drafts on failure, hides provider details and permits a successful retry", async () => {
    const failed = Promise.withResolvers<void>();
    dependencies.signOut.mockReturnValueOnce(failed.promise);
    control().button.onClick();
    failed.reject(new Error("synthetic-private-clerk-detail"));
    await failed.promise.catch(() => undefined);

    expect(control().button.disabled).toBe(false);
    expect(control().error).toBe("The session could not be ended. Try again.");
    expect(entries.get(draftKey)).toBe("synthetic private draft");
    expect(replace).not.toHaveBeenCalled();

    dependencies.signOut.mockImplementationOnce(async (callback: () => void) =>
      callback(),
    );
    control().button.onClick();
    expect(control().error).toBeUndefined();
    expect(replace).toHaveBeenCalledExactlyOnceWith("/");
  });

  it("still navigates after confirmed logout when browser storage is unavailable", () => {
    replace = vi.fn();
    vi.stubGlobal("window", {
      location: { replace },
      get sessionStorage() {
        throw new Error("Synthetic storage denied");
      },
    });
    dependencies.signOut.mockImplementation(async (callback: () => void) =>
      callback(),
    );
    control().button.onClick();
    expect(replace).toHaveBeenCalledExactlyOnceWith("/");
    expect(control().error).toBeUndefined();
  });
});
