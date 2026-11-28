"use client";

import { ClerkProvider, useClerk } from "@clerk/nextjs";
import { useState } from "react";

import { clearCarriedPrivateDraft } from "@/features/private-conversation/carried-draft";
import { clearRoomDraftsAfterSessionChange } from "@/features/room/room-draft-storage";

import { clerkAppearance } from "./clerk-appearance";
import styles from "./session.module.css";

function ClerkLogoutControl() {
  const { signOut } = useClerk();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function signOutAndClearDrafts() {
    setPending(true);
    setError(null);
    try {
      await signOut(() => {
        clearRoomDraftsAfterSessionChange();
        clearCarriedPrivateDraft();
        window.location.replace("/");
      });
    } catch {
      setPending(false);
      setError("The session could not be ended. Try again.");
    }
  }

  return (
    <div>
      <button
        className={styles.logoutButton}
        disabled={pending}
        onClick={() => void signOutAndClearDrafts()}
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

export function ClerkLogoutButton({
  publishableKey,
}: Readonly<{ publishableKey: string }>) {
  return (
    <ClerkProvider publishableKey={publishableKey} appearance={clerkAppearance}>
      <ClerkLogoutControl />
    </ClerkProvider>
  );
}
