import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({
  principal: vi.fn(),
  runtime: vi.fn(),
  get: vi.fn(),
  pause: vi.fn(),
  unlink: vi.fn(),
  create: vi.fn(),
  decide: vi.fn(),
  withdraw: vi.fn(),
}));

vi.mock("@/server/http/relationship-route", async (original) => ({
  ...(await original<typeof import("@/server/http/relationship-route")>()),
  relationshipRoutePrincipal: dependencies.principal,
}));
vi.mock("@/server/domain/relationship/relationship-runtime", () => ({
  getRelationshipRuntime: dependencies.runtime,
}));

import { GET as get } from "@/app/api/relationships/[proposalId]/lifecycle/route";
import { POST as pause } from "@/app/api/relationships/[proposalId]/pause/route";
import { POST as unlink } from "@/app/api/relationships/[proposalId]/unlink/route";
import { POST as create } from "@/app/api/relationships/[proposalId]/resume-proposals/route";
import { POST as decide } from "@/app/api/relationships/[proposalId]/resume-proposals/[resumeProposalId]/decisions/route";
import { POST as withdraw } from "@/app/api/relationships/[proposalId]/resume-proposals/[resumeProposalId]/withdraw/route";

const actor = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const proposalId = "00000000-0000-4000-8000-000000000101";
const resumeProposalId = "00000000-0000-4000-8000-000000000102";
const key = "relationship-principal-route-test";
const expiresAt = "2030-01-01T00:00:00.000Z";
const context = { params: Promise.resolve({ proposalId, resumeProposalId }) };
const cases = [
  {
    name: "lifecycle read",
    handler: get,
    method: "GET",
    invoke: dependencies.get,
    args: [actor, proposalId],
  },
  {
    name: "pause",
    handler: pause,
    method: "POST",
    body: { expectedVersion: 1 },
    invoke: dependencies.pause,
    args: [actor, proposalId, { expectedVersion: 1, idempotencyKey: key }],
  },
  {
    name: "unlink",
    handler: unlink,
    method: "POST",
    body: { expectedVersion: 1 },
    invoke: dependencies.unlink,
    args: [actor, proposalId, { expectedVersion: 1, idempotencyKey: key }],
  },
  {
    name: "resume proposal",
    handler: create,
    method: "POST",
    body: { expectedRelationshipVersion: 1, expiresAt },
    invoke: dependencies.create,
    args: [
      actor,
      proposalId,
      {
        expectedRelationshipVersion: 1,
        expiresAt: new Date(expiresAt),
        idempotencyKey: key,
      },
    ],
  },
  {
    name: "resume decision",
    handler: decide,
    method: "POST",
    body: {
      proposalVersion: 1,
      expectedRelationshipVersion: 1,
      decision: "accept",
    },
    invoke: dependencies.decide,
    args: [
      actor,
      proposalId,
      resumeProposalId,
      {
        proposalVersion: 1,
        expectedRelationshipVersion: 1,
        decision: "accept",
        idempotencyKey: key,
      },
    ],
  },
  {
    name: "resume withdrawal",
    handler: withdraw,
    method: "POST",
    body: { proposalVersion: 1, expectedRelationshipVersion: 1 },
    invoke: dependencies.withdraw,
    args: [
      actor,
      proposalId,
      resumeProposalId,
      {
        proposalVersion: 1,
        expectedRelationshipVersion: 1,
        idempotencyKey: key,
      },
    ],
  },
] as const;

function request(method: "GET" | "POST", body?: object, expected?: string) {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Idempotency-Key": key,
  });
  if (expected !== undefined)
    headers.set("X-Emorapy-Expected-Principal", expected);
  return new NextRequest("http://localhost/api/relationships/test", {
    method,
    headers,
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  dependencies.principal.mockResolvedValue({ id: actor });
  dependencies.get.mockResolvedValue({ id: proposalId });
  for (const method of [
    dependencies.pause,
    dependencies.unlink,
    dependencies.create,
    dependencies.decide,
    dependencies.withdraw,
  ])
    method.mockResolvedValue({
      lifecycle: { id: proposalId },
      receipt: { operationId: proposalId },
    });
  dependencies.runtime.mockReturnValue({
    lifecycleService: {
      getLifecycle: dependencies.get,
      pause: dependencies.pause,
      unlink: dependencies.unlink,
      createResumeProposal: dependencies.create,
      decideResumeProposal: dependencies.decide,
      withdrawResumeProposal: dependencies.withdraw,
    },
  });
});

describe.each(cases)("[ACTIVE-083] $name expected principal", (item) => {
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
    "rejects $name before runtime/domain access",
    async ({ value, status, code }) => {
      const response = await item.handler(
        request(item.method, "body" in item ? item.body : undefined, value),
        context,
      );
      expect.soft(response.status).toBe(status);
      expect.soft((await response.json()).error?.code).toBe(code);
      expect.soft(dependencies.runtime).not.toHaveBeenCalled();
      expect.soft(item.invoke).not.toHaveBeenCalled();
      if (status === 401)
        expect.soft(response.headers.get("cache-control")).toBe("no-store");
    },
  );
  it.each([
    { name: "matching principal", value: actor },
    { name: "absent legacy header", value: undefined },
  ])("accepts $name", async ({ value }) => {
    const response = await item.handler(
      request(item.method, "body" in item ? item.body : undefined, value),
      context,
    );
    expect(response.status).toBe(200);
    expect(item.invoke).toHaveBeenCalledExactlyOnceWith(...item.args);
  });
});
