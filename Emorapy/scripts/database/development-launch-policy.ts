import { createHash, X509Certificate } from "node:crypto";
import { parseEnv } from "node:util";

export const developmentProfile = Object.freeze({
  host: "caboose.proxy.rlwy.net",
  port: 33125,
  database: "emorapy_development",
  role: "emorapy_development_runtime",
  keychainService:
    "com.emorapy.development.4352a989-c620-4698-bd6e-bd80c4c0681e",
  namespace: "env001-c2-local-20260918",
  caSha256: "672029f2e536cc650df3925f79d3732ed5074b3679a048569db6d1bd16e1d885",
});

export function parseDevelopmentArguments(args: readonly string[]) {
  if (args.length === 0) return { port: 3000, checkOnly: false };
  if (args.length === 1 && args[0] === "--check") {
    return { port: 3000, checkOnly: true };
  }
  if (args.length === 2 && args[0] === "--port" && typeof args[1] === "string" && /^\d+$/.test(args[1])) {
    const port = Number(args[1]);
    if (port >= 1024 && port <= 65535) return { port, checkOnly: false };
  }
  throw new Error("Use no arguments, --check, or --port 1024..65535.");
}

export function developmentLaunchEnvironment(input: {
  defaults: string;
  dotenvSources: readonly string[];
  parent: Readonly<Record<string, string | undefined>>;
  password: string;
  sessionSecret: string;
  ca: string;
  port: number;
  now?: number;
}): NodeJS.ProcessEnv {
  const cert = new X509Certificate(input.ca);
  const now = input.now ?? Date.now();
  if (
    !cert.ca ||
    createHash("sha256").update(cert.raw).digest("hex") !== developmentProfile.caSha256 ||
    now < Date.parse(cert.validFrom) || now >= Date.parse(cert.validTo) ||
    input.password.length < 32 || input.sessionSecret.length < 32 ||
    !Number.isInteger(input.port) || input.port < 1024 || input.port > 65535
  ) throw new Error("Development identity or credential preflight failed.");

  const masks: Record<string, string> = {};
  for (const contents of input.dotenvSources) {
    for (const key of Object.keys(parseEnv(contents))) masks[key] = "";
  }
  const url = new URL(`postgresql://${developmentProfile.role}@${developmentProfile.host}:${developmentProfile.port}/${developmentProfile.database}`);
  url.password = input.password;
  return {
    ...masks,
    ...parseEnv(input.defaults),
    PATH: input.parent.PATH,
    TMPDIR: input.parent.TMPDIR,
    LANG: input.parent.LANG,
    TERM: input.parent.TERM,
    NODE_ENV: "development",
    NODE_OPTIONS: "",
    NODE_EXTRA_CA_CERTS: "",
    NODE_TLS_REJECT_UNAUTHORIZED: "1",
    NEXT_TELEMETRY_DISABLED: "1",
    APP_ENV: "local",
    APP_BASE_URL: `http://127.0.0.1:${input.port}`,
    LOG_LEVEL: "error",
    DATABASE_TARGET: "development",
    DATABASE_URL: url.toString(),
    DATABASE_CA_CERT: cert.toString(),
    MIGRATION_DATABASE_URL: "",
    ADMIN_DATABASE_URL: "",
    DEMO_FIXTURE_NAMESPACE: developmentProfile.namespace,
    AUTH_PROVIDER: "demo",
    SESSION_SIGNING_SECRET: input.sessionSecret,
    MODEL_PROVIDER: "fake",
    OPENAI_API_KEY: "",
    ANTHROPIC_API_KEY: "",
    CLERK_SECRET_KEY: "",
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "",
    RUNTIME_BUDGET_PROFILE: "disabled",
    REPAIR_PLAN_CO_DESIGN_V1: "disabled",
    CTX_PRIVATE_LIFECYCLE_V1_ENABLED: "true",
    CTX_SHARED_AI_SOURCE_TIME_MODE: "disabled",
    CTX_MODEL_INPUT_VNEXT_MODE: "disabled",
  };
}
