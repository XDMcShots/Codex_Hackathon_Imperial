import type { AnamClient, MessageStreamEvent } from "@anam-ai/js-sdk";

import { avatarTokenPath, demoReply } from "./demo-fixture";
import type { CreateAvatarPlaybackSession } from "./playback";

const audioDrainSeconds = 1.8;
const speechLevel = 0.002;

export function createAnamPlaybackSession(options: {
  observeSpeech?: boolean;
  authorize: (signal: AbortSignal) => Promise<{
    sessionToken: string;
    getSpeech: (text: string, signal: AbortSignal) => Promise<string>;
  }>;
}): CreateAvatarPlaybackSession {
  return (video, events, outputContext) => {
    let client: AnamClient | undefined;
    let streamStart: Promise<void> | undefined;
    let removeListeners: (() => void) | undefined;
    let playbackSignal: AbortSignal | undefined;
    let getSpeech:
      Awaited<ReturnType<typeof options.authorize>>["getSpeech"] | undefined;
    let audioContext = outputContext;
    let audioSource: MediaStreamAudioSourceNode | undefined;
    let analyser: AnalyserNode | undefined;
    let remoteAudio: MediaStream | undefined;
    let poll: ReturnType<typeof setInterval> | undefined;
    let requestedSpeech = false;
    let personaMessageId: string | undefined;
    let personaEndedAt: number | undefined;

    function onPersonaMessage(message: MessageStreamEvent) {
      if (!requestedSpeech || message.role !== "persona") return;
      if (!personaMessageId && message.content.trim())
        personaMessageId = message.id;
      if (!personaMessageId || message.id !== personaMessageId) return;
      if (message.interrupted) {
        events.onDisconnected();
      } else if (message.endOfSpeech && audioContext?.state === "running") {
        personaEndedAt ??= audioContext.currentTime;
      }
    }

    function observeMedia() {
      const samples = analyser ? new Float32Array(analyser.fftSize) : undefined;
      let lastAudioAt: number | undefined;
      let playing = false;
      poll = setInterval(() => {
        const now = audioContext?.currentTime ?? 0;
        const audioTrack = remoteAudio?.getAudioTracks()[0];
        const canMeasureAudio =
          audioContext?.state === "running" &&
          audioTrack?.readyState === "live" &&
          !audioTrack.muted;
        if (canMeasureAudio && analyser && samples) {
          analyser.getFloatTimeDomainData(samples);
          let energy = 0;
          for (const sample of samples) energy += sample * sample;
          if (Math.sqrt(energy / samples.length) >= speechLevel)
            lastAudioAt = now;
        }

        const hasVideoFrame =
          !video.paused && video.readyState >= 2 && video.videoWidth > 0;
        if (!playing && hasVideoFrame) {
          playing = true;
          events.onPlaying();
        }
        // A final persona caption can arrive before the last audio reaches the player.
        // Only use it after hearing speech and allowing the received audio to drain.
        if (
          playing &&
          hasVideoFrame &&
          canMeasureAudio &&
          lastAudioAt !== undefined &&
          personaEndedAt !== undefined &&
          now - Math.max(lastAudioAt, personaEndedAt) >= audioDrainSeconds
        ) {
          events.onSpeechEnded();
        }
      }, 50);
    }

    return {
      async connect(signal) {
        playbackSignal = signal;
        if (
          !audioContext &&
          options.observeSpeech &&
          typeof AudioContext !== "undefined"
        ) {
          try {
            audioContext = new AudioContext();
            void audioContext.resume().catch(() => undefined);
          } catch {
            // Manual Stop and the playback limit remain available.
          }
        }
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
        const onAudio = (stream: MediaStream) => {
          remoteAudio = stream;
          audio.resolve(stream);
        };
        const onAbort = () => aborted.reject(signal.reason);
        anam.addListener(AnamEvent.SESSION_READY, onReady);
        anam.addListener(AnamEvent.AUDIO_STREAM_STARTED, onAudio);
        anam.addListener(AnamEvent.CONNECTION_CLOSED, events.onDisconnected);
        if (options.observeSpeech) {
          anam.addListener(
            AnamEvent.MESSAGE_STREAM_EVENT_RECEIVED,
            onPersonaMessage,
          );
        }
        signal.addEventListener("abort", onAbort, { once: true });
        removeListeners = () => {
          anam.removeListener(AnamEvent.SESSION_READY, onReady);
          anam.removeListener(AnamEvent.AUDIO_STREAM_STARTED, onAudio);
          anam.removeListener(
            AnamEvent.CONNECTION_CLOSED,
            events.onDisconnected,
          );
          if (options.observeSpeech) {
            anam.removeListener(
              AnamEvent.MESSAGE_STREAM_EVENT_RECEIVED,
              onPersonaMessage,
            );
          }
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
          if (audioContext) {
            audioSource = audioContext.createMediaStreamSource(audioStream);
            analyser = audioContext.createAnalyser();
            audioSource.connect(analyser);
          }
        } finally {
          anam.removeListener(AnamEvent.VIDEO_STREAM_STARTED, onVideo);
        }
      },
      async enableSound() {
        if (outputContext?.state === "running" && audioSource) {
          // The Avatar button unlocked this audio output before the network work.
          video.muted = true;
          await video.play();
          playbackSignal?.throwIfAborted();
          audioSource.connect(outputContext.destination);
          return true;
        }
        void audioContext?.resume().catch(() => undefined);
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
        requestedSpeech = true;
        if (options.observeSpeech) observeMedia();
        await client.talk(speech);
      },
      async stop() {
        requestedSpeech = false;
        clearInterval(poll);
        removeListeners?.();
        audioSource?.disconnect();
        if (audioContext && audioContext !== outputContext)
          void audioContext.close().catch(() => undefined);
        // SDK startup may still create a streaming client after a local Stop.
        await streamStart?.catch(() => undefined);
        try {
          await client?.stopStreaming();
        } finally {
          remoteAudio?.getTracks().forEach((track) => track.stop());
          video.muted = true;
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
