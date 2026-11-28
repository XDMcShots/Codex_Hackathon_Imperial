"use client";

import { useEffect, useState } from "react";
import { z } from "zod";

import { onRoomDraftSessionChange } from "@/features/room/room-draft-storage";
import { invalidateAuthenticatedPage } from "@/features/session/invalidate-authenticated-page";

import { UsageSummary, type UsageSummaryState } from "./usage-summary";
import styles from "./account-usage-panel.module.css";

type PoolKind = "private" | "shared";

const usageDisplaySchema = z
  .object({
    remainingPercent: z
      .string()
      .regex(/^\d+\.\d{2}$/)
      .nullable(),
    resetAt: z.string().datetime({ offset: true }),
    capacityState: z.enum(["available", "held", "exhausted", "zero_grant"]),
    notice: z
      .enum([
        "usage_updating",
        "work_in_progress",
        "usage_reconciliation_required",
      ])
      .nullable(),
  })
  .strict();

const accountUsageResultSchema = z.discriminatedUnion("status", [
  z
    .object({
      status: z.literal("available"),
      displayRevision: z.string().regex(/^[a-f0-9]{64}$/),
      display: usageDisplaySchema,
    })
    .strict(),
  z.object({ status: z.literal("unsubscribed") }).strict(),
  z.object({ status: z.literal("unavailable") }).strict(),
]);

const accountUsageEnvelopeSchema = z
  .object({
    data: accountUsageResultSchema,
    meta: z
      .object({
        schemaVersion: z.literal("v1"),
        generatedAt: z.string().datetime({ offset: true }),
      })
      .strict(),
  })
  .strict();

type ScopedResult = Readonly<{
  actorId: string;
  kind: PoolKind;
  state: UsageSummaryState;
}>;

function usageState(
  result: z.infer<typeof accountUsageResultSchema>,
): UsageSummaryState {
  if (result.status === "available") {
    return { status: "available", display: result.display };
  }
  return { status: result.status };
}

export function AccountUsagePanel({ actorId }: Readonly<{ actorId: string }>) {
  const [kind, setKind] = useState<PoolKind>("private");
  const [scopedResult, setScopedResult] = useState<ScopedResult | null>(null);
  const visibleState =
    scopedResult?.actorId === actorId && scopedResult.kind === kind
      ? scopedResult.state
      : null;

  useEffect(() => {
    let active = true;
    let currentController: AbortController | null = null;
    let lastStatus: UsageSummaryState["status"] | null = null;
    let lastDisplayRevision: string | null = null;

    const canRead = () =>
      document.visibilityState === "visible" && navigator.onLine;
    const isCurrent = (controller: AbortController) =>
      active && currentController === controller && !controller.signal.aborted;
    const stopCurrentRead = () => {
      currentController?.abort();
      currentController = null;
    };
    const publish = (
      state: UsageSummaryState,
      displayRevision: string | null = null,
    ) => {
      const unchanged =
        state.status === lastStatus &&
        (state.status !== "available" ||
          displayRevision === lastDisplayRevision);
      if (unchanged) return;

      lastStatus = state.status;
      lastDisplayRevision = displayRevision;
      setScopedResult({ actorId, kind, state });
    };

    const readCurrentPool = async () => {
      if (!active || !canRead() || currentController) return;

      const controller = new AbortController();
      currentController = controller;

      try {
        const response = await fetch(`/api/private/usage?pool=${kind}`, {
          cache: "no-store",
          credentials: "same-origin",
          headers: { "X-Emorapy-Expected-Principal": actorId },
          signal: controller.signal,
        });
        if (!isCurrent(controller)) return;
        if (response.status === 401) {
          invalidateAuthenticatedPage();
          return;
        }
        if (!response.ok) {
          publish({ status: "unavailable" });
          return;
        }

        const envelope = accountUsageEnvelopeSchema.safeParse(
          await response.json(),
        );
        if (!isCurrent(controller)) return;
        if (!envelope.success) {
          publish({ status: "unavailable" });
          return;
        }

        const result = envelope.data.data;
        publish(
          usageState(result),
          result.status === "available" ? result.displayRevision : null,
        );
      } catch {
        if (isCurrent(controller)) {
          publish({ status: "unavailable" });
        }
      } finally {
        if (currentController === controller) currentController = null;
      }
    };

    const handleVisibilityChange = () => {
      if (canRead()) void readCurrentPool();
      else stopCurrentRead();
    };
    const handleFocus = () => {
      if (canRead()) void readCurrentPool();
    };
    const handleOnline = () => void readCurrentPool();
    const handleOffline = () => stopCurrentRead();
    const poll = window.setInterval(() => {
      if (canRead()) void readCurrentPool();
    }, 30_000);

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("focus", handleFocus);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    const unsubscribeSessionChange = onRoomDraftSessionChange(() => {
      stopCurrentRead();
      invalidateAuthenticatedPage();
    });
    if (canRead()) void readCurrentPool();

    return () => {
      active = false;
      stopCurrentRead();
      unsubscribeSessionChange?.();
      window.clearInterval(poll);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("focus", handleFocus);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [actorId, kind]);

  return (
    <section aria-label="Usage pool" className={styles.panel}>
      <label className={styles.poolField} htmlFor="usage-pool">
        Usage pool
        <select
          id="usage-pool"
          onChange={(event) => {
            const nextKind = event.currentTarget.value;
            if (nextKind === "private" || nextKind === "shared") {
              setKind(nextKind);
            }
          }}
          value={kind}
        >
          <option value="private">Personal</option>
          <option value="shared">Shared</option>
        </select>
      </label>
      {visibleState ? (
        <UsageSummary state={visibleState} />
      ) : (
        <p aria-live="polite" aria-busy="true" className={styles.loading}>
          Loading usage…
        </p>
      )}
    </section>
  );
}
