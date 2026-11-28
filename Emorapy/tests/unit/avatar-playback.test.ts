import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { POST } from "@/app/dev/avatar-playback/session/route";
import {
  avatarTokenPath,
  demoReply,
} from "@/features/avatar-playback/demo-fixture";
import {
  createAvatarPlayback,
  type AvatarPlaybackSession,
} from "@/features/avatar-playback/playback";
import { ReplyPlayback } from "@/features/avatar-playback/reply-playback";

function mockPlayback() {
  const video = { muted: true, pause: vi.fn(), srcObject: null };
  const session = {
    connect: vi
      .fn<AvatarPlaybackSession["connect"]>()
      .mockResolvedValue(undefined),
    enableSound: vi
      .fn<AvatarPlaybackSession["enableSound"]>()
      .mockResolvedValue(true),
    speak: vi.fn<AvatarPlaybackSession["speak"]>().mockResolvedValue(undefined),
    stop: vi.fn<AvatarPlaybackSession["stop"]>().mockResolvedValue(undefined),
  };
  const createSession = vi.fn(() => session);
  const status = vi.fn();
  const playback = createAvatarPlayback(status);
  return {
    createSession,
    playback,
    session,
    status,
    video,
    play: () =>
      playback.play(
        video as unknown as HTMLVideoElement,
        demoReply,
        createSession,
      ),
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("local Avatar playback", () => {
  it("renders Text first, waits for sound, sends the fixture once, and stops independently", async () => {
    const { createSession, play, playback, session, status, video } =
      mockPlayback();
    const rendered = renderToStaticMarkup(
      createElement(ReplyPlayback, {
        replyText: demoReply,
        createSession,
        simulation: true,
      }),
    );
    expect(rendered).toContain('aria-pressed="true"');
    expect(rendered).toContain(demoReply);
    expect(createSession).not.toHaveBeenCalled();

    session.enableSound.mockResolvedValueOnce(false);
    play();
    play();
    await vi.waitFor(() =>
      expect(status).toHaveBeenLastCalledWith("sound-blocked"),
    );
    expect(session.speak).not.toHaveBeenCalled();
    playback.enableSound();
    playback.enableSound();
    await vi.waitFor(() =>
      expect(status).toHaveBeenLastCalledWith("submitted"),
    );
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(session.speak).toHaveBeenCalledExactlyOnceWith(demoReply);

    video.muted = false;
    playback.stop();
    expect(video.muted).toBe(true);
    expect(video.pause).toHaveBeenCalledTimes(1);
    expect(session.stop).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(status).toHaveBeenLastCalledWith("stopped"));
  });

  it("ignores a late connection and never replays after an uncertain send", async () => {
    const { play, playback, session, status } = mockPlayback();
    const pendingConnection = Promise.withResolvers<void>();
    session.connect.mockReturnValueOnce(pendingConnection.promise);
    play();
    playback.stop();
    expect(session.connect.mock.lastCall?.[0].aborted).toBe(true);
    pendingConnection.resolve();
    await vi.waitFor(() => expect(status).toHaveBeenLastCalledWith("stopped"));
    expect(session.speak).not.toHaveBeenCalled();

    session.speak.mockRejectedValueOnce(new Error("Delivery unknown"));
    play();
    await vi.waitFor(() =>
      expect(status).toHaveBeenLastCalledWith("unconfirmed"),
    );
    expect(session.stop).toHaveBeenCalledTimes(2);
    expect(session.speak).toHaveBeenCalledExactlyOnceWith(demoReply);
  });

  it("allows exactly one same-origin operator token request with no browser text", async () => {
    const origin = "http://127.0.0.1:3917";
    const password = "avatar-playback-synthetic-test-only";
    const auth = `Basic ${Buffer.from(`operator:${password}`).toString("base64")}`;
    const request = (extra: Record<string, string> = {}, body?: string) =>
      new Request(`${origin}${avatarTokenPath}`, {
        method: "POST",
        headers: {
          host: new URL(origin).host,
          origin,
          "sec-fetch-site": "same-origin",
          authorization: auth,
          ...extra,
        },
        body: body ?? null,
      });
    const fetchProvider = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ sessionToken: "synthetic-session-token" }),
      );
    vi.stubGlobal("fetch", fetchProvider);
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("APP_ENV", "local");
    vi.stubEnv("AVATAR_PLAYBACK_DEV_ORIGIN", undefined);
    vi.stubEnv("AVATAR_PLAYBACK_DEV_PASSWORD", password);
    vi.stubEnv("AVATAR_PLAYBACK_DEV_MODE", "mock");
    expect((await POST(request())).status).toBe(404);

    vi.stubEnv("AVATAR_PLAYBACK_DEV_ORIGIN", origin);
    expect((await POST(request({ authorization: "" }))).status).toBe(401);
    expect(
      (await POST(request({ "x-forwarded-for": "192.0.2.7" }))).status,
    ).toBe(404);
    expect(
      (await POST(request({ origin: "https://example.test" }))).status,
    ).toBe(403);
    expect((await POST(request({}, '{"text":"unapproved"}'))).status).toBe(403);
    expect((await POST(request())).status).toBe(404);
    expect(fetchProvider).not.toHaveBeenCalled();

    vi.stubEnv("AVATAR_PLAYBACK_DEV_MODE", "live");
    vi.stubEnv("ANAM_AVATAR_PLAYBACK_DEV_API_KEY", "synthetic-provider-key");
    vi.stubEnv(
      "ANAM_AVATAR_PLAYBACK_DEV_AVATAR_ID",
      "00000000-0000-4000-8000-000000000001",
    );
    vi.stubEnv(
      "ANAM_AVATAR_PLAYBACK_DEV_VOICE_ID",
      "00000000-0000-4000-8000-000000000002",
    );
    const [first, duplicate] = await Promise.all([
      POST(request()),
      POST(request()),
    ]);
    expect(first.headers.get("cache-control")).toBe("private, no-store");
    expect(await first.json()).toEqual({
      sessionToken: "synthetic-session-token",
    });
    expect(duplicate.status).toBe(429);
    expect(fetchProvider).toHaveBeenCalledTimes(1);
    const [url, init] = fetchProvider.mock.lastCall ?? [];
    expect(url).toBe("https://api.anam.ai/v1/auth/session-token");
    const body = String(init?.body);
    const payload = JSON.parse(body);
    expect(payload).toMatchObject({
      maxSessions: 1,
      expiresInSeconds: 120,
      personaConfig: {
        llmId: "CUSTOMER_CLIENT_V1",
        skipGreeting: true,
        maxSessionLengthSeconds: 30,
      },
      sessionOptions: {
        dataRetention: { recording: false, transcripts: false },
      },
    });
    expect(body).not.toContain(demoReply);
  });
});
