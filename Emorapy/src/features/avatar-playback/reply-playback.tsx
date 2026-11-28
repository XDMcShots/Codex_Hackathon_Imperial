"use client";

import { HeadphonesIcon, TextAaIcon } from "@phosphor-icons/react";
import { useLayoutEffect, useId, useRef, useState } from "react";

import {
  createAvatarPlayback,
  type AvatarPlaybackStatus,
  type CreateAvatarPlaybackSession,
} from "./playback";
import styles from "./reply-playback.module.css";

const statusText: Record<AvatarPlaybackStatus, string> = {
  idle: "",
  connecting: "Connecting to the avatar…",
  "sound-blocked": "Enable sound to play this reply.",
  sending: "Sending the reply…",
  submitted: "Reply sent to the avatar.",
  stopping: "Stopping the avatar…",
  stopped: "Playback stopped.",
  unavailable: "The avatar couldn’t start. You can read the reply above.",
  unconfirmed: "Playback couldn’t be confirmed. You can read the reply above.",
  "stop-unconfirmed": "Sound is off. The session end couldn’t be confirmed.",
};

type ReplyPlaybackProps = {
  replyText: string;
  createSession: CreateAvatarPlaybackSession;
  simulation?: boolean;
  showTranscript?: boolean;
  avatarName?: string;
};

export function ReplyPlayback({
  replyText,
  createSession,
  simulation = false,
  showTranscript = true,
  avatarName,
}: ReplyPlaybackProps) {
  const [mode, setMode] = useState<"text" | "avatar">("text");
  const [status, setStatus] = useState<AvatarPlaybackStatus>("idle");
  const [playback] = useState(() => createAvatarPlayback(setStatus));
  const video = useRef<HTMLVideoElement>(null);
  const videoId = useId();
  const canStop = [
    "connecting",
    "sound-blocked",
    "sending",
    "submitted",
  ].includes(status);
  const canPlay =
    !canStop && !["stopping", "stop-unconfirmed"].includes(status);

  useLayoutEffect(() => {
    const stopWhenHidden = () => {
      if (document.hidden) playback.stop();
    };
    document.addEventListener("visibilitychange", stopWhenHidden);
    window.addEventListener("pagehide", playback.stop);
    return () => {
      document.removeEventListener("visibilitychange", stopWhenHidden);
      window.removeEventListener("pagehide", playback.stop);
      playback.stop();
    };
  }, [playback, replyText, createSession]);

  return (
    <section className={styles.player} aria-label="Reply playback">
      <div className={styles.modes} role="group" aria-label="Reply mode">
        <button
          type="button"
          aria-pressed={mode === "text"}
          onClick={() => {
            playback.stop();
            setMode("text");
          }}
        >
          <TextAaIcon aria-hidden="true" size={17} /> Text
        </button>
        <button
          type="button"
          aria-pressed={mode === "avatar"}
          onClick={() => setMode("avatar")}
        >
          <HeadphonesIcon aria-hidden="true" size={17} />{" "}
          {simulation && !showTranscript
            ? "AI Avatar (simulation)"
            : avatarName
              ? `AI Avatar · ${avatarName}`
              : "AI Avatar"}
        </button>
      </div>
      {showTranscript ? <p className={styles.reply}>{replyText}</p> : null}
      <div className={styles.avatar} hidden={mode !== "avatar"}>
        <p className={styles.disclosure}>
          {simulation
            ? "Simulation. No audio or video is streamed."
            : "Anam will receive this reply to generate audio and video."}
        </p>
        {!simulation && (
          <video
            id={videoId}
            ref={video}
            autoPlay
            muted
            playsInline
            aria-label="AI Avatar video"
            className={styles.video}
            hidden={!canStop}
          />
        )}
        {simulation && <video ref={video} hidden />}
        <div className={styles.controls}>
          {status === "sound-blocked" ? (
            <button type="button" onClick={playback.enableSound}>
              Enable sound
            </button>
          ) : (
            <button
              type="button"
              disabled={!canPlay}
              onClick={() => {
                if (video.current)
                  playback.play(video.current, replyText, createSession);
              }}
            >
              Play reply
            </button>
          )}
          <button type="button" disabled={!canStop} onClick={playback.stop}>
            Stop
          </button>
        </div>
        <p className={styles.status} role="status">
          {simulation && status === "submitted"
            ? "Simulated playback started."
            : statusText[status]}
        </p>
      </div>
    </section>
  );
}
