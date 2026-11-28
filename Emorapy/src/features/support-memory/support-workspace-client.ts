import { invalidateAuthenticatedPage } from "@/features/session/invalidate-authenticated-page";
import type { ApplicationErrorCode } from "@/shared/contracts/application-error";

export class WorkspaceRequestError extends Error {
  constructor(readonly code: ApplicationErrorCode) {
    super(code);
  }
}

export async function requestWorkspace<Data>(
  principalId: string,
  query: Record<string, string>,
  body?: unknown,
): Promise<Data> {
  const response = await fetch(
    `/api/support-workspace?${new URLSearchParams(query)}`,
    {
      method: body === undefined ? "GET" : "POST",
      cache: "no-store",
      credentials: "same-origin",
      headers: {
        "X-Emorapy-Expected-Principal": principalId,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
  );
  if (response.status === 401) {
    invalidateAuthenticatedPage();
    throw new WorkspaceRequestError("unauthenticated");
  }
  const payload = (await response.json()) as {
    data?: Data;
    error?: { code: ApplicationErrorCode };
  };
  if (!response.ok || payload.data === undefined) {
    throw new WorkspaceRequestError(payload.error?.code ?? "retryable_failure");
  }
  return payload.data;
}
