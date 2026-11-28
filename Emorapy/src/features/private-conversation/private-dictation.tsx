"use client";

import { Microphone } from "@phosphor-icons/react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { onRoomDraftSessionChange } from "@/features/room/room-draft-storage";
import {
  privateDictationFormats,
  privateDictationMaxBytes,
  privateDictationMaxDurationMs,
  privateDictationPath,
} from "@/shared/contracts/private-dictation";

import styles from "./private-conversation.module.css";

type Attempt = {
  controller: AbortController;
  stream?: MediaStream;
  recorder?: MediaRecorder;
  timer?: number;
  chunks: Blob[];
  bytes: number;
  stoppedByUser?: boolean;
};

function stopTracks(stream: MediaStream | undefined) {
  stream?.getTracks().forEach((track) => track.stop());
}

function isChatDocument() {
  const [navigation] = performance.getEntriesByType("navigation");
  return navigation !== undefined && new URL(navigation.name).pathname === "/private";
}

export function PrivateDictation({
  principalId,
  threadId,
  disabled,
  hasDraft,
  addTranscript,
}: Readonly<{
  principalId: string;
  threadId: string | undefined;
  disabled: boolean;
  hasDraft: boolean;
  addTranscript: (text: string) => boolean;
}>) {
  const disclosure = useId();
  const attempt = useRef<Attempt | null>(null);
  const [phase, setPhase] = useState<"idle" | "permission" | "recording" | "transcribing">("idle");
  const [notice, setNotice] = useState("");
  const [pendingText, setPendingText] = useState("");

  const release = useCallback(() => {
    const current = attempt.current;
    if (!current) return;
    attempt.current = null;
    current.controller.abort();
    window.clearTimeout(current.timer);
    if (current.recorder) {
      current.recorder.ondataavailable = null;
      current.recorder.onstop = null;
      current.recorder.onerror = null;
      if (current.recorder.state !== "inactive") current.recorder.stop();
    }
    stopTracks(current.stream);
    current.chunks.length = 0;
  }, []);

  const reset = useCallback((message = "") => {
    release();
    setPhase("idle");
    setNotice(message);
    setPendingText("");
  }, [release]);

  useLayoutEffect(() => release, [release]);
  useEffect(() => {
    function leave() {
      reset();
    }
    function hide() {
      if (document.hidden) leave();
    }
    if (!disabled) {
      document.addEventListener("visibilitychange", hide);
      window.addEventListener("pagehide", leave);
      const unsubscribe = onRoomDraftSessionChange(leave);
      return () => {
        document.removeEventListener("visibilitychange", hide);
        window.removeEventListener("pagehide", leave);
        unsubscribe?.();
      };
    }
  }, [disabled, reset]);
  // The parent remounts this control when its thread, owner or editability changes.

  function insert(text: string) {
    if (addTranscript(text)) {
      reset("Transcript added to your draft.");
    } else {
      reset("Shorten your draft to add this transcript.");
      setPendingText(text);
    }
  }

  async function transcribe(current: Attempt, mimeType: string) {
    if (attempt.current !== current) return;
    const clip = new Blob(current.chunks, { type: mimeType });
    current.chunks.length = 0;
    if (clip.size === 0) {
      reset("No audio was recorded.");
      return;
    }
    try {
      const response = await fetch(privateDictationPath, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": clip.type,
          "X-Emorapy-Expected-Principal": principalId,
          ...(threadId ? { "X-Emorapy-Private-Thread": threadId } : {}),
        },
        body: clip,
        signal: current.controller.signal,
      });
      if (!response.ok) throw new Error();
      const result: { text?: unknown } = await response.json();
      if (attempt.current !== current) return;
      if (typeof result.text !== "string" || !result.text.trim()) {
        reset("No speech was detected.");
        return;
      }
      currentAddTranscript.current(result.text);
    } catch {
      if (attempt.current === current) {
        reset("Transcription failed. Try recording again or type your message.");
      }
    }
  }

  // Recorder callbacks outlive a render. Read the current composer handler.
  const currentAddTranscript = useRef(insert);
  useLayoutEffect(() => {
    currentAddTranscript.current = insert;
  });

  async function start() {
    if (disabled || attempt.current) return;
    if (!isChatDocument()) {
      setNotice(
        hasDraft
          ? "Send or clear your draft before reopening the Chat Room to use the microphone."
          : "Reopen the Chat Room to use the microphone.",
      );
      return;
    }
    const mimeType = typeof MediaRecorder === "undefined"
      ? undefined
      : Object.keys(privateDictationFormats).find((type) => MediaRecorder.isTypeSupported(type));
    if (!mimeType || !navigator.mediaDevices?.getUserMedia) {
      setNotice("Microphone recording is unavailable in this browser.");
      return;
    }
    const current: Attempt = {
      controller: new AbortController(),
      chunks: [],
      bytes: 0,
    };
    attempt.current = current;
    setPhase("permission");
    setNotice("Waiting for microphone access…");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      if (attempt.current !== current) {
        stopTracks(stream);
        return;
      }
      current.stream = stream;
      const recorder = new MediaRecorder(stream, { mimeType });
      current.recorder = recorder;
      recorder.ondataavailable = ({ data }) => {
        if (attempt.current !== current || data.size === 0) return;
        current.bytes += data.size;
        if (current.bytes > privateDictationMaxBytes) {
          reset("The recording reached its size limit. Try a shorter clip.");
          return;
        }
        current.chunks.push(data);
      };
      recorder.onstop = () => {
        if (attempt.current !== current) return;
        if (current.stoppedByUser) {
          void transcribe(current, mimeType);
        } else {
          reset("The microphone stopped. Try recording again.");
        }
      };
      recorder.onerror = () => reset("Recording stopped. Try again or type your message.");
      recorder.start(250);
      setPhase("recording");
      setNotice("Recording…");
      current.timer = window.setTimeout(
        () => reset("The recording reached one minute. Try a shorter clip."),
        privateDictationMaxDurationMs,
      );
    } catch {
      if (attempt.current === current) {
        reset("Microphone access was unavailable. You can still type your message.");
      }
    }
  }

  function stop() {
    const current = attempt.current;
    const recorder = current?.recorder;
    if (!current || !recorder || recorder.state !== "recording") return;
    current.stoppedByUser = true;
    recorder.stop();
    stopTracks(current.stream);
    delete current.stream;
    window.clearTimeout(current.timer);
    setPhase("transcribing");
    setNotice("Transcribing with OpenAI…");
  }

  return (
    <div className={styles.dictation}>
      <div className={styles.dictationControls}>
        {phase === "idle" && !pendingText ? (
          <button type="button" aria-describedby={disclosure} disabled={disabled} onClick={() => void start()}>
            <Microphone size={17} aria-hidden="true" /> Record
          </button>
        ) : null}
        {phase === "recording" ? (
          <button type="button" onClick={stop}>Stop &amp; transcribe</button>
        ) : null}
        {phase !== "idle" || pendingText ? (
          <button
            type="button"
            onClick={() => reset(phase === "transcribing" ? "Transcription cancelled." : "Discarded.")}
          >
            {phase === "transcribing" || phase === "permission" ? "Cancel" : "Discard"}
          </button>
        ) : null}
        {pendingText ? (
          <button type="button" onClick={() => insert(pendingText)}>Add transcript</button>
        ) : null}
      </div>
      <p id={disclosure}>Stop sends the recording to OpenAI for transcription.</p>
      {pendingText ? <p className={styles.pendingDictation}>{pendingText}</p> : null}
      <p role="status">{notice}</p>
      {notice === "Reopen the Chat Room to use the microphone." && !hasDraft ? (
        <button type="button" onClick={() => window.location.reload()}>Reopen Chat Room</button>
      ) : null}
    </div>
  );
}
