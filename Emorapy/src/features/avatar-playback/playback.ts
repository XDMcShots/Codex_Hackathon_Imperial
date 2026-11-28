export interface AvatarPlaybackSession {
  connect(signal: AbortSignal): Promise<void>;
  enableSound(): Promise<boolean>;
  speak(text: string): Promise<void>;
  stop(): Promise<void>;
}

export type CreateAvatarPlaybackSession = (
  video: HTMLVideoElement,
  events: {
    onDisconnected: () => void;
    onPlaying: () => void;
    onSpeechEnded: () => void;
  },
  outputContext?: AudioContext,
) => AvatarPlaybackSession;

export type AvatarPlaybackStatus =
  | "idle"
  | "connecting"
  | "sound-blocked"
  | "sending"
  | "submitted"
  | "playing"
  | "ended"
  | "stopping"
  | "stopped"
  | "unavailable"
  | "unconfirmed"
  | "stop-unconfirmed";

const startupLimitMs = 15_000;
const playbackLimitMs = 30_000;

export function createAvatarPlayback(
  onStatus: (status: AvatarPlaybackStatus) => void,
) {
  type Attempt = {
    video: HTMLVideoElement;
    session: AvatarPlaybackSession;
    abort: AbortController;
    text: string;
    timer: ReturnType<typeof setTimeout>;
    sent: boolean;
    playing: boolean;
  };

  let active: Attempt | undefined;
  let closing = false;
  let needsSound = false;

  function finish(attempt: Attempt, status: AvatarPlaybackStatus) {
    if (active !== attempt) return;
    active = undefined;
    closing = true;
    needsSound = false;
    clearTimeout(attempt.timer);
    attempt.video.muted = true;
    attempt.video.pause();
    const stream = attempt.video.srcObject;
    attempt.video.srcObject = null;
    if (typeof MediaStream !== "undefined" && stream instanceof MediaStream) {
      for (const track of stream.getTracks()) track.stop();
    }
    attempt.abort.abort();
    onStatus("stopping");
    void attempt.session.stop().then(
      () => {
        closing = false;
        onStatus(status);
      },
      () => onStatus("stop-unconfirmed"),
    );
  }

  const fail = (attempt: Attempt) =>
    finish(attempt, attempt.sent ? "unconfirmed" : "unavailable");

  async function enableSoundAndSpeak(attempt: Attempt) {
    needsSound = false;
    if (!(await attempt.session.enableSound())) {
      if (active === attempt) {
        needsSound = true;
        onStatus("sound-blocked");
      }
      return;
    }
    if (active !== attempt) return;
    attempt.sent = true;
    clearTimeout(attempt.timer);
    attempt.timer = setTimeout(() => {
      finish(attempt, "unconfirmed");
    }, playbackLimitMs);
    onStatus("sending");
    await attempt.session.speak(attempt.text);
    if (active === attempt && !attempt.playing) {
      onStatus("submitted");
    }
  }

  return {
    play(
      video: HTMLVideoElement,
      text: string,
      createSession: CreateAvatarPlaybackSession,
      outputContext?: AudioContext,
    ) {
      if (active || closing) return;
      video.muted = true;
      const abort = new AbortController();
      const session = createSession(
        video,
        {
          onDisconnected() {
            if (active?.abort === abort) fail(active);
          },
          onPlaying() {
            if (active?.abort !== abort || !active.sent || active.playing)
              return;
            active.playing = true;
            onStatus("playing");
          },
          onSpeechEnded() {
            if (active?.abort === abort && active.playing)
              finish(active, "ended");
          },
        },
        outputContext,
      );
      const attempt: Attempt = {
        video,
        session,
        abort,
        text,
        sent: false,
        playing: false,
        timer: setTimeout(() => fail(attempt), startupLimitMs),
      };
      active = attempt;
      onStatus("connecting");
      void session
        .connect(abort.signal)
        .then(async () => {
          if (active === attempt) await enableSoundAndSpeak(attempt);
        })
        .catch(() => fail(attempt));
    },
    enableSound() {
      const attempt = active;
      if (!attempt || !needsSound) return;
      void enableSoundAndSpeak(attempt).catch(() => fail(attempt));
    },
    stop() {
      if (active) finish(active, "stopped");
    },
  };
}
