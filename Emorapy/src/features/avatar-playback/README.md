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
loopback PostgreSQL fixture and publishes the fictional reply through the
Personal Chat API and ECR with a synthetic model transport. In the printed
loopback app, sign into the Maya fixture and open Chat Room. **Text** is the
default. **AI Avatar · Mia** puts the stage on the left and the transcript and
composer on the right. On narrow screens the stage sits above the conversation.
The stage keeps its size from standby through playback and shows the local Mia
still while the room is empty, a reply is pending, or playback is connecting.
**Play reply** is enabled for an eligible published reply. The original text
and companion stay in the transcript. Use
`--check --avatar-live` for the one-shot API checks without starting an Anam
session.

The local [Mia studio still](../../../public/avatar-playback/mia-studio-standby.webp)
is the landscape `imageUrl` returned by Anam's read-only avatar lookup for
`edf6fdcb-acab-44b8-b974-ded72665ee26`. Its 1152 × 768 framing is used
for the stage in this opt-in fixture. Anam documents this field as an
in-app thumbnail and loading image where it will be replaced by the live
stream. The image is served from the app, so standby needs no request to Anam.
[Anam's avatar image reference](https://anam.ai/docs/api-reference/avatars/get-avatar)

The live route is available only in the loopback ECR prototype to the selected
fictional principal and allowlisted fictional turn. Play validates the owner,
active ordinary context, exact committed message version, eligible trigger,
validated run, and published receipt before minting a token. Immediately
before speech, the browser claims the same receipt once and reads its text
again from the server. Anam's SDK speaks that text after checking it against
the displayed reply. Loading the player, changing modes and stopping require
no Harness run.

The pinned JavaScript SDK's `talk()` resolves on command delivery. The
stage reveals video when the current session has video frames and speech
activity. For automatic return to standby, the app requires an uninterrupted
final persona message event for the same message, observed speech on the
received audio track, and a quiet period after both signals. Event text is
discarded. This is a local playback heuristic. The SDK does not expose a
separate browser audio-drained event. Without sufficient evidence, manual
**Stop** and the playback deadline still return to standby. Switching to
**Text**, selecting another conversation, losing the selected reply, or
leaving the page stops the current playback.
[Anam's SDK event reference](https://anam.ai/docs/javascript-sdk/reference/events)

The runner reserves one mint attempt per server process, including uncertain
requests. Confirm included allowance and concurrency before each authorized
trial. Anam's token allows one session and expires after 120 seconds, its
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
Chat Room. The launcher skips the startup turn and caps the process at six
count requests and four generations.

Choose **AI Avatar · Mia** after the reply appears. Review the exact text in
the preview. **Play reply** sends that published text to Anam for Mia to read
in Dana’s voice. Text remains in the conversation. Confirm included allowance
and that no Anam session is active before Play. The same one-attempt limit,
30-second session cap, and local and remote termination checks described
above apply. The isolated database registers the exact reply and summary
profiles for this fictional run. These approvals are local and do not qualify
any hosted environment. Transport receipts record statuses and provider IDs in
a private temporary directory without request text or credentials.
