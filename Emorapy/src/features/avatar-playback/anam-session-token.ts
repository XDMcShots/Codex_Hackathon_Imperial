import { demoSessionLimitSeconds } from "./demo-fixture";

export async function requestHasBody(request: Request) {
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

export async function mintAnamAvatarToken(
  config: { apiKey: string; avatarId: string; voiceId: string },
  clientLabel: string,
  signal: AbortSignal,
) {
  try {
    const response = await fetch("https://api.anam.ai/v1/auth/session-token", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        clientLabel,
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
      signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
    });
    if (response.ok) {
      const { sessionToken } = await response.json();
      if (typeof sessionToken === "string" && sessionToken.length > 0)
        return sessionToken;
    }
  } catch {
    // Keep provider error bodies and credentials server-side.
  }
  return null;
}
