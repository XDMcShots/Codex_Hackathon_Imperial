import { afterEach, describe, expect, it, vi } from "vitest";

import { createOwnerInvitationRecovery } from "@/features/invitation/owner-invitation-recovery";
import type { InvitationOwnerReadModel } from "@/shared/contracts/invitation";

const start = Date.parse("2026-09-19T12:00:00.000Z");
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
const rejection = (code: string, status = 409) =>
  Response.json({ error: { code, message: "RAW_ERROR_CANARY" } }, { status });
const receipt = (data = sent, action = "renew", version = data.version) =>
  Response.json({
    data,
    receipt: {
      operationId: "00000000-0000-4000-8000-000000000103",
      commandType: `case_invitation.${action}`,
      targetId: data.id,
      resultingVersion: version,
      idempotencyStatus: "replayed",
      committedAt: new Date(start).toISOString(),
    },
  });
function harness(initial = withdrawn) {
  let time = start;
  const request = vi.fn<typeof fetch>();
  const newKey = vi.fn(() => `intent-${crypto.randomUUID()}`);
  const recovery = createOwnerInvitationRecovery(initial, {
    request,
    now: () => time,
    newKey,
    timeoutMs: 50,
  });
  return {
    request,
    newKey,
    recovery,
    advance: (milliseconds: number) => {
      time += milliseconds;
    },
  };
}
async function confirm(
  h: ReturnType<typeof harness>,
  action: "renew" | "remind" | "withdraw" = "renew",
) {
  h.recovery.select(action);
  await h.recovery.confirm();
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
afterEach(() => vi.useRealTimers());

describe("[EMO-ACTIVE-041] owner invitation recovery", () => {
  it("does not confirm a receipt paired with an older read model", async () => {
    const h = harness();
    h.request
      .mockResolvedValueOnce(receipt(withdrawn, "renew", 2))
      .mockResolvedValueOnce(query(sent));
    await confirm(h);
    expect(h.request).toHaveBeenCalledTimes(2);
    expect(h.recovery.getSnapshot().phase).toBe("unknown");
    expect(h.recovery.getSnapshot().notice).toContain("unconfirmed");
  });

  it("supports effect cleanup/reconnect without abandoning a pending intent", async () => {
    const h = harness();
    const disconnect = h.recovery.connect();
    const late = deferred<Response>();
    h.request.mockReturnValueOnce(late.promise);
    const pending = confirm(h);
    disconnect();
    h.request.mockResolvedValueOnce(query(withdrawn));
    const disconnectAgain = h.recovery.connect();
    await vi.waitFor(() =>
      expect(h.recovery.getSnapshot().phase).toBe("unknown"),
    );
    late.resolve(receipt());
    await pending;
    h.request.mockResolvedValueOnce(receipt());
    await h.recovery.retry();
    expect(h.request.mock.calls[2]?.[1]?.body).toBe(
      h.request.mock.calls[0]?.[1]?.body,
    );
    expect(h.newKey).toHaveBeenCalledTimes(1);
    disconnectAgain();
  });
  it("reconciles committed-but-lost acknowledgement without a second mutation or success claim", async () => {
    const h = harness();
    h.request
      .mockRejectedValueOnce(new TypeError("lost ack"))
      .mockResolvedValueOnce(query(sent));
    await confirm(h);
    expect(
      h.request.mock.calls.map(([url, init]) => [url, init?.method ?? "GET"]),
    ).toEqual([
      ["/api/invitations/invitation-a/renewal", "POST"],
      ["/api/cases/case-a/invitation", "GET"],
    ]);
    expect(h.recovery.getSnapshot()).toMatchObject({
      phase: "unknown",
      invitation: sent,
      confirmation: null,
    });
    expect(h.recovery.getSnapshot().notice).toContain("unconfirmed");
  });

  it.each([
    "network loss",
    "body parse failure",
    "malformed success",
    "server failure",
  ])(
    "recovers %s through one owner read, never raw error text",
    async (failure) => {
      const h = harness();
      if (failure === "network loss")
        h.request.mockRejectedValueOnce(new Error("RAW_ERROR_CANARY"));
      else if (failure === "body parse failure")
        h.request.mockResolvedValueOnce(new Response("not json"));
      else if (failure === "malformed success")
        h.request.mockResolvedValueOnce(Response.json({ data: sent }));
      else h.request.mockResolvedValueOnce(rejection("internal_failure", 500));
      h.request.mockResolvedValueOnce(query(sent));
      await confirm(h);
      expect(h.request).toHaveBeenCalledTimes(2);
      expect(h.recovery.getSnapshot().invitation?.version).toBe(2);
      expect(h.recovery.getSnapshot().notice).not.toContain("RAW_ERROR_CANARY");
    },
  );

  it("freezes exact body/key across clock advancement, old readback, cancellation and explicit retry", async () => {
    const h = harness();
    h.request
      .mockRejectedValueOnce(new TypeError("not dispatched or ack lost"))
      .mockResolvedValueOnce(query(withdrawn))
      .mockResolvedValueOnce(receipt());
    await confirm(h);
    h.recovery.select("renew");
    h.recovery.cancel();
    h.advance(120_000);
    await h.recovery.retry();
    const first = h.request.mock.calls[0]?.[1];
    const replay = h.request.mock.calls[2]?.[1];
    expect(replay?.body).toBe(first?.body);
    expect(replay?.headers).toEqual(first?.headers);
    expect(h.newKey).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(first?.body)).expiresAt).toBe(
      "2026-09-26T12:00:00.000Z",
    );
    expect(h.recovery.getSnapshot().notice).toContain("Action confirmed");
  });

  it("failed read hides authority until explicit check, retaining the unresolved intent", async () => {
    const h = harness();
    h.request
      .mockRejectedValueOnce(new Error("lost"))
      .mockRejectedValueOnce(new Error("offline"));
    await confirm(h);
    expect(h.recovery.getSnapshot().phase).toBe("unknown");
    await confirm(h);
    expect(h.request).toHaveBeenCalledTimes(2);
    h.request
      .mockResolvedValueOnce(query(withdrawn))
      .mockResolvedValueOnce(receipt());
    await h.recovery.check();
    expect(h.recovery.getSnapshot().phase).toBe("unknown");
    await h.recovery.retry();
    expect(h.request.mock.calls[3]?.[1]?.body).toBe(
      h.request.mock.calls[0]?.[1]?.body,
    );
    expect(h.newKey).toHaveBeenCalledTimes(1);
  });

  it("prevents immediate double click and a concurrent manual status check", async () => {
    const h = harness();
    const waiting = deferred<Response>();
    h.request.mockReturnValueOnce(waiting.promise);
    h.recovery.select("renew");
    const first = h.recovery.confirm();
    await h.recovery.confirm();
    await h.recovery.check();
    expect(h.request).toHaveBeenCalledTimes(1);
    waiting.resolve(receipt());
    await first;
  });

  it.each(["remind", "withdraw"] as const)(
    "preserves stable %s replay without changing its payload contract",
    async (action) => {
      const h = harness(sent);
      h.request
        .mockRejectedValueOnce(new Error("lost"))
        .mockResolvedValueOnce(query(sent))
        .mockResolvedValueOnce(receipt(sent, action));
      await confirm(h, action);
      h.advance(2000);
      await h.recovery.retry();
      expect(h.request.mock.calls[0]?.[1]?.body).toBe('{"expectedVersion":2}');
      expect(h.request.mock.calls[2]?.[1]?.body).toBe(
        h.request.mock.calls[0]?.[1]?.body,
      );
      expect(h.request.mock.calls[2]?.[1]?.headers).toEqual(
        h.request.mock.calls[0]?.[1]?.headers,
      );
    },
  );

  it.each([
    "duplicate_mismatch",
    "stale_version",
    "invalid_request",
    "expired",
    "relationship_paused",
  ])(
    "handles structured %s with readback, not a replacement mutation",
    async (code) => {
      const h = harness();
      h.request
        .mockResolvedValueOnce(rejection(code))
        .mockResolvedValueOnce(query(sent));
      await confirm(h);
      expect(h.request).toHaveBeenCalledTimes(2);
      expect(h.recovery.getSnapshot().phase).toBe("unknown");
      expect(h.recovery.getSnapshot().notice).toContain("unconfirmed");
      expect(h.recovery.getSnapshot().notice).not.toContain("RAW_ERROR_CANARY");
    },
  );

  it.each(["joined", "declined", "withdrawn", "expired"] as const)(
    "uses current %s state instead of restoring the earlier sent snapshot",
    async (status) => {
      const h = harness();
      const current = { ...sent, status, availableActions: [] };
      h.request
        .mockRejectedValueOnce(new Error("lost"))
        .mockResolvedValueOnce(query(current));
      await confirm(h);
      expect(h.recovery.getSnapshot()).toMatchObject({
        invitation: current,
        confirmation: null,
      });
      await confirm(h);
      expect(h.request).toHaveBeenCalledTimes(2);
    },
  );

  it("applies same-version paused permissions on successful exact replay", async () => {
    const h = harness(sent);
    const paused = {
      ...sent,
      relationshipStatus: "paused" as const,
      availableActions: ["withdraw"] as const,
    };
    h.request.mockResolvedValueOnce(receipt(paused, "remind"));
    await confirm(h, "remind");
    expect(h.recovery.getSnapshot().invitation).toEqual(paused);
    h.recovery.select("remind");
    expect(h.recovery.getSnapshot().confirmation).toBeNull();
  });

  it.each([["unauthenticated", 401]] as const)(
    "removes inaccessible data and actions after %s",
    async (code, status) => {
      const h = harness();
      h.request.mockResolvedValueOnce(rejection(code, status));
      await confirm(h);
      expect(h.recovery.getSnapshot()).toMatchObject({
        phase: "denied",
        invitation: null,
      });
      await confirm(h);
      await h.recovery.check();
      expect(h.request).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ["forbidden", 403],
    ["not_found", 404],
    ["relationship_unlinked", 410],
  ] as const)(
    "retains unknown on first %s until the action is settled",
    async (code, status) => {
      const h = harness();
      h.request
        .mockResolvedValueOnce(rejection(code, status))
        .mockResolvedValueOnce(rejection(code, status));
      await confirm(h);
      expect(h.recovery.getSnapshot()).toMatchObject({
        phase: "unknown",
        invitation: null,
        confirmation: null,
      });
      await confirm(h);
      expect(h.request).toHaveBeenCalledTimes(2);
      expect(h.newKey).toHaveBeenCalledTimes(1);
    },
  );

  it("hides inaccessible readback but retains an uncertain command", async () => {
    const h = harness();
    h.request
      .mockRejectedValueOnce(new Error("lost"))
      .mockResolvedValueOnce(rejection("relationship_unlinked", 410));
    await confirm(h);
    expect(h.recovery.getSnapshot()).toMatchObject({
      phase: "unknown",
      invitation: null,
    });
  });

  it("retains the unknown hold after elapsed request expiry and never extends a replay", async () => {
    const h = harness();
    h.request
      .mockRejectedValueOnce(new Error("lost"))
      .mockResolvedValueOnce(query(withdrawn));
    await confirm(h);
    h.advance(7 * 86_400_000 + 1);
    h.request.mockResolvedValueOnce(query(withdrawn));
    await h.recovery.check();
    expect(h.request.mock.calls[2]?.[1]?.method).toBeUndefined();
    expect(h.recovery.getSnapshot().confirmation).toBeNull();
    expect(h.recovery.getSnapshot().phase).toBe("unknown");
    await h.recovery.retry();
    await confirm(h);
    expect(h.request).toHaveBeenCalledTimes(3);
    expect(h.newKey).toHaveBeenCalledTimes(1);
  });

  it("fresh props supersede an in-flight response, including unchanged-version capability loss", async () => {
    const h = harness(sent);
    const late = deferred<Response>();
    h.request.mockReturnValueOnce(late.promise);
    h.recovery.select("remind");
    const action = h.recovery.confirm();
    const paused = {
      ...sent,
      relationshipStatus: "paused" as const,
      availableActions: ["withdraw"] as const,
    };
    h.request.mockResolvedValueOnce(query(paused));
    h.recovery.receiveInitial({ ...sent });
    await vi.waitFor(() =>
      expect(h.recovery.getSnapshot().invitation).toEqual(paused),
    );
    late.resolve(receipt(sent, "remind"));
    await action;
    expect(h.recovery.getSnapshot().invitation).toEqual(paused);
  });

  it("rejects a late read result and never lets an older version overwrite a confirmed newer one", async () => {
    const h = harness();
    const late = deferred<Response>();
    h.request
      .mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce(query(sent));
    const check = h.recovery.check();
    h.recovery.receiveInitial({ ...withdrawn });
    await vi.waitFor(() =>
      expect(h.recovery.getSnapshot().invitation?.version).toBe(2),
    );
    late.resolve(query(withdrawn));
    await check;
    expect(h.recovery.getSnapshot().invitation?.version).toBe(2);
    h.request.mockResolvedValueOnce(query(withdrawn));
    await h.recovery.check();
    expect(h.recovery.getSnapshot().phase).toBe("unknown");
    expect(h.recovery.getSnapshot().invitation?.version).toBe(2);
  });

  it("disconnect/remount uses fresh authority and discards the old instance's callbacks", async () => {
    const h = harness();
    const disconnect = h.recovery.connect();
    const late = deferred<Response>();
    h.request.mockReturnValueOnce(late.promise);
    h.recovery.select("renew");
    const action = h.recovery.confirm();
    disconnect();
    const fresh = harness(sent);
    late.resolve(receipt());
    await action;
    expect(h.recovery.getSnapshot().phase).toBe("working");
    expect(fresh.recovery.getSnapshot().invitation).toEqual(sent);
    expect(fresh.request).not.toHaveBeenCalled();
  });

  it("rejects cross-case props and cross-case readback", async () => {
    const h = harness();
    h.request.mockResolvedValueOnce(query({ ...sent, caseId: "case-b" }));
    await h.recovery.check();
    expect(h.recovery.getSnapshot().phase).toBe("unknown");
    h.recovery.receiveInitial({ ...sent, caseId: "case-b" });
    expect(h.recovery.getSnapshot()).toMatchObject({
      phase: "denied",
      invitation: null,
    });
  });

  it("bounds both request and readback timeouts without an automatic mutation loop", async () => {
    vi.useFakeTimers();
    const h = harness();
    h.request.mockImplementation(() => new Promise(() => {}));
    const action = confirm(h);
    await vi.advanceTimersByTimeAsync(101);
    await action;
    expect(h.recovery.getSnapshot().phase).toBe("unknown");
    expect(h.request).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.request).toHaveBeenCalledTimes(2);
  });
});
