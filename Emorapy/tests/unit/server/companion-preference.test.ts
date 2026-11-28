import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { GET, POST } from "@/app/api/support-workspace/route";
import type { CurrentPrincipal } from "@/server/auth/current-principal-contract";
import { getSupportWorkspace } from "@/server/domain/support-workspace/support-workspace";

const authenticate = vi.hoisted(() => vi.fn<() => Promise<CurrentPrincipal>>());

vi.mock("@/server/http/authenticated-route", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/server/http/authenticated-route")
  >()),
  authenticatedRoutePrincipal: authenticate,
}));

const first: CurrentPrincipal = {
  id: "8b84b792-1d56-41bb-bc7b-f33cdf2d365d",
  displayName: "First fictional account",
  avatarKey: "first",
  fictional: true,
  authProvider: "clerk",
  connectionCode: null,
  sessionExpiresAt: null,
  availableActions: ["sign_out"],
};
const second = { ...first, id: "d5471abd-d498-4db9-b451-29b17e8eff71" };
const origin = "http://localhost";
let fixture: Awaited<ReturnType<typeof mkdtempDisposable>>;

function request(principalId: string, body?: unknown, requestOrigin = origin) {
  return new NextRequest(`${origin}/api/support-workspace?view=companion`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      "X-Emorapy-Expected-Principal": principalId,
      ...(body === undefined
        ? {}
        : { "Content-Type": "application/json", Origin: requestOrigin }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

beforeEach(async () => {
  fixture = await mkdtempDisposable(
    path.join(tmpdir(), "companion-preference-"),
  );
  vi.stubEnv("APP_ENV", "test");
  vi.stubEnv("SUPPORT_WORKSPACE_ROOT", fixture.path);
  authenticate.mockResolvedValue(first);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  authenticate.mockReset();
  await fixture.remove();
});

it("starts unset, saves and changes the choice, and isolates accounts", async () => {
  const initial = await GET(request(first.id));
  expect(initial.headers.get("cache-control")).toBe("private, no-store");
  expect(await initial.json()).toMatchObject({ data: { pet: null } });

  const saved = await POST(request(first.id, { pet: "capybara" }));
  expect(await saved.json()).toMatchObject({ data: { pet: "capybara" } });
  // The server-rendered Chat Room reads from a fresh workspace for the same owner.
  await expect(getSupportWorkspace(first).readCompanion()).resolves.toEqual({
    pet: "capybara",
  });

  authenticate.mockResolvedValue(second);
  expect((await GET(request(first.id))).status).toBe(401);
  const secondInitial = await GET(request(second.id));
  expect(await secondInitial.json()).toMatchObject({ data: { pet: null } });
  expect((await POST(request(second.id, { pet: "capybara" }))).status).toBe(
    200,
  );

  authenticate.mockResolvedValue(first);
  expect((await POST(request(first.id, { pet: "cat" }))).status).toBe(200);
  expect(await (await GET(request(first.id))).json()).toMatchObject({
    data: { pet: "cat" },
  });
  await expect(getSupportWorkspace(second).readCompanion()).resolves.toEqual({
    pet: "capybara",
  });
  await expect(
    getSupportWorkspace(first).readMemory({ kind: "profile" }),
  ).resolves.toMatchObject({ markdown: "", revision: "missing" });
});

it("rejects unsupported pets, owner overrides, and cross-origin writes", async () => {
  expect((await POST(request(first.id, { pet: "dog" }))).status).toBe(400);
  const ownerOverride = await POST(
    request(first.id, { pet: "cat", owner: second.id }),
  );
  expect(ownerOverride.status).toBe(400);
  const crossOrigin = await POST(
    request(first.id, { pet: "cat" }, "https://fictional.example"),
  );
  expect(crossOrigin.status).toBe(403);
  await expect(getSupportWorkspace(first).readCompanion()).resolves.toEqual({
    pet: null,
  });
});
