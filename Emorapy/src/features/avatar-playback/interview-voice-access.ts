import type { CurrentPrincipal } from "@/server/auth/current-principal-contract";

import { canPlayPersonalAvatar } from "./personal-simulation-access";

export function canPlayInterviewVoice(
  headers: Headers,
  principal: CurrentPrincipal,
  env: Readonly<Record<string, string | undefined>> = process.env,
) {
  return (
    env.EMORAPY_INTERVIEW_ANAM_VOICE === "1" &&
    env.EMORAPY_PRIVATE_ANAM_LIVE_MINT === "1" &&
    canPlayPersonalAvatar(headers, principal, env)
  );
}
