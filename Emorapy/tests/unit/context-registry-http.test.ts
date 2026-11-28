import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ContextRegistry } from "@/features/context-memory/context-registry";
import { ApplicationError } from "@/shared/contracts/application-error";
import { registryCollections } from "@/shared/contracts/context-registry";

const mocks = vi.hoisted(() => ({ principal: vi.fn(), read: vi.fn() }));
vi.mock("@/server/http/authenticated-route", () => ({
  authenticatedRoutePrincipal: mocks.principal,
}));
vi.mock("@/server/application/context-registry", () => ({
  readContextRegistryUsing: mocks.read,
}));
vi.mock("@/server/data/database", () => ({
  getDatabaseConnection: () => ({ database: "fictional-database" }),
}));
vi.mock("@/server/config/application-runtime-environment", () => ({
  getApplicationRuntimeEnvironment: () => ({
    DEMO_FIXTURE_NAMESPACE: "registry-test",
    SESSION_SIGNING_SECRET: "fictional-registry-secret-with-sufficient-length",
  }),
}));

import { GET } from "@/app/api/memory/registry/route";

const principalId = randomUUID();
const now = new Date("2026-10-01T12:00:00Z");
describe("Context registry rendering", () => {
  it("renders all seven native disclosures without an initial record/detail payload", () => {
    const html = renderToStaticMarkup(
      createElement(ContextRegistry, {
        principalId,
        onSharedInvalidated: () => undefined,
      }),
    );
    expect(html.match(/<details/g)).toHaveLength(7);
    expect(html.match(/<summary/g)).toHaveLength(7);
    expect(html).not.toContain("/api/memory");
    expect(html).not.toContain("/cases/");
    expect(html).not.toContain("/rooms/");
    expect(html).not.toContain("Verified for this list");
  });
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.principal.mockResolvedValue({ id: principalId });
  mocks.read.mockResolvedValue({
    collection: "preferences",
    state: "verified",
    records: [],
    nextCursor: null,
    verifiedAt: now.toISOString(),
    freshForMs: 60_000,
  });
});

function request(query: string, expected: string = principalId) {
  return new NextRequest(`http://localhost/api/memory/registry?${query}`, {
    headers: { "X-Emorapy-Expected-Principal": expected },
  });
}

describe("Registry HTTP admission", () => {
  it.each(registryCollections)(
    "serves %s with server-owned identity and no-store",
    async (collection) => {
      const response = await GET(request(`collection=${collection}`));
      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      expect(response.headers.get("Vary")).toContain("Cookie");
      expect(mocks.read).toHaveBeenCalledWith(
        expect.objectContaining({
          actorUserId: principalId,
          fixtureNamespace: "registry-test",
          collection,
        }),
      );
    },
  );
  it.each([
    "",
    "collection=unknown",
    "collection=preferences&owner=other",
    "collection=preferences&pageSize=50",
    "collection=preferences&status=active",
    "collection=preferences&collection=private_memories",
    "collection=preferences&cursor=",
  ])("rejects browser-controlled authority/query shape: %s", async (query) => {
    const response = await GET(request(query));
    expect(response.status).toBe(400);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect(mocks.read).not.toHaveBeenCalled();
  });
  it("rejects an account switch before reading any domain records", async () => {
    const response = await GET(request("collection=preferences", randomUUID()));
    expect(response.status).toBe(401);
    expect(mocks.read).not.toHaveBeenCalled();
  });
  it("propagates authentication and domain failures with no-store and no internal details", async () => {
    mocks.principal.mockRejectedValueOnce(
      new ApplicationError("unauthenticated"),
    );
    const anonymous = await GET(request("collection=preferences"));
    expect(anonymous.status).toBe(401);
    mocks.read.mockRejectedValueOnce(new Error("PRIVATE_DRIVER_CANARY"));
    const unavailable = await GET(request("collection=preferences"));
    expect(unavailable.status).toBe(500);
    expect(unavailable.headers.get("Cache-Control")).toContain("no-store");
    expect(await unavailable.text()).not.toContain("PRIVATE_DRIVER_CANARY");
  });
});
