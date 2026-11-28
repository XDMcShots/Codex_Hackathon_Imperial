"use client";

import { useEffect, useMemo, useState } from "react";

import { createAnamPlaybackSession } from "./anam-demo-session";
import { ReplyPlayback } from "./reply-playback";

export function PersonalReplyAvatar({
  principalId,
  showSpeechPreview = false,
  reply,
}: Readonly<{
  principalId: string;
  showSpeechPreview?: boolean;
  reply?: Readonly<{
    threadId: string;
    threadVersion: number;
    segmentId: string;
    messageId: string;
    messageVersion: number;
    text: string;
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
  const [availableUrl, setAvailableUrl] = useState<string>();
  if (availableUrl && availableUrl !== url) setAvailableUrl(undefined);
  const headers = useMemo(
    () => ({ "X-Emorapy-Expected-Principal": principalId }),
    [principalId],
  );

  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    void fetch(url, { cache: "no-store", headers, signal: controller.signal })
      .then((response) => {
        if (!controller.signal.aborted && response.status === 204)
          setAvailableUrl(url);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [headers, url]);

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
      replyText={availableUrl === url ? reply?.text : undefined}
      createSession={createSession}
      avatarName="Mia"
      standbyImage="/avatar-playback/mia-studio-standby.webp"
      showTranscript={false}
      showSpeechPreview={showSpeechPreview}
    />
  );
}
