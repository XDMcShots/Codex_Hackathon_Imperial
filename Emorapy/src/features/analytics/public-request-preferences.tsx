"use client";

import { useEffect, useRef, useState } from "react";

export type PublicRequestAnalyticsChoice =
  "unset" | "allowed" | "denied" | "unknown";

const publicRequestPreferencesPath =
  "/api/analytics/public-request-preferences";

function isPublicRequestChoice(
  value: unknown,
): value is PublicRequestAnalyticsChoice {
  return (
    value === "unset" ||
    value === "allowed" ||
    value === "denied" ||
    value === "unknown"
  );
}

export async function readPublicRequestChoice(
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
  signal?: AbortSignal,
): Promise<PublicRequestAnalyticsChoice> {
  try {
    const requestInit: RequestInit = {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
      credentials: "same-origin",
      referrerPolicy: "no-referrer",
      redirect: "error",
    };
    if (signal) requestInit.signal = signal;

    const response = await fetchImpl(publicRequestPreferencesPath, requestInit);
    if (!response.ok) return "unknown";

    const envelope: unknown = await response.json();
    if (typeof envelope !== "object" || envelope === null) return "unknown";
    const data = (envelope as { data?: unknown }).data;
    if (typeof data !== "object" || data === null) return "unknown";
    const choice = (data as { choice?: unknown }).choice;
    return isPublicRequestChoice(choice) ? choice : "unknown";
  } catch {
    return "unknown";
  }
}

export async function writePublicRequestChoice(
  choice: "allowed" | "denied",
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): Promise<boolean> {
  try {
    const response = await fetchImpl(publicRequestPreferencesPath, {
      method: "PUT",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      cache: "no-store",
      credentials: "same-origin",
      referrerPolicy: "no-referrer",
      redirect: "error",
      body: JSON.stringify({ choice }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export function PublicRequestPreferences() {
  const [choice, setChoice] = useState<PublicRequestAnalyticsChoice>("unknown");
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const mounted = useRef(false);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    mounted.current = true;

    void readPublicRequestChoice(globalThis.fetch, controller.signal).then(
      (nextChoice) => {
        if (active && mounted.current) {
          setChoice(nextChoice);
          setIsLoading(false);
        }
      },
    );

    return () => {
      active = false;
      mounted.current = false;
      controller.abort();
    };
  }, []);

  async function choose(nextChoice: "allowed" | "denied") {
    setSaveFailed(false);
    setIsSaving(true);
    const saved = await writePublicRequestChoice(nextChoice);
    if (!mounted.current) return;
    setIsSaving(false);
    if (saved) {
      setChoice(nextChoice);
    } else {
      setSaveFailed(true);
    }
  }

  const choiceLabel = {
    unset: "Not set",
    allowed: "Allowed",
    denied: "Rejected",
    unknown: "Unknown",
  }[choice];
  const status = isLoading
    ? "Loading your page-request choice…"
    : isSaving
      ? "Saving your page-request choice…"
      : saveFailed
        ? "Your page-request choice could not be saved. Try again."
        : `Current page-request choice: ${choiceLabel}.`;

  return (
    <div role="group" aria-labelledby="public-request-analytics-choice">
      <h3 id="public-request-analytics-choice">
        Page-request analytics choice
      </h3>
      <p role="status" aria-live="polite">
        {status}
      </p>
      <button
        type="button"
        aria-pressed={choice === "allowed"}
        disabled={isLoading || isSaving}
        onClick={() => void choose("allowed")}
      >
        Allow page-request analytics
      </button>
      <button
        type="button"
        aria-pressed={choice === "denied"}
        disabled={isLoading || isSaving}
        onClick={() => void choose("denied")}
      >
        Reject page-request analytics
      </button>
    </div>
  );
}
