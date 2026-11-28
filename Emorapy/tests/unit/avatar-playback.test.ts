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
  type CreateAvatarPlaybackSession,
} from "@/features/avatar-playback/playback";
import {
  canPlayPersonalAvatar,
  canRunLocalOpenAIPersonalTurn,
  canSimulatePersonalReply,
} from "@/features/avatar-playback/personal-simulation-access";
import { ReplyPlayback } from "@/features/avatar-playback/reply-playback";
import type { CurrentPrincipal } from "@/server/auth/current-principal-contract";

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
  const createSession = vi.fn<CreateAvatarPlaybackSession>(() => session);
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
  it("limits Personal Chat simulation to the opted-in loopback fixture owner", () => {
    const principal: CurrentPrincipal = {
      id: "00000000-0000-4000-8000-000000000001",
      displayName: "Fictional account",
      avatarKey: "maya",
      fictional: true,
      authProvider: "demo",
      connectionCode: null,
      sessionExpiresAt: null,
      availableActions: ["sign_out"],
    };
    const headers = new Headers({ host: "localhost:3900" });
    const env = {
      NODE_ENV: "development",
      APP_ENV: "test",
      APP_BASE_URL: "http://localhost:3900",
      AUTH_PROVIDER: "demo",
      PRIVATE_CONVERSATION_RUNTIME_MODE: "ecr_v1",
      EMORAPY_PRIVATE_PROTOTYPE_MODE: "1",
      EMORAPY_PRIVATE_BROWSER_PROVIDER_PRELOAD: "1",
    };
    expect(canSimulatePersonalReply(headers, principal, env)).toBe(false);
    const enabled = {
      ...env,
      PERSONAL_CHAT_AVATAR_SIMULATION_PRINCIPAL_ID: principal.id,
    };
    expect(canSimulatePersonalReply(headers, principal, enabled)).toBe(true);
    const live = {
      ...env,
      PERSONAL_CHAT_AVATAR_LIVE_PRINCIPAL_ID: principal.id,
      ANAM_AVATAR_PLAYBACK_DEV_API_KEY: "synthetic-key",
    };
    expect(canPlayPersonalAvatar(headers, principal, enabled)).toBe(false);
    expect(canPlayPersonalAvatar(headers, principal, live)).toBe(true);
    const liveOpenAI = {
      ...live,
      EMORAPY_PRIVATE_BROWSER_PROVIDER_PRELOAD: undefined,
      EMORAPY_PRIVATE_OPENAI_LIVE: "1",
    };
    expect(canRunLocalOpenAIPersonalTurn(headers, principal, live)).toBe(false);
    expect(canRunLocalOpenAIPersonalTurn(headers, principal, liveOpenAI)).toBe(
      true,
    );
    expect(canPlayPersonalAvatar(headers, principal, liveOpenAI)).toBe(true);
    expect(
      canRunLocalOpenAIPersonalTurn(headers, principal, {
        ...liveOpenAI,
        EMORAPY_PRIVATE_BROWSER_PROVIDER_PRELOAD: "1",
      }),
    ).toBe(false);
    for (const override of [
      { APP_ENV: "hosted_demo" },
      { NODE_ENV: "production" },
      { PERSONAL_CHAT_AVATAR_LIVE_PRINCIPAL_ID: "another-owner" },
    ]) {
      expect(
        canRunLocalOpenAIPersonalTurn(headers, principal, {
          ...liveOpenAI,
          ...override,
        }),
      ).toBe(false);
      expect(
        canPlayPersonalAvatar(headers, principal, {
          ...liveOpenAI,
          ...override,
        }),
      ).toBe(false);
    }
    for (const override of [
      { APP_ENV: "hosted_demo" },
      { NODE_ENV: "production" },
      { ANAM_AVATAR_PLAYBACK_DEV_API_KEY: "" },
      { PERSONAL_CHAT_AVATAR_LIVE_PRINCIPAL_ID: "another-owner" },
    ]) {
      expect(
        canPlayPersonalAvatar(headers, principal, { ...live, ...override }),
      ).toBe(false);
    }
    expect(
      canSimulatePersonalReply(headers, principal, {
        ...enabled,
        APP_ENV: "hosted_demo",
      }),
    ).toBe(false);
    expect(
      canSimulatePersonalReply(
        headers,
        {
          ...principal,
          authProvider: "clerk",
        },
        enabled,
      ),
    ).toBe(false);
    expect(
      canSimulatePersonalReply(
        headers,
        {
          ...principal,
          fictional: false,
        },
        enabled,
      ),
    ).toBe(false);
    headers.set("x-forwarded-for", "192.0.2.8");
    expect(canSimulatePersonalReply(headers, principal, enabled)).toBe(false);
    expect(canPlayPersonalAvatar(headers, principal, live)).toBe(false);
    expect(canRunLocalOpenAIPersonalTurn(headers, principal, liveOpenAI)).toBe(
      false,
    );
  });

  it("shows the Personal Avatar switch on with voice awaiting consent", () => {
    const { createSession } = mockPlayback();
    const rendered = renderToStaticMarkup(
      createElement(ReplyPlayback, {
        replyText: demoReply,
        createSession,
        showTranscript: false,
        avatarName: "Mia",
        standbyImage: "/avatar-playback/mia-studio-standby.webp",
        autoplay: { replySequence: 1, sendSequence: { current: 1 } },
      }),
    );

    expect(rendered).toContain('role="switch" aria-checked="true"');
    expect(rendered).toContain('data-reply-mode="avatar"');
    expect(rendered).toContain("Enable voice");
    expect(rendered).toContain("New eligible replies go to Anam");
    expect(createSession).not.toHaveBeenCalled();
  });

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

  it("ends only a started, current attempt and clears its playback deadline", async () => {
    vi.useFakeTimers();
    try {
      const { createSession, play, playback, session, status, video } =
        mockPlayback();
      play();
      await vi.waitFor(() =>
        expect(status).toHaveBeenLastCalledWith("submitted"),
      );
      const first = createSession.mock.calls[0]?.[1];
      expect(first).toBeDefined();
      first?.onSpeechEnded();
      expect(session.stop).not.toHaveBeenCalled();
      first?.onPlaying();
      expect(status).toHaveBeenLastCalledWith("playing");
      first?.onSpeechEnded();
      expect(video.muted).toBe(true);
      expect(session.stop).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(status).toHaveBeenLastCalledWith("ended"));
      expect(vi.getTimerCount()).toBe(0);

      play();
      await vi.waitFor(() =>
        expect(status).toHaveBeenLastCalledWith("submitted"),
      );
      const second = createSession.mock.calls[1]?.[1];
      expect(second).toBeDefined();
      second?.onPlaying();
      first?.onDisconnected();
      first?.onPlaying();
      first?.onSpeechEnded();
      expect(status).toHaveBeenLastCalledWith("playing");
      expect(session.stop).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(30_000);
      expect(status).toHaveBeenLastCalledWith("unconfirmed");
      expect(session.stop).toHaveBeenCalledTimes(2);
      playback.stop();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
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
