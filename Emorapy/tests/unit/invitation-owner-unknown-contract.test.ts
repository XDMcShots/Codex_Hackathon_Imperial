import { describe, expect, it, vi } from "vitest";
import { createOwnerInvitationRecovery } from "@/features/invitation/owner-invitation-recovery";
import type { InvitationOwnerReadModel } from "@/shared/contracts/invitation";

const actor = "00000000-0000-4000-8000-000000000001";
const start = Date.parse("2026-09-19T12:00:00.000Z");
const withdrawn: InvitationOwnerReadModel = {
  id: "00000000-0000-4000-8000-000000000101",
  caseId: "00000000-0000-4000-8000-000000000102",
  version: 1,
  status: "withdrawn",
  neutralTopic: "Fictional plan",
  recipient: { displayName: "Daniel" },
  expiresAt: "2026-09-20T12:00:00.000Z",
  processCopyVersion: "invitation-process-v1",
  privacyCopyVersion: "invitation-privacy-v1",
  deliveryStatus: "suppressed",
  reminderStatus: "not_sent",
  relationshipStatus: "linked",
  availableActions: ["renew"],
};
const sent: InvitationOwnerReadModel = {
  ...withdrawn,
  version: 2,
  status: "sent",
  deliveryStatus: "sent",
  availableActions: ["remind", "withdraw"],
};
type Action = "renew" | "remind" | "withdraw";
const error = (status: number, code: string) =>
  Response.json({ error: { code } }, { status });
const query = (value: InvitationOwnerReadModel) =>
  Response.json({ data: value });
function receipt(
  action: Action,
  status: "created" | "replayed",
  projection: InvitationOwnerReadModel,
) {
  return Response.json({
    data: projection,
    receipt: {
      operationId: "00000000-0000-4000-8000-000000000103",
      commandType: `case_invitation.${action}`,
      targetId: "00000000-0000-4000-8000-000000000101",
      resultingVersion: 2,
      idempotencyStatus: status,
      committedAt: new Date(start).toISOString(),
    },
  });
}
function harness(action: Action) {
  const initial = action === "renew" ? withdrawn : sent;
  const request = vi.fn<typeof fetch>();
  const newKey = vi.fn(() => "fictional-intent-key");
  const denied = vi.fn();
  let time = start;
  let stopped = false;
  const recovery = createOwnerInvitationRecovery(initial, {
    request,
    newKey,
    actorUserId: actor,
    timeoutMs: 500,
    now: () => time,
    onSessionDenied: () => {
      stopped = true;
      denied();
    },
    isStopped: () => stopped,
  });
  // ACTIVE-103 adds an explicit action, rather than overloading select/confirm.
  const retry = () =>
    (recovery as typeof recovery & { retry(): Promise<void> }).retry();
  return {
    initial,
    request,
    newKey,
    denied,
    recovery,
    retry,
    advance: (ms: number) => {
      time += ms;
    },
  };
}
async function begin(h: ReturnType<typeof harness>, action: Action) {
  h.recovery.select(action);
  await h.recovery.confirm();
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("[ACTIVE-103] unknown owner action contract", () => {
  it("does not confirm an owner action when a 200 receipt has a malformed operation ID", async () => {
    const h = harness("remind");
    h.request.mockImplementation(async (_url, init) => {
      if (init?.method !== "POST") return query(sent);
      const valid = await receipt("remind", "created", sent).json();
      return Response.json({
        ...valid,
        receipt: { ...valid.receipt, operationId: "not-a-uuid" },
      });
    });
    await begin(h, "remind");
    expect(h.recovery.getSnapshot()).toMatchObject({
      phase: "unknown",
      unknownAction: "remind",
      confirmation: null,
    });
    expect(
      h.request.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(1);
  });
  it.each(["renew", "remind", "withdraw"] as const)(
    "%s status 200/404 never settles unknown or enables another action",
    async (action) => {
      const h = harness(action);
      h.request.mockImplementation(async (_url, init) =>
        init?.method === "POST"
          ? Promise.reject(new Error("fictional lost response"))
          : query(h.initial),
      );
      await begin(h, action);
      expect(h.recovery.getSnapshot().phase).toBe("unknown");
      await h.recovery.check();
      expect(h.recovery.getSnapshot()).toMatchObject({
        phase: "unknown",
        invitation: h.initial,
        confirmation: null,
      });
      for (const other of ["renew", "remind", "withdraw"] as const)
        h.recovery.select(other);
      await h.recovery.confirm();
      expect(
        h.request.mock.calls.filter(([, init]) => init?.method === "POST"),
      ).toHaveLength(1);
      h.request.mockResolvedValueOnce(error(404, "not_found"));
      await h.recovery.check();
      expect(h.recovery.getSnapshot()).toMatchObject({
        phase: "unknown",
        invitation: null,
        confirmation: null,
      });
      expect(h.newKey).toHaveBeenCalledTimes(1);
    },
  );
  it.each(["renew", "remind", "withdraw"] as const)(
    "%s exact explicit retry settles both created and replayed receipts",
    async (action) => {
      for (const result of ["created", "replayed"] as const) {
        const h = harness(action);
        let postCount = 0;
        const projection =
          action === "renew"
            ? sent
            : action === "withdraw"
              ? {
                  ...sent,
                  status: "withdrawn" as const,
                  availableActions: ["renew"] as const,
                }
              : sent;
        h.request.mockImplementation(async (_url, init) => {
          if (init?.method !== "POST") return query(h.initial);
          if (++postCount === 1) throw new Error("fictional lost response");
          return receipt(action, result, projection);
        });
        await begin(h, action);
        expect(h.recovery.getSnapshot().phase).toBe("unknown");
        await h.recovery.check();
        expect(postCount).toBe(1);
        await h.retry();
        const posts = h.request.mock.calls.filter(
          ([, init]) => init?.method === "POST",
        );
        expect(posts).toHaveLength(2);
        expect(posts[1]?.[0]).toBe(posts[0]?.[0]);
        expect(posts[1]?.[1]?.body).toBe(posts[0]?.[1]?.body);
        expect(new Headers(posts[1]?.[1]?.headers).get("Idempotency-Key")).toBe(
          new Headers(posts[0]?.[1]?.headers).get("Idempotency-Key"),
        );
        expect(
          new Headers(posts[1]?.[1]?.headers).get(
            "X-Emorapy-Expected-Principal",
          ),
        ).toBe(actor);
        expect(h.newKey).toHaveBeenCalledTimes(1);
        expect(h.recovery.getSnapshot()).toMatchObject({
          phase: "ready",
          invitation: projection,
          confirmation: null,
        });
      }
    },
  );
  it("expired unknown renewal never redispatches, generates a new expiry, or unlocks after status", async () => {
    const h = harness("renew");
    h.request.mockImplementation(async (_url, init) =>
      init?.method === "POST"
        ? Promise.reject(new Error("lost"))
        : query(withdrawn),
    );
    await begin(h, "renew");
    expect(h.recovery.getSnapshot().phase).toBe("unknown");
    h.advance(7 * 86_400_000 + 1);
    await h.recovery.check();
    await h.retry();
    h.recovery.select("renew");
    await h.recovery.confirm();
    expect(h.recovery.getSnapshot().phase).toBe("unknown");
    expect(
      h.request.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(1);
    expect(h.newKey).toHaveBeenCalledTimes(1);
  });
  it("first 403 and a 403 following unknown cannot settle the action", async () => {
    const first = harness("remind");
    first.request
      .mockResolvedValueOnce(error(403, "forbidden"))
      .mockResolvedValueOnce(error(403, "forbidden"));
    await begin(first, "remind");
    expect(first.recovery.getSnapshot()).toMatchObject({
      phase: "unknown",
      invitation: null,
    });
    const h = harness("remind");
    let posts = 0;
    h.request.mockImplementation(async (_url, init) => {
      if (init?.method !== "POST") return query(sent);
      if (++posts === 1) throw new Error("lost");
      return error(403, "forbidden");
    });
    await begin(h, "remind");
    expect(h.recovery.getSnapshot().phase).toBe("unknown");
    await h.retry();
    expect(h.recovery.getSnapshot().phase).toBe("unknown");
    expect(h.denied).not.toHaveBeenCalled();
  });
  it("retry 401 signals same mounted session denial", async () => {
    const h = harness("remind");
    let posts = 0;
    h.request.mockImplementation(async (_url, init) => {
      if (init?.method !== "POST") return query(sent);
      if (++posts === 1) throw new Error("lost");
      return error(401, "unauthenticated");
    });
    await begin(h, "remind");
    expect(h.recovery.getSnapshot().phase).toBe("unknown");
    await h.retry();
    expect(h.denied).toHaveBeenCalledOnce();
  });
  it("late retry success after disconnect cannot change the old or replacement controller", async () => {
    const h = harness("remind");
    const later = deferred<Response>();
    let posts = 0;
    h.request.mockImplementation(async (_url, init) => {
      if (init?.method !== "POST") return query(sent);
      if (++posts === 1) throw new Error("lost");
      return later.promise;
    });
    const disconnect = h.recovery.connect();
    await begin(h, "remind");
    expect(h.recovery.getSnapshot().phase).toBe("unknown");
    const pending = h.retry();
    disconnect();
    const before = h.recovery.getSnapshot();
    const fresh = harness("remind");
    later.resolve(receipt("remind", "created", sent));
    await pending;
    expect(h.recovery.getSnapshot()).toEqual(before);
    expect(fresh.recovery.getSnapshot().invitation).toEqual(sent);
    expect(fresh.request).not.toHaveBeenCalled();
  });
});
