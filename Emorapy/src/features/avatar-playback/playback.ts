export interface AvatarPlaybackSession {
  connect(signal: AbortSignal): Promise<void>;
  enableSound(): Promise<boolean>;
  speak(text: string): Promise<void>;
  stop(): Promise<void>;
}

export type CreateAvatarPlaybackSession = (
  video: HTMLVideoElement,
  onDisconnected: () => void,
) => AvatarPlaybackSession;

export type AvatarPlaybackStatus =
  | "idle"
  | "connecting"
  | "sound-blocked"
  | "sending"
  | "submitted"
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
    submitted: boolean;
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
    attempt.video.srcObject = null;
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
      finish(attempt, attempt.submitted ? "stopped" : "unconfirmed");
    }, playbackLimitMs);
    onStatus("sending");
    await attempt.session.speak(attempt.text);
    if (active === attempt) {
      attempt.submitted = true;
      onStatus("submitted");
    }
  }

  return {
    play(
      video: HTMLVideoElement,
      text: string,
      createSession: CreateAvatarPlaybackSession,
    ) {
      if (active || closing) return;
      video.muted = true;
      const abort = new AbortController();
      const session = createSession(video, () => {
        if (active?.abort === abort) fail(active);
      });
      const attempt: Attempt = {
        video,
        session,
        abort,
        text,
        sent: false,
        submitted: false,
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
