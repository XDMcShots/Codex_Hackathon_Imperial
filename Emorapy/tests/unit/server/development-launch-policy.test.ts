import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  developmentLaunchEnvironment,
  developmentProfile,
  parseDevelopmentArguments,
} from "../../../scripts/database/development-launch-policy";

const ca = readFileSync(
  new URL("../../../scripts/database/development-ca.pem", import.meta.url),
  "utf8",
);
const input = {
  defaults: readFileSync(
    new URL("../../../.env.example", import.meta.url),
    "utf8",
  ),
  dotenvSources: ['OPENAI_API_KEY=do-not-inherit\nCUSTOM_SECRET="private"'],
  parent: {
    PATH: "/usr/bin",
    DATABASE_URL: "production",
    NODE_OPTIONS: "unsafe",
    RAILWAY_TOKEN: "private",
  },
  password: "synthetic-runtime-credential-not-real-12345",
  sessionSecret: "synthetic-session-credential-not-real-12345",
  ca,
  port: 3000,
  now: Date.parse("2026-09-18"),
};

describe("daily Development launch boundary", () => {
  it("uses the local entry without the inherited Keychain launcher", () => {
    const manifest = JSON.parse(
      readFileSync(new URL("../../../package.json", import.meta.url), "utf8"),
    );
    expect(manifest.scripts.dev).toBe("next dev --turbopack");
    expect(manifest.scripts["dev:remote"]).toBeUndefined();
    expect(
      existsSync(
        new URL(
          "../../../scripts/database/start-development.ts",
          import.meta.url,
        ),
      ),
    ).toBe(false);
  });
  it("uses only the approved runtime, fake provider, and pinned CA", () => {
    const env = developmentLaunchEnvironment(input);
    const url = new URL(env.DATABASE_URL!);
    expect(url.hostname).toBe(developmentProfile.host);
    expect(url.username).toBe(developmentProfile.role);
    expect(url.password).toBe(input.password);
    expect(env).toMatchObject({
      APP_ENV: "local",
      DATABASE_TARGET: "development",
      AUTH_PROVIDER: "demo",
      MODEL_PROVIDER: "fake",
      APP_BASE_URL: "http://127.0.0.1:3000",
      OPENAI_API_KEY: "",
      CUSTOM_SECRET: "",
      MIGRATION_DATABASE_URL: "",
      ADMIN_DATABASE_URL: "",
      NODE_OPTIONS: "",
      NODE_TLS_REJECT_UNAUTHORIZED: "1",
    });
    expect(env.RAILWAY_TOKEN).toBeUndefined();
  });
  it("keeps the namespace but uses the new per-launch session secret", () => {
    expect(
      developmentLaunchEnvironment({
        ...input,
        sessionSecret: "another-synthetic-session-value-123456789",
      }),
    ).toMatchObject({
      DEMO_FIXTURE_NAMESPACE: developmentProfile.namespace,
      SESSION_SIGNING_SECRET: "another-synthetic-session-value-123456789",
    });
  });
  it.each([
    { now: Date.parse("2030-01-01") },
    { now: 0 },
    { password: "short" },
    { sessionSecret: "short" },
    { port: 0 },
    { ca: "invalid" },
  ])("rejects invalid identity or credential input %#", (override) => {
    expect(() =>
      developmentLaunchEnvironment({ ...input, ...override }),
    ).toThrow();
  });
  it.each([[], ["--check"], ["--port", "3100"]].map((args) => ({ args })))(
    "accepts a bounded invocation %j",
    ({ args }) => {
      expect(() => parseDevelopmentArguments(args)).not.toThrow();
    },
  );
  it.each(
    [
      ["--hostname", "0.0.0.0"],
      ["--port", "0"],
      ["--port", "65536"],
      ["--port", "3e3"],
      ["--seed"],
      ["--check", "--port", "3000"],
    ].map((args) => ({ args })),
  )("rejects extra authority %j", ({ args }) => {
    expect(() => parseDevelopmentArguments(args)).toThrow();
  });
});
