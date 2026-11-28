import {
  spawn,
  type ChildProcess,
  type ChildProcessByStdio,
} from "node:child_process";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

import {
  chromium,
  expect,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test";

import { signOut } from "./support/account-menu";
import { startSession } from "./support/active-room";
import type { PrivateRuntimeApplicationFixture } from "./support/private-runtime-application-fixture";
import { createPrivateRuntimeApplicationFixture } from "./support/private-runtime-application-fixture";

type JsonRecord = Record<string, unknown>;
type ProviderKind = "blocked" | "count" | "generation";
type ProviderReceipt = Readonly<{
  kind: ProviderKind;
  pid: number;
  ordinal: number;
  reasonCode?: string;
  estimatedTokens?: number;
  inputDigest?: string;
  request?: JsonRecord;
}>;
type ChildOutput = {
  stdout: Buffer[];
  stderr: Buffer[];
  stdoutBytes: number;
  stderrBytes: number;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
};
type ManagedNextChild = Readonly<{
  child: ChildProcessByStdio<null, Readable, Readable>;
  output: ChildOutput;
  startupFailure: Promise<Error>;
}>;
type ChildStop = Readonly<{
  sentSignals: readonly NodeJS.Signals[];
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  exited: boolean;
}>;
type PostedMessage = Readonly<{ messageId: string; runId: string }>;

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const frozenBuildRoot = "/private/tmp/ecr-shared-projected-next-q6uav9is";
const frozenBuildId = "orH6JvyZ1EmrilomsUuKx";
const firstHumanText =
  "MAYA_PERSONAL_C1_FIRST: I prefer a quiet Saturday walk and one small plan.";
const secondHumanText =
  "MAYA_PERSONAL_C1_SECOND: Continue from my Saturday plan and keep the reply concise.";
const thirdHumanText =
  "MAYA_PERSONAL_C2_THIRD: For this current conversation only, help me choose one next step.";
const replyTexts = [
  "Synthetic Personal reply one: I will keep the plan simple and practical.",
  "Synthetic Personal reply two: I will carry forward the earlier details and your approved preference.",
  "Synthetic Personal reply three: I will focus on the current conversation only.",
] as const;

function recordOf(value: unknown): JsonRecord | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Expected ${label}.`);
  }
  return value;
}

function parseCommand(value: unknown) {
  const envelope = recordOf(value);
  const data = recordOf(envelope?.data);
  const receipt = recordOf(envelope?.receipt);
  if (!data || !receipt)
    throw new Error("Private command response was malformed.");
  return { data, receipt };
}

function privateMessagePath(threadId: string): string {
  return `/api/private/threads/${threadId}/messages`;
}

function privateRunPath(threadId: string): string {
  return `/api/private/threads/${threadId}/runs`;
}

async function availablePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    server.listen(0, "127.0.0.1", () => resolvePromise());
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Could not allocate the loopback application port.");
  }
  await new Promise<void>((resolvePromise, rejectPromise) => {
    server.close((error) => (error ? rejectPromise(error) : resolvePromise()));
  });
  return address.port;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolvePromise) =>
    setTimeout(resolvePromise, milliseconds),
  );
}

async function waitForReady(
  child: ChildProcess,
  origin: string,
): Promise<void> {
  const deadline = Date.now() + 90_000;
  let latestStatus: number | null = null;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error("Next child exited before readiness.");
    }
    try {
      const response = await fetch(`${origin}/api/ready`, {
        signal: AbortSignal.timeout(2_000),
      });
      latestStatus = response.status;
      await response.body?.cancel();
      if (response.status === 200) return;
    } catch {
      // Poll only the bounded loopback readiness endpoint.
    }
    await delay(250);
  }
  throw new Error(
    `Next child readiness timed out (${latestStatus ?? "no response"}).`,
  );
}

function startNextChild(input: {
  buildRoot: string;
  nextEntrypoint: string;
  preloadPath: string;
  port: number;
  environment: NodeJS.ProcessEnv;
}): ManagedNextChild {
  const child: ChildProcessByStdio<null, Readable, Readable> = spawn(
    process.execPath,
    [
      "--import",
      input.preloadPath,
      input.nextEntrypoint,
      "start",
      "--hostname",
      "127.0.0.1",
      "--port",
      String(input.port),
    ],
    {
      cwd: input.buildRoot,
      env: input.environment,
      stdio: ["ignore", "pipe", "pipe"] as const,
    },
  );
  const output: ChildOutput = {
    stdout: [],
    stderr: [],
    stdoutBytes: 0,
    stderrBytes: 0,
    stdoutTruncated: false,
    stderrTruncated: false,
  };
  const limitBytes = 1_000_000;
  const capture = (stream: "stdout" | "stderr", chunk: Buffer | string) => {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    const prior = output[`${stream}Bytes`];
    const available = Math.max(0, limitBytes - prior);
    if (available > 0) output[stream].push(bytes.subarray(0, available));
    output[`${stream}Bytes`] = prior + bytes.byteLength;
    if (bytes.byteLength > available) output[`${stream}Truncated`] = true;
  };
  child.stdout?.on("data", (chunk: Buffer | string) =>
    capture("stdout", chunk),
  );
  child.stderr?.on("data", (chunk: Buffer | string) =>
    capture("stderr", chunk),
  );
  const startupFailure = new Promise<Error>((_resolve, reject) =>
    child.once("error", reject),
  );
  return { child, output, startupFailure };
}

async function stopChild(child: ChildProcess): Promise<ChildStop> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return {
      sentSignals: [],
      exitCode: child.exitCode,
      signal: child.signalCode,
      exited: true,
    };
  }
  const exited = new Promise<void>((resolvePromise) => {
    child.once("exit", () => resolvePromise());
  });
  const sentSignals: NodeJS.Signals[] = [];
  child.kill("SIGTERM");
  sentSignals.push("SIGTERM");
  await Promise.race([exited, delay(5_000)]);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    sentSignals.push("SIGKILL");
    await Promise.race([exited, delay(2_000)]);
  }
  return {
    sentSignals,
    exitCode: child.exitCode,
    signal: child.signalCode,
    exited: child.exitCode !== null || child.signalCode !== null,
  };
}

function redact(value: string, secrets: readonly string[]): string {
  let safe = value.replace(
    /postgres(?:ql)?:\/\/[^\s"'<>]+/giu,
    "[DATABASE_URL]",
  );
  for (const secret of secrets) {
    if (secret.length > 0) safe = safe.replaceAll(secret, "[REDACTED]");
  }
  return safe
    .replace(
      /(authorization\s*[:=]\s*)(?:bearer\s+)?[^\s,;]+/giu,
      "$1[REDACTED]",
    )
    .replace(/((?:set-)?cookie\s*[:=]\s*)[^\r\n]+/giu, "$1[REDACTED]")
    .replace(
      /((?:api[_-]?key|session[_-]?signing[_-]?secret|safety[_-]?identifier[_-]?secret)\s*[:=]\s*)[^\s,;]+/giu,
      "$1[REDACTED]",
    );
}

function firstActionableFailureLine(
  error: unknown,
  secrets: readonly string[],
): string | null {
  if (!(error instanceof Error)) return null;
  const lines = error.message.split(/\r?\n/u);
  const callLogIndex = lines.findIndex((line) => line.trim() === "Call log:");
  const callLogLines = lines.slice(callLogIndex >= 0 ? callLogIndex + 1 : 0);
  const line =
    callLogLines.find((candidate) =>
      /^\s*-\s*(?:waiting for|locator|click|navigating)/iu.test(candidate),
    ) ??
    lines.find((candidate) =>
      /locator\.(?:click|fill|goto|waitFor)/iu.test(candidate),
    ) ??
    null;
  return line ? redact(line, secrets).slice(0, 400) : null;
}

function boundedAssertionDetail(
  error: unknown,
  secrets: readonly string[],
): string | null {
  if (!(error instanceof Error)) return null;
  const lines = error.message.replace(/\u001b\[[0-9;]*m/gu, "").split(/\r?\n/u);
  const diffStart = lines.findIndex((line) =>
    /(?:^\s*[-+]\s*(?:Expected|Received)|^\s*(?:Expected|Received):)/u.test(
      line,
    ),
  );
  if (diffStart < 0) return null;
  const detail = lines
    .slice(diffStart, diffStart + 12)
    .map((line) => redact(line, secrets))
    .join("\n");
  return detail.length > 1_600 ? `${detail.slice(0, 1_597)}...` : detail;
}

async function writeChildLog(
  managed: ManagedNextChild,
  path: string,
  secrets: readonly string[],
): Promise<void> {
  const content = [
    "[stdout]",
    Buffer.concat(managed.output.stdout).toString("utf8"),
    managed.output.stdoutTruncated ? "[stdout truncated]" : "",
    "[stderr]",
    Buffer.concat(managed.output.stderr).toString("utf8"),
    managed.output.stderrTruncated ? "[stderr truncated]" : "",
  ].join("\n");
  await writeFile(path, redact(content, secrets), {
    encoding: "utf8",
    mode: 0o600,
  });
}

async function readProviderReceipts(
  directory: string,
): Promise<ProviderReceipt[]> {
  let files: string[];
  try {
    files = (await readdir(directory))
      .filter((name) => /^pid-\d+\.jsonl$/u.test(name))
      .sort();
  } catch {
    return [];
  }
  const receipts: ProviderReceipt[] = [];
  for (const file of files) {
    const lines = (await readFile(join(directory, file), "utf8"))
      .split("\n")
      .filter(Boolean);
    for (const line of lines) {
      const receipt = recordOf(JSON.parse(line));
      if (
        !receipt ||
        (receipt.kind !== "blocked" &&
          receipt.kind !== "count" &&
          receipt.kind !== "generation") ||
        typeof receipt.pid !== "number" ||
        typeof receipt.ordinal !== "number"
      ) {
        throw new Error("Synthetic Personal provider receipt was malformed.");
      }
      receipts.push(receipt as unknown as ProviderReceipt);
    }
  }
  return receipts;
}

function requestText(request: JsonRecord): string {
  return JSON.stringify(request.input ?? null);
}

function runtimeContextFromRequest(request: JsonRecord): JsonRecord | null {
  if (!Array.isArray(request.input)) return null;
  for (const item of request.input) {
    const candidate = recordOf(item);
    if (
      candidate?.type !== "message" ||
      candidate.role !== "user" ||
      typeof candidate.content !== "string"
    ) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(candidate.content) as unknown;
    } catch {
      continue;
    }
    const context = recordOf(parsed);
    if (context?.kind === "runtime_context") return context;
  }
  return null;
}

function recordsFrom(value: unknown): JsonRecord[] {
  return Array.isArray(value)
    ? value.map(recordOf).filter((entry): entry is JsonRecord => entry !== null)
    : [];
}

async function signIn(
  context: BrowserContext,
  origin: string,
  name: "Maya" | "Daniel",
): Promise<Readonly<{ page: Page; principalId: string }>> {
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  await startSession(page, name);
  const identityResponse = await context.request.get(`${origin}/api/me`);
  if (!identityResponse.ok()) {
    throw new Error("Fictional account identity read failed.");
  }
  const envelope = recordOf(await identityResponse.json());
  const data = recordOf(envelope?.data);
  return {
    page,
    principalId: requiredString(data?.id, `${name} principal id`),
  };
}

async function sendPrivateMessage(input: {
  page: Page;
  threadId: string;
  text: string;
  expectedReply: string;
}): Promise<PostedMessage> {
  const composer = input.page.getByLabel("Message your companion", {
    exact: true,
  });
  await composer.fill(input.text);
  const messageResponsePromise = input.page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === privateMessagePath(input.threadId),
  );
  const runResponsePromise = input.page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === privateRunPath(input.threadId),
  );
  await input.page
    .getByRole("button", { name: "Send privately", exact: true })
    .click();
  const messageResponse = await messageResponsePromise;
  if (messageResponse.status() !== 200) {
    throw new Error("Private message did not save successfully.");
  }
  const saved = parseCommand(await messageResponse.json());
  const messageId = requiredString(saved.data.messageId, "saved message id");

  const runResponse = await runResponsePromise;
  if (runResponse.status() !== 200) {
    throw new Error("Private conversation run did not complete successfully.");
  }
  const completed = parseCommand(await runResponse.json());
  const runId = requiredString(completed.receipt.operationId, "run id");
  await expect(
    input.page.getByText(input.expectedReply, { exact: true }),
  ).toBeVisible();
  return { messageId, runId };
}

async function readThreadPublicationState(
  fixture: PrivateRuntimeApplicationFixture,
  threadId: string,
  sourceMessageIds: readonly string[],
  runIds: readonly string[],
) {
  const operations = await fixture.connection.pool.query<JsonRecord>(
    `select operation_id::text, owner_user_id::text, thread_id::text,
            source_message_id::text, state, runtime_revision, policy_revision,
            context_segment_id::text
       from private_runtime_operations
      where fixture_namespace = $1
        and owner_user_id = $2::uuid
        and thread_id = $3::uuid
        and source_message_id = any($4::uuid[])
      order by array_position($4::uuid[], source_message_id)`,
    [fixture.fixtureNamespace, fixture.owner.id, threadId, sourceMessageIds],
  );
  const runs = await fixture.connection.pool.query<JsonRecord>(
    `select id::text, owner_user_id::text, thread_id::text,
            source_message_id::text, task_id, status, failure_kind,
            input_manifest_hash
       from private_model_runs
      where fixture_namespace = $1
        and owner_user_id = $2::uuid
        and thread_id = $3::uuid
        and id = any($4::uuid[])
      order by array_position($4::uuid[], id)`,
    [fixture.fixtureNamespace, fixture.owner.id, threadId, runIds],
  );
  const publications = await fixture.connection.pool.query<JsonRecord>(
    `select publication.receipt_id::text, publication.run_id::text,
            publication.fixture_namespace, publication.owner_user_id::text,
            publication.thread_id::text, publication.state,
            publication.context_segment_id::text,
            publication.runtime_revision,
            publication.source_manifest_digest,
            publication.output_message_id::text,
            publication.output_revision::text,
            publication.output_seq::text,
            message.author_type, message.status as message_status,
            message.content as output_content,
            message.model_run_id::text,
            message.thread_sequence::text
       from private_runtime_publications as publication
       join private_messages as message
         on message.fixture_namespace = publication.fixture_namespace
        and message.owner_user_id = publication.owner_user_id
        and message.thread_id = publication.thread_id
        and message.id = publication.output_message_id
      where publication.fixture_namespace = $1
        and publication.owner_user_id = $2::uuid
        and publication.thread_id = $3::uuid
        and publication.run_id = any($4::uuid[])
      order by publication.output_seq`,
    [fixture.fixtureNamespace, fixture.owner.id, threadId, runIds],
  );
  const preferenceDependencies =
    await fixture.connection.pool.query<JsonRecord>(
      `select run_id::text, owner_user_id::text, item_id::text,
            item_version::text, purpose, policy_version, content_hash
       from personal_context_model_dependencies
      where fixture_namespace = $1
        and owner_user_id = $2::uuid
        and run_id = any($3::uuid[])
      order by run_id`,
      [fixture.fixtureNamespace, fixture.owner.id, runIds],
    );
  const memoryDependencies = await fixture.connection.pool.query<JsonRecord>(
    `select dependency.run_id::text, dependency.item_id::text,
            dependency.item_version::text
       from private_model_memory_dependencies as dependency
       join private_model_runs as run
         on run.fixture_namespace = dependency.fixture_namespace
        and run.id = dependency.run_id
      where run.fixture_namespace = $1
        and run.owner_user_id = $2::uuid
        and run.thread_id = $3::uuid
        and dependency.run_id = any($4::uuid[])
      order by dependency.run_id`,
    [fixture.fixtureNamespace, fixture.owner.id, threadId, runIds],
  );
  const humanMessages = await fixture.connection.pool.query<JsonRecord>(
    `select id::text, owner_user_id::text, thread_id::text,
            author_type, content, status, thread_sequence::text
       from private_messages
      where fixture_namespace = $1
        and owner_user_id = $2::uuid
        and thread_id = $3::uuid
        and id = any($4::uuid[])
      order by thread_sequence`,
    [fixture.fixtureNamespace, fixture.owner.id, threadId, sourceMessageIds],
  );
  return {
    operations: operations.rows,
    runs: runs.rows,
    publications: publications.rows,
    preferenceDependencies: preferenceDependencies.rows,
    memoryDependencies: memoryDependencies.rows,
    humanMessages: humanMessages.rows,
  };
}

async function readProviderReceiptsEventually(
  directory: string,
  expectedCounts: number,
  expectedGenerations: number,
): Promise<ProviderReceipt[]> {
  const deadline = Date.now() + 10_000;
  let receipts: ProviderReceipt[] = [];
  while (Date.now() < deadline) {
    receipts = await readProviderReceipts(directory);
    const counts = receipts.filter(({ kind }) => kind === "count").length;
    const generations = receipts.filter(
      ({ kind }) => kind === "generation",
    ).length;
    if (counts >= expectedCounts && generations >= expectedGenerations) {
      return receipts;
    }
    await delay(100);
  }
  return receipts;
}

function assertInputContainsOwnerContext(
  receipt: ProviderReceipt,
  fixture: PrivateRuntimeApplicationFixture,
  priorAssistant: string,
): void {
  const request = receipt.request;
  if (!request)
    throw new Error("Provider receipt did not include its request.");
  const serializedInput = requestText(request);
  expect(serializedInput).toContain(priorAssistant);
  expect(serializedInput).toContain(fixture.memory.id);
  expect(serializedInput).toContain(fixture.memory.exactText);
  expect(serializedInput).toContain(fixture.preference.id);
  expect(serializedInput).toContain("concise");

  const context = runtimeContextFromRequest(request);
  expect(context).not.toBeNull();
  const blocks = recordOf(context?.blocks);
  const memories = recordsFrom(blocks?.memories);
  expect(memories).toContainEqual(
    expect.objectContaining({
      id: fixture.memory.id,
      version: fixture.memory.version,
      exactText: fixture.memory.exactText,
    }),
  );
  const profiles = recordsFrom(blocks?.profiles);
  const ownerProfile = profiles.find(
    (profile) => profile.ownerId === fixture.owner.id,
  );
  const entries = recordsFrom(ownerProfile?.entries);
  expect(entries).toContainEqual(
    expect.objectContaining({
      entryId: fixture.preference.id,
      revision: String(fixture.preference.version),
      kind: "preference",
    }),
  );
}

async function writeRunnerReceipt(
  path: string,
  value: JsonRecord,
): Promise<void> {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
}

async function main(): Promise<void> {
  const buildRootOverride = process.env.ECR_PERSONAL_BROWSER_BUILD_ROOT;
  const expectedBuildIdOverride =
    process.env.ECR_PERSONAL_BROWSER_EXPECTED_BUILD_ID;
  const hasBuildOverride =
    buildRootOverride !== undefined || expectedBuildIdOverride !== undefined;
  if (
    hasBuildOverride &&
    (!buildRootOverride?.trim() || !expectedBuildIdOverride?.trim())
  ) {
    throw new Error(
      "A Personal CI build root and expected build ID must be provided as a non-empty pair.",
    );
  }

  const nodeMajor = Number(process.versions.node.split(".")[0]);
  if (
    (hasBuildOverride && nodeMajor !== 24) ||
    (!hasBuildOverride && process.versions.node !== "24.13.1")
  ) {
    throw new Error(
      hasBuildOverride
        ? "The Personal browser runner requires a supported Node 24 release."
        : "The Personal browser runner requires Node 24.13.1.",
    );
  }
  const buildRoot = resolve(buildRootOverride ?? frozenBuildRoot);
  const actualBuildId = (
    await readFile(join(buildRoot, ".next", "BUILD_ID"), "utf8")
  ).trim();
  const expectedBuildId = expectedBuildIdOverride ?? frozenBuildId;
  if (actualBuildId !== expectedBuildId) {
    throw new Error(
      hasBuildOverride
        ? "The supplied Next build ID did not match the selected build."
        : "The supplied Next build ID did not match the frozen build.",
    );
  }

  const port = await availablePort();
  const origin = `http://127.0.0.1:${port}`;
  const fixture = await createPrivateRuntimeApplicationFixture({
    appOrigin: origin,
  });
  const receiptDirectory = await mkdtemp(
    join(tmpdir(), `ecr-personal-browser-${fixture.suffix}-`),
  );
  const runnerReceiptPath = join(receiptDirectory, "runner-receipt.json");
  const childLogPath = join(receiptDirectory, "next-child.log");
  const preloadPath = join(
    repoRoot,
    "tests/e2e/support/private-runtime-provider-preload.mjs",
  );
  const nextEntrypoint = join(buildRoot, "node_modules/next/dist/bin/next");
  const childEnvironment: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: process.env.HOME ?? "/tmp",
    TMPDIR: process.env.TMPDIR ?? "/tmp",
    ...fixture.appEnvironment,
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    APP_BASE_URL: origin,
    PORT: String(port),
    HOSTNAME: "127.0.0.1",
    EMORAPY_PRIVATE_BROWSER_PROVIDER_PRELOAD: "1",
    EMORAPY_PRIVATE_BROWSER_RECEIPT_DIR: receiptDirectory,
  };
  const managed = startNextChild({
    buildRoot,
    nextEntrypoint,
    preloadPath,
    port,
    environment: childEnvironment,
  });
  const browserContexts: BrowserContext[] = [];
  let browser: Browser | null = null;
  let stage = "next-ready";
  let result: JsonRecord = { status: "FAIL", stage };
  const secretValues = Object.entries(fixture.appEnvironment)
    .filter(([name]) => /(?:secret|api[_-]?key|database_url)/iu.test(name))
    .map(([, value]) => value);
  const blockedBrowserOrigins = new Set<string>();
  let oldThreadId: string | null = null;
  let threadId: string | null = null;
  let ownerId: string | null = null;
  let nonOwnerId: string | null = null;
  let detailsDialogReopenedAfterReload: boolean | null = null;
  let signOutPagePath: string | null = null;
  let signedOutApiStatus: number | null = null;

  const createContext = async (): Promise<BrowserContext> => {
    if (!browser) throw new Error("Browser was not started.");
    const context = await browser.newContext({
      baseURL: origin,
      viewport: { width: 1280, height: 900 },
      serviceWorkers: "block",
    });
    await context.route("**/*", async (route) => {
      const requestUrl = new URL(route.request().url());
      if (requestUrl.origin !== origin) {
        blockedBrowserOrigins.add(requestUrl.origin);
        await route.abort();
        return;
      }
      await route.continue();
    });
    browserContexts.push(context);
    return context;
  };

  try {
    await Promise.race([
      waitForReady(managed.child, origin),
      managed.startupFailure.then((error) => {
        throw error;
      }),
    ]);

    stage = "browser-launch";
    const executablePath =
      process.env.ECR_PERSONAL_BROWSER_CHROMIUM_EXECUTABLE_PATH;
    browser = await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
    });

    stage = "maya-first-session";
    const firstContext = await createContext();
    const firstSession = await signIn(firstContext, origin, "Maya");
    ownerId = firstSession.principalId;
    expect(ownerId).toBe(fixture.owner.id);
    const oldThreadResponse = await firstContext.request.post(
      `${origin}/api/private/threads`,
      {
        headers: {
          "Idempotency-Key": `personal-browser-${fixture.suffix}-seed`,
        },
      },
    );
    if (oldThreadResponse.status() !== 200) {
      throw new Error("Could not prepare the existing private thread.");
    }
    const oldThread = parseCommand(await oldThreadResponse.json());
    oldThreadId = requiredString(oldThread.data.id, "existing thread id");

    stage = "home-new-private-thread";
    const launcher = firstSession.page.getByRole("region", {
      name: "Start a private chat",
    });
    await launcher
      .getByLabel("Start a private chat", { exact: true })
      .fill(firstHumanText);
    await launcher.getByRole("button", { name: "Open private chat" }).click();
    const composer = firstSession.page.getByLabel("Message your companion", {
      exact: true,
    });
    await expect(composer).toHaveValue(firstHumanText);
    await expect(
      firstSession.page.getByText(
        "From Home. Nothing is sent until you press Send.",
      ),
    ).toBeVisible();
    const details = firstSession.page.getByRole("dialog", {
      name: "Conversation details",
    });
    await expect(details).toBeVisible();
    await details
      .getByRole("button", { name: "New conversation", exact: true })
      .click();
    await expect(composer).toHaveJSProperty("readOnly", true);
    const startResponsePromise = firstSession.page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/api/private/threads",
    );
    await firstSession.page
      .getByRole("button", { name: "Start new conversation", exact: true })
      .click();
    const startedResponse = await startResponsePromise;
    if (startedResponse.status() !== 200) {
      throw new Error("Home did not start a new private conversation.");
    }
    const started = parseCommand(await startedResponse.json());
    threadId = requiredString(started.data.id, "new private thread id");
    expect(threadId).not.toBe(oldThreadId);
    await expect
      .poll(() => firstSession.page.url().includes(`thread=${threadId}`))
      .toBe(true);
    await expect(composer).toHaveJSProperty("readOnly", false);
    await expect(composer).toHaveValue(firstHumanText);

    stage = "maya-first-turn";
    const firstTurn = await sendPrivateMessage({
      page: firstSession.page,
      threadId,
      text: firstHumanText,
      expectedReply: replyTexts[0],
    });
    stage = "maya-second-turn";
    const secondTurn = await sendPrivateMessage({
      page: firstSession.page,
      threadId,
      text: secondHumanText,
      expectedReply: replyTexts[1],
    });

    stage = "first-two-turn-provider-proof";
    const firstTwoReceipts = await readProviderReceiptsEventually(
      receiptDirectory,
      2,
      2,
    );
    const firstTwoCounts = firstTwoReceipts
      .filter(({ kind }) => kind === "count")
      .sort((a, b) => a.ordinal - b.ordinal);
    const firstTwoGenerations = firstTwoReceipts
      .filter(({ kind }) => kind === "generation")
      .sort((a, b) => a.ordinal - b.ordinal);
    expect(firstTwoReceipts.filter(({ kind }) => kind === "blocked")).toEqual(
      [],
    );
    expect(firstTwoCounts).toHaveLength(2);
    expect(firstTwoGenerations).toHaveLength(2);
    const secondCount = firstTwoCounts[1];
    const secondGeneration = firstTwoGenerations[1];
    if (!secondCount || !secondGeneration) {
      throw new Error("Second-turn count or generation receipt was missing.");
    }
    assertInputContainsOwnerContext(secondCount, fixture, replyTexts[0]);
    assertInputContainsOwnerContext(secondGeneration, fixture, replyTexts[0]);
    expect(requestText(secondGeneration.request ?? {})).toContain(
      firstHumanText,
    );
    expect(requestText(secondGeneration.request ?? {})).toContain(
      secondHumanText,
    );

    stage = "reload-and-readback";
    await firstSession.page.reload({ waitUntil: "domcontentloaded" });
    await expect(
      firstSession.page.getByText(firstHumanText, { exact: true }),
    ).toBeVisible();
    await expect(
      firstSession.page.getByText(secondHumanText, { exact: true }),
    ).toBeVisible();
    await expect(
      firstSession.page.getByText(replyTexts[0], { exact: true }),
    ).toBeVisible();
    await expect(
      firstSession.page.getByText(replyTexts[1], { exact: true }),
    ).toBeVisible();
    const beforeRelogin = await readProviderReceipts(receiptDirectory);
    expect(beforeRelogin.filter(({ kind }) => kind === "count")).toHaveLength(
      2,
    );
    expect(
      beforeRelogin.filter(({ kind }) => kind === "generation"),
    ).toHaveLength(2);

    stage = "signout-and-relogin";
    const detailsDialog = firstSession.page.getByRole("dialog", {
      name: "Conversation details",
    });
    detailsDialogReopenedAfterReload = await detailsDialog.isVisible();
    if (detailsDialogReopenedAfterReload) {
      await detailsDialog
        .getByRole("button", {
          name: "Close Conversation details",
          exact: true,
        })
        .click();
      await expect(detailsDialog).not.toBeVisible();
    }
    await firstSession.page.goto(`${origin}/home`, {
      waitUntil: "domcontentloaded",
    });
    signOutPagePath = new URL(firstSession.page.url()).pathname;
    expect(signOutPagePath).toBe("/home");
    await signOut(firstSession.page);
    await expect(firstSession.page).toHaveURL(/\/$/u);
    const signedOutSession = await firstContext.request.get(`${origin}/api/me`);
    signedOutApiStatus = signedOutSession.status();
    expect(signedOutApiStatus).toBe(401);
    await firstContext.close();
    const reloadedContext = await createContext();
    const reloadedSession = await signIn(reloadedContext, origin, "Maya");
    expect(reloadedSession.principalId).toBe(fixture.owner.id);
    await reloadedSession.page.goto(`${origin}/private?thread=${threadId}`, {
      waitUntil: "domcontentloaded",
    });
    await expect(
      reloadedSession.page.getByText(firstHumanText, { exact: true }),
    ).toBeVisible();
    await expect(
      reloadedSession.page.getByText(secondHumanText, { exact: true }),
    ).toBeVisible();
    await expect(
      reloadedSession.page.getByText(replyTexts[0], { exact: true }),
    ).toBeVisible();
    await expect(
      reloadedSession.page.getByText(replyTexts[1], { exact: true }),
    ).toBeVisible();
    const afterRelogin = await readProviderReceipts(receiptDirectory);
    expect(afterRelogin.filter(({ kind }) => kind === "count")).toHaveLength(2);
    expect(
      afterRelogin.filter(({ kind }) => kind === "generation"),
    ).toHaveLength(2);

    stage = "current-conversation-only";
    await reloadedSession.page
      .getByRole("button", { name: "Conversation details", exact: true })
      .click();
    await reloadedSession.page
      .getByRole("dialog", { name: "Conversation details" })
      .getByRole("button", {
        name: "Use current conversation only",
        exact: true,
      })
      .click();
    await reloadedSession.page
      .getByRole("group", { name: "Use current conversation only?" })
      .getByRole("button", {
        name: "Use current conversation only",
        exact: true,
      })
      .click();
    await expect(
      reloadedSession.page
        .getByRole("status")
        .filter({ hasText: "Current conversation only" }),
    ).toBeVisible();
    const thirdTurn = await sendPrivateMessage({
      page: reloadedSession.page,
      threadId,
      text: thirdHumanText,
      expectedReply: replyTexts[2],
    });

    stage = "current-only-provider-proof";
    const providerReceipts = await readProviderReceiptsEventually(
      receiptDirectory,
      3,
      3,
    );
    const counts = providerReceipts
      .filter(({ kind }) => kind === "count")
      .sort((a, b) => a.ordinal - b.ordinal);
    const generations = providerReceipts
      .filter(({ kind }) => kind === "generation")
      .sort((a, b) => a.ordinal - b.ordinal);
    expect(providerReceipts.filter(({ kind }) => kind === "blocked")).toEqual(
      [],
    );
    expect(counts).toHaveLength(3);
    expect(generations).toHaveLength(3);
    expect(providerReceipts.every(({ pid }) => pid === managed.child.pid)).toBe(
      true,
    );
    const thirdCount = counts[2];
    const thirdGeneration = generations[2];
    if (!thirdCount?.request || !thirdGeneration?.request) {
      throw new Error("Third-turn provider input receipt was missing.");
    }
    for (const request of [thirdCount.request, thirdGeneration.request]) {
      const serialized = requestText(request);
      for (const oldText of [
        firstHumanText,
        secondHumanText,
        replyTexts[0],
        replyTexts[1],
        fixture.memory.id,
        fixture.memory.exactText,
        fixture.preference.id,
      ]) {
        expect(serialized).not.toContain(oldText);
      }
      expect(serialized).toContain(thirdHumanText);
      const context = runtimeContextFromRequest(request);
      expect(context).not.toBeNull();
      const blocks = recordOf(context?.blocks);
      expect(recordsFrom(blocks?.memories)).toEqual([]);
      expect(recordsFrom(blocks?.profiles)).toEqual([]);
    }
    for (const text of [
      firstHumanText,
      secondHumanText,
      replyTexts[0],
      replyTexts[1],
      thirdHumanText,
      replyTexts[2],
    ]) {
      await expect(
        reloadedSession.page.getByText(text, { exact: true }),
      ).toBeVisible();
    }

    stage = "database-publication-proof";
    const sourceIds = [
      firstTurn.messageId,
      secondTurn.messageId,
      thirdTurn.messageId,
    ];
    const runIds = [firstTurn.runId, secondTurn.runId, thirdTurn.runId];
    const state = await readThreadPublicationState(
      fixture,
      threadId,
      sourceIds,
      runIds,
    );
    expect(state.operations).toHaveLength(3);
    expect(state.runs).toHaveLength(3);
    expect(state.publications).toHaveLength(3);
    expect(state.humanMessages).toHaveLength(3);
    const expectedSources = [firstHumanText, secondHumanText, thirdHumanText];
    for (const [index, row] of state.operations.entries()) {
      expect(row).toMatchObject({
        owner_user_id: fixture.owner.id,
        thread_id: threadId,
        source_message_id: sourceIds[index],
        state: "completed",
        runtime_revision: "ecr_personal_runtime_v3",
        policy_revision: fixture.descriptor.policyRevision,
      });
    }
    for (const [index, run] of state.runs.entries()) {
      expect(run).toMatchObject({
        id: runIds[index],
        owner_user_id: fixture.owner.id,
        thread_id: threadId,
        source_message_id: sourceIds[index],
        task_id: "AI-PRI-CONVERSE-001",
        status: "validated",
        failure_kind: null,
      });
      expect(run.input_manifest_hash).toMatch(/^[a-f0-9]{64}$/u);
    }
    for (const [index, publication] of state.publications.entries()) {
      expect(publication).toMatchObject({
        fixture_namespace: fixture.fixtureNamespace,
        owner_user_id: fixture.owner.id,
        thread_id: threadId,
        run_id: runIds[index],
        state: "published",
        runtime_revision: "ecr_personal_runtime_v3",
        author_type: "private_ai",
        message_status: "committed",
        output_content: replyTexts[index],
        model_run_id: runIds[index],
      });
      expect(publication.source_manifest_digest).toMatch(/^[a-f0-9]{64}$/u);
      expect(publication.output_message_id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu,
      );
    }
    for (const [index, message] of state.humanMessages.entries()) {
      expect(message).toMatchObject({
        id: sourceIds[index],
        owner_user_id: fixture.owner.id,
        thread_id: threadId,
        author_type: "human",
        content: expectedSources[index],
        status: "committed",
      });
    }
    const preferenceRunIds = state.preferenceDependencies.map(
      (row) => row.run_id,
    );
    const memoryRunIds = state.memoryDependencies.map((row) => row.run_id);
    expect(preferenceRunIds).toEqual(
      expect.arrayContaining([runIds[0], runIds[1]]),
    );
    expect(preferenceRunIds).not.toContain(runIds[2]);
    expect(memoryRunIds).toEqual(
      expect.arrayContaining([runIds[0], runIds[1]]),
    );
    expect(memoryRunIds).not.toContain(runIds[2]);
    expect(
      state.preferenceDependencies.every(
        (row) =>
          row.item_id === fixture.preference.id &&
          row.item_version === String(fixture.preference.version) &&
          row.purpose === "private_companion_response_presentation" &&
          row.policy_version === "personal_context_delivery_v1",
      ),
    ).toBe(true);
    expect(
      state.memoryDependencies.every(
        (row) =>
          row.item_id === fixture.memory.id &&
          row.item_version === String(fixture.memory.version),
      ),
    ).toBe(true);
    const segmentIds = state.operations.map((row) => row.context_segment_id);
    expect(segmentIds[0]).toBe(segmentIds[1]);
    expect(segmentIds[2]).not.toBe(segmentIds[0]);

    stage = "non-owner-api-and-page-boundary";
    const nonOwnerContext = await createContext();
    const nonOwnerSession = await signIn(nonOwnerContext, origin, "Daniel");
    nonOwnerId = nonOwnerSession.principalId;
    expect(nonOwnerId).toBe(fixture.nonOwner.id);
    const providerCountBeforeNonOwner = providerReceipts.length;
    const deniedApi = await nonOwnerContext.request.get(
      `${origin}/api/private/threads/${threadId}`,
    );
    expect(deniedApi.status()).toBe(404);
    const deniedApiBody = await deniedApi.text();
    const deniedPage = await nonOwnerSession.page.goto(
      `${origin}/private?thread=${threadId}`,
      { waitUntil: "domcontentloaded" },
    );
    expect(deniedPage?.status()).toBe(404);
    const deniedBody = await nonOwnerSession.page.locator("body").innerText();
    for (const privateMarker of [
      firstHumanText,
      secondHumanText,
      thirdHumanText,
      ...replyTexts,
      fixture.memory.exactText,
      fixture.memory.id,
      fixture.preference.id,
      ...sourceIds,
      ...runIds,
    ]) {
      expect(deniedApiBody).not.toContain(privateMarker);
      expect(deniedBody).not.toContain(privateMarker);
    }
    const finalReceipts = await readProviderReceipts(receiptDirectory);
    expect(finalReceipts).toHaveLength(providerCountBeforeNonOwner);
    expect(finalReceipts.filter(({ kind }) => kind === "count")).toHaveLength(
      3,
    );
    expect(
      finalReceipts.filter(({ kind }) => kind === "generation"),
    ).toHaveLength(3);
    expect(finalReceipts.filter(({ kind }) => kind === "blocked")).toEqual([]);
    expect(blockedBrowserOrigins).toEqual(new Set());

    result = {
      status: "PASS",
      buildId: actualBuildId,
      nextPid: managed.child.pid ?? null,
      fixtureNamespace: fixture.fixtureNamespace,
      databaseMajor: fixture.databaseMajor,
      ownerId,
      nonOwnerId,
      detailsDialogReopenedAfterReload,
      signOutPagePath,
      signedOutApiStatus,
      oldThreadId,
      threadId,
      runtimeRevision: fixture.descriptor.runtimeRevision,
      policyRevision: fixture.descriptor.policyRevision,
      countRequests: counts.length,
      generationRequests: generations.length,
      blockedProviderRequests: 0,
      browserExternalOrigins: 0,
      memoryDependencyRuns: memoryRunIds,
      preferenceDependencyRuns: preferenceRunIds,
      publicationCount: state.publications.length,
      stage: "complete",
      receiptDirectory,
    };
  } catch (error) {
    const failureMessage =
      error instanceof Error ? error.message : "Unknown failure.";
    result = {
      status: "FAIL",
      stage,
      buildId: actualBuildId,
      nextPid: managed.child.pid ?? null,
      fixtureNamespace: fixture.fixtureNamespace,
      ownerId,
      nonOwnerId,
      threadId,
      errorName: error instanceof Error ? error.name : "UnknownError",
      error: redact(
        failureMessage.split(/\r?\n/u, 1)[0] ?? "Unknown failure.",
        secretValues,
      ).slice(0, 400),
      actionableLine: firstActionableFailureLine(error, secretValues),
      assertionDetail: boundedAssertionDetail(error, secretValues),
      detailsDialogReopenedAfterReload,
      signOutPagePath,
      signedOutApiStatus,
      receiptDirectory,
    };
    throw error;
  } finally {
    for (const context of browserContexts) {
      await context.close().catch(() => undefined);
    }
    await browser?.close().catch(() => undefined);
    const childStop = await stopChild(managed.child);
    await writeChildLog(managed, childLogPath, secretValues).catch(
      () => undefined,
    );
    result = {
      ...result,
      runnerReceiptPath,
      childStop,
      childLogPath,
      providerReceipts: await readProviderReceipts(receiptDirectory).catch(
        () => [],
      ),
    };
    await writeRunnerReceipt(runnerReceiptPath, result).catch(() => undefined);
    process.stdout.write(
      `${JSON.stringify({
        status: result.status,
        stage: result.stage,
        buildId: actualBuildId,
        nextPid: managed.child.pid ?? null,
        runnerReceiptPath,
      })}\n`,
    );
    await fixture.close();
  }
}

void main().catch((error: unknown) => {
  const safe = error instanceof Error ? error.message : "Unknown failure.";
  process.stderr.write(`${safe.split(/\r?\n/u, 1)[0] ?? "Failure."}\n`);
  process.exitCode = 1;
});
