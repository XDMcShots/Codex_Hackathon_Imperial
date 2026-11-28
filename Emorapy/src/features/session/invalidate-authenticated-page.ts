import { clearCarriedPrivateDraft } from "@/features/private-conversation/carried-draft";
import { clearBrowserRoomDraftStorage } from "@/features/room/room-draft-storage";

// This marker survives late freshness responses until the document is replaced.
export function invalidateAuthenticatedPage() {
  document.documentElement.setAttribute(
    "data-authenticated-principal-invalid",
    "true",
  );
  clearBrowserRoomDraftStorage();
  clearCarriedPrivateDraft();
  window.location.reload();
}
