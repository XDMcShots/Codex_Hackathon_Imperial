"use client";

import { useEffect, useMemo, useState } from "react";

import { createAnamPlaybackSession } from "./anam-demo-session";
import { ReplyPlayback } from "./reply-playback";

export function PersonalReplyAvatar({
  principalId,
  threadId,
  threadVersion,
  segmentId,
  messageId,
  messageVersion,
  replyText,
}: Readonly<{
  principalId: string;
  threadId: string;
  threadVersion: number;
  segmentId: string;
  messageId: string;
  messageVersion: number;
  replyText: string;
}>) {
  const [availableUrl, setAvailableUrl] = useState<string>();
  const query = new URLSearchParams({
    threadVersion: String(threadVersion),
    segmentId,
    messageId,
    messageVersion: String(messageVersion),
  });
  const url = `/api/private/threads/${threadId}/avatar-playback?${query}`;
  const headers = useMemo(
    () => ({ "X-Emorapy-Expected-Principal": principalId }),
    [principalId],
  );

  useEffect(() => {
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
        async authorize(signal) {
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

  return availableUrl === url ? (
    <ReplyPlayback
      replyText={replyText}
      createSession={createSession}
      avatarName="Mia"
      showTranscript={false}
    />
  ) : null;
}
