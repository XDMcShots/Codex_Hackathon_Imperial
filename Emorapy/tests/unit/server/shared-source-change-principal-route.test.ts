import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({
  principal: vi.fn(),
  change: vi.fn(),
}));

vi.mock("@/server/http/authenticated-route", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/server/http/authenticated-route")
  >()),
  authenticatedRoutePrincipal: dependencies.principal,
}));
vi.mock("@/server/domain/room/room-runtime", () => ({
  getRoomRuntime: () => ({
    sharedSourceService: { change: dependencies.change },
  }),
}));

import { POST } from "@/app/api/cases/[caseId]/shared-claims/[claimId]/corrections/route";

const actorId = "00000000-0000-4000-8000-000000000001";
const otherActorId = "00000000-0000-4000-8000-000000000002";
const caseId = "00000000-0000-4000-8000-000000000101";
const claimId = "00000000-0000-4000-8000-000000000201";
const context = { params: Promise.resolve({ caseId, claimId }) };
const body = {
  action: "correct",
  exactText: "A fictional source correction.",
  claimType: "perspective",
  expectedClaimVersion: 1,
  expectedSourceCapsuleVersion: 1,
  expectedRoomVersion: 2,
};

function request(expectedActor?: string) {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Idempotency-Key": "source-principal-test-key",
  });
  if (expectedActor !== undefined) {
    headers.set("X-Emorapy-Expected-Principal", expectedActor);
  }
  return new NextRequest(
    `http://localhost/api/cases/${caseId}/shared-claims/${claimId}/corrections`,
    { method: "POST", headers, body: JSON.stringify(body) },
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  dependencies.principal.mockResolvedValue({ id: actorId });
  dependencies.change.mockResolvedValue({
    change: { claimId },
    receipt: { commandType: "shared_source.change" },
  });
});

describe("Shared source change expected-principal compatibility", () => {
  it("rejects a mismatched or malformed supplied expected principal before change", async () => {
    const different = await POST(request(otherActorId), context);
    expect(different.status).toBe(401);
    const malformed = await POST(request("not-a-uuid"), context);
    expect(malformed.status).toBe(400);
    const empty = await POST(request(""), context);
    expect(empty.status).toBe(400);
    expect(dependencies.change).not.toHaveBeenCalled();
  });

  it("accepts the matching expected principal and preserves legacy callers without the header", async () => {
    for (const expected of [actorId, undefined]) {
      const response = await POST(request(expected), context);
      expect(response.status).toBe(200);
    }
    expect(dependencies.change).toHaveBeenCalledTimes(2);
    expect(dependencies.change).toHaveBeenCalledWith(actorId, caseId, claimId, {
      ...body,
      idempotencyKey: "source-principal-test-key",
    });
  });
});
