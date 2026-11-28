import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({
  principal: vi.fn(),
  getMemory: vi.fn(),
  createProposal: vi.fn(),
}));

vi.mock("@/server/http/authenticated-route", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/server/http/authenticated-route")
  >()),
  authenticatedRoutePrincipal: dependencies.principal,
}));
vi.mock("@/server/domain/memory/shared-memory-runtime", () => ({
  getSharedMemoryRuntime: () => ({
    service: {
      getMemory: dependencies.getMemory,
      createProposal: dependencies.createProposal,
    },
  }),
}));

import { GET, POST } from "@/app/api/cases/[caseId]/shared-memory/route";

const actorId = "00000000-0000-4000-8000-000000000001";
const otherActorId = "00000000-0000-4000-8000-000000000002";
const caseId = "00000000-0000-4000-8000-000000000101";
const relationshipId = "00000000-0000-4000-8000-000000000201";
const context = { params: Promise.resolve({ caseId }) };
const memory = {
  private: { caseId, source: null, proposal: null, availableActions: [] },
  shared: {
    caseId,
    relationshipId,
    proposals: [],
    items: [],
    boundary: "Shared only.",
  },
};

function request(expectedActor?: string, method: "GET" | "POST" = "GET") {
  const headers = new Headers();
  if (expectedActor !== undefined) {
    headers.set("X-Emorapy-Expected-Principal", expectedActor);
  }
  if (method === "POST") {
    headers.set("Content-Type", "application/json");
    headers.set("Idempotency-Key", "shared-memory-compatibility-test");
  }
  return new NextRequest(`http://localhost/api/cases/${caseId}/shared-memory`, {
    method,
    headers,
    ...(method === "POST"
      ? {
          body: JSON.stringify({
            expectedPrivateProposalVersion: 1,
            target: "case_limited_perspective",
          }),
        }
      : {}),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  dependencies.principal.mockResolvedValue({ id: actorId });
  dependencies.getMemory.mockResolvedValue(memory);
  dependencies.createProposal.mockResolvedValue({
    memory,
    receipt: { commandType: "shared_memory.propose" },
  });
});

describe("Shared Memory GET expected-principal compatibility", () => {
  it("rejects a different, empty or malformed supplied actor before reading memory", async () => {
    expect((await GET(request(otherActorId), context)).status).toBe(401);
    expect((await GET(request(""), context)).status).toBe(400);
    expect((await GET(request("not-a-uuid"), context)).status).toBe(400);
    expect(dependencies.getMemory).not.toHaveBeenCalled();
  });

  it("allows a matching expected actor and existing GET callers without the header", async () => {
    for (const actor of [actorId, undefined]) {
      const response = await GET(request(actor), context);
      expect(response.status).toBe(200);
      expect((await response.json()).data).toEqual(memory);
    }
    expect(dependencies.getMemory).toHaveBeenCalledTimes(2);
    expect(dependencies.getMemory).toHaveBeenCalledWith(actorId, caseId);
  });

  it("preserves the legacy POST proposal contract without the header", async () => {
    const response = await POST(request(undefined, "POST"), context);
    expect(response.status).toBe(200);
    expect(dependencies.createProposal).toHaveBeenCalledWith(actorId, caseId, {
      expectedPrivateProposalVersion: 1,
      target: "case_limited_perspective",
      idempotencyKey: "shared-memory-compatibility-test",
    });
  });
});
