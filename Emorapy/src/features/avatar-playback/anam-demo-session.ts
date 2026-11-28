import type { AnamClient } from "@anam-ai/js-sdk";

import { avatarTokenPath, demoReply } from "./demo-fixture";
import type { CreateAvatarPlaybackSession } from "./playback";

export function createAnamPlaybackSession(options: {
  authorize: (signal: AbortSignal) => Promise<{
    sessionToken: string;
    getSpeech: (text: string, signal: AbortSignal) => Promise<string>;
  }>;
}): CreateAvatarPlaybackSession {
  return (video, onDisconnected) => {
    let client: AnamClient | undefined;
    let streamStart: Promise<void> | undefined;
    let removeListeners: (() => void) | undefined;
    let playbackSignal: AbortSignal | undefined;
    let getSpeech:
      Awaited<ReturnType<typeof options.authorize>>["getSpeech"] | undefined;

    return {
      async connect(signal) {
        playbackSignal = signal;
        const { createClient, AnamEvent } = await import("@anam-ai/js-sdk");
        signal.throwIfAborted();
        const grant = await options.authorize(signal);
        getSpeech = grant.getSpeech;
        signal.throwIfAborted();

        const anam = createClient(grant.sessionToken, {
          disableInputAudio: true,
          api: { retry: { maxAttempts: 1 }, requestTimeoutMs: 8_000 },
          metrics: { disableClientMetrics: true },
        });
        client = anam;
        const ready = Promise.withResolvers<void>();
        const audio = Promise.withResolvers<MediaStream>();
        const aborted = Promise.withResolvers<never>();
        const onReady = () => ready.resolve();
        const onAudio = (stream: MediaStream) => audio.resolve(stream);
        const onAbort = () => aborted.reject(signal.reason);
        anam.addListener(AnamEvent.SESSION_READY, onReady);
        anam.addListener(AnamEvent.AUDIO_STREAM_STARTED, onAudio);
        anam.addListener(AnamEvent.CONNECTION_CLOSED, onDisconnected);
        signal.addEventListener("abort", onAbort, { once: true });
        removeListeners = () => {
          anam.removeListener(AnamEvent.SESSION_READY, onReady);
          anam.removeListener(AnamEvent.AUDIO_STREAM_STARTED, onAudio);
          anam.removeListener(AnamEvent.CONNECTION_CLOSED, onDisconnected);
          signal.removeEventListener("abort", onAbort);
        };

        const picture = Promise.withResolvers<void>();
        const onVideo = () => picture.resolve();
        anam.addListener(AnamEvent.VIDEO_STREAM_STARTED, onVideo);
        streamStart = anam.streamToVideoElement(video.id);
        try {
          const [, , , audioStream] = await Promise.race([
            Promise.all([
              streamStart,
              ready.promise,
              picture.promise,
              audio.promise,
            ]),
            aborted.promise,
          ]);
          signal.throwIfAborted();
          const videoStream = video.srcObject;
          const audioTracks = audioStream.getAudioTracks();
          if (
            !(videoStream instanceof MediaStream) ||
            audioTracks.length === 0
          ) {
            throw new Error("Avatar media is unavailable.");
          }
          if (videoStream.getAudioTracks().length === 0) {
            video.srcObject = new MediaStream([
              ...videoStream.getVideoTracks(),
              ...audioTracks,
            ]);
          }
        } finally {
          anam.removeListener(AnamEvent.VIDEO_STREAM_STARTED, onVideo);
        }
      },
      async enableSound() {
        video.muted = false;
        try {
          await video.play();
          return true;
        } catch (error) {
          video.muted = true;
          if (
            error instanceof DOMException &&
            error.name === "NotAllowedError"
          ) {
            return false;
          }
          throw error;
        }
      },
      async speak(text) {
        if (!client || !playbackSignal || !getSpeech)
          throw new Error("Avatar session is unavailable.");
        playbackSignal.throwIfAborted();
        const speech = await getSpeech(text, playbackSignal);
        playbackSignal.throwIfAborted();
        await client.talk(speech);
      },
      async stop() {
        removeListeners?.();
        // SDK startup may still create a streaming client after a local Stop.
        await streamStart?.catch(() => undefined);
        try {
          await client?.stopStreaming();
        } finally {
          video.pause();
          video.srcObject = null;
        }
      },
    };
  };
}

export const createAnamDemoSession = createAnamPlaybackSession({
  async authorize(signal) {
    const response = await fetch(avatarTokenPath, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      signal,
    });
    if (!response.ok) throw new Error("Avatar session is unavailable.");
    const { sessionToken } = (await response.json()) as {
      sessionToken: string;
    };
    return {
      sessionToken,
      async getSpeech(text) {
        if (text !== demoReply)
          throw new Error("Avatar demo reply is unavailable.");
        return demoReply;
      },
    };
  },
});
