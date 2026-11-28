import { NextResponse } from "next/server";

import { isJudgeAccessAuthorized } from "@/server/auth/judge-access-gate";

type Environment = Readonly<Record<string, string | undefined>>;

export function avatarDevAccess(
  headers: Headers,
  env: Environment = process.env,
) {
  const host = headers.get("host");
  const password = env.AVATAR_PLAYBACK_DEV_PASSWORD;
  const forwardedFor = headers.get("x-forwarded-for");
  const loopbackOnly = forwardedFor
    ?.split(",")
    .every((ip) =>
      ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(ip.trim()),
    );
  if (
    env.NODE_ENV !== "development" ||
    env.APP_ENV !== "local" ||
    !host ||
    !/^127\.0\.0\.1:\d{1,5}$/.test(host) ||
    env.AVATAR_PLAYBACK_DEV_ORIGIN !== `http://${host}` ||
    (forwardedFor && !loopbackOnly) ||
    !password ||
    password.length < 32
  ) {
    return { status: 404 } as const;
  }

  if (
    !isJudgeAccessAuthorized(headers.get("authorization"), {
      enabled: true,
      username: "operator",
      password,
    })
  ) {
    return { status: 401 } as const;
  }

  return { status: 200, origin: `http://${host}` } as const;
}

export const avatarNoStore = { "Cache-Control": "private, no-store" };

export function avatarDevDenied(status: 401 | 404) {
  const headers = new Headers(avatarNoStore);
  if (status === 401) {
    headers.set(
      "WWW-Authenticate",
      'Basic realm="Local Avatar Playback", charset="UTF-8"',
    );
  }
  return new NextResponse(null, { status, headers });
}

export function getAnamDemoConfig(env: Environment = process.env) {
  const {
    ANAM_AVATAR_PLAYBACK_DEV_API_KEY: apiKey,
    ANAM_AVATAR_PLAYBACK_DEV_AVATAR_ID: avatarId,
    ANAM_AVATAR_PLAYBACK_DEV_VOICE_ID: voiceId,
  } = env;
  const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
  if (
    env.AVATAR_PLAYBACK_DEV_MODE !== "live" ||
    !apiKey?.trim() ||
    !avatarId ||
    !uuid.test(avatarId) ||
    !voiceId ||
    !uuid.test(voiceId)
  )
    return null;
  return { apiKey, avatarId, voiceId };
}
