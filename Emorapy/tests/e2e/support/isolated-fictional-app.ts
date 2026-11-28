import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { expect, test as base } from "@playwright/test";
import { attestTestDatabaseTarget } from "../../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { createDatabaseConnection } from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import { setSharedAiSourceTimeControlUsing } from "@/server/domain/room/shared-ai-source-time-authority";

export const test = base.extend<{
  isolatedFixture: { origin: string; databaseUrl: string; namespace: string };
  isolatedSharedFixedPreferencesPolicy: string | undefined;
}>({
  isolatedSharedFixedPreferencesPolicy: [undefined, { option: true }],
  baseURL: async ({ isolatedFixture }, run) => {
    await run(isolatedFixture.origin);
  },
  async isolatedFixture({ isolatedSharedFixedPreferencesPolicy }, run) {
    const environment = parseTestDatabaseEnvironment(process.env);
    const databaseUrl = environment.DATABASE_URL;
    await attestTestDatabaseTarget(databaseUrl);

    const namespace = `ci-fixture-${randomUUID()}`;
    const connection = createDatabaseConnection(environment);
    try {
      await seedFictionalPrincipals(connection.database, namespace);
      await setSharedAiSourceTimeControlUsing(connection.database, namespace, {
        executionState: "enforced",
        now: new Date(),
      });
    } finally {
      await connection.close();
    }

    const reservation = createServer();
    reservation.listen(0, "127.0.0.1");
    await once(reservation, "listening");
    const address = reservation.address();
    await new Promise<void>((resolve, reject) => {
      reservation.close((error) => (error ? reject(error) : resolve()));
    });
    if (!address || typeof address === "string") {
      throw new Error("Could not reserve a loopback application port.");
    }

    const origin = `http://127.0.0.1:${address.port}`;
    const child = spawn(
      process.execPath,
      [
        "node_modules/next/dist/bin/next",
        "start",
        "--hostname",
        "127.0.0.1",
        "--port",
        String(address.port),
      ],
      {
        env: {
          NODE_ENV: "production",
          NEXT_TELEMETRY_DISABLED: "1",
          APP_ENV: "test",
          APP_BASE_URL: origin,
          LOG_LEVEL: "warn",
          DATABASE_URL: databaseUrl,
          DEMO_FIXTURE_NAMESPACE: namespace,
          SESSION_SIGNING_SECRET: process.env.SESSION_SIGNING_SECRET,
          AUTH_PROVIDER: "demo",
          MODEL_PROVIDER: "fake",
          REPAIR_PLAN_CO_DESIGN_V1: process.env.REPAIR_PLAN_CO_DESIGN_V1,
          CTX_PRIVATE_LIFECYCLE_V1_ENABLED: "true",
          CTX_SHARED_AI_SOURCE_TIME_MODE: "enforced",
          ...(isolatedSharedFixedPreferencesPolicy === undefined
            ? {}
            : {
                SHARED_CONVERSATION_RUNTIME_MODE: "ecr_v1",
                SHARED_CONVERSATION_RUNTIME_ROOMS_JSON: JSON.stringify({
                  mode: "namespace",
                }),
                SHARED_CONVERSATION_RUNTIME_POLICY_JSON:
                  isolatedSharedFixedPreferencesPolicy,
              }),
        },
        stdio: "ignore",
      },
    );
    try {
      await once(child, "spawn");
      await expect
        .poll(
          async () => {
            if (child.exitCode !== null || child.signalCode !== null)
              return false;
            return fetch(`${origin}/api/health`, {
              signal: AbortSignal.timeout(1_000),
            }).then(
              (response) => response.ok,
              () => false,
            );
          },
          { timeout: 15_000 },
        )
        .toBe(true);
      await run({ origin, databaseUrl, namespace });
    } finally {
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        const exited = once(child, "exit");
        child.kill("SIGTERM");
        const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
        try {
          await exited;
        } finally {
          clearTimeout(timer);
        }
      }
    }
  },
});
