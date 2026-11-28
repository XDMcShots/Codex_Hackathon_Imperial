import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdtemp, readdir, readFile, realpath } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import {
  personalAvatarFixtureReply,
  personalAvatarFixtureSource,
} from "@/features/avatar-playback/personal-avatar-fixture";
import type { TodoSnapshot } from "@/server/domain/support-workspace/contracts";
import type {
  CommandEnvelope,
  QueryEnvelope,
} from "@/server/http/api-envelope";
import type { PrivateThreadReadModel } from "@/shared/contracts/private-conversation";

import {
  createPrivateRuntimeApplicationFixture,
  type PrivateRuntimeApplicationFixture,
} from "../../tests/e2e/support/private-runtime-application-fixture";
import { verifyProfileChatConnection } from "../../tests/e2e/support/private-runtime-profile-chat-check";
import { verifyTodoChatConnection } from "../../tests/e2e/support/private-runtime-todo-chat-check";
import { verifyWorkspaceChatConnection } from "../../tests/e2e/support/private-runtime-workspace-chat-check";
import { verifyCompanionChat } from "../../tests/e2e/support/private-runtime-companion-chat-check";
import { verifyPersonalChatTodoSave } from "../../tests/e2e/support/private-runtime-todo-save-check";

import {
  adaptiveInterviewEnvironment,
  qualifyAdaptiveInterview,
  verifyAdaptiveInterview,
} from "../../tests/e2e/support/personal-interview-check";

const projectRoot = fileURLToPath(new URL("../../", import.meta.url));
const baseEnvironment: NodeJS.ProcessEnv = {
  PATH: [dirname(process.execPath), process.env.PATH].join(":"),
  HOME: process.env.HOME,
  TMPDIR: process.env.TMPDIR,
  NODE_ENV: "test",
  NEXT_TELEMETRY_DISABLED: "1",
};
const { values } = parseArgs({
  options: {
    check: { type: "boolean" },
    "avatar-simulation": { type: "boolean" },
    "avatar-live": { type: "boolean" },
    "openai-live": { type: "boolean" },
    "chat-dictation": { type: "boolean" },
    "check-profile-chat": { type: "boolean" },
    "check-adaptive-interview": { type: "boolean" },
    "adaptive-interview": { type: "boolean" },
    "interview-voice": { type: "boolean" },
    "check-todo-chat": { type: "boolean" },
    "check-workspace-chat": { type: "boolean" },
    "check-companion-chat": { type: "boolean" },
    "check-save-todo-chat": { type: "boolean" },
  },
});
const checkAdaptiveInterview = values["check-adaptive-interview"];
const adaptiveInterview =
  checkAdaptiveInterview || values["adaptive-interview"];
const checkProfileChat = values["check-profile-chat"];
const checkTodoChat = values["check-todo-chat"];
const checkWorkspaceChat = values["check-workspace-chat"];
const checkCompanionChat = values["check-companion-chat"];
const checkSaveTodoChat = values["check-save-todo-chat"];
const focusedChecks = [checkAdaptiveInterview, checkProfileChat, checkTodoChat, checkWorkspaceChat, checkCompanionChat, checkSaveTodoChat].filter(
  Boolean,
);
assert(focusedChecks.length <= 1, "Choose one focused Chat check.");
assert(
  !values["adaptive-interview"] || (!values.check && focusedChecks.length === 0),
  "Choose the interactive Interview demo or one verification mode.",
);
assert(
  !(values["avatar-live"] && values["avatar-simulation"]) &&
    (!(values["avatar-live"] || values["avatar-simulation"]) ||
      (focusedChecks.length === 0 && !adaptiveInterview)),
  "Choose one Avatar mode with the ordinary Personal Chat fixture.",
);
const interviewVoice = Boolean(values["interview-voice"]);
assert(!interviewVoice || values["adaptive-interview"], "Use --interview-voice with --adaptive-interview.");
const useOpenAI = Boolean(values["openai-live"]);
const liveInterview = useOpenAI && values["adaptive-interview"];
assert(
  !values["chat-dictation"] || (useOpenAI && values["avatar-live"]),
  "Use --chat-dictation with --avatar-live --openai-live.",
);
assert(
  !useOpenAI || ((values["avatar-live"] || liveInterview) && !values.check),
  "Use --openai-live with --avatar-live or --adaptive-interview.",
);
const localOpenAI = useOpenAI
  ? {
      apiKey: process.env.OPENAI_API_KEY?.trim() ?? "",
      organization: process.env.OPENAI_ATTESTED_ORGANIZATION?.trim() ?? "",
      project: process.env.OPENAI_ATTESTED_PROJECT?.trim() ?? "",
    }
  : undefined;
assert(
  !localOpenAI || (localOpenAI.apiKey && localOpenAI.organization && localOpenAI.project),
  "The live prototype requires the approved OpenAI project credential and attestation.",
);
const liveApiKey = (values["avatar-live"] || interviewVoice)
  ? process.env.ANAM_AVATAR_PLAYBACK_DEV_API_KEY?.trim()
  : undefined;
assert(
  (!values["avatar-live"] && !interviewVoice) || liveApiKey,
  "The live Personal Chat fixture requires the Anam development credential.",
);

function docker(args: string[], password?: string) {
  return execFileSync("docker", args, {
    env: { ...baseEnvironment, POSTGRES_PASSWORD: password },
    encoding: "utf8",
    timeout: 20_000,
  }).trim();
}

async function availablePort() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert(address && typeof address !== "string");
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return address.port;
}

async function waitForPostgres(container: string) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const probe = spawnSync(
      "docker",
      [
        "exec",
        container,
        "pg_isready",
        "-h",
        "127.0.0.1",
        "-U",
        "emorapy",
        "-d",
        "emorapy_test",
      ],
      {
        env: baseEnvironment,
        stdio: "ignore",
        timeout: 2_000,
      },
    );
    if (probe.status === 0) return;
    await delay(250);
  }
  throw new Error("The prototype database did not become ready.");
}

async function verifyPersonalTurn(
  origin: string,
  fixture: PrivateRuntimeApplicationFixture,
  receipts: string,
) {
  async function request(path: string, init?: RequestInit) {
    return fetch(`${origin}${path}`, {
      signal: AbortSignal.timeout(60_000),
      redirect: "error",
      ...init,
    });
  }

  async function readSuccess<T>(response: Response): Promise<T> {
    assert.equal(
      response.status,
      200,
      `${new URL(response.url).pathname}: HTTP ${response.status}`,
    );
    return response.json();
  }

  async function signIn(key: "maya" | "daniel", expectedId: string) {
    const response = await request("/api/demo/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fictionalPrincipalKey: key }),
    });
    const session =
      await readSuccess<CommandEnvelope<{ id: string }>>(response);
    assert.equal(session.data.id, expectedId);
    const cookie = response.headers.getSetCookie()[0]?.split(";", 1)[0];
    assert(
      cookie && cookie.startsWith("emorapy_session="),
      "Expected a signed demo session cookie.",
    );
    return { Cookie: cookie, "X-Emorapy-Expected-Principal": expectedId };
  }

  const signedOutDashboard = await request("/dashboard", {
    redirect: "manual",
  });
  await signedOutDashboard.body?.cancel();
  assert.equal(signedOutDashboard.status, 307);
  assert.equal(signedOutDashboard.headers.get("Location"), "/start");

  const signInPage = await request("/start");
  assert.equal(signInPage.status, 200);
  assert.match(
    await signInPage.text(),
    /href="\/local\/session\?intent=sign-in&amp;next=dashboard"/u,
  );

  const demoPage = await request("/local/session?intent=sign-in&next=dashboard");
  assert.equal(demoPage.status, 200);
  assert.match(await demoPage.text(), />Open demo dashboard</u);

  const owner = await signIn("maya", fixture.owner.id);
  const signedInStart = await request("/start", {
    redirect: "manual",
    headers: owner,
  });
  if (signedInStart.status === 307) {
    assert.equal(signedInStart.headers.get("Location"), "/dashboard");
    await signedInStart.body?.cancel();
  } else {
    assert.equal(signedInStart.status, 200);
    assert.match(
      await signedInStart.text(),
      /<meta[^>]+http-equiv="refresh"[^>]+content="\d+;url=\/dashboard"/u,
    );
  }

  const dashboardPage = await request("/dashboard", { headers: owner });
  assert.equal(dashboardPage.status, 200);
  const dashboardHtml = await dashboardPage.text();
  for (const href of [
    "/private",
    "/todo",
    "/personal-memory",
    "/support-around-you",
    "/fun-facts",
  ]) {
    assert(
      dashboardHtml.includes(`href="${href}"`),
      `Missing dashboard link to ${href}`,
    );
  }

  const todoPath = "/api/support-workspace?view=todo";
  const todo = await readSuccess<QueryEnvelope<TodoSnapshot>>(
    await request(todoPath, { headers: owner }),
  );
  assert.deepEqual(todo.data, { items: [], revision: "missing" });

  const chatPage = await request("/private", { headers: owner });
  assert.equal(
    chatPage.status,
    200,
    "The verified session should reach Personal Chat.",
  );
  assert.match(await chatPage.text(), /href="\/dashboard"/u);
  const thread = await readSuccess<CommandEnvelope<PrivateThreadReadModel>>(
    await request("/api/private/threads", {
      method: "POST",
      headers: { ...owner, "Idempotency-Key": randomUUID() },
    }),
  );
  const threadId = thread.data.id;
  const threadPath = `/api/private/threads/${threadId}`;
  const text = personalAvatarFixtureSource;
  const source = await readSuccess<CommandEnvelope<{
    thread: PrivateThreadReadModel;
    messageId: string;
  }>>(
    await request(`${threadPath}/messages`, {
      method: "POST",
      headers: { ...owner, "Content-Type": "application/json" },
      body: JSON.stringify({
        text,
        clientMessageId: randomUUID(),
        expectedThreadVersion: thread.data.version,
      }),
    }),
  );
  const sourceMessageId = source.data.messageId;
  const availabilityPath = (
    snapshot: PrivateThreadReadModel,
    messageId: string,
    messageVersion: number,
  ) =>
    `${threadPath}/${values["avatar-live"] ? "avatar-playback" : "avatar-simulation"}?${new URLSearchParams({
      threadVersion: String(snapshot.version),
      segmentId: snapshot.currentContextSegmentId,
      messageId,
      messageVersion: String(messageVersion),
    })}`;
  const unpublishedSelection = availabilityPath(
    source.data.thread,
    sourceMessageId,
    1,
  );
  assert.equal(
    (await request(unpublishedSelection, { headers: owner })).status,
    404,
  );
  const runRequest = {
    method: "POST",
    body: JSON.stringify({ sourceMessageId, taskId: "AI-PRI-CONVERSE-001" }),
  };
  const runHeaders = {
    "Content-Type": "application/json",
    "Idempotency-Key": randomUUID(),
  };
  const run = await readSuccess<CommandEnvelope<PrivateThreadReadModel>>(
    await request(`${threadPath}/runs`, {
      ...runRequest,
      headers: { ...owner, ...runHeaders },
    }),
  );
  const runId = run.receipt.operationId;
  assert.equal(run.data.latestRun?.status, "validated");

  const { rows } = await fixture.connection.pool.query<{
    operation_state: string;
    publication_state: string;
    runtime_revision: string;
    policy_revision: string;
    receipt_id: string;
    output_message_id: string;
  }>(
    `select o.state as operation_state, o.runtime_revision, o.policy_revision,
            p.state as publication_state, p.receipt_id, p.output_message_id
       from private_runtime_operations o
       join private_runtime_publications p
         on p.fixture_namespace = o.fixture_namespace
        and p.owner_user_id = o.owner_user_id and p.thread_id = o.thread_id
        and p.run_id = o.operation_id and p.runtime_revision = o.runtime_revision
      where o.fixture_namespace = $1 and o.owner_user_id = $2
        and o.thread_id = $3 and o.source_message_id = $4 and o.operation_id = $5`,
    [
      fixture.fixtureNamespace,
      fixture.owner.id,
      threadId,
      sourceMessageId,
      runId,
    ],
  );
  assert.equal(
    rows.length,
    1,
    "Expected the persisted ECR operation and publication receipt.",
  );
  const [publication] = rows;
  assert(publication);
  assert.equal(publication.operation_state, "completed");
  assert.equal(publication.publication_state, "published");
  assert.equal(
    publication.runtime_revision,
    fixture.descriptor.runtimeRevision,
  );
  assert.equal(publication.policy_revision, fixture.descriptor.policyRevision);

  const reread = await readSuccess<QueryEnvelope<PrivateThreadReadModel>>(
    await request(threadPath, { headers: owner }),
  );
  const reply = reread.data.messages.find(
    (message) => message.id === publication.output_message_id,
  );
  assert.equal(reply?.authorType, "private_ai");
  assert.equal(
    reply?.content,
    personalAvatarFixtureReply,
  );
  assert(reply);

  const stranger = await signIn("daniel", fixture.nonOwner.id);
  const publishedSelection = availabilityPath(
    reread.data,
    reply.id,
    reply.version,
  );
  const avatarExpected =
    values["avatar-simulation"] || values["avatar-live"] ? 204 : 404;
  const availability = await request(publishedSelection, { headers: owner });
  assert.equal(availability.status, avatarExpected);
  assert.equal(availability.headers.get("cache-control"), "private, no-store");
  if (avatarExpected === 204) {
    for (const path of [
      availabilityPath(reread.data, sourceMessageId, 1),
      availabilityPath(
        { ...reread.data, version: reread.data.version - 1 },
        reply.id,
        reply.version,
      ),
      availabilityPath(
        { ...reread.data, currentContextSegmentId: randomUUID() },
        reply.id,
        reply.version,
      ),
      availabilityPath(reread.data, reply.id, reply.version + 1),
    ]) {
      assert.equal((await request(path, { headers: owner })).status, 404);
    }
    assert.equal(
      (await request(publishedSelection, { headers: stranger })).status,
      404,
    );
    assert.equal((await request(publishedSelection)).status, 401);
    if (values["avatar-live"]) {
      const playHeaders = { Origin: origin, "Sec-Fetch-Site": "same-origin" };
      assert.equal(
        (await request(publishedSelection, {
          method: "HEAD",
          headers: { ...owner, ...playHeaders },
        })).status,
        405,
      );
      const tryPOST = (path: string, headers: HeadersInit, body?: string) =>
        request(path, { method: "POST", headers, body: body ?? null });
      assert.equal((await tryPOST(publishedSelection, playHeaders)).status, 401);
      assert.equal(
        (await tryPOST(publishedSelection, { ...stranger, ...playHeaders })).status,
        404,
      );
      assert.equal((await tryPOST(publishedSelection, owner)).status, 403);
      assert.equal(
        (await tryPOST(publishedSelection, { ...owner, ...playHeaders }, "text")).status,
        403,
      );
      assert.equal(
        (await tryPOST(availabilityPath(reread.data, reply.id, reply.version + 1), {
          ...owner,
          ...playHeaders,
        })).status,
        404,
      );
      assert.equal(
        (await request(publishedSelection, {
          method: "PATCH",
          headers: { ...owner, ...playHeaders },
        })).status,
        404,
      );
    }
    if (values.check) {
      const revoked = await fixture.connection.pool.query(
        `update private_runtime_publications
            set state = 'revoked'
          where fixture_namespace = $1 and owner_user_id = $2
            and thread_id = $3 and receipt_id = $4 and state = 'published'`,
        [fixture.fixtureNamespace, fixture.owner.id, threadId, publication.receipt_id],
      );
      assert.equal(revoked.rowCount, 1);
      assert.equal(
        (await request(publishedSelection, { headers: owner })).status,
        404,
      );
      if (values["avatar-live"]) {
        assert.equal(
          (await request(publishedSelection, {
            method: "POST",
            headers: { ...owner, Origin: origin, "Sec-Fetch-Site": "same-origin" },
          })).status,
          404,
        );
      }
    }
  }
  const signedOut = await request(`${threadPath}/runs`, {
    ...runRequest,
    headers: runHeaders,
  });
  const foreignRead = await request(threadPath, { headers: stranger });
  const foreignRun = await request(`${threadPath}/runs`, {
    ...runRequest,
    headers: { ...stranger, ...runHeaders },
  });
  assert.equal(signedOut.status, 401);
  assert.equal(foreignRead.status, 404);
  assert.equal(foreignRun.status, 404);

  const taskTitle = "Fictional prototype check: water the desk plant";
  const updatedTodo = await readSuccess<QueryEnvelope<TodoSnapshot>>(
    await request(todoPath, {
      method: "POST",
      headers: {
        ...stranger,
        Origin: origin,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        operation: "add",
        revision: "missing",
        title: taskTitle,
      }),
    }),
  );
  assert.equal(updatedTodo.data.items.length, 1);
  assert.equal(updatedTodo.data.items[0]?.title, taskTitle);
  assert.equal(updatedTodo.data.items[0]?.completed, false);
  const rereadTodo = await readSuccess<QueryEnvelope<TodoSnapshot>>(
    await request(todoPath, { headers: stranger }),
  );
  assert.deepEqual(rereadTodo.data, updatedTodo.data);

  const providerKinds: string[] = [];
  for (const filename of await readdir(receipts)) {
    const lines = await readFile(join(receipts, filename), "utf8");
    for (const line of lines.trim().split("\n")) {
      const providerReceipt = JSON.parse(line) as {
        kind: "blocked" | "count" | "generation";
        reasonCode?: string;
        request?: { input: unknown };
      };
      if (providerReceipt.kind === "blocked") {
        throw new Error(
          `Unexpected fixture transport request: ${providerReceipt.reasonCode}`,
        );
      }
      assert(providerReceipt.request);
      assert(JSON.stringify(providerReceipt.request.input).includes(text));
      providerKinds.push(providerReceipt.kind);
    }
  }
  assert.deepEqual(providerKinds.sort(), ["count", "generation"]);

  console.log(
    JSON.stringify(
      {
        status: "pass",
        databaseMajor: fixture.databaseMajor,
        threadId,
        sourceMessageId,
        runId,
        publicationReceiptId: publication.receipt_id,
        outputMessageId: publication.output_message_id,
        runtimeRevision: publication.runtime_revision,
        operation: publication.operation_state,
        publication: publication.publication_state,
        provider: providerKinds,
        ...(values["avatar-live"]
          ? { avatarPlayback: availability.status }
          : { avatarSimulation: availability.status }),
        todoStorage: "verified",
        reply: reply.content,
        signedOut: signedOut.status,
        nonOwner: { read: foreignRead.status, run: foreignRun.status },
      },
      null,
      2,
    ),
  );
}

async function main() {
  assert.equal(
    process.versions.node.split(".")[0],
    "24",
    "Use Node 24 for the prototype.",
  );
  for (const name of [
    ".env",
    ".env.local",
    ".env.development",
    ".env.development.local",
  ]) {
    assert(
      !existsSync(join(projectRoot, name)),
      `Use an app directory without ${name} for the fictional prototype.`,
    );
  }
  const socket = docker([
    "context",
    "inspect",
    "--format",
    "{{.Endpoints.docker.Host}}",
  ]);
  assert(socket.startsWith("unix:///"), "Use a local Docker Unix socket.");
  const image = docker([
    "image",
    "inspect",
    "postgres:18-alpine",
    "--format",
    "{{.Id}}",
  ]);
  assert.match(image, /^sha256:[a-f0-9]{64}$/u);

  const port = await availablePort();
  // NextRequest normalizes loopback addresses to localhost for origin checks.
  const origin = `http://localhost:${port}`;
  const temporaryPath = tmpdir();
  assert(isAbsolute(temporaryPath), "Use an absolute temporary directory.");
  const temporaryDirectory = await realpath(temporaryPath);
  const repositoryRoot = await realpath(join(projectRoot, ".."));
  assert(
    temporaryDirectory !== repositoryRoot &&
      !temporaryDirectory.startsWith(`${repositoryRoot}${sep}`),
    "Use a temporary directory outside the repository for the prototype.",
  );
  const receipts = await mkdtemp(
    join(temporaryDirectory, "personal-chat-provider-"),
  );
  const name = `personal-chat-${randomUUID()}`;
  const password = randomBytes(24).toString("hex");
  const container = docker(
    [
      "run",
      "--detach",
      "--rm",
      "--pull=never",
      "--name",
      name,
      "--tmpfs",
      "/var/lib/postgresql",
      "--publish",
      "127.0.0.1::5432",
      "--env",
      "POSTGRES_PASSWORD",
      "--env",
      "POSTGRES_USER=emorapy",
      "--env",
      "POSTGRES_DB=emorapy_test",
      image,
    ],
    password,
  );

  let fixture: PrivateRuntimeApplicationFixture | undefined;
  let child: ReturnType<typeof spawn> | undefined;
  const shutdown = new AbortController();
  const stop = () => shutdown.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    assert.match(container, /^[a-f0-9]{64}$/u);
    const binding = docker(["port", container, "5432/tcp"]);
    const databasePort = binding.match(/^127\.0\.0\.1:(\d+)$/u)?.[1];
    assert(databasePort, "The prototype database must be loopback-only.");
    await waitForPostgres(container);
    const databaseEnvironment = {
      APP_ENV: "test",
      APP_BASE_URL: origin,
      LOG_LEVEL: "error",
      DATABASE_URL: `postgresql://emorapy:${password}@127.0.0.1:${databasePort}/emorapy_test`,
      DEMO_FIXTURE_NAMESPACE: name,
    };
    execFileSync(
      process.execPath,
      ["--import", "tsx", "scripts/database/migrate.ts"],
      {
        cwd: projectRoot,
        env: { ...baseEnvironment, ...databaseEnvironment },
        stdio: "inherit",
      },
    );
    Object.assign(process.env, databaseEnvironment);
    fixture = await createPrivateRuntimeApplicationFixture({
      appOrigin: origin,
      ...(localOpenAI ? { localOpenAI } : {}),
    });
    const liveInterviewEnvironment = liveInterview
      ? {
          NODE_ENV: "development",
          EMORAPY_PRIVATE_PROTOTYPE_MODE: "1",
          EMORAPY_PRIVATE_OPENAI_LIVE: "1",
          EMORAPY_ADAPTIVE_INTERVIEW_OPENAI_LIVE: "1",
          PERSONAL_CHAT_AVATAR_LIVE_PRINCIPAL_ID: fixture.owner.id,
        }
      : undefined;
    const interviewProfileDigest = adaptiveInterview && !checkAdaptiveInterview
      ? await qualifyAdaptiveInterview(
          fixture,
          liveInterviewEnvironment && {
            ...fixture.appEnvironment,
            ...liveInterviewEnvironment,
          },
        )
      : undefined;
    const preload = pathToFileURL(
      join(
        projectRoot,
        useOpenAI
          ? "scripts/runtime/personal-chat-openai-preload.mjs"
          : adaptiveInterview
            ? "tests/e2e/support/personal-interview-provider-preload.mjs"
            : "tests/e2e/support/private-runtime-provider-preload.mjs",
      ),
    );
    const supportWorkspaceRoot = await mkdtemp(
      join(temporaryDirectory, "personal-support-workspace-"),
    );
    await chmod(supportWorkspaceRoot, 0o700);
    child = spawn(
      process.execPath,
      [
        "node_modules/next/dist/bin/next",
        "dev",
        "--hostname",
        "127.0.0.1",
        "--port",
        String(port),
      ],
      {
        cwd: projectRoot,
        env: {
          ...baseEnvironment,
          ...fixture.appEnvironment,
          ...(liveInterviewEnvironment ??
            (adaptiveInterview ? adaptiveInterviewEnvironment : {})),
          ...(checkAdaptiveInterview
            ? { EMORAPY_PRIVATE_INTERVIEW_JOURNEY_ASSERTIONS: "1" }
            : {}),
          SUPPORT_WORKSPACE_ROOT: supportWorkspaceRoot,
          NODE_ENV: "development",
          // Next's development advisory check is skipped in offline checks.
          CI: "1",
          ...(process.env.NEXT_FONT_GOOGLE_MOCKED_RESPONSES
            ? { NEXT_FONT_GOOGLE_MOCKED_RESPONSES: process.env.NEXT_FONT_GOOGLE_MOCKED_RESPONSES }
            : {}),
          NODE_OPTIONS: `--import=${preload.href}`,
          EMORAPY_PRIVATE_PROTOTYPE_MODE: "1",
          ...(useOpenAI
            ? { EMORAPY_PRIVATE_OPENAI_LIVE: "1" }
            : { EMORAPY_PRIVATE_BROWSER_PROVIDER_PRELOAD: "1" }),
          ...(values["chat-dictation"] ? { EMORAPY_PRIVATE_DICTATION: "1" } : {}),
          EMORAPY_PRIVATE_BROWSER_RECEIPT_DIR: receipts,
          ...(interviewVoice ? { EMORAPY_INTERVIEW_ANAM_VOICE: "1" } : {}),
          ...(values["avatar-simulation"]
            ? { PERSONAL_CHAT_AVATAR_SIMULATION_PRINCIPAL_ID: fixture.owner.id }
            : {}),
          ...(liveApiKey
            ? {
                PERSONAL_CHAT_AVATAR_LIVE_PRINCIPAL_ID: fixture.owner.id,
                ANAM_AVATAR_PLAYBACK_DEV_API_KEY: liveApiKey,
                ...(!values.check ? { EMORAPY_PRIVATE_ANAM_LIVE_MINT: "1" } : {}),
              }
            : {}),
          ...(checkProfileChat ? { EMORAPY_PRIVATE_PROFILE_CHAT_CHECK: "1" } : {}),
          ...(checkTodoChat ? { EMORAPY_PRIVATE_TODO_CHAT_CHECK: "1" } : {}),
          ...(checkWorkspaceChat
            ? { EMORAPY_PRIVATE_WORKSPACE_CHAT_CHECK: "1" }
            : {}),
          ...(checkCompanionChat ? { EMORAPY_PRIVATE_COMPANION_CHAT_CHECK: "1" } : {}),
          ...(checkSaveTodoChat ? { EMORAPY_PRIVATE_SAVE_TODO_CHAT_CHECK: "1" } : {}),
        },
        stdio: ["ignore", "inherit", "inherit"],
      },
    );
    const childExit = new Promise<number | null>((resolve, reject) => {
      child?.once("error", reject).once("exit", resolve);
    });
    const ready = async () => {
      const deadline = Date.now() + 90_000;
      while (Date.now() < deadline && !shutdown.signal.aborted) {
        try {
          const response = await fetch(`${origin}/api/ready`, {
            signal: AbortSignal.timeout(2_000),
          });
          await response.body?.cancel();
          if (response.ok) return;
        } catch {
          // Only the local Next process is polled while it compiles the route.
        }
        await delay(250);
      }
      throw new Error("The prototype application did not become ready.");
    };
    await Promise.race([
      ready(),
      childExit.then(() => {
        throw new Error("Next exited before readiness.");
      }),
    ]);
    if (useOpenAI) {
      assert(localOpenAI && (liveApiKey || liveInterview));
      console.log(JSON.stringify({
        provider: "openai",
        scope: "local-fictional-only",
        databaseMajor: fixture.databaseMajor,
        runtimeRevision: fixture.descriptor.runtimeRevision,
        policyRevision: fixture.descriptor.policyRevision,
        fixtureNamespace: fixture.fixtureNamespace,
        profileDigests: {
          reply: fixture.descriptor.providerProfiles.reply.digest,
          summary: fixture.descriptor.providerProfiles.summary.digest,
          ...(interviewProfileDigest ? { interview: interviewProfileDigest } : {}),
        },
        transportReceipts: receipts,
      }));
    } else if (checkAdaptiveInterview) {
      await verifyAdaptiveInterview(origin, fixture, receipts);
    } else if (checkProfileChat) {
      await verifyProfileChatConnection(origin, fixture, receipts);
    } else if (checkTodoChat) {
      await verifyTodoChatConnection(origin, fixture, receipts);
    } else if (checkWorkspaceChat) {
      await verifyWorkspaceChatConnection(origin, fixture, receipts);
    } else if (checkCompanionChat) {
      await verifyCompanionChat(origin, fixture, receipts);
    } else if (checkSaveTodoChat) {
      await verifyPersonalChatTodoSave(origin, fixture);
    } else if (
      !adaptiveInterview &&
      (!values["avatar-live"] || values.check)
    ) {
      await verifyPersonalTurn(origin, fixture, receipts);
    }
    if (!values.check && !focusedChecks.length && !shutdown.signal.aborted) {
      console.log(
        `Personal Chat${adaptiveInterview ? " and Interview" : ""} prototype (${useOpenAI ? "live OpenAI" : "synthetic model"}): ${origin}/start · fictional accounts and replies only · Ctrl+C to stop`,
      );
      await Promise.race([
        childExit.then(() => {
          throw new Error("The prototype application exited.");
        }),
        new Promise<void>((resolve) =>
          shutdown.signal.addEventListener("abort", () => resolve(), {
            once: true,
          }),
        ),
      ]);
    }
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    if (child?.exitCode === null && child.signalCode === null) {
      const exited = new Promise<void>((resolve) =>
        child?.once("exit", () => resolve()),
      );
      child.kill("SIGTERM");
      await Promise.race([exited, delay(5_000, undefined, { ref: false })]);
    }
    try {
      await fixture?.close();
    } finally {
      docker(["stop", container]);
    }
  }
}

main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : "The Personal prototype failed.",
  );
  process.exitCode = 1;
});
