import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({
  principal: vi.fn(),
  runtime: vi.fn(),
  overview: vi.fn(),
  candidate: vi.fn(),
  create: vi.fn(),
  read: vi.fn(),
  edit: vi.fn(),
  decide: vi.fn(),
  accountAnalytics: vi.fn(),
  failureAnalytics: vi.fn(),
}));

vi.mock("@/server/http/authenticated-route", async (original) => ({
  ...(await original<typeof import("@/server/http/authenticated-route")>()),
  authenticatedRoutePrincipal: dependencies.principal,
}));
vi.mock("@/server/domain/relationship/relationship-runtime", () => ({
  getRelationshipRuntime: dependencies.runtime,
}));
vi.mock("@/server/domain/relationship/relationship-overview", () => ({
  getRelationshipOverview: dependencies.overview,
  findRelationshipCandidateByCode: dependencies.candidate,
}));
vi.mock("@/server/analytics/analytics-runtime", () => ({
  scheduleAccountAnalytics: dependencies.accountAnalytics,
  scheduleProductAnalyticsFailure: dependencies.failureAnalytics,
}));

import { GET as overview, POST as create } from "@/app/api/relationships/route";
import { GET as candidate } from "@/app/api/relationships/candidate/route";
import {
  GET as read,
  PATCH as edit,
} from "@/app/api/relationships/[proposalId]/route";
import { POST as decide } from "@/app/api/relationships/[proposalId]/decisions/route";

const actor = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const proposalId = "00000000-0000-4000-8000-000000000101";
const code = "ABCD2345EFGH";
const key = "relationship-linking-principal-test";
const expiresAt = "2030-01-01T00:00:00.000Z";
const context = { params: Promise.resolve({ proposalId }) };
const cases = [
  {
    name: "overview",
    method: "GET",
    handler: (r: NextRequest) => overview(r),
    invoke: dependencies.overview,
    args: [actor],
  },
  {
    name: "candidate",
    method: "GET",
    handler: (r: NextRequest) => candidate(r),
    invoke: dependencies.candidate,
    args: [actor, code],
  },
  {
    name: "proposal read",
    method: "GET",
    handler: (r: NextRequest) => read(r, context),
    invoke: dependencies.read,
    args: [actor, proposalId],
  },
  {
    name: "create",
    method: "POST",
    body: { inviteeUserId: other, neutralLabel: "Fictional link", expiresAt },
    handler: (r: NextRequest) => create(r),
    invoke: dependencies.create,
    args: [
      actor,
      {
        inviteeUserId: other,
        neutralLabel: "Fictional link",
        expiresAt: new Date(expiresAt),
        idempotencyKey: key,
      },
    ],
  },
  {
    name: "edit",
    method: "PATCH",
    body: { expectedVersion: 1, neutralLabel: "Fictional link", expiresAt },
    handler: (r: NextRequest) => edit(r, context),
    invoke: dependencies.edit,
    args: [
      actor,
      proposalId,
      {
        expectedVersion: 1,
        neutralLabel: "Fictional link",
        expiresAt: new Date(expiresAt),
        idempotencyKey: key,
      },
    ],
  },
  {
    name: "decision",
    method: "POST",
    body: { proposalVersion: 1, expectedVersion: 1, decision: "accept" },
    handler: (r: NextRequest) => decide(r, context),
    invoke: dependencies.decide,
    args: [
      actor,
      proposalId,
      { proposalVersion: 1, expectedVersion: 1, decision: "accept" },
    ],
  },
] as const;

function request(
  method: "GET" | "POST" | "PATCH",
  body?: object,
  expected?: string,
) {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Idempotency-Key": key,
  });
  if (expected !== undefined)
    headers.set("X-Emorapy-Expected-Principal", expected);
  return new NextRequest(
    `http://localhost/api/relationships/candidate?connectionCode=${code}`,
    { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) },
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  dependencies.principal.mockResolvedValue({ id: actor });
  dependencies.overview.mockResolvedValue({ proposal: null, lifecycle: null });
  dependencies.candidate.mockResolvedValue({ id: other });
  dependencies.read.mockResolvedValue({ id: proposalId });
  const result = {
    proposal: { id: proposalId, status: "accepted_by_one" },
    receipt: {
      operationId: proposalId,
      targetId: proposalId,
      idempotencyStatus: "created",
      committedAt: expiresAt,
    },
  };
  for (const method of [
    dependencies.create,
    dependencies.edit,
    dependencies.decide,
  ])
    method.mockResolvedValue(result);
  dependencies.runtime.mockReturnValue({
    service: {
      createProposal: dependencies.create,
      getProposal: dependencies.read,
      editProposal: dependencies.edit,
      decideProposal: dependencies.decide,
    },
  });
});

describe.each(cases)("[ACTIVE-084] $name expected principal", (item) => {
  it.each([
    { name: "empty", value: "", status: 400, code: "invalid_request" },
    {
      name: "malformed",
      value: "invalid",
      status: 400,
      code: "invalid_request",
    },
    {
      name: "different principal",
      value: other,
      status: 401,
      code: "unauthenticated",
    },
  ])(
    "rejects $name before domain or analytics",
    async ({ value, status, code: expectedCode }) => {
      const response = await item.handler(
        request(item.method, "body" in item ? item.body : undefined, value),
      );
      expect.soft(response.status).toBe(status);
      expect.soft((await response.json()).error?.code).toBe(expectedCode);
      expect.soft(dependencies.principal).toHaveBeenCalledOnce();
      expect.soft(item.invoke).not.toHaveBeenCalled();
      expect.soft(dependencies.runtime).not.toHaveBeenCalled();
      expect.soft(dependencies.accountAnalytics).not.toHaveBeenCalled();
      expect.soft(dependencies.failureAnalytics).not.toHaveBeenCalled();
      if (status === 401)
        expect.soft(response.headers.get("cache-control")).toBe("no-store");
    },
  );
  it.each([
    { name: "matching", value: actor },
    { name: "absent legacy header", value: undefined },
  ])("accepts $name", async ({ value }) => {
    const response = await item.handler(
      request(item.method, "body" in item ? item.body : undefined, value),
    );
    expect(response.status).toBe(200);
    expect(item.invoke).toHaveBeenCalledExactlyOnceWith(...item.args);
  });
});
