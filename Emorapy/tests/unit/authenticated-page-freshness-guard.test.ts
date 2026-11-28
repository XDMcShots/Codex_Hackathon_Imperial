import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hooks = vi.hoisted(() => ({
  effects: [] as Array<() => void | (() => void)>,
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect: (effect: () => void | (() => void)) => hooks.effects.push(effect),
  useState: (value: unknown) => [value, vi.fn()],
}));

import { AuthenticatedPageFreshnessGuard } from "@/features/session/authenticated-page-freshness-guard";

let reload: ReturnType<typeof vi.fn>;
let fetcher: ReturnType<typeof vi.fn>;
let cleanup: (() => void) | void;
let entries: Map<string, string>;

beforeEach(() => {
  hooks.effects = [];
  reload = vi.fn();
  fetcher = vi.fn();
  entries = new Map([["emorapy:room-draft:v1:actor:room", "private draft"]]);
  vi.stubGlobal("fetch", fetcher);
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), {
      location: { reload },
      sessionStorage: {
        get length() {
          return entries.size;
        },
        key: (index: number) => [...entries.keys()][index] ?? null,
        removeItem: (key: string) => entries.delete(key),
      },
    }),
  );
  vi.stubGlobal(
    "document",
    Object.assign(new EventTarget(), {
      visibilityState: "visible",
      hasFocus: () => true,
      documentElement: {
        setAttribute: vi.fn(),
        removeAttribute: vi.fn(),
        hasAttribute: () => false,
      },
    }),
  );
});
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  vi.unstubAllGlobals();
});

function mount() {
  AuthenticatedPageFreshnessGuard({ expectedPrincipalId: "actor" });
  cleanup = hooks.effects[0]?.();
}
const principal = (id = "actor") =>
  new Response(JSON.stringify({ data: { id } }));

describe("authenticated page validation races", () => {
  it("ignores an older failed response after a newer validation succeeds", async () => {
    const old = Promise.withResolvers<Response>();
    fetcher.mockReturnValueOnce(old.promise).mockResolvedValue(principal());
    mount();
    window.dispatchEvent(new Event("pageshow"));
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    old.resolve(new Response("{}", { status: 401 }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reload).not.toHaveBeenCalled();
    expect(entries.size).toBe(1);
  });
  it("ignores a rejected validation after unmount", async () => {
    const old = Promise.withResolvers<Response>();
    fetcher.mockReturnValue(old.promise);
    mount();
    cleanup?.();
    old.reject(new Error("synthetic network failure"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reload).not.toHaveBeenCalled();
  });
  it.each(["other", "signed_out"])(
    "clears drafts only on confirmed identity change: %s",
    async (identity) => {
      fetcher.mockResolvedValue(
        identity === "signed_out"
          ? new Response("{}", { status: 401 })
          : principal(identity),
      );
      mount();
      await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
      expect(entries.size).toBe(0);
    },
  );
  it("preserves drafts on temporary validation failure", async () => {
    fetcher.mockRejectedValue(new Error("offline"));
    mount();
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(entries.size).toBe(1);
  });
  it("does not validate a focus event while the document is hidden", async () => {
    fetcher.mockResolvedValue(principal());
    mount();
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());

    (document as unknown as { visibilityState: string }).visibilityState =
      "hidden";
    window.dispatchEvent(new Event("focus"));

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetcher).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
  });
});
