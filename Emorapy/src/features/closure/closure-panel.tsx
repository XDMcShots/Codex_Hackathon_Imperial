"use client";

import { useEffect, useRef, useState } from "react";
import { z } from "zod";

import {
  closureReasons,
  type ClosureReadModel,
} from "@/shared/contracts/closure";

import styles from "./closure.module.css";

type ErrorPayload = Readonly<{
  error?: Readonly<{ code?: string; message?: string }>;
}>;
const referenceSchema = z.object({
  id: z.string().min(1),
  version: z.number().int().nonnegative(),
  status: z.string().min(1),
});
const closureSchema = z.object({
  id: z.string().uuid(),
  version: z.number().int().positive(),
  caseId: z.string().uuid(),
  caseVersion: z.number().int().positive(),
  relationshipId: z.string().uuid(),
  neutralTopic: z.string(),
  reason: z.enum(closureReasons),
  publicCaseStatus: z.enum([
    "closed",
    "declined",
    "expired",
    "withdrawn",
    "safety_hold",
  ]),
  closedAt: z.string().datetime({ offset: true }),
  minimumView: z.boolean(),
  lineageStatus: z.enum(["complete", "legacy_incomplete"]),
  shared: z.object({
    stageManifest: z.object({
      room: z.enum(["present", "absent"]),
      sharedFrame: z.enum(["present", "absent"]),
      agreement: z.enum(["active", "unresolved", "absent"]),
      repairPlan: z.enum(["active", "cancelled", "absent"]),
      sharedMemory: z.enum(["present", "absent"]),
    }),
    sharedFrames: z.array(referenceSchema),
    agreements: z.array(referenceSchema),
    repairPlan: referenceSchema.nullable(),
    sharedMemory: z.array(referenceSchema),
    consent: z.array(referenceSchema),
    unresolved: z.array(referenceSchema),
  }),
  privateFollowUp: z.object({
    available: z.boolean(),
    href: z.string().nullable(),
  }),
  availableActions: z.array(
    z.enum(["continue_privately", "open_private_follow_up", "start_new_case"]),
  ),
  export: z.object({
    available: z.literal(false),
    label: z.literal("Export view"),
    explanation: z.string(),
  }),
});
const receiptSchema = z.object({
  operationId: z.string().uuid(),
  commandType: z.literal("case.close"),
  targetId: z.string().uuid(),
  resultingVersion: z.number().int().positive(),
  idempotencyStatus: z.enum(["created", "replayed"]),
  committedAt: z.string().datetime({ offset: true }),
});
const closureReadSchema = z.object({ data: closureSchema });
const closureCommandSchema = closureReadSchema.extend({
  receipt: receiptSchema,
});

export function ClosurePanel({
  caseId,
  caseVersion,
  actorUserId,
  getAuthorityToken,
  onSessionDenied,
  onUnconfirmed,
  onClosed,
}: Readonly<{
  caseId: string;
  caseVersion: number;
  actorUserId: string | null;
  getAuthorityToken: () => string | null;
  onSessionDenied: () => void;
  onUnconfirmed: () => void;
  onClosed: (closure: ClosureReadModel) => void;
}>) {
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const mounted = useRef(false);
  const pending = useRef(false);
  const unconfirmedRef = useRef(false);
  const closeButton = useRef<HTMLButtonElement>(null);
  const keepOpenButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  function requestConfirmation() {
    setNotice(null);
    setConfirming(true);
    queueMicrotask(() => keepOpenButton.current?.focus());
  }

  function keepRoomOpen() {
    setConfirming(false);
    queueMicrotask(() => closeButton.current?.focus());
  }
  const operationKey = useRef(`case_close_${crypto.randomUUID()}`);

  async function closeCase() {
    if (pending.current || unconfirmedRef.current) return;
    if (!actorUserId) {
      onSessionDenied();
      return;
    }
    const token = getAuthorityToken();
    if (!token) {
      setNotice("The Room state could not be verified. Reload before closing.");
      return;
    }
    const current = () => mounted.current && getAuthorityToken() === token;
    const holdUnconfirmed = () => {
      unconfirmedRef.current = true;
      onUnconfirmed();
      if (mounted.current) {
        setUnconfirmed(true);
        setNotice(
          "Closure status could not be confirmed. Reload before trying another action.",
        );
      }
    };
    pending.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const response = await fetch(`/api/cases/${caseId}/closure`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": operationKey.current,
          "X-Emorapy-Expected-Principal": actorUserId,
        },
        body: JSON.stringify({ expectedCaseVersion: caseVersion }),
      });
      if (response.status === 401) {
        onSessionDenied();
        return;
      }
      if (!current()) {
        holdUnconfirmed();
        return;
      }
      if (
        response.status >= 500 ||
        response.status === 408 ||
        (response.ok && response.status !== 200)
      ) {
        holdUnconfirmed();
        return;
      }
      if (!response.ok) {
        const payload = (await response
          .json()
          .catch(() => ({}))) as ErrorPayload;
        if (payload.error?.code === "case_closed") {
          const readback = await fetch(`/api/cases/${caseId}/closure`, {
            cache: "no-store",
            headers: { "X-Emorapy-Expected-Principal": actorUserId },
          });
          if (readback.status === 401) {
            onSessionDenied();
            return;
          }
          if (!current()) {
            holdUnconfirmed();
            return;
          }
          if (readback.status === 200) {
            const result = closureReadSchema.safeParse(
              await readback.json().catch(() => null),
            );
            if (!current()) {
              holdUnconfirmed();
              return;
            }
            if (
              !result.success ||
              result.data.data.caseId !== caseId ||
              result.data.data.caseVersion <= caseVersion
            ) {
              holdUnconfirmed();
              return;
            }
            onClosed(result.data.data);
            return;
          }
          holdUnconfirmed();
          return;
        }
        if (current())
          setNotice(payload.error?.message ?? "The case could not be closed.");
        return;
      }
      const result = closureCommandSchema.safeParse(
        await response.json().catch(() => null),
      );
      if (!current()) {
        holdUnconfirmed();
        return;
      }
      if (
        response.status !== 200 ||
        !result.success ||
        result.data.data.caseId !== caseId ||
        result.data.data.publicCaseStatus !== "closed" ||
        result.data.data.caseVersion !== caseVersion + 1 ||
        result.data.receipt.targetId !== result.data.data.id ||
        result.data.receipt.resultingVersion !== result.data.data.version
      ) {
        holdUnconfirmed();
        return;
      }
      onClosed(result.data.data);
    } catch {
      holdUnconfirmed();
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <details className={styles.panel}>
      <summary>Close this shared case</summary>
      <div className={styles.panelBody}>
        <p>
          Closing stops new shared messages and shared AI. It does not say the
          relationship was repaired or reveal either person&apos;s private
          follow-up.
        </p>
        {confirming ? (
          <div
            className={styles.closeConfirmation}
            role="group"
            aria-label="Confirm closing this shared case"
          >
            <p>
              Closing stops new messages and Emorapy for both of you. Your
              conversation history stays readable. This cannot be undone. A
              later conversation starts as a new case.
            </p>
            <div className={styles.closeConfirmationActions}>
              <button
                type="button"
                disabled={busy || unconfirmed}
                onClick={() => void closeCase()}
              >
                {busy ? "Closing case..." : "Close for both of us"}
              </button>
              <button
                ref={keepOpenButton}
                type="button"
                disabled={busy || unconfirmed}
                onClick={keepRoomOpen}
              >
                Keep the Room open
              </button>
            </div>
          </div>
        ) : (
          <button ref={closeButton} type="button" onClick={requestConfirmation}>
            Close shared case
          </button>
        )}
        {notice ? <p role="status">{notice}</p> : null}
        {unconfirmed ? (
          <button type="button" onClick={() => window.location.reload()}>
            Reload Room
          </button>
        ) : null}
      </div>
    </details>
  );
}
