"use client";

import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import styles from "@/features/session/session.module.css";

type ArchiveState =
  | { kind: "pending" | "unconfirmed" | "error" }
  | { kind: "confirmed"; version: number; archived: boolean };

type ArchiveReadback = Readonly<{
  roomId: string | null;
  archiveVersion: number;
  archivedAt: string | null;
}>;

export function useRoomArchiveController(
  actorUserId: string | null,
  readback: readonly ArchiveReadback[],
  onSessionDenied?: () => void,
) {
  const router = useRouter();
  const [states, setStates] = useState<Record<string, ArchiveState>>({});
  const statesRef = useRef<Record<string, ArchiveState>>({});
  const mounted = useRef(false);
  const actorRef = useRef(actorUserId);

  useLayoutEffect(() => {
    actorRef.current = actorUserId;
  }, [actorUserId]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const keyFor = (actor: string, room: string) => JSON.stringify([actor, room]);
  const hasReadback = (roomId: string, state: ArchiveState) => {
    if (state.kind !== "confirmed") return false;
    const room = readback.find((item) => item.roomId === roomId);
    return Boolean(
      room &&
      (room.archiveVersion > state.version ||
        (room.archiveVersion === state.version &&
          (room.archivedAt !== null) === state.archived)),
    );
  };
  const stateFor = (roomId: string) => {
    const state = actorUserId ? states[keyFor(actorUserId, roomId)] : undefined;
    return state && !hasReadback(roomId, state) ? state.kind : undefined;
  };

  async function changeArchivePreference(
    roomId: string,
    archived: boolean,
    expectedVersion: number,
  ) {
    if (!actorUserId) return;
    const key = keyFor(actorUserId, roomId);
    const current = statesRef.current[key];
    if (current && current.kind !== "error" && !hasReadback(roomId, current))
      return;
    let settled = false;
    const update = (state?: ArchiveState) => {
      if (state?.kind !== "pending") settled = true;
      const next = { ...statesRef.current };
      if (state) next[key] = state;
      else delete next[key];
      statesRef.current = next;
      if (mounted.current) setStates(next);
    };
    update({ kind: "pending" });
    try {
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const exchange = (async () => {
        const response = await fetch(`/api/rooms/${roomId}/preferences`, {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            "X-Emorapy-Expected-Principal": actorUserId,
          },
          body: JSON.stringify({
            archived: !archived,
            expectedVersion,
          }),
          signal: controller.signal,
        });
        if (response.status === 401 && onSessionDenied) {
          if (mounted.current && actorRef.current === actorUserId)
            onSessionDenied();
          return { response, payload: null };
        }
        const payload: unknown =
          response.ok && response.status === 200
            ? await response.json().catch(() => null)
            : null;
        return { response, payload };
      })();
      let result: Awaited<typeof exchange>;
      try {
        result = await Promise.race([
          exchange,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              controller.abort();
              reject(new Error("Room archive response deadline exceeded."));
            }, 10_000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      const { response, payload } = result;
      if (response.status === 401 && onSessionDenied) return;
      if (!mounted.current) return;
      if (
        response.status >= 500 ||
        response.status === 408 ||
        response.status === 429 ||
        (response.ok && response.status !== 200)
      ) {
        update({ kind: "unconfirmed" });
        return;
      }
      if (!response.ok) {
        update({ kind: "error" });
        return;
      }
      const data =
        payload && typeof payload === "object" && "data" in payload
          ? (payload.data as {
              roomId?: unknown;
              version?: unknown;
              archivedAt?: unknown;
            } | null)
          : null;
      if (
        !data ||
        data.roomId !== roomId ||
        data.version !== expectedVersion + 1 ||
        (archived
          ? data.archivedAt !== null
          : typeof data.archivedAt !== "string" ||
            Number.isNaN(Date.parse(data.archivedAt)))
      ) {
        update({ kind: "unconfirmed" });
        return;
      }
      update({
        kind: "confirmed",
        version: expectedVersion + 1,
        archived: !archived,
      });
      if (actorRef.current === actorUserId) router.refresh();
    } catch {
      if (!settled) update({ kind: "unconfirmed" });
    } finally {
      if (!settled) update();
    }
  }

  return { stateFor, changeArchivePreference };
}

export function RoomArchiveButton({
  archived,
  actorUserId,
  reloadRisk,
  state,
  onChange,
}: Readonly<{
  archived: boolean;
  actorUserId: string | null;
  reloadRisk: "room" | "private" | "none";
  state: ArchiveState["kind"] | undefined;
  onChange: () => void;
}>) {
  const pending = state === "pending";
  const unconfirmed = state === "unconfirmed";
  const confirmed = state === "confirmed";

  return (
    <div className={styles.caseActions}>
      <button
        className={styles.archiveButton}
        disabled={pending || !actorUserId || unconfirmed || confirmed}
        onClick={onChange}
        type="button"
      >
        {pending ? "Saving…" : archived ? "Unarchive" : "Archive for me"}
      </button>
      {!actorUserId ? (
        <span className={styles.archiveError} role="status">
          Reload to verify your account before changing this Room list.
        </span>
      ) : null}
      {state === "error" ? (
        <span className={styles.archiveError} role="alert">
          The Room list changed. Refresh and try again.
        </span>
      ) : null}
      {unconfirmed || confirmed ? (
        <div role="status">
          <p>
            {confirmed
              ? "The Room list change was saved. Waiting for the list to update; reload if it does not."
              : "The Room list change could not be confirmed. Reload to check before changing it again."}
          </p>
          {unconfirmed ? (
            <p>The earlier request may still complete after you reload.</p>
          ) : null}
          {reloadRisk === "private" ? (
            <p>Unsaved private text will be lost when you reload.</p>
          ) : reloadRisk === "room" ? (
            <p>
              Unsaved Room tool drafts may be lost or may already be unavailable
              when you reload.
            </p>
          ) : null}
          <button type="button" onClick={() => window.location.reload()}>
            Reload Room list
          </button>
        </div>
      ) : null}
    </div>
  );
}
