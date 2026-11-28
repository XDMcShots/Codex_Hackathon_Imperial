import { describe, expect, it, vi } from "vitest";

import {
  createRoomEventStream,
  RoomEventStreamRecoveryError,
} from "@/server/domain/room/room-event-stream";
import type { RoomMessageCommittedEvent } from "@/shared/contracts/room";
import type { RoomEventPage } from "@/server/domain/room/room-event-service";

const caseId = "00000000-0000-4000-8000-000000000201";
const roomId = "00000000-0000-4000-8000-000000000202";
const cursor = "opaque-room-event-cursor-with-safe-length";

function committedEvent(): RoomMessageCommittedEvent {
  return {
    eventId: "00000000-0000-4000-8000-000000000301",
    eventType: "room.message_committed",
    occurredAt: "2026-07-20T00:00:01.000Z",
    caseId,
    caseVersion: 12,
    cursor,
    payloadSchemaVersion: 1,
    payload: {
      message: {
        id: "00000000-0000-4000-8000-000000000401",
        authorType: "human",
        authorUserId: "00000000-0000-4000-8000-000000000101",
        authorDisplayName: "Maya",
        authorAvatarKey: "maya",
        isCurrentUser: false,
        messageType: "human",
        facilitatorRequested: false,
        text: "A committed shared message.",
        status: "saved",
        version: 1,
        createdAt: "2026-07-20T00:00:01.000Z",
      },
    },
  };
}

describe("room event stream", () => {
  const emptyPage: RoomEventPage = {
    kind: "events",
    caseId,
    roomId,
    cursor,
    roomVersion: 12,
    events: [],
  };

  it("[PB001A-C1] closes a pre-aborted request without emitting an initial frame", async () => {
    const abort = new AbortController();
    abort.abort();
    const release = vi.fn(async () => undefined);
    const readNext = vi.fn(async () => emptyPage);
    const reader = createRoomEventStream({
      initialPage: { ...emptyPage, events: [committedEvent()] },
      initialCursor: cursor,
      caseId,
      signal: abort.signal,
      pollIntervalMs: 1,
      heartbeatIntervalMs: 10,
      readNext,
      lease: { renewalIntervalMs: 10, renew: async () => true, release },
    }).getReader();
    try {
      expect(await reader.read()).toMatchObject({ done: true });
      expect(readNext).not.toHaveBeenCalled();
      expect(release).toHaveBeenCalledOnce();
    } finally {
      await reader.cancel();
    }
  });

  it.each(["resolve", "reject"] as const)(
    "[PB001A-C1] closes a signal-aborted pending read before its late %s without a deadline",
    async (completion) => {
      vi.useFakeTimers();
      const abort = new AbortController();
      const release = vi.fn(async () => undefined);
      let resolveRead!: (page: RoomEventPage) => void;
      let rejectRead!: (error: Error) => void;
      const readNext = vi.fn(
        () =>
          new Promise<RoomEventPage>((resolve, reject) => {
            resolveRead = resolve;
            rejectRead = reject;
          }),
      );
      const reader = createRoomEventStream({
        initialPage: emptyPage,
        initialCursor: cursor,
        caseId,
        signal: abort.signal,
        pollIntervalMs: 1,
        heartbeatIntervalMs: 10,
        readNext,
        lease: { renewalIntervalMs: 10, renew: async () => true, release },
      }).getReader();
      try {
        await reader.read();
        await vi.advanceTimersByTimeAsync(1);
        expect(readNext).toHaveBeenCalledOnce();
        const beforeAbort = Date.now();
        abort.abort();
        await Promise.resolve();
        expect(Date.now()).toBe(beforeAbort);
        expect(release).toHaveBeenCalledOnce();
        expect(await reader.read()).toMatchObject({ done: true });
        if (completion === "resolve")
          resolveRead({ ...emptyPage, events: [committedEvent()] });
        else
          rejectRead(
            new Error("Late backend failure must not revive the stream."),
          );
        await vi.advanceTimersByTimeAsync(1);
        expect(await reader.read()).toMatchObject({ done: true });
        expect(readNext).toHaveBeenCalledOnce();
        expect(release).toHaveBeenCalledOnce();
      } finally {
        await reader.cancel();
        resolveRead?.(emptyPage);
        await Promise.resolve();
        vi.useRealTimers();
      }
    },
  );

  it.each(["resolve", "reject"] as const)(
    "[PB001A-C1] releases a signal-aborted stream before lease renewal later %s",
    async (completion) => {
      vi.useFakeTimers();
      const abort = new AbortController();
      const release = vi.fn(async () => undefined);
      let completeRenewal!: (renewed: boolean) => void;
      let rejectRenewal!: (error: Error) => void;
      const renew = vi.fn(
        () =>
          new Promise<boolean>((resolve, reject) => {
            completeRenewal = resolve;
            rejectRenewal = reject;
          }),
      );
      const readNext = vi.fn(async () => emptyPage);
      const reader = createRoomEventStream({
        initialPage: emptyPage,
        initialCursor: cursor,
        caseId,
        signal: abort.signal,
        pollIntervalMs: 1,
        heartbeatIntervalMs: 10,
        readNext,
        lease: { renewalIntervalMs: 1, renew, release },
      }).getReader();
      try {
        await reader.read();
        await vi.advanceTimersByTimeAsync(1);
        expect(renew).toHaveBeenCalledOnce();
        abort.abort();
        await Promise.resolve();
        expect(release).toHaveBeenCalledOnce();
        expect(await reader.read()).toMatchObject({ done: true });
        if (completion === "resolve") completeRenewal(true);
        else
          rejectRenewal(new Error("Late renewal failure must remain closed."));
        await vi.advanceTimersByTimeAsync(1);
        expect(readNext).not.toHaveBeenCalled();
        expect(release).toHaveBeenCalledOnce();
      } finally {
        await reader.cancel();
        completeRenewal?.(true);
        await Promise.resolve();
        vi.useRealTimers();
      }
    },
  );

  it("[EMO-ROOM-CHAT-003] emits one display-safe named event and supports cancellation", async () => {
    const abort = new AbortController();
    const release = vi.fn(async () => undefined);
    const stream = createRoomEventStream({
      initialPage: {
        kind: "events",
        caseId,
        roomId,
        events: [committedEvent()],
        cursor,
        roomVersion: 12,
      },
      initialCursor: cursor,
      caseId,
      signal: abort.signal,
      pollIntervalMs: 10_000,
      heartbeatIntervalMs: 10_000,
      lease: {
        renewalIntervalMs: 5_000,
        renew: async () => true,
        release,
      },
      readNext: async () => ({
        kind: "events",
        caseId,
        roomId,
        events: [],
        cursor,
        roomVersion: 12,
      }),
    });
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    const retry = await reader.read();
    const event = await reader.read();

    expect(decoder.decode(retry.value)).toBe("retry: 1000\n\n");
    expect(decoder.decode(event.value)).toContain(
      "event: room.message_committed",
    );
    expect(decoder.decode(event.value)).not.toMatch(
      /private|capsule|prompt|safety/i,
    );
    abort.abort();
    await reader.cancel();
    expect(release).toHaveBeenCalledOnce();
  });

  it("[EMO-ROOM-CHAT-003] releases a cancelled lease without waiting for the poll interval", async () => {
    const release = vi.fn(async () => undefined);
    const stream = createRoomEventStream({
      initialPage: {
        kind: "events",
        caseId,
        roomId,
        events: [],
        cursor,
        roomVersion: 12,
      },
      initialCursor: cursor,
      caseId,
      signal: new AbortController().signal,
      pollIntervalMs: 60_000,
      heartbeatIntervalMs: 60_000,
      lease: {
        renewalIntervalMs: 15_000,
        renew: async () => true,
        release,
      },
      readNext: async () => {
        throw new Error("The cancelled stream must not poll again.");
      },
    });
    const reader = stream.getReader();
    await reader.read();

    await reader.cancel();

    expect(release).toHaveBeenCalledOnce();
  });

  it("[EMO-ROOM-CHAT-003] closes with generic recovery when lease renewal fails", async () => {
    const renew = vi.fn(async () => false);
    const release = vi.fn(async () => undefined);
    const readNext = vi.fn(async () => {
      throw new Error("A failed lease must stop before polling again.");
    });
    let clock = 0;
    const stream = createRoomEventStream({
      initialPage: {
        kind: "events",
        caseId,
        roomId,
        events: [],
        cursor,
        roomVersion: 12,
      },
      initialCursor: cursor,
      caseId,
      signal: new AbortController().signal,
      pollIntervalMs: 1,
      heartbeatIntervalMs: 60_000,
      lease: {
        renewalIntervalMs: 10,
        renew,
        release,
      },
      createId: () => "00000000-0000-4000-8000-000000000503",
      now: () => new Date((clock += 10)),
      readNext,
    });
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let output = "";
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      output += decoder.decode(chunk.value);
    }

    expect(output).toContain('"reason":"transport_recovery"');
    expect(output).not.toContain("Event stream lease expired");
    expect(renew).toHaveBeenCalledOnce();
    expect(readNext).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
  });

  it("[EMO-ROOM-CHAT-003][005] emits a generic resync boundary after authority failure", async () => {
    const abort = new AbortController();
    const stream = createRoomEventStream({
      initialPage: {
        kind: "events",
        caseId,
        roomId,
        events: [],
        cursor,
        roomVersion: 12,
      },
      initialCursor: cursor,
      caseId,
      signal: abort.signal,
      pollIntervalMs: 1,
      heartbeatIntervalMs: 10_000,
      createId: () => "00000000-0000-4000-8000-000000000501",
      now: () => new Date("2026-07-20T00:00:02.000Z"),
      readNext: async () => {
        throw new RoomEventStreamRecoveryError("authority_changed", {
          cause: new Error("hidden authority detail"),
        });
      },
    });
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let output = "";
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      output += decoder.decode(chunk.value);
    }

    expect(output).toContain("event: stream.resync_required");
    expect(output).toContain('"reason":"authority_changed"');
    expect(output).not.toContain("hidden authority detail");
  });

  it("[EMO-ROOM-CHAT-003][005] distinguishes transport recovery without leaking details", async () => {
    const abort = new AbortController();
    const stream = createRoomEventStream({
      initialPage: {
        kind: "events",
        caseId,
        roomId,
        events: [],
        cursor,
        roomVersion: 12,
      },
      initialCursor: cursor,
      caseId,
      signal: abort.signal,
      pollIntervalMs: 1,
      heartbeatIntervalMs: 10_000,
      createId: () => "00000000-0000-4000-8000-000000000502",
      now: () => new Date("2026-07-20T00:00:03.000Z"),
      readNext: async () => {
        throw new Error("hidden database detail");
      },
    });
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let output = "";
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      output += decoder.decode(chunk.value);
    }

    expect(output).toContain('"reason":"transport_recovery"');
    expect(output).not.toContain("hidden database detail");
  });

  it("[EMO-ROOM-CHAT-003] emits content-free heartbeats and closes on request abort", async () => {
    const abort = new AbortController();
    let clock = 0;
    const stream = createRoomEventStream({
      initialPage: {
        kind: "events",
        caseId,
        roomId,
        events: [],
        cursor,
        roomVersion: 12,
      },
      initialCursor: cursor,
      caseId,
      signal: abort.signal,
      pollIntervalMs: 1,
      heartbeatIntervalMs: 10,
      now: () => new Date((clock += 10)),
      readNext: async () => ({
        kind: "events",
        caseId,
        roomId,
        events: [],
        cursor,
        roomVersion: 12,
      }),
    });
    const reader = stream.getReader();
    const decoder = new TextDecoder();

    expect(decoder.decode((await reader.read()).value)).toBe("retry: 1000\n\n");
    expect(decoder.decode((await reader.read()).value)).toBe(": heartbeat\n\n");
    abort.abort();
    expect(await reader.read()).toMatchObject({ done: true });
  });
});
