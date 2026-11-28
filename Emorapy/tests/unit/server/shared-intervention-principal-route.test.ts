import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({
  principal: vi.fn(),
  direct: vi.fn(),
  guide: vi.fn(),
}));
vi.mock("@/server/http/authenticated-route", async (original) => ({
  ...(await original<typeof import("@/server/http/authenticated-route")>()),
  authenticatedRoutePrincipal: dependencies.principal,
}));
vi.mock("@/server/analytics/analytics-runtime", () => ({
  scheduleAccountAnalytics: vi.fn(),
  scheduleProductAnalyticsFailure: vi.fn(),
}));
vi.mock("@/server/domain/room/room-runtime", () => ({
  getRoomRuntime: () => ({
    environment: { APP_ENV: "test" },
    sharedInterventionService: { request: dependencies.direct },
    sharedGuideInterventionService: { request: dependencies.guide },
  }),
}));
import { POST as direct } from "@/app/api/cases/[caseId]/interventions/route";
import { POST as guide } from "@/app/api/cases/[caseId]/interventions/guide/route";

const actor = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const caseId = "00000000-0000-4000-8000-000000000101";
const messageId = "00000000-0000-4000-8000-000000000201";
const selectedId = "00000000-0000-4000-8000-000000000301";
const context = { params: Promise.resolve({ caseId }) };
const cases = [
  {
    name: "direct",
    handler: direct,
    invoke: dependencies.direct,
    body: {
      directMentionMessageId: messageId,
      expectedRoomVersion: 1,
      expectedCharterVersion: 1,
    },
  },
  {
    name: "guide",
    handler: guide,
    invoke: dependencies.guide,
    body: {
      directMentionMessageId: messageId,
      selectedMessageId: selectedId,
      expectedRoomVersion: 1,
      expectedCharterVersion: 1,
    },
  },
] as const;
function request(body: object, expected?: string) {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Idempotency-Key": "active073-route-test",
  });
  if (expected !== undefined)
    headers.set("X-Emorapy-Expected-Principal", expected);
  return new NextRequest("http://localhost/api/interventions", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  dependencies.principal.mockResolvedValue({ id: actor });
  for (const item of cases)
    item.invoke.mockResolvedValue({
      result: { message: { status: "saved" } },
      receipt: {
        operationId: messageId,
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
  ])("rejects $name before service dispatch", async ({ value, status }) => {
    expect(
      (await item.handler(request(item.body, value), context)).status,
    ).toBe(status);
    expect(item.invoke).not.toHaveBeenCalled();
  });
  it.each([
    { name: "matching", value: actor },
    { name: "absent", value: undefined },
  ])("allows $name", async ({ value }) => {
    expect(
      (await item.handler(request(item.body, value), context)).status,
    ).toBe(200);
    expect(item.invoke).toHaveBeenCalledOnce();
  });
});
