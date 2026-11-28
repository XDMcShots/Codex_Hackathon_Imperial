"use client";

import { useMemo, type RefObject } from "react";

import { createAnamPlaybackSession } from "./anam-demo-session";
import { ReplyPlayback } from "./reply-playback";

export function PersonalReplyAvatar({
  principalId,
  sendSequence,
  keepCurrentReply,
  reply,
}: Readonly<{
  principalId: string;
  sendSequence: Readonly<RefObject<number>>;
  keepCurrentReply: boolean;
  reply?: Readonly<{
    threadId: string;
    threadVersion: number;
    segmentId: string;
    messageId: string;
    messageVersion: number;
    text: string;
    sendSequence: number;
  }>;
}>) {
  const query = reply
    ? new URLSearchParams({
        threadVersion: String(reply.threadVersion),
        segmentId: reply.segmentId,
        messageId: reply.messageId,
        messageVersion: String(reply.messageVersion),
      })
    : undefined;
  const url = reply
    ? `/api/private/threads/${reply.threadId}/avatar-playback?${query}`
    : undefined;
  const headers = useMemo(
    () => ({ "X-Emorapy-Expected-Principal": principalId }),
    [principalId],
  );

  const createSession = useMemo(
    () =>
      createAnamPlaybackSession({
        observeSpeech: true,
        async authorize(signal) {
          if (!url) throw new Error("The published reply is unavailable.");
          const response = await fetch(url, {
            method: "POST",
            cache: "no-store",
            headers,
            signal,
          });
          if (!response.ok) throw new Error("Avatar session is unavailable.");
          const { sessionToken, attemptId } = (await response.json()) as {
            sessionToken: string;
            attemptId: string;
          };
          return {
            sessionToken,
            async getSpeech(renderedText, signal) {
              const speech = await fetch(url, {
                method: "PATCH",
                cache: "no-store",
                headers: { ...headers, "X-Emorapy-Avatar-Attempt": attemptId },
                signal,
              });
              if (!speech.ok)
                throw new Error("The published reply is unavailable.");
              const { text } = (await speech.json()) as { text: string };
              if (text !== renderedText)
                throw new Error("The published reply changed.");
              return text;
            },
          };
        },
      }),
    [headers, url],
  );

  return (
    <ReplyPlayback
      replyText={reply?.text}
      createSession={createSession}
      avatarName="Mia"
      standbyImage="/avatar-playback/mia-studio-standby.webp"
      standbyVideo="/avatar-playback/mia-studio-standby.mp4"
      showTranscript={false}
      autoplay={{ sendSequence, replySequence: reply?.sendSequence, keepCurrentReply }}
    />
  );
}
