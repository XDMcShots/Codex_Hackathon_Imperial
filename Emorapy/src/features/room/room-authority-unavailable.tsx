"use client";

import { RelationshipLifecyclePanel } from "@/features/relationship/relationship-lifecycle-panel";
import { useConversationSessionDenial } from "@/features/chats/conversation-workspace";
import type { RelationshipLifecycleReadModel } from "@/shared/contracts/relationship";

import styles from "./room.module.css";

export function RoomAuthorityUnavailable({
  lifecycle,
  actorUserId,
}: Readonly<{
  lifecycle: RelationshipLifecycleReadModel;
  actorUserId: string;
}>) {
  const denySession = useConversationSessionDenial();
  return (
    <section className={styles.accessEnded} aria-labelledby="access-title">
      <p className={styles.eyebrow}>Your connection changed</p>
      <h1 id="access-title">
        Shared activity is {lifecycle.status === "paused" ? "paused" : "ended"}.
      </h1>
      <p>
        Your connection status was checked before this page loaded, so no shared
        Room content is shown here.
      </p>
      <RelationshipLifecyclePanel
        initialLifecycle={lifecycle}
        actorUserId={actorUserId}
        {...(denySession ? { onSessionDenied: denySession } : {})}
        onLifecycleChange={(nextLifecycle) => {
          if (nextLifecycle.status === "linked") window.location.reload();
        }}
      />
      <a href="/home">Return home</a>
    </section>
  );
}
