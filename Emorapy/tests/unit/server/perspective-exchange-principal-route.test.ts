import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({
  principal: vi.fn(),
  propose: vi.fn(),
  decide: vi.fn(),
  draft: vi.fn(),
  action: vi.fn(),
}));

vi.mock("@/server/http/authenticated-route", async (original) => ({
  ...(await original<typeof import("@/server/http/authenticated-route")>()),
  authenticatedRoutePrincipal: dependencies.principal,
}));
vi.mock("@/server/domain/room/room-runtime", () => ({
  getRoomRuntime: () => ({
    perspectiveExchangeConsentService: {
      propose: dependencies.propose,
      decide: dependencies.decide,
    },
    perspectiveExchangeActionService: {
      saveDraft: dependencies.draft,
      act: dependencies.action,
    },
  }),
}));

import { POST as propose } from "@/app/api/cases/[caseId]/modules/perspective-exchange/route";
import { POST as decide } from "@/app/api/cases/[caseId]/modules/[moduleId]/decisions/route";
import { POST as draft } from "@/app/api/cases/[caseId]/modules/[moduleId]/draft/route";
import { POST as action } from "@/app/api/cases/[caseId]/modules/[moduleId]/actions/route";

const actor = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const caseId = "00000000-0000-4000-8000-000000000101";
const moduleId = "00000000-0000-4000-8000-000000000102";
const key = "perspective-principal-route-test";
const cases = [
  {
    name: "proposal",
    body: { expectedRoomVersion: 1 },
    invoke: dependencies.propose,
    handler: (request: NextRequest) =>
      propose(request, { params: Promise.resolve({ caseId }) }),
    args: [actor, caseId, { expectedRoomVersion: 1, idempotencyKey: key }],
  },
  {
    name: "decision",
    body: {
      decision: "accept",
      expectedProposalVersion: 1,
      expectedStateVersion: 1,
    },
    invoke: dependencies.decide,
    handler: (request: NextRequest) =>
      decide(request, { params: Promise.resolve({ caseId, moduleId }) }),
    args: [
      actor,
      caseId,
      moduleId,
      {
        decision: "accept",
        expectedProposalVersion: 1,
        expectedStateVersion: 1,
        idempotencyKey: key,
      },
    ],
  },
  {
    name: "private draft",
    body: {
      step: "first_perspective",
      exactText: "Fictional private draft",
      expectedDraftVersion: 0,
      expectedProposalVersion: 1,
      expectedStateVersion: 1,
    },
    invoke: dependencies.draft,
    handler: (request: NextRequest) =>
      draft(request, { params: Promise.resolve({ caseId, moduleId }) }),
    args: [
      actor,
      caseId,
      moduleId,
      {
        step: "first_perspective",
        exactText: "Fictional private draft",
        expectedDraftVersion: 0,
        expectedProposalVersion: 1,
        expectedStateVersion: 1,
        idempotencyKey: key,
      },
    ],
  },
  {
    name: "action",
    body: {
      action: "leave",
      expectedProposalVersion: 1,
      expectedStateVersion: 1,
    },
    invoke: dependencies.action,
    handler: (request: NextRequest) =>
      action(request, { params: Promise.resolve({ caseId, moduleId }) }),
    args: [
      actor,
      caseId,
      moduleId,
      {
        action: "leave",
        expectedProposalVersion: 1,
        expectedStateVersion: 1,
        idempotencyKey: key,
      },
    ],
  },
] as const;

function request(body: object, expected?: string) {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Idempotency-Key": key,
  });
  if (expected !== undefined)
    headers.set("X-Emorapy-Expected-Principal", expected);
  return new NextRequest("http://localhost/api/cases/test/modules", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  dependencies.principal.mockResolvedValue({ id: actor });
  for (const method of [
    dependencies.propose,
    dependencies.decide,
    dependencies.draft,
    dependencies.action,
  ]) {
    method.mockResolvedValue({
      module: { id: moduleId },
      receipt: { operationId: moduleId },
    });
  }
});

describe.each(cases)("[ACTIVE-070] $name expected principal", (item) => {
  it.each([
    { name: "empty", value: "", status: 400 },
    { name: "malformed", value: "invalid", status: 400 },
    { name: "different actor", value: other, status: 401 },
  ])("rejects $name before the domain call", async ({ value, status }) => {
    const response = await item.handler(request(item.body, value));
    expect.soft(response.status).toBe(status);
    if (status === 401)
      expect.soft(response.headers.get("cache-control")).toBe("no-store");
    expect.soft(item.invoke).not.toHaveBeenCalled();
  });
  it.each([
    { name: "matching", value: actor },
    { name: "absent legacy header", value: undefined },
  ])("allows $name", async ({ value }) => {
    const response = await item.handler(request(item.body, value));
    expect(response.status).toBe(200);
    expect(item.invoke).toHaveBeenCalledExactlyOnceWith(...item.args);
  });
});
