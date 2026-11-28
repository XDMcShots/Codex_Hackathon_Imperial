import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({
  principal: vi.fn(),
  correctItem: vi.fn(),
  withdrawItem: vi.fn(),
  decideProposal: vi.fn(),
}));

vi.mock("@/server/http/authenticated-route", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/server/http/authenticated-route")
  >()),
  authenticatedRoutePrincipal: dependencies.principal,
}));
vi.mock("@/server/domain/memory/shared-memory-runtime", () => ({
  getSharedMemoryRuntime: () => ({ service: dependencies }),
}));

import { POST as correct } from "@/app/api/cases/[caseId]/shared-memory/items/[itemId]/corrections/route";
import { POST as withdraw } from "@/app/api/cases/[caseId]/shared-memory/items/[itemId]/withdraw/route";
import { POST as decide } from "@/app/api/cases/[caseId]/shared-memory/proposals/[proposalId]/decisions/route";

const actorId = "00000000-0000-4000-8000-000000000001";
const otherActorId = "00000000-0000-4000-8000-000000000002";
const caseId = "00000000-0000-4000-8000-000000000101";
const itemId = "00000000-0000-4000-8000-000000000201";
const proposalId = "00000000-0000-4000-8000-000000000301";
const key = "shared-memory-command-principal-test";

const cases = [
  {
    name: "correction",
    body: { expectedItemVersion: 1, exactText: "A fictional correction." },
    method: dependencies.correctItem,
    target: itemId,
    invoke: (request: NextRequest) =>
      correct(request, { params: Promise.resolve({ caseId, itemId }) }),
  },
  {
    name: "withdrawal",
    body: { expectedItemVersion: 1 },
    method: dependencies.withdrawItem,
    target: itemId,
    invoke: (request: NextRequest) =>
      withdraw(request, { params: Promise.resolve({ caseId, itemId }) }),
  },
  {
    name: "decision",
    body: { expectedProposalVersion: 1, decision: "accept" },
    method: dependencies.decideProposal,
    target: proposalId,
    invoke: (request: NextRequest) =>
      decide(request, { params: Promise.resolve({ caseId, proposalId }) }),
  },
] as const;

function request(body: object, expectedActor?: string) {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Idempotency-Key": key,
  });
  if (expectedActor !== undefined)
    headers.set("X-Emorapy-Expected-Principal", expectedActor);
  return new NextRequest("http://localhost/api/shared-memory/test", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  dependencies.principal.mockResolvedValue({ id: actorId });
  for (const item of cases) {
    item.method.mockResolvedValue({
      memory: { shared: { caseId } },
      receipt: { commandType: `shared_memory.${item.name}` },
    });
  }
});

describe.each(cases)(
  "Shared Memory $name expected-principal compatibility",
  (item) => {
    it.each([
      { value: "", expectedStatus: 400, name: "empty" },
      { value: "not-a-uuid", expectedStatus: 400, name: "malformed" },
      { value: otherActorId, expectedStatus: 401, name: "different" },
    ])(
      "rejects $name before invoking the service",
      async ({ value, expectedStatus }) => {
        const response = await item.invoke(request(item.body, value));
        expect(response.status).toBe(expectedStatus);
        expect(item.method).not.toHaveBeenCalled();
      },
    );

    it.each([
      { value: actorId, name: "matching" },
      { value: undefined, name: "absent" },
    ])("allows $name expected principal", async ({ value }) => {
      const response = await item.invoke(request(item.body, value));
      expect(response.status).toBe(200);
      expect(item.method).toHaveBeenCalledExactlyOnceWith(
        actorId,
        caseId,
        item.target,
        { ...item.body, idempotencyKey: key },
      );
    });
  },
);
