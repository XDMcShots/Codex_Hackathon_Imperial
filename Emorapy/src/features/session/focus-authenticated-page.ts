// Coordinate fragment focus with the existing authenticated presentation gate.
export function focusAuthenticatedPage(
  target: HTMLElement,
  shouldFocus: () => boolean = () => true,
): () => void {
  let frame: number | undefined;

  const presentationPending = () =>
    document.documentElement.hasAttribute("data-authenticated-page-stale") ||
    document.querySelector('[data-authenticated-page-freshness="pending"]') !==
      null;

  const stop = () => {
    observer.disconnect();
    window.removeEventListener("load", scheduleFocus);
    if (frame !== undefined) window.cancelAnimationFrame(frame);
  };

  const scheduleFocus = () => {
    if (
      document.documentElement.hasAttribute(
        "data-authenticated-principal-invalid",
      ) ||
      !target.isConnected
    ) {
      stop();
      return;
    }
    if (
      frame !== undefined ||
      document.readyState !== "complete" ||
      presentationPending()
    )
      return;

    frame = window.requestAnimationFrame(() => {
      frame = undefined;
      // A pageshow/focus validation may start between scheduling and rendering.
      if (presentationPending()) return;
      if (
        !document.documentElement.hasAttribute(
          "data-authenticated-principal-invalid",
        ) &&
        target.isConnected &&
        shouldFocus()
      ) {
        target.focus();
      }
      stop();
    });
  };

  const observer = new MutationObserver(scheduleFocus);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: [
      "data-authenticated-page-stale",
      "data-authenticated-principal-invalid",
    ],
    childList: true,
    subtree: true,
  });
  window.addEventListener("load", scheduleFocus, { once: true });
  scheduleFocus();
  return stop;
}
