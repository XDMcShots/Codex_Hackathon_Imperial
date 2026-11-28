"use client";

import { useEffect } from "react";

export function usePrivateNavigationProtection(
  draft: string,
  busy: boolean,
  discard: () => void,
  leaveQuestion = "Discard your unsent private message and leave this conversation?",
  hasUnconfirmedMessage = false,
  hasUnconfirmedThread = false,
  isBusyNow?: () => boolean,
  isUnconfirmedThreadNow?: () => boolean,
  leaveFullDocument = false,
) {
  function confirmLeave() {
    if (busy || isBusyNow?.()) {
      window.alert("Please wait for the current private action to finish.");
      return false;
    }
    if (
      (draft.trim() ||
        hasUnconfirmedMessage ||
        hasUnconfirmedThread ||
        isUnconfirmedThreadNow?.()) &&
      !window.confirm(
        hasUnconfirmedMessage
          ? "The message is unconfirmed. Leaving loses this recovery state and any unsaved private text. Leave anyway?"
          : hasUnconfirmedThread || isUnconfirmedThreadNow?.()
            ? "The conversation could not be confirmed. Leaving loses this state and any unsaved private text; the earlier request may still finish. Leave anyway?"
            : leaveQuestion,
      )
    )
      return false;
    if (draft) discard();
    return true;
  }
  useEffect(() => {
    let proceedingToDocument = false;
    function click(event: MouseEvent) {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const anchor =
        event.target instanceof Element
          ? event.target.closest<HTMLAnchorElement>("a[href]")
          : null;
      if (
        !anchor ||
        anchor.target === "_blank" ||
        anchor.hasAttribute("download")
      )
        return;
      const destination = new URL(anchor.href, window.location.href);
      if (
        destination.origin === window.location.origin &&
        destination.pathname === window.location.pathname &&
        destination.search === window.location.search
      )
        return;
      if (!confirmLeave()) {
        event.preventDefault();
        event.stopPropagation();
      } else if (leaveFullDocument && destination.pathname !== window.location.pathname) {
        // An SPA navigation would retain the Chat Room's microphone policy.
        event.preventDefault();
        event.stopPropagation();
        proceedingToDocument = true;
        window.location.assign(destination.href);
      }
    }
    function beforeUnload(event: BeforeUnloadEvent) {
      if (proceedingToDocument) {
        proceedingToDocument = false;
        return;
      }
      if (
        !draft.trim() &&
        !busy &&
        !isBusyNow?.() &&
        !hasUnconfirmedMessage &&
        !hasUnconfirmedThread &&
        !isUnconfirmedThreadNow?.()
      )
        return;
      if (
        document.documentElement.hasAttribute(
          "data-authenticated-principal-invalid",
        )
      )
        return;
      event.preventDefault();
      event.returnValue = "";
    }
    document.addEventListener("click", click, true);
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      document.removeEventListener("click", click, true);
      window.removeEventListener("beforeunload", beforeUnload);
    };
  });
  return confirmLeave;
}
