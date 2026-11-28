import { randomUUID } from "node:crypto";

import { demoSessionLimitSeconds } from "@/features/avatar-playback/demo-fixture";
import {
  avatarDevAccess,
  avatarDevDenied,
  avatarNoStore,
  getAnamDemoConfig,
} from "@/features/avatar-playback/dev-access";

const devProcess = globalThis as typeof globalThis & {
  mentalSupportAnamDemoAttempted?: boolean;
};

async function hasRequestBody(request: Request) {
  const length = request.headers.get("content-length");
  if (
    (length !== null && length !== "0") ||
    request.headers.has("transfer-encoding")
  ) {
    return true;
  }
  // Next can expose an empty stream even when the browser sends no body.
  if (!request.body) return false;
  const reader = request.body.getReader();
  const { done } = await reader.read();
  if (!done) void reader.cancel().catch(() => undefined);
  return !done;
}

export async function POST(request: Request) {
  const access = avatarDevAccess(request.headers);
  if (access.status !== 200) return avatarDevDenied(access.status);
  if (
    request.headers.get("origin") !== access.origin ||
    request.headers.get("sec-fetch-site") !== "same-origin" ||
    new URL(request.url).search ||
    (await hasRequestBody(request))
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

  try {
    const response = await fetch("https://api.anam.ai/v1/auth/session-token", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        clientLabel: `mental-support-avatar-demo-${randomUUID()}`,
        maxSessions: 1,
        expiresInSeconds: 120,
        personaConfig: {
          name: "Mental Support demo",
          avatarId: config.avatarId,
          voiceId: config.voiceId,
          llmId: "CUSTOMER_CLIENT_V1",
          skipGreeting: true,
          maxSessionLengthSeconds: demoSessionLimitSeconds,
        },
        sessionOptions: {
          dataRetention: { recording: false, transcripts: false },
        },
      }),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(5_000)]),
    });
    if (response.ok) {
      const { sessionToken } = await response.json();
      if (typeof sessionToken === "string" && sessionToken.length > 0) {
        return Response.json({ sessionToken }, { headers: avatarNoStore });
      }
    }
  } catch {
    // Keep provider error bodies and credentials server-side.
  }

  return new Response(null, { status: 502, headers: avatarNoStore });
}
