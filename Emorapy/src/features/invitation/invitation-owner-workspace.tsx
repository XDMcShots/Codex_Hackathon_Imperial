"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

import type {
  InvitationOwnerPreview,
  InvitationOwnerReadModel,
} from "@/shared/contracts/invitation";
import { InvitationPreview } from "./invitation-preview";
import styles from "./invitation.module.css";

export function InvitationOwnerWorkspace({
  actorUserId,
  initial,
  header,
}: Readonly<{
  actorUserId: string;
  initial: InvitationOwnerPreview | InvitationOwnerReadModel;
  header: ReactNode;
}>) {
  const [denied, setDenied] = useState(false);
  const stopped = useRef(false);
  const mounted = useRef(true);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (denied) heading.current?.focus();
  }, [denied]);
  function denySession() {
    if (!mounted.current) return;
    stopped.current = true;
    setDenied(true);
  }
  return (
    <main id="main-content" className={styles.shell}>
      <div hidden={denied} inert={denied}>
        {header}
        <InvitationPreview
          initial={initial}
          actorUserId={actorUserId}
          onSessionDenied={denySession}
          isStopped={() => stopped.current || !mounted.current}
        />
      </div>
      {denied ? (
        <section className={styles.card} role="alert">
          <h1 ref={heading} tabIndex={-1}>
            Sign in to continue
          </h1>
          <p>
            Reload this page to verify your session. An earlier invitation
            request may still finish.
          </p>
          <button type="button" onClick={() => window.location.reload()}>
            Reload and sign in
          </button>
        </section>
      ) : null}
    </main>
  );
}
