import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let invalidated = false;
const invalidate = vi.hoisted(() => vi.fn());

vi.mock("@/features/session/invalidate-authenticated-page", () => ({
  invalidateAuthenticatedPage: invalidate,
}));

import { outcomeRequest } from "@/features/outcome/outcome-request";

describe("Private Outcome request identity boundary", () => {
  beforeEach(() => {
    invalidated = false;
    invalidate.mockReset();
    invalidate.mockImplementation(() => {
      invalidated = true;
    });
    vi.stubGlobal("document", {
      documentElement: {
        hasAttribute: (name: string) =>
          name === "data-authenticated-principal-invalid" && invalidated,
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("invalidates the mounted page when a request follows a redirect", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ redirected: true, status: 200 });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      outcomeRequest("actor-a", "/api/test", {}, () => true),
    ).rejects.toBeInstanceOf(Error);
    expect(invalidate).toHaveBeenCalledOnce();
    expect(invalidated).toBe(true);
  });

  it("rejects an in-flight 200 and prevents new requests after observed invalidation", async () => {
    let finishRequest: (value: {
      redirected: boolean;
      status: number;
    }) => void = () => {};
    const fetchMock = vi.fn(
      () =>
        new Promise<{ redirected: boolean; status: number }>((resolve) => {
          finishRequest = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const pending = outcomeRequest("actor-a", "/api/test", {}, () => true);
    expect(fetchMock).toHaveBeenCalledOnce();
    invalidated = true;
    finishRequest({ redirected: false, status: 200 });
    await expect(pending).rejects.toBeInstanceOf(Error);
    await expect(
      outcomeRequest("actor-a", "/api/another", {}, () => true),
    ).rejects.toBeInstanceOf(Error);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([401, 200])(
    "does not invalidate a newer page when an obsolete request returns %s",
    async (status) => {
      let current = true;
      let finishRequest: (value: {
        redirected: boolean;
        status: number;
      }) => void = () => {};
      vi.stubGlobal(
        "fetch",
        vi.fn(
          () =>
            new Promise<{ redirected: boolean; status: number }>((resolve) => {
              finishRequest = resolve;
            }),
        ),
      );
      const pending = outcomeRequest("actor-a", "/api/test", {}, () => current);
      current = false;
      finishRequest({ redirected: false, status });
      await expect(pending).rejects.toBeInstanceOf(Error);
      expect(invalidate).not.toHaveBeenCalled();
    },
  );
});
