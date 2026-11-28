"use client";

import { useState } from "react";

import { clearCarriedPrivateDraft } from "@/features/private-conversation/carried-draft";
import { clearRoomDraftsAfterSessionChange } from "@/features/room/room-draft-storage";

import styles from "./session.module.css";

export function LogoutButton() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function signOut() {
    setPending(true);
    setError(null);

    try {
      const response = await fetch("/api/session", { method: "DELETE" });

      if (!response.ok) {
        setError("The session could not be ended. Try again.");
        return;
      }

      clearRoomDraftsAfterSessionChange();
      clearCarriedPrivateDraft();
      window.location.replace("/");
    } catch {
      setError("The session could not be ended. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div>
      <button
        className={styles.logoutButton}
        disabled={pending}
        onClick={signOut}
        type="button"
      >
        {pending ? "Signing out…" : "Sign out"}
      </button>
      {error ? (
        <p className={styles.logoutError} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
