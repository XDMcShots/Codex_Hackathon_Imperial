"use client";

import { HeadphonesIcon, TextAaIcon } from "@phosphor-icons/react";
import Image from "next/image";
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
  playing: "Playing reply…",
  ended: "Playback ended.",
  stopping: "Stopping the avatar…",
  stopped: "Playback stopped.",
  unavailable: "The avatar couldn’t start. You can still read the reply.",
  unconfirmed: "Playback couldn’t be confirmed. You can still read the reply.",
  "stop-unconfirmed": "Sound is off. The session end couldn’t be confirmed.",
};

type ReplyPlaybackProps = {
  replyText: string | undefined;
  createSession: CreateAvatarPlaybackSession;
  simulation?: boolean;
  showTranscript?: boolean;
  showSpeechPreview?: boolean;
  avatarName?: string;
  standbyImage?: string;
};

export function ReplyPlayback({
  replyText,
  createSession,
  simulation = false,
  showTranscript = true,
  showSpeechPreview = false,
  avatarName,
  standbyImage,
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
    "playing",
  ].includes(status);
  const canPlay =
    !!replyText &&
    !canStop &&
    !["stopping", "stop-unconfirmed"].includes(status);
  const showVideo = standbyImage ? status === "playing" : canStop;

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
    <section
      className={standbyImage ? styles.roomPlayer : styles.player}
      data-reply-mode={standbyImage ? mode : undefined}
      aria-label="Reply playback"
    >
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
      <div
        className={standbyImage ? styles.roomAvatar : styles.avatar}
        hidden={mode !== "avatar"}
      >
        {!simulation && (
          <div className={standbyImage ? styles.stage : undefined}>
            {standbyImage && mode === "avatar" && (
              <Image
                src={standbyImage}
                alt={`${avatarName} on standby`}
                fill
                unoptimized
                className={styles.stageMedia}
                hidden={showVideo}
              />
            )}
            <video
              id={videoId}
              ref={video}
              autoPlay
              muted
              playsInline
              aria-label="AI Avatar video"
              className={
                standbyImage
                  ? `${styles.stageMedia} ${showVideo ? "" : styles.waitingVideo}`
                  : styles.video
              }
              aria-hidden={standbyImage && !showVideo ? true : undefined}
              hidden={!standbyImage && !showVideo}
            />
          </div>
        )}
        {simulation && <video ref={video} hidden />}
        <div className={standbyImage ? styles.roomAvatarDetails : undefined}>
          <p className={styles.disclosure}>
            {simulation
              ? "Simulation. No audio or video is streamed."
              : "Anam will receive this reply to generate audio and video."}
          </p>
          {showSpeechPreview && replyText ? (
            <p
              className={styles.speechPreview}
              tabIndex={0}
              aria-label="Reply to be shared with Anam"
            >
              {replyText}
            </p>
          ) : null}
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
                  if (video.current && replyText)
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
              : statusText[status] ||
                (standbyImage && !replyText
                  ? "No reply available to play."
                  : "")}
          </p>
        </div>
      </div>
    </section>
  );
}
