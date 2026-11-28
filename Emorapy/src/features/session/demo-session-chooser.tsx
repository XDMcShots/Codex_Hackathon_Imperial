"use client";

import { useState } from "react";

import { productName } from "@/features/mental-support/brand";
import supportStyles from "@/features/mental-support/mental-support.module.css";
import { clearRoomDraftsAfterSessionChange } from "@/features/room/room-draft-storage";

import styles from "./session.module.css";

const fictionalPrincipals = [
  { key: "maya", name: "Maya", initial: "M" },
  { key: "daniel", name: "Daniel", initial: "D" },
] as const;

type FictionalPrincipalKey = (typeof fictionalPrincipals)[number]["key"];
type FictionalPrincipalName = (typeof fictionalPrincipals)[number]["name"];

type DemoSessionChooserProps = Readonly<{
  currentPrincipalName: FictionalPrincipalName | null;
  destination: "/dashboard" | "/home" | "/private";
  entryIntent: "sign-in" | "create-account";
}>;

function publicErrorMessage(payload: unknown) {
  if (
    payload &&
    typeof payload === "object" &&
    "error" in payload &&
    payload.error &&
    typeof payload.error === "object" &&
    "message" in payload.error &&
    typeof payload.error.message === "string"
  ) {
    return payload.error.message;
  }

  return "The fictional session could not be started.";
}

export function DemoSessionChooser({
  currentPrincipalName,
  destination,
  entryIntent,
}: DemoSessionChooserProps) {
  const [pendingKey, setPendingKey] = useState<FictionalPrincipalKey | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);

  async function startSession(
    fictionalPrincipalKey: FictionalPrincipalKey,
    fictionalPrincipalName: FictionalPrincipalName,
  ) {
    if (currentPrincipalName === fictionalPrincipalName) {
      window.location.replace(destination);
      return;
    }

    setPendingKey(fictionalPrincipalKey);
    setError(null);

    try {
      const response = await fetch("/api/demo/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ fictionalPrincipalKey }),
      });
      const payload: unknown = await response.json();

      if (!response.ok) {
        setError(publicErrorMessage(payload));
        return;
      }

      clearRoomDraftsAfterSessionChange();
      window.location.replace(destination);
    } catch {
      setError("The fictional session could not be started.");
    } finally {
      setPendingKey(null);
    }
  }

  if (destination !== "/home") {
    const demo = fictionalPrincipals[0];
    const dashboardDemo = destination === "/dashboard";
    const destinationLabel = dashboardDemo ? "dashboard" : "chat";
    return (
      <div aria-busy={pendingKey !== null}>
        <h1>Try the demo</h1>
        <p>
          Use the demo account to explore{" "}
          {dashboardDemo ? productName : "the Chat Room"} with fictional text.
        </p>
        <button
          className={supportStyles.primary}
          disabled={pendingKey !== null}
          onClick={() => void startSession(demo.key, demo.name)}
          type="button"
        >
          {pendingKey
            ? `Opening ${destinationLabel}…`
            : `Open demo ${destinationLabel}`}
        </button>
        {error ? (
          <p role="alert">Couldn’t open demo {destinationLabel}. Try again.</p>
        ) : null}
      </div>
    );
  }

  return (
    <div
      aria-busy={pendingKey !== null}
      aria-labelledby="demo-session-title"
      className={styles.chooser}
    >
      <div className={styles.chooserIntro}>
        <h1 className={styles.chooserLabel} id="demo-session-title">
          {entryIntent === "create-account"
            ? "Account creation is not active in this local profile"
            : "Internal test sign-in"}
        </h1>
        <p className={styles.chooserHint}>
          {entryIntent === "create-account"
            ? "A Clerk-enabled release owns real account creation. Use one prepared synthetic account here only to verify the product path."
            : "Use one prepared synthetic account for local verification. These controls are not part of the public Product Entry or hosted authentication flow."}
        </p>
        <p className={styles.localSessionBoundary} id="local-session-boundary">
          No email, password, or real account is created by this local harness.
        </p>
      </div>
      {currentPrincipalName ? (
        <div className={styles.currentSession} role="status">
          <strong>Current browser session</strong>
          <span>{currentPrincipalName}&apos;s separate fictional account</span>
        </div>
      ) : (
        <p className={styles.sessionBoundary}>
          This browser opens one participant session at a time.
        </p>
      )}
      <div className={styles.chooserActions}>
        {fictionalPrincipals.map((principal) => {
          const isCurrent = currentPrincipalName === principal.name;
          const actionLabel = isCurrent
            ? `Return to ${principal.name}'s account`
            : currentPrincipalName
              ? `Switch to ${principal.name}'s account`
              : `Open ${principal.name}'s account`;
          const actionDetail = isCurrent
            ? "Current separate account"
            : currentPrincipalName
              ? `Ends ${currentPrincipalName}'s browser session`
              : "Separate fictional account";

          return (
            <button
              aria-describedby="local-session-boundary"
              aria-label={actionLabel}
              className={`${styles.principalButton} ${isCurrent ? styles.currentPrincipalButton : ""}`}
              disabled={pendingKey !== null}
              key={principal.key}
              onClick={() => startSession(principal.key, principal.name)}
              type="button"
            >
              <span className={styles.avatar} aria-hidden="true">
                {principal.initial}
              </span>
              <span className={styles.principalCopy}>
                <span className={styles.principalName}>{principal.name}</span>
                <span className={styles.buttonPrefix}>{actionDetail}</span>
                <span className={styles.buttonAction}>
                  {pendingKey === principal.key ? "Switching…" : actionLabel}
                </span>
              </span>
            </button>
          );
        })}
      </div>
      {currentPrincipalName ? (
        <p className={styles.switchBoundary}>
          Switching ends and replaces only this browser session. It does not
          give either participant access to the other&apos;s private lane.
        </p>
      ) : null}
      <div aria-live="polite" className={styles.errorSlot}>
        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}
