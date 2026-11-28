import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApplicationError } from "@/shared/contracts/application-error";

const dependencies = vi.hoisted(() => ({
  principal: vi.fn(),
  parseCalled: vi.fn(),
  idempotencyCalled: vi.fn(),
  createRoomDraft: vi.fn(),
  createCase: vi.fn(),
}));

vi.mock("@/server/http/authenticated-route", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/server/http/authenticated-route")>();
  return {
    ...original,
    authenticatedRoutePrincipal: dependencies.principal,
    parseAuthenticatedRequest: (
      ...args: Parameters<typeof original.parseAuthenticatedRequest>
    ) => {
      dependencies.parseCalled();
      return original.parseAuthenticatedRequest(...args);
    },
    authenticatedIdempotencyKey: (
      ...args: Parameters<typeof original.authenticatedIdempotencyKey>
    ) => {
      dependencies.idempotencyCalled();
      return original.authenticatedIdempotencyKey(...args);
    },
  };
});
vi.mock("@/server/domain/case/private-case-runtime", () => ({
  getPrivateCaseRuntime: () => ({
    service: {
      createRoomDraft: dependencies.createRoomDraft,
      createCase: dependencies.createCase,
    },
  }),
}));

import { POST } from "@/app/api/cases/route";

const actor = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const topic = "A plan that changed";
const progressive = { entryMode: "progressive_room", neutralTopic: topic };
const legacy = {
  entryMode: "private_case",
  privateTitle: "Fictional title",
  neutralTopic: topic,
  incidentPrompt: "Fictional account",
  desiredOutcome: "Fictional outcome",
  readiness: "drafting",
};
const result = {
  case: { id: "fictional-case" },
  receipt: { operationId: "fictional-receipt" },
};

function request(header: string | undefined, body: unknown = progressive) {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Idempotency-Key": "fictional-case-create-key",
  });
  if (header !== undefined) headers.set("X-Emorapy-Expected-Principal", header);
  return new NextRequest("http://localhost/api/cases", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  dependencies.principal.mockResolvedValue({ id: actor });
  dependencies.createRoomDraft.mockResolvedValue(result);
  dependencies.createCase.mockResolvedValue(result);
});

describe("case creation mounted principal", () => {
  it.each([
    [other, 401],
    ["", 400],
    ["not-a-uuid", 400],
  ])(
    "rejects header %s before creating a valid Room draft",
    async (header, status) => {
      const response = await POST(request(header));
      expect(response.status).toBe(status);
      expect(dependencies.createRoomDraft).not.toHaveBeenCalled();
      expect(dependencies.createCase).not.toHaveBeenCalled();
    },
  );
  it.each([
    [other, 401],
    ["", 400],
    ["not-a-uuid", 400],
  ])(
    "rejects header %s after auth and before idempotency, body or domain",
    async (header, status) => {
      const response = await POST(request(header, "not JSON"));
      expect(response.status).toBe(status);
      expect(dependencies.principal).toHaveBeenCalledOnce();
      expect(dependencies.idempotencyCalled).not.toHaveBeenCalled();
      expect(dependencies.parseCalled).not.toHaveBeenCalled();
      expect(dependencies.createRoomDraft).not.toHaveBeenCalled();
      expect(dependencies.createCase).not.toHaveBeenCalled();
    },
  );
  it.each([undefined, actor])(
    "preserves progressive create with header %s",
    async (header) => {
      const response = await POST(request(header));
      expect(response.status).toBe(200);
      expect((await response.json()).data).toEqual(result.case);
      expect(dependencies.createRoomDraft).toHaveBeenCalledWith(actor, {
        neutralTopic: topic,
        idempotencyKey: "fictional-case-create-key",
      });
      expect(dependencies.createCase).not.toHaveBeenCalled();
    },
  );
  it.each([undefined, actor])(
    "preserves legacy create with header %s",
    async (header) => {
      const response = await POST(request(header, legacy));
      expect(response.status).toBe(200);
      expect(dependencies.createCase).toHaveBeenCalledWith(actor, {
        privateTitle: legacy.privateTitle,
        neutralTopic: topic,
        incidentPrompt: legacy.incidentPrompt,
        desiredOutcome: legacy.desiredOutcome,
        readiness: legacy.readiness,
        idempotencyKey: "fictional-case-create-key",
      });
      expect(dependencies.createRoomDraft).not.toHaveBeenCalled();
    },
  );
  it("rejects unauthenticated requests before body and domain", async () => {
    dependencies.principal.mockRejectedValue(
      new ApplicationError("unauthenticated"),
    );
    const response = await POST(request(actor));
    expect(response.status).toBe(401);
    expect(dependencies.idempotencyCalled).not.toHaveBeenCalled();
    expect(dependencies.parseCalled).not.toHaveBeenCalled();
    expect(dependencies.createRoomDraft).not.toHaveBeenCalled();
    expect(dependencies.createCase).not.toHaveBeenCalled();
  });
});
