import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApplicationError } from "@/shared/contracts/application-error";

const dependencies = vi.hoisted(() => ({
  principal: vi.fn(),
  readReceipt: vi.fn(),
}));
vi.mock("@/server/http/authenticated-route", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/server/http/authenticated-route")
  >()),
  authenticatedRoutePrincipal: dependencies.principal,
}));
vi.mock("@/server/domain/room/room-runtime", () => ({
  getRoomRuntime: () => ({
    sharedSourceService: { readChangeReceipt: dependencies.readReceipt },
  }),
}));

import { POST } from "@/app/api/cases/[caseId]/shared-claims/[claimId]/corrections/receipt-query/route";

const actorId = "00000000-0000-4000-8000-000000000001";
const otherActorId = "00000000-0000-4000-8000-000000000002";
const caseId = "00000000-0000-4000-8000-000000000101";
const claimId = "00000000-0000-4000-8000-000000000201";
const key = "source-query-test-key";
const body = {
  action: "correct",
  exactText: "Fictional correction text",
  claimType: "perspective",
  expectedClaimVersion: 1,
  expectedSourceCapsuleVersion: 1,
  expectedRoomVersion: 4,
};
const context = { params: Promise.resolve({ caseId, claimId }) };

function request(
  expectedActor?: string,
  requestKey = key,
  requestBody: unknown = body,
) {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Idempotency-Key": requestKey,
  });
  if (expectedActor) headers.set("X-Emorapy-Expected-Principal", expectedActor);
  return new NextRequest(
    `http://localhost/api/cases/${caseId}/shared-claims/${claimId}/corrections/receipt-query`,
    { method: "POST", headers, body: JSON.stringify(requestBody) },
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  dependencies.principal.mockResolvedValue({ id: actorId });
  dependencies.readReceipt.mockResolvedValue({ state: "not_observed" });
});

describe("Shared source read-only receipt query route", () => {
  it("requires the current expected principal before dispatch", async () => {
    const missing = await POST(request(), context);
    expect(missing.status).toBe(400);
    expect(missing.headers.get("cache-control")).toBe("no-store");
    const wrong = await POST(request(otherActorId), context);
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get("cache-control")).toBe("no-store");
    expect(dependencies.readReceipt).not.toHaveBeenCalled();
  });

  it("passes the exact request to the read-only service and never echoes text or key", async () => {
    const response = await POST(request(actorId), context);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const payload = await response.json();
    expect(payload.data).toEqual({ state: "not_observed" });
    expect(JSON.stringify(payload)).not.toContain(body.exactText);
    expect(JSON.stringify(payload)).not.toContain(key);
    expect(dependencies.readReceipt).toHaveBeenCalledExactlyOnceWith(
      actorId,
      caseId,
      claimId,
      { ...body, idempotencyKey: key },
    );
  });

  it("rejects an invalid key or body before service dispatch", async () => {
    const invalidKey = await POST(request(actorId, "bad"), context);
    expect(invalidKey.status).toBe(400);
    const invalidBody = await POST(
      request(actorId, key, { ...body, unexpected: true }),
      context,
    );
    expect(invalidBody.status).toBe(400);
    expect(invalidKey.headers.get("cache-control")).toBe("no-store");
    expect(invalidBody.headers.get("cache-control")).toBe("no-store");
    expect(dependencies.readReceipt).not.toHaveBeenCalled();
  });

  it("keeps denied and mismatched outcomes uncached without echoing the input", async () => {
    dependencies.readReceipt.mockRejectedValue(
      new ApplicationError("duplicate_mismatch"),
    );
    const response = await POST(request(actorId), context);
    expect(response.status).toBe(409);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const payload = await response.json();
    expect(payload.error.code).toBe("duplicate_mismatch");
    expect(JSON.stringify(payload)).not.toContain(body.exactText);
    expect(JSON.stringify(payload)).not.toContain(key);
  });
});
