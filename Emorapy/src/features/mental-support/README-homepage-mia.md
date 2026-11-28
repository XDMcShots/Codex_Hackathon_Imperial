# Local Talk to Mia demo

The homepage shows Mia’s portrait and written product questions from the
brief’s Product facts for the avatar section. Voice calls require the
loopback-only opt-in below.

Run Next in development mode on a loopback-only listener with no public tunnel
or forwarding. Pass the existing Anam development credential to the server as
`ANAM_AVATAR_PLAYBACK_DEV_API_KEY` through the approved local secure launcher.
From `Emorapy`, use a free loopback port:

```sh
APP_ENV=local APP_BASE_URL=http://127.0.0.1:3917 LOG_LEVEL=warn HOMEPAGE_MIA_DEMO=1 \
  pnpm dev --hostname 127.0.0.1 --port 3917
```

Open `http://127.0.0.1:3917/?mia=1` as a full document. **Talk to Mia** asks for
microphone access and opens a call only after access is granted. Use fictional
English product questions and click **End call** to close it. The local demo
grants microphone access on this homepage URL only. The wordmark and Get
started use full navigation from this preview.

[The product brief](homepage-avatar-product-brief.md) is the sole source for
the presenter. The server sends its Product facts for the avatar and Presenter
behavior sections, excluding the preamble and Maintenance references. Anam uses
Mia (studio), Dana, and its hosted Qwen 3.8 27B model with no app tools or
account context.

Check included Anam usage and available concurrency before a live test. Each
token permits one session of up to two minutes. Anam recording and transcripts
are disabled. Anam can still keep the rest of the session report and process
audio to answer. Check the same session in Anam for terminal status and the
recording and transcript settings. [Anam data retention](https://anam.ai/docs/security/privacy)
