import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { createDatabaseConnection } from "../../src/server/data/database";
import { seedFictionalPrincipals } from "../../src/server/data/fixtures/fictional-principals";
import { attestTestDatabaseTarget } from "./postgresql-major-attestation";

let phase = "configuration";

async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
  try {
    await exited;
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const environment = parseTestDatabaseEnvironment(process.env);
  assert.ok(
    process.env.SESSION_SIGNING_SECRET &&
      process.env.SESSION_SIGNING_SECRET.length >= 32,
  );
  await attestTestDatabaseTarget(environment.DATABASE_URL);
  const reserve = createServer();
  reserve.listen(0, "127.0.0.1");
  await once(reserve, "listening");
  const address = reserve.address();
  assert.ok(address && typeof address !== "string");
  const port = address.port;
  await new Promise<void>((resolve, reject) =>
    reserve.close((error) => (error ? reject(error) : resolve())),
  );
  const origin = `http://127.0.0.1:${port}`;
  const namespace = `env002-restart-${randomUUID()}`;
  // A unique isolated Test namespace is seeded once, before either app process.
  // The persistent Development and Production databases are never admitted.
  const connection = createDatabaseConnection(environment);
  try {
    await seedFictionalPrincipals(connection.database, namespace);
  } finally {
    await connection.close();
  }
  const childEnvironment = {
    ...process.env,
    APP_ENV: "test",
    APP_BASE_URL: origin,
    DEMO_FIXTURE_NAMESPACE: namespace,
    AUTH_PROVIDER: "demo",
    MODEL_PROVIDER: "fake",
    OPENAI_API_KEY: "",
    ANTHROPIC_API_KEY: "",
    CLERK_SECRET_KEY: "",
    RUNTIME_BUDGET_PROFILE: "disabled",
    REPAIR_PLAN_CO_DESIGN_V1: "disabled",
    CTX_PRIVATE_LIFECYCLE_V1_ENABLED: "true",
    CTX_SHARED_AI_SOURCE_TIME_MODE: "enforced",
    ADMIN_DATABASE_URL: "",
    MIGRATION_DATABASE_URL: "",
    LOG_LEVEL: "error",
  };
  async function request(
    path: string,
    cookie = "",
    body?: unknown,
    method = body === undefined ? "GET" : "POST",
  ) {
    return fetch(origin + path, {
      method,
      headers: {
        cookie,
        origin,
        "Content-Type": "application/json",
        "Idempotency-Key": randomUUID(),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(5_000),
      redirect: "manual",
    });
  }
  let child: ChildProcess | undefined;
  async function start() {
    child = spawn(
      process.execPath,
      [
        "node_modules/next/dist/bin/next",
        "start",
        "--hostname",
        "127.0.0.1",
        "--port",
        String(port),
      ],
      {
        env: childEnvironment,
        stdio: "ignore",
      },
    );
    for (let attempt = 0; attempt < 60; attempt++) {
      assert.equal(child.exitCode, null, "Application exited during startup");
      try {
        if ((await request("/api/ready")).status === 200) return child.pid;
      } catch {
        /* Bounded readiness wait for this child only. */
      }
      await delay(250);
    }
    throw new Error("Application readiness timed out");
  }
  try {
    phase = "first-start";
    const firstPid = await start();
    phase = "create-session-and-message";
    async function signIn(fictionalPrincipalKey: string) {
      const response = await request("/api/demo/session", "", {
        fictionalPrincipalKey,
      });
      assert.equal(response.status, 200);
      const cookie = response.headers.get("set-cookie")?.split(";")[0];
      assert.ok(cookie);
      return cookie;
    }
    const maya = await signIn("maya");
    const daniel = await signIn("daniel");
    const created = await request(
      "/api/private/threads",
      maya,
      undefined,
      "POST",
    );
    assert.equal(created.status, 200);
    const { data: thread } = await created.json();
    const marker = `ENV002_RESTART_${randomUUID()}`;
    const write = await request(
      `/api/private/threads/${thread.id}/messages`,
      maya,
      {
        text: marker,
        clientMessageId: randomUUID(),
        expectedThreadVersion: thread.version,
      },
    );
    assert.equal(write.status, 200);
    phase = "restart";
    await stop(child!);
    const secondPid = await start();
    assert.notEqual(firstPid, secondPid);
    phase = "readback-and-isolation";
    const readback = await request(`/api/private/threads/${thread.id}`, maya);
    assert.equal(readback.status, 200);
    assert.ok(JSON.stringify(await readback.json()).includes(marker));
    assert.equal(
      (await request(`/api/private/threads/${thread.id}`, daniel)).status,
      404,
    );
    const revoked = await request("/api/session", maya, undefined, "DELETE");
    assert.equal(revoked.status, 200);
    assert.equal(
      (await request(`/api/private/threads/${thread.id}`, maya)).status,
      401,
    );
    process.stdout.write(
      '{"event":"application_restart_persistence_passed","profile":"isolated_test"}\n',
    );
  } finally {
    if (child) await stop(child);
  }
}

main().catch(() => {
  process.stderr.write(
    JSON.stringify({ event: "application_restart_persistence_failed", phase }) +
      "\n",
  );
  process.exitCode = 1;
});
