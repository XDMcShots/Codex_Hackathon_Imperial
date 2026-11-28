import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApplicationError } from "@/shared/contracts/application-error";

const dependencies = vi.hoisted(() => ({
  principal: vi.fn(),
  reconcile: vi.fn(),
}));
vi.mock("@/server/http/authenticated-route", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/server/http/authenticated-route")
  >()),
  authenticatedRoutePrincipal: dependencies.principal,
}));
vi.mock("@/server/domain/room/room-runtime", () => ({
  getRoomRuntime: () => ({
    sharedInterventionService: { reconcileFakeClaim: dependencies.reconcile },
  }),
}));

import { POST } from "@/app/api/cases/[caseId]/interventions/reconcile/route";

const actorId = "00000000-0000-4000-8000-000000000001";
const otherId = "00000000-0000-4000-8000-000000000002";
const caseId = "00000000-0000-4000-8000-000000000101";
const messageId = "00000000-0000-4000-8000-000000000201";
const context = { params: Promise.resolve({ caseId }) };

function request(
  expected?: string,
  body: unknown = { directMentionMessageId: messageId },
) {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (expected) headers.set("X-Emorapy-Expected-Principal", expected);
  return new NextRequest(
    `http://localhost/api/cases/${caseId}/interventions/reconcile`,
    {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    },
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  dependencies.principal.mockResolvedValue({ id: actorId });
  dependencies.reconcile.mockResolvedValue({
    sourceMessageId: messageId,
    state: "pending",
  });
});

describe("fake Direct Mention reconciliation route", () => {
  it("requires the authenticated expected principal and does not cache errors", async () => {
    for (const [principal, status] of [
      [undefined, 400],
      [otherId, 401],
    ] as const) {
      const response = await POST(request(principal), context);
      expect(response.status).toBe(status);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    expect(dependencies.reconcile).not.toHaveBeenCalled();
  });

  it("passes only a validated exact source and returns uncached content-free state", async () => {
    const response = await POST(request(actorId), context);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect((await response.json()).data).toEqual({
      sourceMessageId: messageId,
      state: "pending",
    });
    expect(dependencies.reconcile).toHaveBeenCalledExactlyOnceWith(
      actorId,
      caseId,
      messageId,
    );
  });

  it("rejects extra content and malformed source before service dispatch", async () => {
    for (const body of [
      { directMentionMessageId: messageId, text: "do not echo" },
      { directMentionMessageId: "invalid" },
    ]) {
      const response = await POST(request(actorId, body), context);
      expect(response.status).toBe(400);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    expect(dependencies.reconcile).not.toHaveBeenCalled();
  });

  it("keeps an authority denial uncached", async () => {
    dependencies.reconcile.mockRejectedValue(new ApplicationError("forbidden"));
    const response = await POST(request(actorId), context);
    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect((await response.json()).error.code).toBe("forbidden");
  });
});
