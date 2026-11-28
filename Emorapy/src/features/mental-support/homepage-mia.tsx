"use client";

import Image from "next/image";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import standby from "../../../public/avatar-playback/mia-studio-standby.webp";
import { productName } from "./brand";
import { homepageMiaSessionPath } from "./homepage-mia-access";
import styles from "./homepage.module.css";

type Call = {
  controller: AbortController;
  microphone?: MediaStream;
  stopProvider?: () => Promise<void>;
  timeout?: ReturnType<typeof setTimeout>;
};
type Status = "idle" | "starting" | "active" | "muted" | "ending";

function stopTracks(stream?: MediaStream) {
  stream?.getTracks().forEach((track) => track.stop());
}

export function HomepageMia() {
  const id = useId();
  const videoId = `${id}-video`;
  const video = useRef<HTMLVideoElement>(null);
  const call = useRef<Call | null>(null);
  const [status, setStatus] = useState<Status>("idle");
  const [message, setMessage] = useState("");
  const live = status === "active" || status === "muted";

  const stop = useCallback((message?: string) => {
    const current = call.current;
    if (!current || current.controller.signal.aborted) return;
    const player = video.current;
    if (player) {
      player.muted = true;
      player.pause();
      if (player.srcObject instanceof MediaStream) stopTracks(player.srcObject);
      player.srcObject = null;
    }
    current.controller.abort();
    clearTimeout(current.timeout);
    stopTracks(current.microphone);

    function finish() {
      call.current = null;
      if (message !== undefined) {
        setStatus("idle");
        setMessage(message);
      }
    }

    if (current.stopProvider) {
      if (message !== undefined) setStatus("ending");
      void current.stopProvider().finally(finish);
    } else {
      finish();
    }
  }, []);

  useEffect(() => {
    const onPageHide = () => stop("Call ended.");
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      stop();
    };
  }, [stop]);

  async function playSound(current: Call, player: HTMLVideoElement) {
    player.muted = false;
    try {
      await player.play();
      if (!current.controller.signal.aborted) {
        setStatus("active");
        setMessage("On call · Microphone on");
      }
    } catch {
      if (!current.controller.signal.aborted) {
        player.muted = true;
        void player.play().catch(() => undefined);
        setStatus("muted");
        setMessage("On call · Microphone on · Sound muted");
      }
    }
  }

  async function start() {
    const player = video.current;
    if (call.current || !player) return;
    const current: Call = { controller: new AbortController() };
    call.current = current;
    const { signal } = current.controller;
    setStatus("starting");
    setMessage("Waiting for microphone permission…");

    try {
      current.microphone = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: false,
      });
      if (signal.aborted) {
        stopTracks(current.microphone);
        return;
      }
    } catch (error) {
      if (!signal.aborted) {
        stop(
          error instanceof DOMException && error.name === "NotAllowedError"
            ? "Allow microphone access to talk to Mia."
            : "Microphone unavailable. Check your device and try again.",
        );
      }
      return;
    }

    setMessage("Connecting to Mia…");
    current.timeout = setTimeout(
      () => stop("Mia couldn't connect. Try again."),
      25_000,
    );
    try {
      const { createClient, AnamEvent } = await import("@anam-ai/js-sdk");
      signal.throwIfAborted();
      const response = await fetch(homepageMiaSessionPath, {
        method: "POST",
        credentials: "omit",
        cache: "no-store",
        signal,
      });
      if (!response.ok) throw new Error();
      const { sessionToken } = (await response.json()) as {
        sessionToken: string;
      };
      signal.throwIfAborted();
      const client = createClient(sessionToken, {
        api: { retry: { maxAttempts: 1 }, requestTimeoutMs: 8_000 },
        metrics: { disableClientMetrics: true },
      });

      let audio: MediaStream | undefined;
      let picture: MediaStream | undefined;
      let attached = false;
      function attachOutput() {
        // The SDK may assign its video-only target after emitting the track event.
        queueMicrotask(() => {
          if (!audio || !picture || signal.aborted || attached || !player)
            return;
          attached = true;
          clearTimeout(current.timeout);
          player.srcObject = new MediaStream([
            ...picture.getVideoTracks(),
            ...audio.getAudioTracks(),
          ]);
          void playSound(current, player);
        });
      }
      const onAudio = (stream: MediaStream) => {
        audio = stream;
        attachOutput();
      };
      const onVideo = (stream: MediaStream) => {
        picture = stream;
        attachOutput();
      };
      const onClose = () =>
        stop(attached ? "Call ended." : "Mia couldn't connect. Try again.");
      client.addListener(AnamEvent.AUDIO_STREAM_STARTED, onAudio);
      client.addListener(AnamEvent.VIDEO_STREAM_STARTED, onVideo);
      client.addListener(AnamEvent.CONNECTION_CLOSED, onClose);

      const startup = client.streamToVideoElement(videoId, current.microphone);
      current.stopProvider = async () => {
        client.removeListener(AnamEvent.AUDIO_STREAM_STARTED, onAudio);
        client.removeListener(AnamEvent.VIDEO_STREAM_STARTED, onVideo);
        client.removeListener(AnamEvent.CONNECTION_CLOSED, onClose);
        // The SDK can create the provider session after a cancellation during startup.
        await startup.catch(() => undefined);
        await client.stopStreaming().catch(() => undefined);
        stopTracks(audio);
        stopTracks(picture);
        player.muted = true;
        player.pause();
        player.srcObject = null;
      };
      await startup;
    } catch {
      if (!signal.aborted) stop("Mia couldn't connect. Try again.");
    }
  }

  return (
    <section className={styles.miaPanel} aria-labelledby={`${id}-title`}>
      <div className={styles.miaStage} data-live={live}>
        <Image
          src={standby}
          alt=""
          fill
          sizes="(max-width: 1536px) 94vw, 1440px"
        />
        <video
          id={videoId}
          ref={video}
          autoPlay
          playsInline
          muted
          aria-label="Mia's video"
        />
      </div>
      <div className={styles.miaContent}>
        <h2 id={`${id}-title`}>Mia, your AI product guide</h2>
        <p id={`${id}-disclosure`}>
          Ask in English about {productName}. Starting a call sends your
          microphone audio to Anam. Please keep questions about the demo.
        </p>
        <div className={styles.miaActions}>
          <button
            type="button"
            className={styles.miaButton}
            disabled={status === "ending"}
            aria-describedby={
              status === "idle" ? `${id}-disclosure` : undefined
            }
            onClick={
              status === "idle" ? () => void start() : () => stop("Call ended.")
            }
          >
            {status === "idle"
              ? "Talk to Mia"
              : status === "ending"
                ? "Ending call…"
                : "End call"}
          </button>
          {status === "muted" && (
            <button
              type="button"
              className={styles.miaButton}
              onClick={() => {
                if (call.current && video.current)
                  void playSound(call.current, video.current);
              }}
            >
              Enable sound
            </button>
          )}
          <span className={styles.miaStatus} role="status">
            {status === "ending" ? "Microphone off" : message}
          </span>
        </div>
      </div>
    </section>
  );
}
