"use client";

import { useState } from "react";

import { useConversationSessionDenial } from "@/features/chats/conversation-workspace";
import type { SafetyReadModel } from "@/shared/contracts/safety";

import { SafetyHoldUnavailable } from "./safety-hold-unavailable";
import { SafetyPanel } from "./safety-panel";
import styles from "./safety.module.css";

export function SafetyPrivateView({
  initialSafety,
  actorUserId,
}: Readonly<{ initialSafety: SafetyReadModel; actorUserId: string }>) {
  const denySession = useConversationSessionDenial();
  const [safety, setSafety] = useState(initialSafety);
  if (safety.state === "safety_hold") {
    return <SafetyHoldUnavailable safety={safety} />;
  }
  return (
    <section
      className={styles.privateView}
      aria-labelledby="private-check-title"
    >
      <p className={styles.eyebrow}>Private to you</p>
      <h1 id="private-check-title">Review shared availability privately.</h1>
      <p>
        This page collects no description or allegation. You can review the
        exact effect before making any shared change.
      </p>
      <SafetyPanel
        initialSafety={safety}
        actorUserId={actorUserId}
        onSafetyChange={setSafety}
        {...(denySession ? { onSessionDenied: denySession } : {})}
      />
    </section>
  );
}
