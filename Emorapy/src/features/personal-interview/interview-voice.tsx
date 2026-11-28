"use client";

import { useMemo } from "react";

import { createAnamPlaybackSession } from "@/features/avatar-playback/anam-demo-session";
import { ReplyPlayback } from "@/features/avatar-playback/reply-playback";

export function InterviewVoice({
  principalId,
  question,
}: {
  principalId: string;
  question?:
    | {
        sessionId: string;
        version: number;
        questionNumber: number;
        text: string;
      }
    | undefined;
}) {
  const url = question
    ? `/api/interview?${new URLSearchParams({
        sessionId: question.sessionId,
        version: String(question.version),
        questionNumber: String(question.questionNumber),
      })}`
    : undefined;
  const createSession = useMemo(
    () =>
      createAnamPlaybackSession({
        observeSpeech: true,
        async authorize(signal) {
          if (!url) throw new Error("Interview question is unavailable.");
          const headers = { "X-Emorapy-Expected-Principal": principalId };
          const mint = await fetch(url, {
            method: "PUT",
            cache: "no-store",
            headers,
            signal,
          });
          if (!mint.ok) throw new Error("Interview voice is unavailable.");
          const { sessionToken, attemptId } = (await mint.json()) as {
            sessionToken: string;
            attemptId: string;
          };
          return {
            sessionToken,
            async getSpeech(displayedText, signal) {
              const claim = await fetch(url, {
                method: "PATCH",
                cache: "no-store",
                headers: { ...headers, "X-Emorapy-Avatar-Attempt": attemptId },
                signal,
              });
              if (!claim.ok)
                throw new Error("Interview question is unavailable.");
              const { text } = (await claim.json()) as { text: string };
              if (text !== displayedText)
                throw new Error("Interview question changed.");
              return text;
            },
          };
        },
      }),
    [principalId, url],
  );

  return (
    <ReplyPlayback
      replyText={question?.text}
      createSession={createSession}
      avatarName="Mia"
      standbyImage="/avatar-playback/mia-studio-standby.webp"
      standbyVideo="/avatar-playback/mia-studio-standby.mp4"
      interviewQuestion
      showTranscript={false}
      autoplay={{ replySequence: question?.version }}
    />
  );
}
