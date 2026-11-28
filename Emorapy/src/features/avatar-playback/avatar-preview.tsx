"use client";

import { createAnamDemoSession } from "./anam-demo-session";
import { demoReply } from "./demo-fixture";
import type { CreateAvatarPlaybackSession } from "./playback";
import { ReplyPlayback } from "./reply-playback";

const createMockSession: CreateAvatarPlaybackSession = () => ({
  async connect() {},
  async enableSound() {
    return true;
  },
  async speak(text) {
    if (text !== demoReply)
      throw new Error("Avatar demo reply is unavailable.");
  },
  async stop() {},
});

export function AvatarPreview({ live }: { live: boolean }) {
  return (
    <ReplyPlayback
      replyText={demoReply}
      createSession={live ? createAnamDemoSession : createMockSession}
      simulation={!live}
    />
  );
}
