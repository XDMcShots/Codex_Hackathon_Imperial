import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { focusAuthenticatedPage } from "@/features/session/focus-authenticated-page";

let attributes: Set<string>;
let pending: boolean;
let mutation: () => void;
let frames: Map<number, FrameRequestCallback>;
let nextFrame: number;
let disconnect: ReturnType<typeof vi.fn>;
let target: HTMLElement;
let cleanup: (() => void) | undefined;

beforeEach(() => {
  attributes = new Set();
  pending = false;
  frames = new Map();
  nextFrame = 0;
  disconnect = vi.fn();
  target = { isConnected: true, focus: vi.fn() } as unknown as HTMLElement;
  vi.stubGlobal(
    "MutationObserver",
    class {
      constructor(callback: () => void) {
        mutation = callback;
      }
      observe() {}
      disconnect = disconnect;
    },
  );
  vi.stubGlobal("document", {
    readyState: "complete",
    documentElement: { hasAttribute: (name: string) => attributes.has(name) },
    querySelector: () => (pending ? {} : null),
  });
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), {
      requestAnimationFrame: (callback: FrameRequestCallback) => {
        const id = ++nextFrame;
        frames.set(id, callback);
        return id;
      },
      cancelAnimationFrame: (id: number) => frames.delete(id),
    }),
  );
});

afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  vi.unstubAllGlobals();
});

function renderFrame() {
  const callbacks = [...frames.values()];
  frames.clear();
  for (const callback of callbacks) callback(0);
}

describe("authenticated fragment focus", () => {
  it("respects a caller's focus boundary when the delayed frame runs", () => {
    let focusIsAvailable = true;
    cleanup = focusAuthenticatedPage(target, () => focusIsAvailable);
    focusIsAvailable = false;
    renderFrame();
    expect(target.focus).not.toHaveBeenCalled();
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it("waits for both document load and all freshness presentation markers", () => {
    Object.assign(document, { readyState: "interactive" });
    attributes.add("data-authenticated-page-stale");
    pending = true;
    cleanup = focusAuthenticatedPage(target);
    renderFrame();
    expect(target.focus).not.toHaveBeenCalled();

    Object.assign(document, { readyState: "complete" });
    window.dispatchEvent(new Event("load"));
    attributes.clear();
    mutation();
    renderFrame();
    expect(target.focus).not.toHaveBeenCalled();

    pending = false;
    mutation();
    renderFrame();
    expect(target.focus).toHaveBeenCalledOnce();
    expect(disconnect).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event("load"));
    renderFrame();
    expect(target.focus).toHaveBeenCalledOnce();
  });

  it("defers a scheduled focus if principal validation starts before rendering", () => {
    cleanup = focusAuthenticatedPage(target);
    pending = true;
    renderFrame();
    expect(target.focus).not.toHaveBeenCalled();
    expect(disconnect).not.toHaveBeenCalled();
    pending = false;
    mutation();
    renderFrame();
    expect(target.focus).toHaveBeenCalledOnce();
  });

  it("cancels a pending frame and load listener on unmount", () => {
    cleanup = focusAuthenticatedPage(target);
    cleanup();
    renderFrame();
    window.dispatchEvent(new Event("load"));
    renderFrame();
    expect(target.focus).not.toHaveBeenCalled();
  });

  it.each(["invalid", "detached"])("does not focus a %s target", (state) => {
    cleanup = focusAuthenticatedPage(target);
    if (state === "invalid")
      attributes.add("data-authenticated-principal-invalid");
    else Object.assign(target, { isConnected: false });
    renderFrame();
    expect(target.focus).not.toHaveBeenCalled();
    expect(disconnect).toHaveBeenCalledOnce();
  });
});
