import { randomUUID } from "node:crypto";

import type {
  RoomEventReadModel,
  RoomResyncRequiredEvent,
} from "@/shared/contracts/room";
import type { RoomEventPage } from "@/server/domain/room/room-event-service";

type Options = Readonly<{
  initialPage: RoomEventPage;
  initialCursor: string;
  caseId: string;
  signal: AbortSignal;
  /** Captured request authority, never extended by polling or lease renewal. */
  authorityExpiresAt?: number | null;
  readNext: (cursor: string) => Promise<RoomEventPage>;
  pollIntervalMs: number;
  heartbeatIntervalMs: number;
  lease?: Readonly<{
    renewalIntervalMs: number;
    renew: () => Promise<boolean>;
    release: () => Promise<void>;
  }>;
  now?: () => Date;
  createId?: () => string;
}>;

export class RoomEventStreamRecoveryError extends Error {
  constructor(
    readonly reason: RoomResyncRequiredEvent["payload"]["reason"],
    options: ErrorOptions = {},
  ) {
    super("Room event stream recovery is required.", options);
    this.name = "RoomEventStreamRecoveryError";
  }
}

function frame(event: RoomEventReadModel) {
  return `id: ${event.cursor}\nevent: ${event.eventType}\ndata: ${JSON.stringify(event)}\n\n`;
}

function wait(
  durationMs: number,
  requestSignal: AbortSignal,
  cancellationSignal: AbortSignal,
) {
  return new Promise<void>((resolve) => {
    if (requestSignal.aborted || cancellationSignal.aborted) {
      resolve();
      return;
    }
    const timeout = setTimeout(finish, durationMs);
    function finish() {
      clearTimeout(timeout);
      requestSignal.removeEventListener("abort", finish);
      cancellationSignal.removeEventListener("abort", finish);
      resolve();
    }
    requestSignal.addEventListener("abort", finish, { once: true });
    cancellationSignal.addEventListener("abort", finish, { once: true });
  });
}

export function createRoomEventStream(options: Options) {
  const encoder = new TextEncoder();
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;
  const cancellation = new AbortController();
  let cancelled = false;
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  let releasePromise: Promise<void> | null = null;
  let removeRequestAbortListener: (() => void) | undefined;

  function releaseLease() {
    releasePromise ??=
      options.lease?.release().catch(() => undefined) ?? Promise.resolve();
    return releasePromise;
  }

  return new ReadableStream<Uint8Array>({
    start(controller) {
      async function run() {
        let closed = false;
        function close() {
          if (!closed) {
            closed = true;
            clearTimeout(expiryTimer);
            removeRequestAbortListener?.();
            cancellation.abort();
            controller.close();
          }
        }
        function abortRequest() {
          if (closed || cancelled) return;
          close();
          void releaseLease();
        }
        let page = options.initialPage;
        let cursor = options.initialCursor;
        let roomVersion =
          page.kind === "events" ? page.roomVersion : page.event.caseVersion;
        let lastHeartbeatAt = now().getTime();
        let lastLeaseRenewalAt = lastHeartbeatAt;

        function recover(error: unknown) {
          if (closed || cancelled) return;
          if (options.signal.aborted) {
            close();
            return;
          }
          const resync: RoomResyncRequiredEvent = {
            eventId: createId(),
            eventType: "stream.resync_required",
            occurredAt: now().toISOString(),
            caseId: options.caseId,
            caseVersion: roomVersion,
            cursor,
            payloadSchemaVersion: 1,
            payload: {
              reason:
                error instanceof RoomEventStreamRecoveryError
                  ? error.reason
                  : "transport_recovery",
            },
          };
          controller.enqueue(encoder.encode(frame(resync)));
          close();
        }

        function expireAuthority() {
          recover(new RoomEventStreamRecoveryError("authority_changed"));
          void releaseLease();
        }

        function authorityExpired() {
          return (
            options.authorityExpiresAt != null &&
            now().getTime() >= options.authorityExpiresAt
          );
        }

        function scheduleExpiry() {
          if (options.authorityExpiresAt == null) return;
          if (authorityExpired()) {
            expireAuthority();
            return;
          }
          // Cap the timer delay to Node's range without shortening authority.
          expiryTimer = setTimeout(
            scheduleExpiry,
            Math.min(
              options.authorityExpiresAt - now().getTime(),
              2_147_483_647,
            ),
          );
        }

        try {
          options.signal.addEventListener("abort", abortRequest, {
            once: true,
          });
          removeRequestAbortListener = () =>
            options.signal.removeEventListener("abort", abortRequest);
          if (options.signal.aborted) {
            abortRequest();
            return;
          }
          scheduleExpiry();
          if (closed) return;
          controller.enqueue(encoder.encode("retry: 1000\n\n"));

          while (!closed && !cancelled && !options.signal.aborted) {
            if (authorityExpired()) {
              expireAuthority();
              return;
            }
            if (page.kind === "resync") {
              controller.enqueue(encoder.encode(frame(page.event)));
              close();
              return;
            }
            for (const event of page.events) {
              if (cancelled) return;
              if (options.signal.aborted) {
                close();
                return;
              }
              const encodedEvent = encoder.encode(frame(event));
              if (authorityExpired()) {
                expireAuthority();
                return;
              }
              controller.enqueue(encodedEvent);
              cursor = event.cursor;
              roomVersion = event.caseVersion;
            }

            await wait(
              options.pollIntervalMs,
              options.signal,
              cancellation.signal,
            );
            if (closed || cancelled) return;
            if (options.signal.aborted) {
              close();
              return;
            }

            const currentTime = now().getTime();
            if (authorityExpired()) {
              expireAuthority();
              return;
            }
            if (
              options.lease &&
              currentTime - lastLeaseRenewalAt >=
                options.lease.renewalIntervalMs
            ) {
              try {
                const renewed = await options.lease.renew();
                if (!renewed) throw new Error("Event stream lease expired.");
                lastLeaseRenewalAt = currentTime;
              } catch (error) {
                recover(error);
                return;
              }
            }

            if (closed || cancelled) return;
            if (options.signal.aborted) {
              close();
              return;
            }
            if (currentTime - lastHeartbeatAt >= options.heartbeatIntervalMs) {
              controller.enqueue(encoder.encode(": heartbeat\n\n"));
              lastHeartbeatAt = currentTime;
            }

            try {
              page = await options.readNext(cursor);
            } catch (error) {
              recover(error);
              return;
            }
          }
          if (!cancelled) close();
        } finally {
          clearTimeout(expiryTimer);
          removeRequestAbortListener?.();
          await releaseLease();
        }
      }

      void run().catch((error: unknown) => {
        if (!cancelled) controller.error(error);
      });
    },
    async cancel() {
      cancelled = true;
      clearTimeout(expiryTimer);
      removeRequestAbortListener?.();
      cancellation.abort();
      await releaseLease();
    },
  });
}
