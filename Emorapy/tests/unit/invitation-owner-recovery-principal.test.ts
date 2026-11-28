import { describe, expect, it, vi } from "vitest";
import { createOwnerInvitationRecovery } from "@/features/invitation/owner-invitation-recovery";
import type { InvitationOwnerReadModel } from "@/shared/contracts/invitation";

const actor = "00000000-0000-4000-8000-000000000001";
const now = Date.parse("2026-09-19T12:00:00.000Z");
const withdrawn: InvitationOwnerReadModel = {
  id: "invitation-a",
  caseId: "case-a",
  version: 1,
  status: "withdrawn",
  neutralTopic: "A plan that changed",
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
const query = (data: InvitationOwnerReadModel) => Response.json({ data });
const denial = (status: number) =>
  Response.json(
    { error: { code: status === 401 ? "unauthenticated" : "forbidden" } },
    { status },
  );
function fixture(initial = sent, actorUserId: string | undefined = actor) {
  const request = vi.fn<typeof fetch>();
  let stopped = false;
  const onSessionDenied = vi.fn(() => {
    stopped = true;
  });
  const recovery = createOwnerInvitationRecovery(initial, {
    request,
    now: () => now,
    newKey: () => "intent-key-123",
    timeoutMs: 1000,
    actorUserId,
    onSessionDenied,
    isStopped: () => stopped,
  });
  return { request, onSessionDenied, recovery };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
describe("Invitation owner recovery mounted principal", () => {
  it("sends mounted actor on status GET", async () => {
    const h = fixture();
    h.request.mockResolvedValueOnce(query(sent));
    await h.recovery.check();
    expect(h.request).toHaveBeenCalledTimes(1);
    expect(
      new Headers(h.request.mock.calls[0]?.[1]?.headers).get(
        "X-Emorapy-Expected-Principal",
      ),
    ).toBe(actor);
    expect(h.recovery.getSnapshot().invitation).toEqual(sent);
  });
  it.each(["remind", "withdraw", "renew"] as const)(
    "sends mounted actor on %s and keeps a first 403 uncertain",
    async (action) => {
      const initial = action === "renew" ? withdrawn : sent;
      const h = fixture(initial);
      h.request
        .mockResolvedValueOnce(denial(403))
        .mockResolvedValueOnce(query(initial));
      h.recovery.select(action);
      await h.recovery.confirm();
      expect(h.request).toHaveBeenCalledTimes(2);
      for (const [, init] of h.request.mock.calls)
        expect(
          new Headers(init?.headers).get("X-Emorapy-Expected-Principal"),
        ).toBe(actor);
      expect(h.onSessionDenied).not.toHaveBeenCalled();
      expect(h.recovery.getSnapshot()).toMatchObject({
        phase: "unknown",
        unknownAction: action,
        confirmation: null,
      });
      h.recovery.select(action);
      await h.recovery.confirm();
      expect(h.request).toHaveBeenCalledTimes(2);
    },
  );
  it.each(["status", "remind", "withdraw", "renew"] as const)(
    "observed 401 on %s signals session denial",
    async (action) => {
      const h = fixture(action === "renew" ? withdrawn : sent);
      h.request.mockResolvedValueOnce(denial(401));
      if (action === "status") await h.recovery.check();
      else {
        h.recovery.select(action);
        await h.recovery.confirm();
      }
      expect(h.onSessionDenied).toHaveBeenCalledOnce();
    },
  );
  it("missing mounted actor does not fetch and signals denial", async () => {
    const h = fixture(sent, "");
    await h.recovery.check();
    expect(h.request).not.toHaveBeenCalled();
    expect(h.onSessionDenied).toHaveBeenCalledOnce();
  });
  it("late 401 after disconnect cannot deny a new mounted controller", async () => {
    const old = fixture();
    const late = deferred<Response>();
    old.request.mockReturnValueOnce(late.promise);
    const disconnect = old.recovery.connect();
    const pending = old.recovery.check();
    disconnect();
    const fresh = fixture();
    fresh.request.mockResolvedValueOnce(query(sent));
    await fresh.recovery.check();
    late.resolve(denial(401));
    await pending;
    expect(old.onSessionDenied).not.toHaveBeenCalled();
    expect(fresh.onSessionDenied).not.toHaveBeenCalled();
    expect(fresh.recovery.getSnapshot().invitation).toEqual(sent);
  });
  it("an old generation's late 401 denies the still-mounted controller", async () => {
    const h = fixture();
    const late = deferred<Response>();
    h.request
      .mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce(query(sent));
    const previous = h.recovery.check();
    h.recovery.receiveInitial({ ...sent });
    await vi.waitFor(() =>
      expect(h.recovery.getSnapshot().phase).toBe("ready"),
    );
    late.resolve(denial(401));
    await previous;
    expect(h.request).toHaveBeenCalledTimes(2);
    expect(h.onSessionDenied).toHaveBeenCalledOnce();
    await h.recovery.check();
    h.recovery.select("remind");
    await h.recovery.confirm();
    expect(h.request).toHaveBeenCalledTimes(2);
  });
  it("observes 401 headers without waiting for an unresponsive body", async () => {
    const h = fixture();
    const body = deferred<unknown>();
    const response = denial(401);
    Object.defineProperty(response, "json", { value: () => body.promise });
    h.request.mockResolvedValueOnce(response);
    const pending = h.recovery.check();
    try {
      await vi.waitFor(() => expect(h.onSessionDenied).toHaveBeenCalledOnce(), {
        timeout: 250,
        interval: 10,
      });
    } finally {
      body.resolve({ error: { code: "unauthenticated" } });
      await pending;
    }
  });
  it("a delayed success cannot restore state after a newer 401", async () => {
    const h = fixture();
    const late = deferred<Response>();
    h.request
      .mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce(denial(401));
    const previous = h.recovery.check();
    h.recovery.receiveInitial({ ...sent });
    await vi.waitFor(() => expect(h.onSessionDenied).toHaveBeenCalledOnce());
    const stoppedSnapshot = h.recovery.getSnapshot();
    late.resolve(query({ ...sent, version: 3, neutralTopic: "A later topic" }));
    await previous;
    expect(h.recovery.getSnapshot()).toBe(stoppedSnapshot);
    await h.recovery.check();
    expect(h.request).toHaveBeenCalledTimes(2);
  });
});
