"use client";

import { useEffect, useRef, useState } from "react";

import { focusAuthenticatedPage } from "@/features/session/focus-authenticated-page";
import { invalidateAuthenticatedPage } from "@/features/session/invalidate-authenticated-page";

import type {
  RepairPlanSurfaceReadModel,
  RoomParticipantReadModel,
} from "@/shared/contracts/room";
import type { RepairPlanDesignReadModel } from "@/shared/contracts/repair-plan-design";

import { ActivityExperience, type ActivityAuthority } from "./activity-card";
import { RepairPlanDesignExperience } from "./repair-plan-design-experience";
import styles from "./repair-plan.module.css";

type Envelope<T> = Readonly<{ data: T }>;

const stateLabels: Record<RepairPlanSurfaceReadModel["state"], string> = {
  not_started: "Not started",
  selecting_privately: "Private selection",
  awaiting_private_resolution: "Private selection saved",
  awaiting_confirmation: "You both chose the same step",
  no_plan: "No joint plan",
  active: "Active",
  cancelled: "Cancelled",
  superseded: "Replaced by a newer plan",
  read_only: "Read-only history",
};

function designStatus(design: RepairPlanDesignReadModel) {
  if (design.readiness === "temporarily_unavailable") {
    return "Planning support unavailable";
  }
  if (design.currentSession) {
    return sessionStateLabels[design.currentSession.state];
  }
  if (design.activePlan) return "Active plan";
  return design.readiness === "shared_source_not_ready"
    ? "Waiting for shared source"
    : "Ready to begin";
}

const sessionStateLabels: Record<
  NonNullable<RepairPlanDesignReadModel["currentSession"]>["state"],
  string
> = {
  repair_fit_open: "Private fit step",
  ballot_open: "Choose privately",
  overlap_resolved: "Shared option found",
  refinement_requested: "Alternative set available",
  draft_open: "Draft the plan",
  awaiting_bilateral_confirmation: "Confirm the exact draft",
  activated: "Plan active",
  continued_without_plan: "Continued without a plan",
  expired: "Session expired",
  invalidated: "Session refreshed",
};

export function RepairPlanSurface({
  actorUserId,
  initialSurface,
  initialDesign = null,
  initialDesignUnavailable = false,
  participants = [],
}: Readonly<{
  actorUserId: string;
  initialSurface: RepairPlanSurfaceReadModel;
  initialDesign?: RepairPlanDesignReadModel | null;
  initialDesignUnavailable?: boolean;
  participants?: readonly RoomParticipantReadModel[];
}>) {
  const [surface, setSurface] = useState(initialSurface);
  const [design, setDesign] = useState<RepairPlanDesignReadModel | null>(
    initialDesign ?? null,
  );
  const headingRef = useRef<HTMLHeadingElement>(null);
  const mountedRef = useRef(true);
  const mountGenerationRef = useRef(0);
  const authorityGenerationRef = useRef(0);
  const authorityObserverRef = useRef<MutationObserver | null>(null);
  const showDesign = initialDesign !== null && initialDesign !== undefined;

  useEffect(() => {
    mountedRef.current = true;
    const heading = headingRef.current;
    const cancelFocus = heading
      ? focusAuthenticatedPage(heading, () => {
          const active = document.activeElement;
          return (
            document.visibilityState === "visible" &&
            (!active ||
              active === document.body ||
              active === document.documentElement ||
              active === heading)
          );
        })
      : undefined;
    const recordMutations = (records: MutationRecord[]) => {
      authorityGenerationRef.current += records.length;
    };
    const observer = showDesign ? null : new MutationObserver(recordMutations);
    observer?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: [
        "data-authenticated-page-stale",
        "data-authenticated-principal-invalid",
      ],
    });
    authorityObserverRef.current = observer;
    const onVisibility = () => {
      if (document.visibilityState !== "visible")
        authorityGenerationRef.current += 1;
    };
    if (!showDesign)
      document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelFocus?.();
      document.removeEventListener("visibilitychange", onVisibility);
      observer?.disconnect();
      authorityObserverRef.current = null;
      mountedRef.current = false;
      mountGenerationRef.current += 1;
      authorityGenerationRef.current += 1;
    };
  }, [showDesign]);

  function captureAuthority(): ActivityAuthority | null {
    const flush = () => {
      authorityGenerationRef.current +=
        authorityObserverRef.current?.takeRecords().length ?? 0;
    };
    flush();
    const generation = authorityGenerationRef.current;
    const mountGeneration = mountGenerationRef.current;
    const sameBoundary = () =>
      mountedRef.current &&
      mountGenerationRef.current === mountGeneration &&
      !document.documentElement.hasAttribute(
        "data-authenticated-principal-invalid",
      );
    const current = () => {
      flush();
      return (
        sameBoundary() &&
        document.visibilityState === "visible" &&
        !document.documentElement.hasAttribute(
          "data-authenticated-page-stale",
        ) &&
        generation === authorityGenerationRef.current
      );
    };
    return current() ? Object.assign(current, { sameBoundary }) : null;
  }

  function onAccessDenied() {
    if (
      mountedRef.current &&
      !document.documentElement.hasAttribute(
        "data-authenticated-principal-invalid",
      )
    )
      invalidateAuthenticatedPage();
  }

  async function refresh(authority: ActivityAuthority) {
    if (!authority()) return null;
    const response = await fetch(`/api/cases/${surface.caseId}/repair-plan`, {
      cache: "no-store",
      headers: { "X-Emorapy-Expected-Principal": actorUserId },
    });
    if (response.redirected || response.status === 401) {
      onAccessDenied();
      return null;
    }
    if (!authority()) return null;
    if (!response.ok) throw new Error("Repair Plan reload failed.");
    const payload =
      (await response.json()) as Envelope<RepairPlanSurfaceReadModel>;
    if (!authority()) return null;
    setSurface(payload.data);
    return payload.data;
  }

  return (
    <article className={styles.surface}>
      <header className={styles.hero}>
        <p className={styles.eyebrow}>Optional shared next step</p>
        <h1 ref={headingRef} tabIndex={-1}>
          Repair Plan
        </h1>
        <p className={styles.topic}>{surface.neutralTopic}</p>
        <div className={styles.statusLine}>
          <strong>
            {showDesign && design
              ? designStatus(design)
              : stateLabels[surface.state]}
          </strong>
        </div>
        <p className={styles.limitation}>
          Your partner sees the shared plan, never your private choices.
          Choosing or completing a step does not mean things are fixed.
        </p>
      </header>

      {initialDesignUnavailable ? (
        <section
          className={styles.unavailable}
          data-testid="repair-plan-initial-read-unavailable"
          role="status"
        >
          <p className={styles.eyebrow}>Not available right now</p>
          <strong>Planning support is temporarily unavailable.</strong>
          <p>
            Your Room conversation still works. Try the Repair Plan again later.
          </p>
          <a href={`/cases/${surface.caseId}/repair-plan`}>
            Try Repair Plan again
          </a>
        </section>
      ) : null}

      {surface.interaction === "read_only" ? (
        <p className={styles.readOnlyNotice} role="status">
          This Room is paused or closed, so this plan is read-only. Nothing can
          be changed here.
        </p>
      ) : null}

      {showDesign && design ? (
        <RepairPlanDesignExperience
          caseId={surface.caseId}
          actorUserId={actorUserId}
          participants={participants}
          roomHref={surface.roomHref}
          initialDesign={design}
          presentation="standalone"
          onAccessDenied={() => {
            if (
              mountedRef.current &&
              !document.documentElement.hasAttribute(
                "data-authenticated-principal-invalid",
              )
            )
              invalidateAuthenticatedPage();
          }}
          onDesignChange={setDesign}
        />
      ) : !surface.activity &&
        !surface.startContext &&
        surface.interaction !== "read_only" ? (
        // UI v1 section 5C: say how a Repair Plan starts, never an empty page.
        <section className={styles.startCondition}>
          <strong>No Repair Plan yet</strong>
          <p>
            A Repair Plan can start after you both agree on something in this
            Room.
          </p>
          <p>No private answer from either of you is holding it back.</p>
        </section>
      ) : (
        <ActivityExperience
          caseId={surface.caseId}
          activity={surface.activity}
          sourceBasis={surface.sourceBasis}
          startContext={surface.startContext}
          roomHref={surface.roomHref}
          refresh={refresh}
          actorUserId={actorUserId}
          captureAuthority={captureAuthority}
          onAccessDenied={onAccessDenied}
          presentation="standalone"
        />
      )}
    </article>
  );
}
