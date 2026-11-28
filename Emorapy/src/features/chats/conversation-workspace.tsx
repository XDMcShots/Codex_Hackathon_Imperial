"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { AuthenticatedPageFreshnessGuard } from "@/features/session/authenticated-page-freshness-guard";
import { onRoomDraftSessionChange } from "@/features/room/room-draft-storage";

import styles from "./chats.module.css";

const SessionDenialContext = createContext<(() => void) | null>(null);
const PrivateFreshnessContext = createContext<Readonly<{
  denied: boolean;
  isStopped: () => boolean;
}> | null>(null);

export function useConversationSessionDenial() {
  return useContext(SessionDenialContext);
}

export function usePrivateConversationStopped() {
  return useContext(PrivateFreshnessContext)?.isStopped;
}

export function PrivateConversationWorkspace({
  children,
}: Readonly<{ children: ReactNode }>) {
  const [denied, setDenied] = useState(false);
  const deniedRef = useRef(false);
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
  const deny = useCallback(() => {
    if (mounted.current) {
      deniedRef.current = true;
      setDenied(true);
    }
  }, []);
  const isStopped = useCallback(() => deniedRef.current, []);

  return (
    <SessionDenialContext.Provider value={deny}>
      <PrivateFreshnessContext.Provider value={{ denied, isStopped }}>
        <div hidden={denied} inert={denied}>
          {children}
        </div>
      </PrivateFreshnessContext.Provider>
      {denied ? (
        <main className={`${styles.page} ${styles.revalidation}`}>
          <section className={styles.intro} role="alert">
            <h1 ref={heading} tabIndex={-1}>
              Sign in to continue
            </h1>
            <p>
              Reload this page to verify your session. Unsaved private text will
              be lost when you reload.
            </p>
            <button type="button" onClick={() => window.location.reload()}>
              Reload and sign in
            </button>
          </section>
        </main>
      ) : null}
    </SessionDenialContext.Provider>
  );
}

export function PrivateConversationFreshnessGuard({
  expectedPrincipalId,
}: Readonly<{ expectedPrincipalId: string }>) {
  const boundary = useContext(PrivateFreshnessContext);
  if (!boundary) throw new Error("Private conversation workspace is required.");
  return (
    <AuthenticatedPageFreshnessGuard
      expectedPrincipalId={expectedPrincipalId}
      enabled={!boundary.denied}
      isStopped={boundary.isStopped}
    />
  );
}

export function ConversationWorkspace({
  children,
  roomId,
}: Readonly<{ children: ReactNode; roomId?: string }>) {
  const [denied, setDenied] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const deny = useCallback(() => {
    if (mounted.current) setDenied(true);
  }, []);
  useEffect(() => {
    if (roomId) return onRoomDraftSessionChange(deny);
  }, [deny, roomId]);

  if (denied) {
    return (
      <main
        id="main-content"
        className={`${styles.page} ${styles.revalidation}`}
      >
        <section className={styles.intro} role="alert">
          <h1>
            {roomId ? "Reload this room to continue." : "Sign in to continue"}
          </h1>
          <p>
            Reload this page to verify your session.{" "}
            {roomId
              ? "Unsaved Room tool drafts may be lost or may already be unavailable."
              : "Unsaved changes on this page may be lost or may already be unavailable."}
          </p>
          {roomId ? (
            <a href={`/rooms/${roomId}`}>Reload room</a>
          ) : (
            <button type="button" onClick={() => window.location.reload()}>
              Reload and sign in
            </button>
          )}
        </section>
      </main>
    );
  }
  return (
    <SessionDenialContext.Provider value={deny}>
      {children}
    </SessionDenialContext.Provider>
  );
}
