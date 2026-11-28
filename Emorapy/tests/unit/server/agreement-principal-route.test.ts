import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({
  principal: vi.fn(),
  runtime: vi.fn(),
  propose: vi.fn(),
  generate: vi.fn(),
  decide: vi.fn(),
  act: vi.fn(),
}));

vi.mock("@/server/http/authenticated-route", async (original) => ({
  ...(await original<typeof import("@/server/http/authenticated-route")>()),
  authenticatedRoutePrincipal: dependencies.principal,
}));
vi.mock("@/server/domain/room/room-runtime", () => ({
  getRoomRuntime: dependencies.runtime,
}));

import { POST as propose } from "@/app/api/cases/[caseId]/agreements/route";
import { POST as generate } from "@/app/api/cases/[caseId]/agreements/drafts/route";
import { POST as decide } from "@/app/api/cases/[caseId]/agreements/[agreementId]/versions/[version]/decisions/route";
import { POST as retire } from "@/app/api/cases/[caseId]/agreements/[agreementId]/actions/route";
import { POST as skip } from "@/app/api/cases/[caseId]/agreements/actions/route";

const actor = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const caseId = "00000000-0000-4000-8000-000000000101";
const agreementId = "00000000-0000-4000-8000-000000000102";
const frameId = "00000000-0000-4000-8000-000000000103";
const key = "agreement-principal-route-test";
const boundary = {
  expectedRoomVersion: 1,
  expectedLatestAgreementVersion: 0,
  expectedPendingAgreementVersion: null,
  expectedActiveAgreementVersion: null,
};
const source = {
  sourceFrameId: frameId,
  sourceFrameVersion: 1,
  sourceManifestHash: "a".repeat(64),
};
const proposal = {
  ...boundary,
  exactText: "Fictional agreement text.",
  purpose: "Coordinate.",
  responsibilityKind: "both",
  responsibleUserId: null,
  responsibilities: ["Both people share updates."],
  expectedAction: "Send an update.",
  trigger: "Plans change.",
  exceptions: [],
  fallback: "Return later.",
  reviewCondition: "Either asks to review.",
  unresolvedItems: [],
  ...source,
  aiRunId: null,
};
const draft = { ...boundary, expectedCharterVersion: 1 };
const decision = {
  decision: "accept",
  expectedRoomVersion: 1,
  expectedAgreementVersion: 1,
};
const retirement = {
  action: "retire",
  expectedRoomVersion: 1,
  expectedAgreementVersion: 1,
};
const skipped = {
  action: "skip",
  expectedRoomVersion: 1,
  expectedLatestAgreementVersion: 0,
  ...source,
};
const cases = [
  {
    name: "proposal",
    body: proposal,
    invoke: dependencies.propose,
    handler: (request: NextRequest) =>
      propose(request, { params: Promise.resolve({ caseId }) }),
    args: [actor, caseId, { ...proposal, idempotencyKey: key }],
  },
  {
    name: "AI draft",
    body: draft,
    invoke: dependencies.generate,
    handler: (request: NextRequest) =>
      generate(request, { params: Promise.resolve({ caseId }) }),
    args: [
      actor,
      caseId,
      { ...draft, idempotencyKey: key, fixture: "success" },
    ],
  },
  {
    name: "decision",
    body: decision,
    invoke: dependencies.decide,
    handler: (request: NextRequest) =>
      decide(request, {
        params: Promise.resolve({ caseId, agreementId, version: "1" }),
      }),
    args: [actor, caseId, agreementId, { ...decision, idempotencyKey: key }],
  },
  {
    name: "retire",
    body: retirement,
    invoke: dependencies.act,
    handler: (request: NextRequest) =>
      retire(request, { params: Promise.resolve({ caseId, agreementId }) }),
    args: [actor, caseId, agreementId, { ...retirement, idempotencyKey: key }],
  },
  {
    name: "skip",
    body: skipped,
    invoke: dependencies.act,
    handler: (request: NextRequest) =>
      skip(request, { params: Promise.resolve({ caseId }) }),
    args: [actor, caseId, null, { ...skipped, idempotencyKey: key }],
  },
] as const;

function request(body: object, expected?: string) {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Idempotency-Key": key,
  });
  if (expected !== undefined)
    headers.set("X-Emorapy-Expected-Principal", expected);
  return new NextRequest("http://localhost/api/cases/test/agreements", {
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
    dependencies.generate,
    dependencies.decide,
    dependencies.act,
  ]) {
    method.mockResolvedValue({
      agreement: { id: agreementId },
      receipt: { operationId: agreementId },
    });
  }
  dependencies.runtime.mockReturnValue({
    environment: { APP_ENV: "test" },
    agreementService: {
      propose: dependencies.propose,
      decide: dependencies.decide,
      act: dependencies.act,
    },
    agreementDraftService: { generate: dependencies.generate },
  });
});

describe.each(cases)("[ACTIVE-081] $name mounted principal", (item) => {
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
      const response = await item.handler(request(item.body, value));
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
    const response = await item.handler(request(item.body, value));
    expect(response.status).toBe(200);
    expect(item.invoke).toHaveBeenCalledExactlyOnceWith(...item.args);
  });
});
