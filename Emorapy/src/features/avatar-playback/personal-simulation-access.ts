import type { CurrentPrincipal } from "@/server/auth/current-principal-contract";

const loopback = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

export function canSimulatePersonalReply(
  headers: Headers,
  principal: CurrentPrincipal,
  env: Readonly<Record<string, string | undefined>> = process.env,
) {
  const host = headers.get("host");
  const forwardedHost = headers.get("x-forwarded-host");
  const forwardedFor = headers.get("x-forwarded-for");
  return (
    env.NODE_ENV === "development" &&
    env.APP_ENV === "test" &&
    env.AUTH_PROVIDER === "demo" &&
    env.PRIVATE_CONVERSATION_RUNTIME_MODE === "ecr_v1" &&
    env.EMORAPY_PRIVATE_PROTOTYPE_MODE === "1" &&
    env.EMORAPY_PRIVATE_BROWSER_PROVIDER_PRELOAD === "1" &&
    env.PERSONAL_CHAT_AVATAR_SIMULATION_PRINCIPAL_ID === principal.id &&
    principal.authProvider === "demo" &&
    principal.fictional &&
    host !== null &&
    /^(localhost|127\.0\.0\.1):\d{1,5}$/u.test(host) &&
    env.APP_BASE_URL === `http://${host}` &&
    (forwardedHost === null || forwardedHost === host) &&
    (forwardedFor === null ||
      forwardedFor.split(",").every((ip) => loopback.has(ip.trim())))
  );
}
