import type { Browser } from "@playwright/test";
import { afterEach, expect, it, vi } from "vitest";

import {
  createNativeSseRun,
  createUnrecordedNativePage,
  type NativeProbePage,
} from "../../scripts/qualification/pb001a-native-sse-run";

afterEach(() => vi.unstubAllEnvs());

it.each(["DEBUG", "PWDEBUG"])(
  "rejects %s before a native page can be used for login",
  async (variable) => {
    vi.stubEnv(variable, "1");
    const newContext = vi
      .fn()
      .mockRejectedValue(new Error("synthetic_launch_secret"));
    await expect(
      createUnrecordedNativePage({ newContext } as Pick<Browser, "newContext">),
    ).rejects.toThrow("debug_enabled");
    expect(newContext).not.toHaveBeenCalled();
  },
);

it("rejects an unknown mode before creating a BrowserContext", async () => {
  const newContext = vi.fn();
  await expect(
    createUnrecordedNativePage(
      { newContext } as Pick<Browser, "newContext">,
      "unknown" as "native",
    ),
  ).rejects.toThrow("native_page_invalid");
  expect(newContext).not.toHaveBeenCalled();
});

it("refuses native execution inside the recording-capable test runner", async () => {
  vi.stubEnv("TEST_WORKER_INDEX", "0");
  const newContext = vi.fn();
  await expect(
    createUnrecordedNativePage({ newContext } as Pick<Browser, "newContext">),
  ).rejects.toThrow("native_page_invalid");
  expect(newContext).not.toHaveBeenCalled();
});

it("does not expose a BrowserContext creation exception", async () => {
  const newContext = vi
    .fn()
    .mockRejectedValue(new Error("synthetic_launch_secret"));
  await expect(
    createUnrecordedNativePage(
      { newContext } as Pick<Browser, "newContext">,
      "synthetic",
    ),
  ).rejects.toThrow("native_page_invalid");
});

it("denies a missing grant before touching native identity or transport", async () => {
  const evaluate = vi.fn();
  const fetch = vi.fn();
  const run = createNativeSseRun({
    grant: undefined,
    readBinding: () => {
      throw new Error("must_not_observe_runtime_without_scope");
    },
    now: () => 1_000,
    monotonicNow: () => 1_000,
    fetch,
  });
  const page = {
    evaluate,
    url: () => "https://synthetic.example.test/about",
    isClosed: () => false,
  } as unknown as NativeProbePage;
  expect(await run.probe(page, "room")).toMatchObject({
    outcome: "denied",
    reason: "grant_invalid",
  });
  expect(evaluate).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});
