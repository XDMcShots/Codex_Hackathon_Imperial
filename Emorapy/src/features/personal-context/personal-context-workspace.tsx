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
import styles from "./personal-context.module.css";

type PersonalContextSession = Readonly<{
  deny: () => void;
  isStopped: () => boolean;
}>;
const PersonalContextSessionContext =
  createContext<PersonalContextSession | null>(null);

export function usePersonalContextSession() {
  const session = useContext(PersonalContextSessionContext);
  if (!session) throw new Error("Personal Context workspace is required.");
  return session;
}

export function PersonalContextWorkspace({
  children,
}: Readonly<{ children?: ReactNode }>) {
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
  const isStopped = useCallback(
    () => deniedRef.current || !mounted.current,
    [],
  );

  return (
    <PersonalContextSessionContext.Provider value={{ deny, isStopped }}>
      <div hidden={denied} inert={denied}>
        {children}
      </div>
      {denied ? (
        <main className={styles.shell}>
          <section className={styles.panel} role="alert">
            <h1 ref={heading} tabIndex={-1}>
              Sign in to continue
            </h1>
            <p>
              Reload this page to verify your session. Unsaved preference
              selections will be lost when you reload.
            </p>
            <button type="button" onClick={() => window.location.reload()}>
              Reload and sign in
            </button>
          </section>
        </main>
      ) : null}
    </PersonalContextSessionContext.Provider>
  );
}
