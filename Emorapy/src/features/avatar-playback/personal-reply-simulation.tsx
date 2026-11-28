"use client";

import { useCallback, useEffect, useState } from "react";

import type { CreateAvatarPlaybackSession } from "./playback";
import { ReplyPlayback } from "./reply-playback";

export function PersonalReplySimulation({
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
  const [available, setAvailable] = useState(false);
  const query = new URLSearchParams({
    threadVersion: String(threadVersion),
    segmentId,
    messageId,
    messageVersion: String(messageVersion),
  });
  const url = `/api/private/threads/${threadId}/avatar-simulation?${query}`;
  const checkAvailability = useCallback(
    async (signal: AbortSignal) => {
      const response = await fetch(url, {
        cache: "no-store",
        headers: { "X-Emorapy-Expected-Principal": principalId },
        signal,
      });
      return response.status === 204;
    },
    [principalId, url],
  );

  useEffect(() => {
    const controller = new AbortController();
    void checkAvailability(controller.signal)
      .then((eligible) => {
        if (!controller.signal.aborted) setAvailable(eligible);
      })
      .catch(() => {
        if (!controller.signal.aborted) setAvailable(false);
      });
    return () => controller.abort();
  }, [checkAvailability]);

  const createSession = useCallback<CreateAvatarPlaybackSession>(
    () => ({
      async connect(signal) {
        if (!(await checkAvailability(signal))) {
          if (!signal.aborted) setAvailable(false);
          throw new Error(
            "The published reply is no longer available for simulation.",
          );
        }
      },
      async enableSound() {
        return true;
      },
      async speak(text) {
        if (text !== replyText) throw new Error("The published reply changed.");
      },
      async stop() {},
    }),
    [checkAvailability, replyText],
  );

  return available ? (
    <ReplyPlayback
      replyText={replyText}
      createSession={createSession}
      simulation
      showTranscript={false}
    />
  ) : null;
}
