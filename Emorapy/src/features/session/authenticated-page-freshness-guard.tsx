"use client";

import { useEffect, useState } from "react";

import { invalidateAuthenticatedPage } from "./invalidate-authenticated-page";

type CurrentPrincipalResponse = Readonly<{
  data?: Readonly<{ id?: string }>;
}>;

const staleAttribute = "data-authenticated-page-stale";
const readyAttribute = "data-authenticated-page-freshness-ready";

type Props = Readonly<{
  expectedPrincipalId: string;
  enabled?: boolean;
  isStopped?: () => boolean;
}>;

const neverStopped = () => false;

export function AuthenticatedPageFreshnessGuard({
  expectedPrincipalId,
  enabled = true,
  isStopped = neverStopped,
}: Props) {
  const [verified, setVerified] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let validationSequence = 0;

    const clearStale = () => {
      if (
        !active ||
        isStopped() ||
        document.documentElement.hasAttribute(
          "data-authenticated-principal-invalid",
        )
      )
        return;
      document.documentElement.removeAttribute(staleAttribute);
      setVerified(true);
    };
    const markStale = () => {
      if (isStopped()) return;
      setVerified(false);
      document.documentElement.setAttribute(staleAttribute, "true");
    };

    async function validatePrincipal() {
      if (isStopped()) return;
      const currentSequence = ++validationSequence;
      markStale();

      try {
        const response = await fetch("/api/me", {
          cache: "no-store",
          credentials: "same-origin",
          headers: { "x-emorapy-page-freshness": "1" },
        });
        if (!active || isStopped() || currentSequence !== validationSequence)
          return;
        const payload = (await response.json()) as CurrentPrincipalResponse;
        if (!active || isStopped() || currentSequence !== validationSequence)
          return;
        if (
          response.status === 401 ||
          (response.ok &&
            typeof payload.data?.id === "string" &&
            payload.data.id !== expectedPrincipalId)
        ) {
          invalidateAuthenticatedPage();
          return;
        }
        if (!response.ok || payload.data?.id !== expectedPrincipalId) {
          window.location.reload();
          return;
        }

        if (currentSequence === validationSequence) clearStale();
      } catch {
        if (!active || isStopped() || currentSequence !== validationSequence)
          return;
        window.location.reload();
      }
    }

    const handlePageHide = () => {
      if (isStopped()) return;
      validationSequence += 1;
      markStale();
    };
    const shouldValidateFromActiveDocument = () =>
      document.visibilityState === "visible" && document.hasFocus();
    const handlePageShow = () => {
      if (!shouldValidateFromActiveDocument()) return;
      void validatePrincipal();
    };
    const handlePopState = () => void validatePrincipal();
    const handleVisibilityChange = () => {
      if (shouldValidateFromActiveDocument()) void validatePrincipal();
    };

    document.documentElement.setAttribute(readyAttribute, "true");
    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("pageshow", handlePageShow);
    window.addEventListener("focus", handlePageShow);
    window.addEventListener("popstate", handlePopState);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    void validatePrincipal();

    return () => {
      active = false;
      validationSequence += 1;
      document.documentElement.removeAttribute(readyAttribute);
      window.removeEventListener("pagehide", handlePageHide);
      window.removeEventListener("pageshow", handlePageShow);
      window.removeEventListener("focus", handlePageShow);
      window.removeEventListener("popstate", handlePopState);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [enabled, expectedPrincipalId, isStopped]);

  return !enabled || verified ? null : (
    <span
      aria-hidden="true"
      data-authenticated-page-freshness="pending"
      hidden
    />
  );
}
