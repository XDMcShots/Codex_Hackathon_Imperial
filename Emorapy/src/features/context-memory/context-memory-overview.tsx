"use client";

import {
  BookOpenText,
  ChatCircleText,
  Database,
  HeartStraight,
  LockKey,
  Package,
  ShieldCheck,
  UsersThree,
} from "@phosphor-icons/react";
import Image from "next/image";
import Link from "next/link";
import type { Route } from "next";
import { useCallback, useEffect, useState } from "react";

import { ContextRegistry } from "./context-registry";

import styles from "./context-memory.module.css";

type SharedStatus =
  | "room_available"
  | "relationship_only"
  | "unavailable"
  | "verification_failed";

type Props = Readonly<{
  principalId: string;
  displayName: string;
  sharedContext: Readonly<{
    destination: Route;
    label: string;
    participantName: string | null;
    status: SharedStatus;
  }>;
}>;

const sharedRowText: Record<SharedStatus, string> = {
  verification_failed:
    "Shared context could not be checked right now. Check again before opening a Room.",
  room_available: "Review what is shared in the current Room.",
  relationship_only:
    "Review the relationship boundary before Shared context is available.",
  unavailable:
    "Review the relationship boundary before Shared context is available.",
};

const sharedZoneText: Record<SharedStatus, string> = {
  verification_failed:
    "Shared context could not be verified. Your Private controls remain available.",
  room_available:
    "Only context both of you can see belongs in this Shared space.",
  relationship_only:
    "Shared context appears only after the required relationship and Room choices.",
  unavailable:
    "Shared context needs a linked partner. Nothing becomes Shared unless you choose a Shared step.",
};

const privateSources = [
  {
    icon: HeartStraight,
    label: "How I want support",
    description: "Guidance and preferences that stay private to you.",
  },
  {
    icon: BookOpenText,
    label: "Confirmed memories",
    description: "Records you have explicitly confirmed for future support.",
  },
  {
    icon: ChatCircleText,
    label: "Private conversation context",
    description: "Eligible context from your own Private conversations.",
  },
] as const;

const sharedSources = [
  {
    icon: Package,
    label: "Approved context capsules",
    description: "Exact material you chose to share for one purpose.",
  },
  {
    icon: UsersThree,
    label: "Shared memory",
    description:
      "Perspectives, disputes, facts or agreements visible to both of you.",
  },
  {
    icon: ShieldCheck,
    label: "Long-history permission",
    description:
      "Both of you must agree before earlier eligible Room history is used.",
  },
] as const;

export function ContextMemoryOverview({
  displayName,
  principalId,
  sharedContext: initialSharedContext,
}: Props) {
  const [sharedFresh, setSharedFresh] = useState(true);
  const invalidateShared = useCallback(() => setSharedFresh(false), []);
  useEffect(() => {
    const timer = setTimeout(invalidateShared, 60_000);
    return () => clearTimeout(timer);
  }, [invalidateShared]);
  const sharedContext = sharedFresh
    ? initialSharedContext
    : {
        destination: "/memory" as Route,
        label: "Check Shared context again",
        participantName: null,
        status: "verification_failed" as const,
      };
  const sharedTitle = sharedContext.participantName
    ? `Shared with ${sharedContext.participantName}`
    : "Shared context";

  const sharedRowContent = (
    <>
      <span className={`${styles.rowIcon} ${styles.sharedRowIcon}`}>
        <UsersThree aria-hidden="true" size={25} weight="regular" />
      </span>
      <span className={styles.rowTitle}>Shared context</span>
      <span className={styles.rowDescription}>
        {sharedRowText[sharedContext.status]}
      </span>
      <span className={styles.rowAction}>
        {sharedContext.label} <span aria-hidden="true">→</span>
      </span>
    </>
  );

  return (
    <>
      <header className={styles.hero}>
        <p className={styles.eyebrow}>AI Memory</p>
        <h1 tabIndex={-1}>What shapes your conversations</h1>
        <p>Private by default. Shared only through choices you can review.</p>
      </header>

      <section
        className={styles.contextMap}
        aria-labelledby="context-boundary-title"
      >
        <h2 className={styles.visuallyHidden} id="context-boundary-title">
          Private and Shared context boundary
        </h2>

        <div className={styles.illustrationFrame} aria-hidden="true">
          <Image
            alt=""
            fill
            priority
            sizes="(max-width: 760px) calc(100vw - 2rem), 76rem"
            src="/brand-assets/context-memory-boundary-watercolor-v2.webp"
          />
        </div>

        <div className={styles.mapGrid}>
          <section className={styles.privateZone}>
            <div className={styles.zoneHeading}>
              <div className={styles.plate}>
                <h3>Private to {displayName}</h3>
                <p>Stays private unless you choose a separate Shared action.</p>
              </div>
            </div>
            <ul className={`${styles.sourceList} ${styles.plate}`}>
              {privateSources.map((source) => {
                const Icon = source.icon;
                return (
                  <li key={source.label}>
                    <Icon aria-hidden="true" size={22} weight="regular" />
                    <span>
                      <strong>{source.label}</strong>
                      <small>{source.description}</small>
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>

          <section className={styles.choiceZone}>
            <div className={styles.plate}>
              <span className={styles.choiceRule} aria-hidden="true" />
              <h3>Only by explicit choice</h3>
              <p>
                Private information does not cross this boundary automatically.
              </p>
              <span className={styles.choiceLabel}>Review before sharing</span>
            </div>
          </section>

          <section className={styles.sharedZone}>
            <div className={styles.zoneHeading}>
              <div className={styles.plate}>
                <h3>{sharedTitle}</h3>
                <p>{sharedZoneText[sharedContext.status]}</p>
              </div>
            </div>
            {sharedContext.status === "unavailable" ? null : (
              <ul className={`${styles.sourceList} ${styles.plate}`}>
                {sharedSources.map((source) => {
                  const Icon = source.icon;
                  return (
                    <li key={source.label}>
                      <Icon aria-hidden="true" size={22} weight="regular" />
                      <span>
                        <strong>{source.label}</strong>
                        <small>{source.description}</small>
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      </section>

      <section className={styles.manage} aria-labelledby="manage-title">
        <p className={styles.sectionLabel}>Review and manage</p>
        <h2 className={styles.visuallyHidden} id="manage-title">
          Review and manage context sources
        </h2>
        <div className={styles.manageRows}>
          <Link
            className={styles.manageRow}
            href="/private/context"
            prefetch={false}
          >
            <span className={`${styles.rowIcon} ${styles.privateRowIcon}`}>
              <LockKey aria-hidden="true" size={25} weight="regular" />
            </span>
            <span className={styles.rowTitle}>Private context</span>
            <span className={styles.rowDescription}>
              Review the support preferences that are private to you.
            </span>
            <span className={styles.rowAction}>
              Review privately <span aria-hidden="true">→</span>
            </span>
          </Link>

          {sharedContext.status === "verification_failed" ? (
            // A native navigation forces a new authoritative read even when
            // this URL is already in the Next.js router cache.
            <a className={styles.manageRow} href={sharedContext.destination}>
              {sharedRowContent}
            </a>
          ) : (
            <Link
              className={styles.manageRow}
              href={sharedContext.destination}
              prefetch={false}
            >
              {sharedRowContent}
            </Link>
          )}

          <Link className={styles.manageRow} href="/private" prefetch={false}>
            <span className={`${styles.rowIcon} ${styles.sourceRowIcon}`}>
              <Database aria-hidden="true" size={25} weight="regular" />
            </span>
            <span className={styles.rowTitle}>Conversation sources</span>
            <span className={styles.rowDescription}>
              Review conversation continuity and future-use controls at their
              source.
            </span>
            <span className={styles.rowAction}>
              See where context comes from <span aria-hidden="true">→</span>
            </span>
          </Link>
        </div>
      </section>

      <ContextRegistry
        key={principalId}
        principalId={principalId}
        onSharedInvalidated={invalidateShared}
      />

      <aside className={styles.coverage} aria-labelledby="coverage-title">
        <p className={styles.sectionLabel}>What this page includes</p>
        <h2 id="coverage-title">Where to change or remove something</h2>
        <p>
          This is not a full list of everything stored. For records with a
          source link, open the linked page to review its available controls.
          Some source reviews may be unavailable. To request access to your
          data, a correction or deletion, see{" "}
          <Link href="/privacy#data-requests" prefetch={false}>
            Data requests
          </Link>
          .
        </p>
      </aside>
    </>
  );
}
