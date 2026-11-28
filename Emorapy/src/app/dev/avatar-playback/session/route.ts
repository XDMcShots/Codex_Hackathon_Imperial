import { randomUUID } from "node:crypto";

import {
  mintAnamAvatarToken,
  requestHasBody,
} from "@/features/avatar-playback/anam-session-token";
import {
  avatarDevAccess,
  avatarDevDenied,
  avatarNoStore,
  getAnamDemoConfig,
} from "@/features/avatar-playback/dev-access";

const devProcess = globalThis as typeof globalThis & {
  mentalSupportAnamDemoAttempted?: boolean;
};

export async function POST(request: Request) {
  const access = avatarDevAccess(request.headers);
  if (access.status !== 200) return avatarDevDenied(access.status);
  if (
    request.headers.get("origin") !== access.origin ||
    request.headers.get("sec-fetch-site") !== "same-origin" ||
    new URL(request.url).search ||
    (await requestHasBody(request))
  ) {
    return new Response(null, { status: 403, headers: avatarNoStore });
  }

  const config = getAnamDemoConfig();
  if (!config) return avatarDevDenied(404);
  if (devProcess.mentalSupportAnamDemoAttempted) {
    return new Response(null, { status: 429, headers: avatarNoStore });
  }
  // Reserve before making any external request, including when its outcome is unknown.
  devProcess.mentalSupportAnamDemoAttempted = true;

  const sessionToken = await mintAnamAvatarToken(
    config,
    `mental-support-avatar-demo-${randomUUID()}`,
    request.signal,
  );
  if (sessionToken) {
    return Response.json({ sessionToken }, { headers: avatarNoStore });
  }

  return new Response(null, { status: 502, headers: avatarNoStore });
}
