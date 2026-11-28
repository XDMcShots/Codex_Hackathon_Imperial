import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({
  authenticate: vi.fn(),
  read: vi.fn(),
  resolveDemo: vi.fn(),
  acquire: vi.fn(),
  release: vi.fn(),
}));
vi.mock("@/server/http/authenticated-route", () => ({
  authenticatedRouteSession: dependencies.authenticate,
}));
vi.mock("@/server/domain/room/room-runtime", () => ({
  getRoomRuntime: () => ({
    environment: { APP_ENV: "test" },
    eventService: {
      readEvents: dependencies.read,
      readEventsByRoomId: dependencies.read,
    },
    sessionService: { resolveSession: dependencies.resolveDemo },
    eventStreamLeaseService: { acquire: dependencies.acquire },
  }),
}));

import { GET as roomEvents } from "@/app/api/rooms/[roomId]/events/route";
import { GET as caseEvents } from "@/app/api/cases/[caseId]/events/route";
import { ApplicationError } from "@/shared/contracts/application-error";
import type { RoomEventPage } from "@/server/domain/room/room-event-service";

const id = "00000000-0000-4000-8000-000000000201";
const cursor = "opaque-room-event-cursor-with-safe-length";
const principal = { id, authProvider: "clerk" };
const initialTime = Date.parse("2026-09-20T12:00:00Z");
const emptyPage: RoomEventPage = {
  kind: "events",
  caseId: id,
  roomId: id,
  roomVersion: 1,
  cursor,
  events: [],
};
const protectedPage: RoomEventPage = {
  ...emptyPage,
  events: [
    {
      eventId: id,
      eventType: "room.snapshot_changed",
      occurredAt: new Date(initialTime).toISOString(),
      caseId: id,
      caseVersion: 2,
      cursor,
      payloadSchemaVersion: 1,
      payload: { reason: "repair_plan_design_changed" },
    },
  ],
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(initialTime);
  dependencies.authenticate.mockReset().mockResolvedValue({
    sessionId: "session_synthetic",
    principal,
    authenticationExpiresAt: initialTime + 150,
  });
  dependencies.read.mockReset().mockResolvedValue(emptyPage);
  dependencies.resolveDemo.mockReset().mockResolvedValue(principal);
  dependencies.release.mockReset().mockResolvedValue(undefined);
  dependencies.acquire.mockReset().mockResolvedValue({
    renewalIntervalMs: 15_000,
    renew: async () => true,
    release: dependencies.release,
  });
});
afterEach(() => vi.useRealTimers());

describe.each([
  [
    "Room",
    (request: NextRequest) =>
      roomEvents(request, { params: Promise.resolve({ roomId: id }) }),
  ],
  [
    "Case compatibility",
    (request: NextRequest) =>
      caseEvents(request, { params: Promise.resolve({ caseId: id }) }),
  ],
] as const)("%s stream session authority", (_name, open) => {
  const request = () =>
    new NextRequest(`http://localhost/api/rooms/${id}/events?cursor=${cursor}`);

  it("stops the original token's stream at expiry and requires fresh admission", async () => {
    const response = await open(request());
    const reader = response.body!.getReader();
    await reader.read(); // transport retry frame
    try {
      await vi.advanceTimersByTimeAsync(200);
      expect(dependencies.release).toHaveBeenCalledOnce();
      const frame = new TextDecoder().decode((await reader.read()).value);
      expect(frame).toContain('"reason":"authority_changed"');
      expect(frame).not.toContain("session_synthetic");
      expect((await reader.read()).done).toBe(true);
      expect(dependencies.authenticate).toHaveBeenCalledOnce();
    } finally {
      await reader.cancel();
    }
  });

  it("denies an already-expired request before reading Room data or acquiring a lease", async () => {
    vi.setSystemTime(initialTime + 150);
    const response = await open(request());
    try {
      expect(response.status).toBe(401);
      expect(dependencies.read).not.toHaveBeenCalled();
      expect(dependencies.acquire).not.toHaveBeenCalled();
    } finally {
      await response.body?.cancel();
    }
  });

  it("rejects a missing Clerk deadline without falling back to demo", async () => {
    dependencies.authenticate.mockResolvedValue({
      sessionId: "session_synthetic",
      principal,
      authenticationExpiresAt: null,
    });
    const response = await open(request());
    expect(response.status).toBe(401);
    expect(dependencies.resolveDemo).not.toHaveBeenCalled();
    expect(dependencies.read).not.toHaveBeenCalled();
  });

  it("admits a refreshed token only through a new request and delivers its current page", async () => {
    const oldResponse = await open(request());
    const oldReader = oldResponse.body!.getReader();
    await oldReader.read();
    dependencies.authenticate.mockResolvedValue({
      sessionId: "session_synthetic",
      principal,
      authenticationExpiresAt: initialTime + 60_000,
    });
    await vi.advanceTimersByTimeAsync(150);
    expect(new TextDecoder().decode((await oldReader.read()).value)).toContain(
      "stream.resync_required",
    );
    expect((await oldReader.read()).done).toBe(true);
    dependencies.read.mockResolvedValueOnce(protectedPage);
    const freshResponse = await open(request());
    const freshReader = freshResponse.body!.getReader();
    await freshReader.read();
    expect(
      new TextDecoder().decode((await freshReader.read()).value),
    ).toContain("room.snapshot_changed");
    await freshReader.cancel();
    expect(dependencies.authenticate).toHaveBeenCalledTimes(2);
    expect(dependencies.release).toHaveBeenCalledTimes(2);
  });

  it.each(["reject", "expire"] as const)(
    "closes without content on request abort followed by pending-read %s",
    async (completion) => {
      let rejectRead!: (error: Error) => void;
      let completeRead!: (page: RoomEventPage) => void;
      dependencies.read.mockResolvedValueOnce(emptyPage).mockImplementation(
        () =>
          new Promise<RoomEventPage>((resolve, reject) => {
            completeRead = resolve;
            rejectRead = reject;
          }),
      );
      const abort = new AbortController();
      const response = await open(
        new NextRequest(request(), { signal: abort.signal }),
      );
      const reader = response.body!.getReader();
      await reader.read();
      await vi.advanceTimersByTimeAsync(100);
      abort.abort();
      if (completion === "reject")
        rejectRead(new Error("synthetic private failure"));
      await vi.advanceTimersByTimeAsync(50);
      expect((await reader.read()).done).toBe(true);
      expect(dependencies.release).toHaveBeenCalledOnce();
      completeRead(protectedPage);
      await reader.cancel();
      expect(dependencies.release).toHaveBeenCalledOnce();
    },
  );

  it.each(["resolve", "reject"] as const)(
    "closes and releases on request abort while a pending Room read later %s",
    async (completion) => {
      const farFutureExpiry = initialTime + 24 * 60 * 60 * 1_000;
      dependencies.authenticate.mockResolvedValue({
        sessionId: "session_synthetic",
        principal,
        authenticationExpiresAt: farFutureExpiry,
      });

      let resolvePendingRead!: (page: RoomEventPage) => void;
      let rejectPendingRead!: (error: Error) => void;
      let pendingReadSettled = false;
      const releaseReadState: boolean[] = [];
      dependencies.release.mockImplementation(async () => {
        releaseReadState.push(pendingReadSettled);
      });
      dependencies.read.mockResolvedValueOnce(emptyPage).mockImplementationOnce(
        () =>
          new Promise<RoomEventPage>((resolve, reject) => {
            resolvePendingRead = (page) => {
              pendingReadSettled = true;
              resolve(page);
            };
            rejectPendingRead = (error) => {
              pendingReadSettled = true;
              reject(error);
            };
          }),
      );

      const abort = new AbortController();
      const response = await open(
        new NextRequest(request(), { signal: abort.signal }),
      );
      const reader = response.body!.getReader();
      let afterAbortResult: ReadableStreamReadResult<Uint8Array> | undefined;
      let afterAbortRead:
        Promise<ReadableStreamReadResult<Uint8Array>> | undefined;

      try {
        await reader.read();
        await vi.advanceTimersByTimeAsync(100);
        expect(dependencies.read).toHaveBeenCalledTimes(2);
        expect(pendingReadSettled).toBe(false);

        afterAbortRead = reader.read().then((result) => {
          afterAbortResult = result;
          return result;
        });
        abort.abort();
        await Promise.resolve();
        await Promise.resolve();

        expect(Date.now()).toBe(initialTime + 100);
        expect(pendingReadSettled).toBe(false);
        expect(dependencies.release).toHaveBeenCalledOnce();
        expect(releaseReadState).toEqual([false]);
        expect(afterAbortResult).toEqual({ done: true, value: undefined });

        if (completion === "resolve") {
          resolvePendingRead(protectedPage);
        } else {
          rejectPendingRead(new Error("Synthetic late Room read failure."));
        }
        await Promise.resolve();
        await Promise.resolve();

        expect(await afterAbortRead).toEqual({ done: true, value: undefined });
        expect(await reader.read()).toEqual({ done: true, value: undefined });
        expect(dependencies.release).toHaveBeenCalledOnce();
      } finally {
        if (!pendingReadSettled && resolvePendingRead)
          resolvePendingRead(protectedPage);
        await Promise.resolve();
        await Promise.resolve();
        await reader.cancel().catch(() => undefined);
      }
    },
  );

  it("keeps reader cancellation and deadline cleanup idempotent during a pending read", async () => {
    let complete!: (page: RoomEventPage) => void;
    dependencies.read.mockResolvedValueOnce(emptyPage).mockImplementation(
      () =>
        new Promise<RoomEventPage>((resolve) => {
          complete = resolve;
        }),
    );
    const response = await open(request());
    const reader = response.body!.getReader();
    await reader.read();
    await vi.advanceTimersByTimeAsync(100);
    await reader.cancel();
    await vi.advanceTimersByTimeAsync(100);
    complete(protectedPage);
    await vi.advanceTimersByTimeAsync(1);
    expect((await reader.read()).done).toBe(true);
    expect(dependencies.release).toHaveBeenCalledOnce();
  });

  it("withholds initial content when lease admission crosses the token deadline", async () => {
    dependencies.read.mockResolvedValue(protectedPage);
    dependencies.acquire.mockImplementation(async () => {
      vi.setSystemTime(initialTime + 151);
      return {
        renewalIntervalMs: 15_000,
        renew: async () => true,
        release: dependencies.release,
      };
    });
    const response = await open(request());
    const reader = response.body!.getReader();
    try {
      const first = new TextDecoder().decode((await reader.read()).value);
      expect(first).toContain("stream.resync_required");
      expect(dependencies.release).toHaveBeenCalledOnce();
      expect((await reader.read()).done).toBe(true);
    } finally {
      await reader.cancel();
    }
  });

  it("checks expiry after encoding and immediately before enqueueing protected content", async () => {
    const event = { ...protectedPage.events[0]! };
    Object.defineProperty(event, "payload", {
      enumerable: true,
      get: () => {
        vi.setSystemTime(initialTime + 150);
        return { reason: "repair_plan_design_changed" };
      },
    });
    dependencies.read.mockResolvedValue({ ...emptyPage, events: [event] });
    const response = await open(request());
    const reader = response.body!.getReader();
    await reader.read();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain(
      "stream.resync_required",
    );
    expect((await reader.read()).done).toBe(true);
    expect(dependencies.release).toHaveBeenCalledOnce();
  });

  it("closes and releases while a Room read is pending, then discards its late payload", async () => {
    let complete!: (page: RoomEventPage) => void;
    dependencies.read.mockResolvedValueOnce(emptyPage).mockImplementation(
      () =>
        new Promise<RoomEventPage>((resolve) => {
          complete = resolve;
        }),
    );
    const response = await open(request());
    const reader = response.body!.getReader();
    await reader.read();
    try {
      await vi.advanceTimersByTimeAsync(200);
      expect(dependencies.release).toHaveBeenCalledOnce();
      complete(protectedPage);
      await vi.advanceTimersByTimeAsync(1);
      expect(new TextDecoder().decode((await reader.read()).value)).toContain(
        '"reason":"authority_changed"',
      );
      expect((await reader.read()).done).toBe(true);
    } finally {
      complete?.(protectedPage);
      await reader.cancel();
    }
  });

  it.each(["unauthenticated", "relationship_unlinked", "safety_hold"] as const)(
    "preserves %s reductions with neutral recovery",
    async (code) => {
      dependencies.authenticate.mockResolvedValue({
        sessionId: "demo",
        principal: { ...principal, authProvider: "demo" },
        authenticationExpiresAt: null,
      });
      if (code === "unauthenticated") {
        dependencies.resolveDemo.mockImplementation(async () => {
          if (Date.now() > initialTime) throw new ApplicationError(code);
          return principal;
        });
      } else {
        dependencies.read
          .mockResolvedValueOnce(emptyPage)
          .mockRejectedValue(new ApplicationError(code));
      }
      const response = await open(request());
      const reader = response.body!.getReader();
      await reader.read();
      await vi.advanceTimersByTimeAsync(100);
      expect(new TextDecoder().decode((await reader.read()).value)).toContain(
        '"reason":"authority_changed"',
      );
      expect((await reader.read()).done).toBe(true);
      expect(dependencies.release).toHaveBeenCalledOnce();
    },
  );
});
