"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

import { PrivateCaseForm } from "./private-case-form";
import styles from "./private-case.module.css";

export function NewRoomWorkspace({
  actorUserId,
  canStart,
  blockedReason,
  header,
}: Readonly<{
  actorUserId: string;
  canStart: boolean;
  blockedReason: "not_linked" | "paused" | "unlinked";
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
        <PrivateCaseForm
          actorUserId={actorUserId}
          canStart={canStart}
          blockedReason={blockedReason}
          onSessionDenied={denySession}
          isStopped={() => stopped.current || !mounted.current}
        />
      </div>
      {denied ? (
        <section className={styles.gateCard} role="alert">
          <h1 ref={heading} tabIndex={-1}>
            Sign in to continue
          </h1>
          <p>
            Reload this page to verify your session. Your unsaved choice will be
            lost when you reload.
          </p>
          <button type="button" onClick={() => window.location.reload()}>
            Reload and sign in
          </button>
        </section>
      ) : null}
    </main>
  );
}
