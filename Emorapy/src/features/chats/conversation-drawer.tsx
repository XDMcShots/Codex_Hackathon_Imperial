"use client";

import {
  useEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";

import { focusAuthenticatedPage } from "@/features/session/focus-authenticated-page";

import styles from "./chats.module.css";

function subscribe(onChange: () => void) {
  const media = window.matchMedia("(max-width: 52rem)");
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

export function ConversationDrawer({
  open,
  id,
  title,
  onClose,
  children,
  returnFocusRef,
  docked = false,
  returnFocusTarget,
}: Readonly<{
  open: boolean;
  id?: string;
  title: string;
  onClose: () => void;
  children: ReactNode;
  returnFocusRef?: RefObject<HTMLElement | null>;
  docked?: boolean;
  returnFocusTarget?: () => HTMLElement | null;
}>) {
  const dialog = useRef<HTMLDialogElement>(null);
  const ignoredClose = useRef(0);
  const narrow = useSyncExternalStore(
    subscribe,
    () => window.matchMedia("(max-width: 52rem)").matches,
    () => false,
  );

  useEffect(() => {
    const element = dialog.current;
    if (!element || !open) return;
    const trigger = returnFocusRef?.current ?? document.activeElement;
    const overflow = document.body.style.overflow;
    if (narrow) {
      element.showModal();
      document.body.style.overflow = "hidden";
    } else element.show();
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      element?.close();
    }
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("keydown", escape);
      if (element.open) {
        ignoredClose.current += 1;
        element.close();
      }
      if (narrow) document.body.style.overflow = overflow;
      if (trigger instanceof HTMLElement && trigger.isConnected) {
        window.requestAnimationFrame(() => {
          const target = returnFocusTarget?.() ?? trigger;
          if (document.querySelector("dialog[open]")) return;
          const active = document.activeElement;
          if (
            returnFocusTarget ||
            returnFocusRef ||
            active === document.body ||
            active === element ||
            (active && element.contains(active))
          )
            if (target instanceof HTMLElement && target.isConnected)
              focusAuthenticatedPage(target);
        });
      }
    };
  }, [open, narrow, returnFocusRef, returnFocusTarget]);

  return (
    <dialog
      id={id}
      ref={dialog}
      className={styles.drawer}
      data-docked={docked}
      aria-label={title}
      aria-modal={narrow && open ? true : undefined}
      onKeyDown={(event) => {
        if (!narrow || event.key !== "Tab") return;
        const controls = Array.from(
          event.currentTarget.querySelectorAll<HTMLElement>(
            "button:not([disabled]), a[href], summary, input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])",
          ),
        ).filter((control) => control.getClientRects().length > 0);
        const first = controls.at(0),
          last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }}
      onClose={() => {
        if (ignoredClose.current > 0) {
          ignoredClose.current -= 1;
          return;
        }
        if (open) onClose();
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget || !narrow) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < bounds.left ||
          event.clientX > bounds.right ||
          event.clientY < bounds.top ||
          event.clientY > bounds.bottom
        )
          onClose();
      }}
    >
      <header className={styles.drawerHeader}>
        <h2>{title}</h2>
        <button type="button" onClick={onClose} aria-label={`Close ${title}`}>
          Close
        </button>
      </header>
      {children}
    </dialog>
  );
}
