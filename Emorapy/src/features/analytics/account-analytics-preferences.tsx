"use client";

import { useEffect, useState } from "react";
import { z } from "zod";

const snapshotSchema = z.object({
  policy: z.object({
    available: z.boolean(),
    version: z.string().nullable(),
    mode: z.enum(["consent-required", "qualified-no-consent"]).nullable(),
  }),
  preference: z.object({
    choice: z.enum(["unset", "granted", "denied"]),
    policyVersion: z.string().nullable(),
    updatedAt: z.string().nullable(),
  }),
});
type Snapshot = z.infer<typeof snapshotSchema>;

export function AccountAnalyticsPreferences({ enabled }: { enabled: boolean }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [status, setStatus] = useState<
    "loading" | "ready" | "saving" | "unavailable" | "signed_out"
  >("loading");
  useEffect(() => {
    if (!enabled) return;
    const abort = new AbortController();
    void fetch("/api/analytics/preferences", {
      cache: "no-store",
      credentials: "same-origin",
      signal: abort.signal,
    })
      .then(async (response) => {
        if (response.status === 401 || response.status === 403) {
          setStatus("signed_out");
          return;
        }
        if (!response.ok) throw new Error("Unavailable");
        const body = await response.json();
        setSnapshot(snapshotSchema.parse(body.data));
        setStatus("ready");
      })
      .catch(() => {
        if (!abort.signal.aborted) setStatus("unavailable");
      });
    return () => abort.abort();
  }, [enabled]);

  if (!enabled || status === "signed_out") return null;
  async function choose(choice: "granted" | "denied") {
    if (!snapshot || status === "saving") return;
    setStatus("saving");
    try {
      const response = await fetch("/api/analytics/preferences", {
        method: "PUT",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          choice,
          policyVersion: snapshot.policy.version ?? "unqualified",
        }),
      });
      if (!response.ok) throw new Error("Unavailable");
      const body = await response.json();
      setSnapshot(snapshotSchema.parse(body.data));
      setStatus("ready");
    } catch {
      setStatus("unavailable");
    }
  }
  return (
    <section aria-labelledby="account-analytics-choice">
      <h2 id="account-analytics-choice">Account analytics choice</h2>
      <p>
        Account analytics measures selected product outcomes using a stable
        pseudonym. It excludes conversation content. This choice is separate
        from public browsing analytics, account terms and sharing consent.
      </p>
      {status === "loading" ? <p role="status">Loading your choice…</p> : null}
      {status === "unavailable" ? (
        <p role="status">
          Your analytics choice could not be loaded or saved. No change is
          confirmed. Reload this page to try again.
        </p>
      ) : null}
      {snapshot ? (
        <>
          <p role="status">
            {snapshot.preference.choice === "denied"
              ? "You have declined account analytics."
              : snapshot.preference.choice === "granted" &&
                  snapshot.preference.policyVersion === snapshot.policy.version
                ? "You have allowed the current account analytics profile."
                : snapshot.policy.mode === "qualified-no-consent" &&
                    snapshot.policy.available
                  ? "Account analytics is permitted by the configured profile unless you decline."
                  : "Account analytics needs your current permission when required."}
          </p>
          {!snapshot.policy.available ? (
            <p>
              Account analytics collection is currently unavailable. You can
              still record an objection.
            </p>
          ) : null}
          <div>
            <button
              type="button"
              disabled={status !== "ready" || !snapshot.policy.available}
              onClick={() => void choose("granted")}
            >
              Allow account analytics
            </button>{" "}
            <button
              type="button"
              disabled={status !== "ready"}
              onClick={() => void choose("denied")}
            >
              Decline account analytics
            </button>
          </div>
        </>
      ) : null}
      <p>
        Declining does not limit product access and does not erase earlier
        records. Use the contact below for a data request.
      </p>
    </section>
  );
}
