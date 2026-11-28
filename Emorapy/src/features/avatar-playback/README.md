# Local Avatar playback

The preview opens in Text mode. Select **AI Avatar**, then **Play reply** to exercise the playback controls with a fixed fictional reply. The simulation sends no network request to Anam and streams no media.

From `Emorapy`, start a Next dev server bound to loopback. Use a separate checkout if another Next dev server is already running in this checkout. Set `AVATAR_PLAYBACK_DEV_PASSWORD` to a random local operator password of at least 32 characters in that shell.

```sh
APP_ENV=local AVATAR_PLAYBACK_DEV_ORIGIN=http://127.0.0.1:3917 \
  pnpm dev --hostname 127.0.0.1 --port 3917
```

Visit `http://127.0.0.1:3917/dev/avatar-playback` and sign in as `operator` with that password. The preview is disabled by default, including on hosted deployments. Use a loopback-only server with no tunnel or forwarding.

For one authorized live check, confirm included session allowance and that the selected avatar and voice are available for this use. Provide `AVATAR_PLAYBACK_DEV_MODE=live`, the existing dev credential through `ANAM_AVATAR_PLAYBACK_DEV_API_KEY`, and approved asset IDs through `ANAM_AVATAR_PLAYBACK_DEV_AVATAR_ID` and `ANAM_AVATAR_PLAYBACK_DEV_VOICE_ID`. Keep these values in the dev server environment. Use the same Play reply control and click **Enable sound** if prompted. Listen for the final word, then click **Stop** and verify the session ended in Anam Lab. The server reserves one live attempt per process before requesting a one-session token. The token carries a 30-second provider session limit with greeting, recording and transcripts disabled.

The SDK acknowledges submission separately from audible playback. The preview closes its local stream on Stop, switching back to Text, leaving the page, going to a background tab, or timing out. Provider session termination and voice quality need live verification.

The browser token is scoped to the persona and session settings. The demo adapter supplies the fixed reply. Connecting this component to Personal Chat requires its own server authorization for the account, thread, exact message revision, and publication receipt.
