"use client";

// Unwired prototype: ACTIVE-068 reproduces stale-identity draft disclosure.
// Do not render this component without a reviewed session-authority solution.

import { useEffect, useState } from "react";

import {
  restoreRoomDraft,
  roomDraftStorageKey,
} from "@/features/room/room-draft-storage";
import type { SafetyReadModel } from "@/shared/contracts/safety";

import { SafetyHoldUnavailable } from "./safety-hold-unavailable";

export function RoomSafetyDraftRecovery({
  safety,
  actorId,
  roomId,
}: Readonly<{
  safety: SafetyReadModel;
  actorId: string;
  roomId: string;
}>) {
  const [draft, setDraft] = useState("");
  const storageKey = roomDraftStorageKey(actorId, roomId);

  useEffect(() => {
    let active = true;
    async function restoreDraft() {
      try {
        const response = await fetch("/api/me", { cache: "no-store" });
        if (!response.ok) return;
        const result = (await response.json()) as { data?: { id?: string } };
        if (!active || result.data?.id !== actorId) return;
        const stored = window.sessionStorage.getItem(storageKey);
        if (stored) setDraft(restoreRoomDraft(stored).envelope.text);
      } catch {
        // The safety and private-continuation paths remain usable without a draft.
      }
    }
    void restoreDraft();
    return () => {
      active = false;
    };
  }, [actorId, storageKey]);

  return (
    <SafetyHoldUnavailable
      safety={safety}
      draft={draft}
      onClearDraft={() => {
        window.sessionStorage.removeItem(storageKey);
        setDraft("");
      }}
    />
  );
}
