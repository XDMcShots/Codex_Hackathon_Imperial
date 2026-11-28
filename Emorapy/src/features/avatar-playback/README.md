# Local Avatar playback

The preview opens in Text mode. Select **AI Avatar**, then **Play reply** to exercise the playback controls with a fixed fictional reply. The simulation sends no network request to Anam and streams no media.

From `Emorapy`, start a Next dev server bound to loopback. Use a separate checkout if another Next dev server is already running in this checkout. Set `AVATAR_PLAYBACK_DEV_PASSWORD` to a random local operator password of at least 32 characters in that shell.

```sh
APP_ENV=local AVATAR_PLAYBACK_DEV_ORIGIN=http://127.0.0.1:3917 \
  pnpm dev --hostname 127.0.0.1 --port 3917
```

Visit `http://127.0.0.1:3917/dev/avatar-playback` and sign in as `operator` with that password. The preview is disabled by default, including on hosted deployments. Use a loopback-only server with no tunnel or forwarding.

For one authorized live check, confirm included session allowance and that the selected avatar and voice are available for this use. Provide `AVATAR_PLAYBACK_DEV_MODE=live`, the existing dev credential through `ANAM_AVATAR_PLAYBACK_DEV_API_KEY`, and approved asset IDs through `ANAM_AVATAR_PLAYBACK_DEV_AVATAR_ID` and `ANAM_AVATAR_PLAYBACK_DEV_VOICE_ID`. Keep these values in the dev server environment. Use the same Play reply control and click **Enable sound** if prompted. Listen for the final word, then click **Stop** and verify the session ended in Anam Lab. The server reserves one live attempt per process before requesting a one-session token. The token carries a 30-second provider session limit with greeting, recording and transcripts disabled.

## Personal Chat simulation

From `Emorapy/`, run `pnpm prototype:personal --avatar-simulation` with Node 24 and the local `postgres:18-alpine` image. Sign into the fictional demo account at the printed loopback URL and open Chat Room. The launcher sends one fictional message through Personal Chat and verifies the saved ECR reply. Beside that reply, select **AI Avatar (simulation)**, then **Play reply** and **Stop**. The text stays visible throughout. Each Play checks that the reply is still eligible. Playback sends no text or media to a provider.

Add `--check` for a one-shot check that includes revoking the synthetic publication receipt. Omit `--avatar-simulation` to verify the default with the controls disabled.

The SDK acknowledges submission separately from audible playback. The preview closes its local stream on Stop, switching back to Text, leaving the page, going to a background tab, or timing out. Provider session termination and voice quality need live verification.

## Personal Chat live fixture

To exercise the actual Chat Room in a separate checkout, provide the existing
session-token credential to the prototype process as
`ANAM_AVATAR_PLAYBACK_DEV_API_KEY` using an approved secure launcher. Run
`pnpm prototype:personal --avatar-live` from `Emorapy`. The runner uses a fresh
loopback PostgreSQL fixture and a synthetic Personal ECR model transport. In the
printed loopback app, sign into the Maya fixture and open Chat Room. The
**Avatar** switch starts on and shows Mia in standby. Select **Enable voice**,
then send the allowlisted fictional
message `Fictional Personal prototype: help me plan a quiet weekend walk.` The
eligible reply to each new message sent while auto-play is enabled plays
automatically. Reloading opens the room with voice off, and enabling voice
applies to future sends only. The activation also unlocks audio where supported. Use **Enable
sound** if the browser asks. **Stop** silences playback and pauses auto-play.
**Resume voice** applies to future sends only. Turning Avatar off, leaving
the room, changing conversations or hiding the tab stops playback. The stage
sits alongside the transcript on wide screens and above it on narrow screens.
Use
`--check --avatar-live` for the one-shot API checks without starting an Anam
session.

The local [Mia studio still](../../../public/avatar-playback/mia-studio-standby.webp)
is the landscape `imageUrl` returned by Anam's read-only avatar lookup for
`edf6fdcb-acab-44b8-b974-ded72665ee26`. Its 1152 × 768 framing is used
for the stage in this opt-in fixture. The same stock avatar's
[standby video](../../../public/avatar-playback/mia-studio-standby.mp4) comes
from the official `idleVideoUrl` preview. This muted loop is served by the app
and occupies the same frame while Mia waits or connects. Reduced-motion
settings show the still. Standby opens no Anam session.
[Anam's avatar image reference](https://anam.ai/docs/api-reference/avatars/get-avatar)

The live route is available only in the loopback ECR prototype to the selected
fictional principal and allowlisted fictional turn. Auto-play validates the owner,
active ordinary context, exact committed message version, eligible trigger,
validated run, and published receipt before minting a token. Immediately
before speech, the browser claims the same receipt once and reads its text
again from the server. Anam's SDK speaks that text after checking it against
the displayed reply. Loading the player, changing modes and stopping require
no Harness run.

The pinned JavaScript SDK's `talk()` resolves on command delivery. The
stage reveals video when the current attempt has a playable video frame.
For automatic return to standby, the app requires an uninterrupted
final persona message event for the same message, observed speech on the
received audio track, and a quiet period after both signals. Event text is
discarded. This is a local playback heuristic. The SDK does not expose a
separate browser audio-drained event. Without sufficient evidence, manual
**Stop** and the playback deadline still return to standby. Turning **Avatar**
off, selecting another conversation, losing its context authority, or
leaving the page stops the current playback. In the same ordinary conversation,
an already playing reply can finish before a newer eligible reply starts.
[Anam's SDK event reference](https://anam.ai/docs/javascript-sdk/reference/events)

The local server remembers the latest reserved reply for each conversation
in process memory, including uncertain requests. A duplicate or older reply
cannot reserve another token. Confirm included allowance and concurrency before
each authorized trial. Anam's token allows one session and expires after 120 seconds, its
documented minimum. The provider session is capped at 30 seconds. Greeting,
microphone input, recording and transcripts are disabled. The provider can
still retain session metadata. The SDK stops
streaming after the app mutes and detaches the video. Confirm termination with
a read-only Anam session lookup for the same session ID. The local playback
status describes the browser, while the provider lookup establishes the remote
terminal state. The development credential is scoped to minting session
tokens. The provider's separate Stop API would require appropriate permission.

Hosted and real-user availability remain off. The browser credential is scoped
to session configuration and can still issue arbitrary SDK `talk()` text.
Before enabling hosted playback, decide how to enforce the authorized text and
revocation at the provider boundary, review processing and retention including
derived chat context, confirm supported termination permissions and usage
limits, and verify playback and remote Stop in the intended hosted environment.

## Personal Chat with real OpenAI

In an isolated checkout, have an approved local launcher supply `OPENAI_API_KEY`,
`OPENAI_ATTESTED_ORGANIZATION`, `OPENAI_ATTESTED_PROJECT`, and
`ANAM_AVATAR_PLAYBACK_DEV_API_KEY` in process memory. Start the loopback app with
`pnpm prototype:personal --avatar-live --openai-live`. Use Node 24 and the local
`postgres:18-alpine` image. Keep the terminal open and use the printed sign-in
URL. Sign into Maya’s fictional account, open **Chat Room**, and type a short
fictional message. The ordinary Personal ECR run uses OpenAI `gpt-5.6-luna` for
input token counting and for the reply, with its typed output and publication
checks. Use fictional content throughout, including any context brought into
Chat Room. The launcher skips the startup turn.

Select **Enable voice** before sending the message. The newly published
reply is sent to Anam for Mia to read in Dana’s voice. Text remains in the
conversation. Confirm included allowance and that no Anam session is active
before enabling auto-play. The same one-attempt limit,
30-second session cap, and local and remote termination checks described
above apply per eligible reply. The isolated database registers the exact reply and summary
profiles for this fictional run. These approvals are local and do not qualify
any hosted environment. Transport receipts record statuses and provider IDs in
a private temporary directory without request text or credentials.

### Optional microphone dictation

Add `--chat-dictation` to the live OpenAI and Avatar launcher flags. The
authorized fictional owner gets **Record** in the Chat Room composer. Open
**Chat Room** from the dashboard so the browser loads its microphone policy.
The camera stays disabled. **Stop & transcribe** releases the microphone and
sends one clip of up to one minute to OpenAI's
[`gpt-4o-mini-transcribe` endpoint](https://developers.openai.com/api/reference/resources/audio/subresources/transcriptions/methods/create).
**Discard** releases the microphone and drops the clip. The application holds
audio in memory and does not write it to the workspace, database, or receipts.

The transcript appends to the editable draft. Review it and select **Send** to
run ordinary Personal Chat. **Enable voice** still controls whether Mia reads
the published reply. Closing or leaving the room releases the microphone and
cancels a pending transcription. A cancelled upload may already have reached
OpenAI.

## Personal Interview voice

In an approved fictional loopback workspace, run `pnpm prototype:personal --adaptive-interview --interview-voice` with the existing Anam development binding. Interview can also use the separately approved local OpenAI binding with `--openai-live`.

Start an Interview without a saved Profile excerpt. Select **Enable voice** to let Mia read the current question in Dana’s voice. Anam receives only the current authorized question. Its wording may refer to earlier answers. Questions generated with a saved Profile excerpt are ineligible. Continue typing to answer, and use **Stop** to silence the stream and pause later playback. **Resume voice** can play an eligible question that has not already been attempted. The app stops the stream when the question changes, the Interview ends, or the page is left or hidden. Submit an editable Profile note separately with **Save to Profile**.

The preview keeps the local fictional-owner gate, no microphone input, a 30-second provider session limit, and recording and transcripts disabled. Each question allows one token mint. The provider’s plan and concurrency limits still apply. This uses the same local-only SDK token boundary described above.
