import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({
  principal: vi.fn(),
  parse: vi.fn(),
  read: vi.fn(),
  start: vi.fn(),
  setFit: vi.fn(),
  submitBallot: vi.fn(),
  confirmDraft: vi.fn(),
  finalizeCandidates: vi.fn(),
  requestRefinement: vi.fn(),
  proposeDraft: vi.fn(),
  continueWithoutPlan: vi.fn(),
}));
vi.mock("@/server/http/authenticated-route", async (original) => ({
  ...(await original<typeof import("@/server/http/authenticated-route")>()),
  authenticatedRoutePrincipal: dependencies.principal,
  parseAuthenticatedRequest: dependencies.parse,
  authenticatedIdempotencyKey: () => "active076-route-test",
}));
vi.mock("@/server/domain/room/room-runtime", () => ({
  getRoomRuntime: () => ({ repairPlanDesignService: dependencies }),
}));
import { GET as read } from "@/app/api/cases/[caseId]/repair-plan-design/route";
import { POST as start } from "@/app/api/cases/[caseId]/repair-plan-design-sessions/route";
import { PUT as fit } from "@/app/api/cases/[caseId]/repair-plan-design-sessions/[sessionId]/fit/route";
import { PUT as ballot } from "@/app/api/cases/[caseId]/repair-plan-design-sessions/[sessionId]/ballot/route";
import { PUT as confirm } from "@/app/api/cases/[caseId]/repair-plan-design-sessions/[sessionId]/confirmation/route";
import { POST as candidates } from "@/app/api/cases/[caseId]/repair-plan-design-sessions/[sessionId]/candidate-sets/route";
import { POST as refinement } from "@/app/api/cases/[caseId]/repair-plan-design-sessions/[sessionId]/refinement/route";
import { POST as draft } from "@/app/api/cases/[caseId]/repair-plan-design-sessions/[sessionId]/drafts/route";
import { POST as continueWithoutPlan } from "@/app/api/cases/[caseId]/repair-plan-design-sessions/[sessionId]/continue-without-plan/route";

const actor = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const caseId = "00000000-0000-4000-8000-000000000101";
const sessionId = "00000000-0000-4000-8000-000000000201";
const context = { params: Promise.resolve({ caseId, sessionId }) };
const cases = [
  { name: "read", method: "GET", handler: read, service: dependencies.read },
  {
    name: "start",
    method: "POST",
    handler: start,
    service: dependencies.start,
  },
  { name: "fit", method: "PUT", handler: fit, service: dependencies.setFit },
  {
    name: "ballot",
    method: "PUT",
    handler: ballot,
    service: dependencies.submitBallot,
  },
  {
    name: "confirm",
    method: "PUT",
    handler: confirm,
    service: dependencies.confirmDraft,
  },
  {
    name: "candidate set",
    method: "POST",
    handler: candidates,
    service: dependencies.finalizeCandidates,
  },
  {
    name: "refinement",
    method: "POST",
    handler: refinement,
    service: dependencies.requestRefinement,
  },
  {
    name: "draft",
    method: "POST",
    handler: draft,
    service: dependencies.proposeDraft,
  },
  {
    name: "continue without plan",
    method: "POST",
    handler: continueWithoutPlan,
    service: dependencies.continueWithoutPlan,
  },
] as const;
function request(method: string, expected?: string) {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Idempotency-Key": "active076-route-test",
  });
  if (expected !== undefined)
    headers.set("X-Emorapy-Expected-Principal", expected);
  return new NextRequest("http://localhost/api/design", {
    method,
    headers,
    ...(method === "GET" ? {} : { body: "{}" }),
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  dependencies.principal.mockResolvedValue({ id: actor });
  dependencies.parse.mockResolvedValue({});
  dependencies.read.mockResolvedValue({});
  for (const item of cases.slice(1))
    item.service.mockResolvedValue({
      design: {},
      receipt: {
        operationId: sessionId,
        committedAt: new Date(0).toISOString(),
        idempotencyStatus: "created",
      },
    });
});
describe.each(cases)("$name optional expected principal", (item) => {
  it.each([
    { name: "empty", value: "", status: 400 },
    { name: "malformed", value: "invalid", status: 400 },
    { name: "different", value: other, status: 401 },
  ])(
    "rejects $name before parse and domain service",
    async ({ value, status }) => {
      expect(
        (await item.handler(request(item.method, value), context)).status,
      ).toBe(status);
      expect(dependencies.parse).not.toHaveBeenCalled();
      expect(item.service).not.toHaveBeenCalled();
    },
  );
  it.each([
    { name: "matching", value: actor },
    { name: "absent", value: undefined },
  ])("allows $name with the authenticated actor", async ({ value }) => {
    expect(
      (await item.handler(request(item.method, value), context)).status,
    ).toBe(200);
    expect(item.service).toHaveBeenCalledOnce();
    expect(item.service.mock.calls[0]?.[0]).toBe(actor);
  });
});
