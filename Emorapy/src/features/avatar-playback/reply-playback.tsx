"use client";

import { HeadphonesIcon, TextAaIcon } from "@phosphor-icons/react";
import Image from "next/image";
import {
  useCallback,
  useLayoutEffect,
  useId,
  useRef,
  useState,
  type RefObject,
} from "react";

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
  interviewQuestion?: boolean;
  avatarName?: string;
  standbyImage?: string;
  standbyVideo?: string;
  autoplay?: Readonly<{
    replySequence: number | undefined;
    sendSequence?: Readonly<RefObject<number>>;
    keepCurrentReply?: boolean;
  }>;
};

export function ReplyPlayback({
  replyText,
  createSession,
  simulation = false,
  showTranscript = true,
  interviewQuestion = false,
  avatarName,
  standbyImage,
  standbyVideo,
  autoplay,
}: ReplyPlaybackProps) {
  const [mode, setMode] = useState<"text" | "avatar">(
    autoplay ? "avatar" : "text",
  );
  const [status, setStatus] = useState<AvatarPlaybackStatus>("idle");
  const [playback] = useState(() => createAvatarPlayback(setStatus));
  const video = useRef<HTMLVideoElement>(null);
  const videoId = useId();
  const stageId = useId();
  const disclosureId = useId();
  const [voice, setVoice] = useState<"off" | "enabled" | "paused">("off");
  const autoplayEnabled = voice === "enabled";
  const attemptedThrough = useRef(0);
  const output = useRef<AudioContext>(null);
  const replySequence = autoplay?.replySequence;
  const keepCurrentReply = autoplay?.keepCurrentReply;
  const canStop = [
    "connecting",
    "sound-blocked",
    "sending",
    "submitted",
    "playing",
  ].includes(status);
  const available =
    !canStop && !["stopping", "stop-unconfirmed"].includes(status);
  const showVideo = standbyImage ? status === "playing" : canStop;
  const showVoiceAction = autoplay && !autoplayEnabled && available;

  function enableAutoplay() {
    if (!autoplay || autoplayEnabled) return;
    // Include sends already in progress when the user opts in or resumes.
    if (autoplay.sendSequence)
      attemptedThrough.current = autoplay.sendSequence.current;
    if (typeof AudioContext !== "undefined") {
      try {
        output.current = new AudioContext();
        void output.current.resume().catch(() => undefined);
      } catch {
        // The player can ask for a separate Enable sound gesture if needed.
      }
    }
    setVoice("enabled");
  }

  const stopPlayback = useCallback(() => {
    playback.stop();
    const context = output.current;
    output.current = null;
    if (context) void context.close().catch(() => undefined);
  }, [playback]);

  const pauseAutoplay = useCallback(() => {
    stopPlayback();
    setVoice((current) => (current === "enabled" ? "paused" : current));
  }, [stopPlayback]);

  useLayoutEffect(() => {
    const stopWhenHidden = () => {
      if (document.hidden) pauseAutoplay();
    };
    document.addEventListener("visibilitychange", stopWhenHidden);
    window.addEventListener("pagehide", pauseAutoplay);
    return () => {
      document.removeEventListener("visibilitychange", stopWhenHidden);
      window.removeEventListener("pagehide", pauseAutoplay);
      stopPlayback();
    };
  }, [pauseAutoplay, stopPlayback]);

  useLayoutEffect(() => {
    if (keepCurrentReply === undefined) return playback.stop;
    if (!keepCurrentReply) playback.stop();
  }, [playback, replyText, createSession, keepCurrentReply]);

  useLayoutEffect(() => {
    if (
      mode !== "avatar" ||
      !autoplayEnabled ||
      keepCurrentReply === false ||
      document.hidden ||
      !available ||
      replySequence === undefined ||
      replySequence <= attemptedThrough.current ||
      !video.current ||
      !replyText
    ) {
      return;
    }
    attemptedThrough.current = replySequence;
    playback.play(
      video.current,
      replyText,
      createSession,
      output.current ?? undefined,
    );
  }, [
    autoplayEnabled,
    available,
    createSession,
    keepCurrentReply,
    mode,
    playback,
    replySequence,
    replyText,
  ]);

  return (
    <section
      className={
        interviewQuestion
          ? `${styles.roomPlayer} ${styles.interviewPlayer}`
          : standbyImage
            ? styles.roomPlayer
            : styles.player
      }
      data-reply-mode={standbyImage ? mode : undefined}
      aria-label={
        interviewQuestion ? "Interview question playback" : "Reply playback"
      }
    >
      {interviewQuestion ? null : autoplay ? (
        <div className={styles.stageBar}>
          <button
            type="button"
            role="switch"
            aria-checked={mode === "avatar"}
            aria-controls={stageId}
            className={styles.stageToggle}
            onClick={() => {
              if (mode === "avatar") {
                pauseAutoplay();
                setMode("text");
              } else {
                setMode("avatar");
              }
            }}
          >
            Avatar
            <span className={styles.stageTrack} aria-hidden="true" />
          </button>
        </div>
      ) : (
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
      )}
      {showTranscript ? <p className={styles.reply}>{replyText}</p> : null}
      <div
        id={stageId}
        className={standbyImage ? styles.roomAvatar : styles.avatar}
        hidden={mode !== "avatar"}
      >
        {!simulation && (
          <div
            className={standbyImage ? styles.stage : undefined}
            hidden={interviewQuestion && !autoplayEnabled && !canStop}
          >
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
            {standbyVideo && mode === "avatar" && (
              <video
                autoPlay
                muted
                loop
                playsInline
                disablePictureInPicture
                poster={standbyImage}
                aria-hidden="true"
                className={`${styles.stageMedia} ${styles.standbyVideo}`}
                hidden={showVideo}
              >
                <source
                  src={standbyVideo}
                  type="video/mp4"
                  media="(prefers-reduced-motion: no-preference)"
                />
              </video>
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
          {!autoplay && (
            <p className={styles.disclosure}>
              {simulation
                ? "Simulation. No audio or video is streamed."
                : "Anam will receive this reply to generate audio and video."}
            </p>
          )}
          {interviewQuestion && (
            <p className={styles.disclosure} id={disclosureId}>
              Enable voice to send the current question to Anam for audio and
              video. It may refer to earlier answers.
            </p>
          )}
          <div className={styles.controls}>
            {status === "sound-blocked" ? (
              <button type="button" onClick={playback.enableSound}>
                Enable sound
              </button>
            ) : autoplay ? (
              showVoiceAction && (
                <button
                  type="button"
                  aria-describedby={disclosureId}
                  onClick={enableAutoplay}
                >
                  {voice === "paused" ? "Resume voice" : "Enable voice"}
                </button>
              )
            ) : (
              <button
                type="button"
                disabled={!replyText || !available}
                onClick={() => {
                  if (video.current && replyText)
                    playback.play(video.current, replyText, createSession);
                }}
              >
                Play reply
              </button>
            )}
            {(!autoplay || autoplayEnabled) && (
              <button
                type="button"
                disabled={!autoplay && !canStop}
                onClick={autoplay ? pauseAutoplay : playback.stop}
              >
                Stop
              </button>
            )}
          </div>
          <p
            id={interviewQuestion ? undefined : disclosureId}
            className={styles.status}
            role="status"
          >
            {simulation && status === "submitted"
              ? "Simulated playback started."
              : showVoiceAction
                ? interviewQuestion
                  ? ""
                  : "New eligible replies go to Anam for audio and video."
                : (interviewQuestion && status === "unavailable"
                    ? "Mia couldn’t start. You can still read the question."
                    : interviewQuestion
                      ? statusText[status]
                          .replace("reply", "question")
                          .replace("Reply", "Question")
                      : statusText[status]) ||
                  (standbyImage && !replyText
                    ? autoplay
                      ? "Ready for your next message."
                      : "No reply available to play."
                    : "")}
          </p>
        </div>
      </div>
    </section>
  );
}
