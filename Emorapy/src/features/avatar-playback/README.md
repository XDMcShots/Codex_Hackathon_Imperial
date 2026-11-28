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
default. Select **AI Avatar · Mia**, read the Anam disclosure, and click
**Play reply**. Click **Enable sound** if prompted, then **Stop** after the last
word. The original reply stays visible. Use `--check --avatar-live` for the
one-shot API checks without starting an Anam session.

The live route is available only in the loopback ECR prototype to the selected
fictional principal and allowlisted fictional turn. Play validates the owner,
active ordinary context, exact committed message version, eligible trigger,
validated run, and published receipt before minting a token. Immediately
before speech, the browser claims the same receipt once and reads its text
again from the server. Anam's SDK speaks that text after checking it against
the displayed reply. Loading the player, changing modes and stopping require
no Harness run.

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
