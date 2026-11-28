import { invalidateAuthenticatedPage } from "@/features/session/invalidate-authenticated-page";

class OutcomeAccessInvalidated extends Error {}

export function assertOutcomeAccess(isCurrent: () => boolean) {
  if (
    !isCurrent() ||
    document.documentElement.hasAttribute(
      "data-authenticated-principal-invalid",
    )
  ) {
    throw new OutcomeAccessInvalidated();
  }
}

export function isOutcomeAccessInvalidated(error: unknown) {
  return (
    error instanceof OutcomeAccessInvalidated ||
    document.documentElement.hasAttribute(
      "data-authenticated-principal-invalid",
    )
  );
}

export async function outcomeRequest(
  actorUserId: string,
  path: string,
  options: RequestInit,
  isCurrent: () => boolean,
) {
  assertOutcomeAccess(isCurrent);
  const headers = new Headers(options.headers);
  headers.set("X-Emorapy-Expected-Principal", actorUserId);
  const response = await fetch(path, { ...options, headers });
  assertOutcomeAccess(isCurrent);
  if (response.redirected || response.status === 401) {
    if (
      !document.documentElement.hasAttribute(
        "data-authenticated-principal-invalid",
      )
    ) {
      invalidateAuthenticatedPage();
    }
    throw new OutcomeAccessInvalidated();
  }
  assertOutcomeAccess(isCurrent);
  return response;
}
