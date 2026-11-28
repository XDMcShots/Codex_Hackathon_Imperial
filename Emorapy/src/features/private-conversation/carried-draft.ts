// UX-010C (D6): text carried from the Home launcher to Private lives in this
// tab's memory only. It is never written to a URL, localStorage or
// sessionStorage, so a reload, sign-out or another tab loses it. A different
// server-resolved principal cannot read the previous owner's text.
let carried: Readonly<{ principalId: string; text: string }> | null = null;

export function carryPrivateDraft(text: string, principalId: string) {
  carried = text.trim() ? { principalId, text } : null;
}

export function peekCarriedPrivateDraft(principalId: string) {
  return carried?.principalId === principalId ? carried.text : null;
}

export function clearCarriedPrivateDraft() {
  carried = null;
}
