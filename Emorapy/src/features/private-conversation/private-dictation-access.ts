import { canRunLocalOpenAIPersonalTurn } from "@/features/avatar-playback/personal-simulation-access";
import type { CurrentPrincipal } from "@/server/auth/current-principal-contract";

type Environment = Readonly<Record<string, string | undefined>>;

export function localPrivateDictationConfigured(env: Environment = process.env) {
  return (
    env.EMORAPY_PRIVATE_DICTATION === "1" &&
    env.MODEL_PROVIDER === "openai" &&
    Boolean(
      env.OPENAI_API_KEY?.trim() &&
        env.OPENAI_ATTESTED_ORGANIZATION?.trim() &&
        env.OPENAI_ATTESTED_PROJECT?.trim(),
    )
  );
}

export function canDictatePrivateDraft(
  headers: Headers,
  principal: CurrentPrincipal,
  env: Environment = process.env,
) {
  return (
    localPrivateDictationConfigured(env) &&
    canRunLocalOpenAIPersonalTurn(headers, principal, env) &&
    [null, "http"].includes(headers.get("x-forwarded-proto"))
  );
}
