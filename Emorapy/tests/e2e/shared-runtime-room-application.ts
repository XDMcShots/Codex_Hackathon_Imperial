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
  type Response as PlaywrightResponse,
  type Request,
} from "@playwright/test";

import type {
  RoomMessageReadModel,
  RoomReadModel,
} from "@/shared/contracts/room";
import type {
  SharedRuntimeApplicationFixture,
  SharedRuntimeApplicationScenario,
  SharedRuntimeSpeakerProjection,
} from "./support/shared-runtime-application-fixture";
import { createSharedRuntimeApplicationFixture } from "./support/shared-runtime-application-fixture";
import { createActiveRoomHarness } from "../integration/support/active-room-harness";

type JsonRecord = Record<string, unknown>;
type CommandReceipt = Readonly<{
  operationId: string;
  commandType: string;
  targetId: string;
  resultingVersion: number;
  idempotencyStatus: "not_applicable" | "created" | "replayed";
}>;
type CapturedPost = Readonly<{
  actorId: string;
  body: string;
  contentType: string;
  idempotencyKey: string;
}>;
type ProviderReceipt = Readonly<{
  kind:
    | "blocked"
    | "count"
    | "dispatch"
    | "generation"
    | "interrupted"
    | "released";
  pid: number;
  ordinal?: number;
  reasonCode?: string;
  outputKind?: string;
  inputDigest?: string;
  request?: JsonRecord;
}>;
type ChildOutputCapture = {
  stdout: Buffer[];
  stderr: Buffer[];
  stdoutBytes: number;
  stderrBytes: number;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
};
type ManagedNextChild = Readonly<{
  child: ChildProcessByStdio<null, Readable, Readable>;
  output: ChildOutputCapture;
  startupFailure: Promise<Error>;
}>;
type ChildStopReceipt = Readonly<{
  sentSignals: readonly NodeJS.Signals[];
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  exited: boolean;
}>;
type SerializedWireMessage = Readonly<{
  kind: "human_message" | "assistant_message";
  sourceId: string;
  speakerId: string | null;
  text: string;
}>;

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const replyOne =
  "Synthetic Shared reply one: I heard Maya's opening and request.";
const replyTwo =
  "Synthetic Shared reply two: I can continue from both participants' earlier messages.";
const ordinaryText =
  "Maya ordinary: I prefer the smaller option because it leaves us more room to adjust.";
const mayaRequestText =
  "@Emorapy, help us compare what matters before choosing.";
const danielRequestText =
  "@Emorapy, continue from what Maya and I have said and suggest one next step.";
const c3bSafetyRequestText =
  "@Emorapy, help Maya decide how to approach the next step.";
const c3bInFlightRequestText =
  "@Emorapy, help Daniel continue the conversation.";
const c3bRestoredRequestText = "@Emorapy, continue after we restored requests.";
const c3bHeldReply = "Synthetic Shared reply held while Human Only is enabled.";
const c3bRestoredReply = "Synthetic Shared reply after Mention was restored.";
const c3cMayaRequestText =
  "@Emorapy, keep this request in progress while Daniel queues next.";
const c3cDanielRequestText =
  "@Emorapy, answer the queued follow-up after the restart.";
const c3cDanielReply =
  "Synthetic Shared reply completed after the Next process restart.";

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

function requiredEnv(name: string): string {
  return requiredString(process.env[name], name);
}

function parseCommandReceipt(value: unknown): Readonly<{
  room: RoomReadModel;
  receipt: CommandReceipt;
}> {
  const envelope = recordOf(value);
  const room = recordOf(envelope?.data);
  const receipt = recordOf(envelope?.receipt);
  if (!room || !Array.isArray(room.messages) || !receipt) {
    throw new Error("Room message response envelope was malformed.");
  }
  return {
    room: room as unknown as RoomReadModel,
    receipt: {
      operationId: requiredString(receipt.operationId, "command receipt id"),
      commandType: requiredString(receipt.commandType, "command type"),
      targetId: requiredString(receipt.targetId, "command target id"),
      resultingVersion:
        typeof receipt.resultingVersion === "number"
          ? receipt.resultingVersion
          : (() => {
              throw new Error("Expected command resulting version.");
            })(),
      idempotencyStatus:
        receipt.idempotencyStatus === "created" ||
        receipt.idempotencyStatus === "replayed" ||
        receipt.idempotencyStatus === "not_applicable"
          ? receipt.idempotencyStatus
          : (() => {
              throw new Error("Expected command idempotency status.");
            })(),
    },
  };
}

function messageForId(
  room: RoomReadModel,
  messageId: string,
): RoomMessageReadModel {
  const message = room.messages.find((candidate) => candidate.id === messageId);
  if (!message) throw new Error("Expected the saved Room message.");
  return message;
}

function isRoomMessagePost(request: Request, origin: string, roomId: string) {
  const url = new URL(request.url());
  return (
    url.origin === origin &&
    url.pathname === `/api/rooms/${roomId}/messages` &&
    request.method() === "POST"
  );
}

async function postRoomMessage(
  page: Page,
  origin: string,
  roomId: string,
  text: string,
  requestMention: boolean,
): Promise<
  Readonly<{
    captured: CapturedPost;
    room: RoomReadModel;
    receipt: CommandReceipt;
  }>
> {
  const requestPromise = page.waitForRequest((request) =>
    isRoomMessagePost(request, origin, roomId),
  );
  const responsePromise = page.waitForResponse((response) =>
    isRoomMessagePost(response.request(), origin, roomId),
  );
  await page.getByLabel("Message the room").fill(text);
  if (requestMention) {
    await page.getByRole("button", { name: "@ Emorapy" }).click();
    await expect(
      page.getByRole("button", { name: "Emorapy selected" }),
    ).toBeVisible();
  }
  const send = page.getByRole("button", {
    name: "Send message",
    exact: true,
  });
  await expect(send).toBeEnabled();
  await send.click();

  const [request, response] = await Promise.all([
    requestPromise,
    responsePromise,
  ]);
  const body = request.postData();
  if (!body) throw new Error("Room message request body was missing.");
  if (!response.ok()) throw new Error("Room message command did not succeed.");
  const headers = request.headers();
  const parsed = parseCommandReceipt(await response.json());
  if (parsed.receipt.idempotencyStatus !== "created") {
    throw new Error(
      "Expected the original Room message command to be created.",
    );
  }
  return {
    captured: {
      actorId: requiredString(
        headers["x-emorapy-expected-principal"],
        "expected principal header",
      ),
      body,
      contentType: requiredString(headers["content-type"], "content type"),
      idempotencyKey: requiredString(
        headers["idempotency-key"],
        "idempotency key",
      ),
    },
    ...parsed,
  };
}

async function readRoom(
  context: BrowserContext,
  origin: string,
  roomId: string,
  principalId: string,
): Promise<RoomReadModel> {
  const response = await context.request.get(`${origin}/api/rooms/${roomId}`, {
    headers: { "X-Emorapy-Expected-Principal": principalId },
  });
  if (!response.ok()) throw new Error("Authorized Room readback failed.");
  const envelope = recordOf(await response.json());
  const room = recordOf(envelope?.data);
  if (!room || !Array.isArray(room.messages)) {
    throw new Error("Room readback envelope was malformed.");
  }
  return room as unknown as RoomReadModel;
}

async function signIn(
  context: BrowserContext,
  origin: string,
  name: "Maya" | "Daniel",
): Promise<Readonly<{ page: Page; principalId: string }>> {
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  await page.goto(`${origin}/local/session`, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: `Open ${name}'s account` }).click();
  await page.waitForURL(
    (url) => url.origin === origin && url.pathname === "/home",
    { timeout: 20_000 },
  );
  const response = await context.request.get(`${origin}/api/me`);
  if (!response.ok()) throw new Error("Demo account identity read failed.");
  const envelope = recordOf(await response.json());
  const data = recordOf(envelope?.data);
  return {
    page,
    principalId: requiredString(data?.id, `${name} principal id`),
  };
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
      // Keep polling only this loopback endpoint until the bounded deadline.
    }
    await delay(250);
  }
  throw new Error(
    `Next child readiness timed out (${latestStatus ?? "no response"}).`,
  );
}

async function stopChild(child: ChildProcess): Promise<ChildStopReceipt> {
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

function startNextChild(input: {
  buildRoot: string;
  nextEntrypoint: string;
  preloadPath: string;
  port: number;
  environment: NodeJS.ProcessEnv;
  restartRole?: "old" | "recovery";
}): ManagedNextChild {
  const childEnvironment = input.restartRole
    ? {
        ...input.environment,
        EMORAPY_SHARED_BROWSER_C3C_ROLE: input.restartRole,
      }
    : input.environment;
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
      env: childEnvironment,
      stdio: ["ignore", "pipe", "pipe"] as const,
    },
  );
  const output: ChildOutputCapture = {
    stdout: [],
    stderr: [],
    stdoutBytes: 0,
    stderrBytes: 0,
    stdoutTruncated: false,
    stderrTruncated: false,
  };
  const childLogLimitBytes = 1_000_000;
  const captureChildOutput = (
    stream: "stdout" | "stderr",
    chunk: Buffer | string,
  ) => {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    const priorBytes = output[`${stream}Bytes`];
    const available = Math.max(0, childLogLimitBytes - priorBytes);
    if (available > 0) output[stream].push(bytes.subarray(0, available));
    output[`${stream}Bytes`] = priorBytes + bytes.byteLength;
    if (bytes.byteLength > available) output[`${stream}Truncated`] = true;
  };
  child.stdout?.on("data", (chunk: Buffer | string) =>
    captureChildOutput("stdout", chunk),
  );
  child.stderr?.on("data", (chunk: Buffer | string) =>
    captureChildOutput("stderr", chunk),
  );
  const startupFailure = new Promise<Error>((_resolve, reject) =>
    child.once("error", reject),
  );
  return { child, output, startupFailure };
}

async function writeChildLog(
  managed: ManagedNextChild,
  path: string,
  redactionValues: readonly string[],
): Promise<void> {
  const childLog = [
    "[stdout]",
    Buffer.concat(managed.output.stdout).toString("utf8"),
    managed.output.stdoutTruncated ? "[stdout truncated]" : "",
    "[stderr]",
    Buffer.concat(managed.output.stderr).toString("utf8"),
    managed.output.stderrTruncated ? "[stderr truncated]" : "",
  ].join("\n");
  await writeFile(path, redactSensitiveText(childLog, redactionValues), {
    encoding: "utf8",
    mode: 0o600,
  });
}

async function readProviderReceipts(
  directory: string,
): Promise<ProviderReceipt[]> {
  const files = (await readdir(directory))
    .filter((name) => /^pid-\d+\.jsonl$/u.test(name))
    .sort();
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
          receipt.kind !== "dispatch" &&
          receipt.kind !== "generation" &&
          receipt.kind !== "interrupted" &&
          receipt.kind !== "released") ||
        typeof receipt.pid !== "number"
      ) {
        throw new Error("Synthetic provider receipt was malformed.");
      }
      receipts.push(receipt as unknown as ProviderReceipt);
    }
  }
  return receipts;
}

function redactSensitiveText(
  value: string,
  secrets: readonly string[],
): string {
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

function firstSafeErrorLine(
  error: unknown,
  secrets: readonly string[],
): string {
  const message = error instanceof Error ? error.message : "Unknown failure.";
  return redactSensitiveText(
    message.split(/\r?\n/u, 1)[0] ?? "Unknown failure.",
    secrets,
  ).slice(0, 300);
}

function readWireMessage(item: unknown): SerializedWireMessage | null {
  const wireItem = recordOf(item);
  if (wireItem?.type !== "message" || typeof wireItem.content !== "string") {
    return null;
  }
  let content: unknown;
  try {
    content = JSON.parse(wireItem.content) as unknown;
  } catch {
    return null;
  }
  const message = recordOf(content);
  if (
    (message?.kind !== "human_message" &&
      message?.kind !== "assistant_message") ||
    typeof message.sourceId !== "string" ||
    (message.speakerId !== null && typeof message.speakerId !== "string") ||
    typeof message.text !== "string"
  ) {
    return null;
  }
  return {
    kind: message.kind,
    sourceId: message.sourceId,
    speakerId: message.speakerId,
    text: message.text,
  };
}

function readRuntimeContext(item: unknown): JsonRecord | null {
  const wireItem = recordOf(item);
  if (wireItem?.type !== "message" || typeof wireItem.content !== "string") {
    return null;
  }
  let content: unknown;
  try {
    content = JSON.parse(wireItem.content) as unknown;
  } catch {
    return null;
  }
  const context = recordOf(content);
  return context?.kind === "runtime_context" ? context : null;
}

async function readPublishedState(
  fixture: SharedRuntimeApplicationFixture,
  sourceMessageIds: readonly string[],
): Promise<
  Readonly<{
    operations: readonly JsonRecord[];
    publications: readonly JsonRecord[];
  }>
> {
  const operations = await fixture.connection.pool.query<JsonRecord>(
    `select operation_id::text, source_message_id::text, actor_user_id::text, state,
            runtime_revision, policy_revision
       from shared_runtime_operations
      where fixture_namespace = $1
        and case_id = $2::uuid
        and room_id = $3::uuid
        and source_message_id = any($4::uuid[])
      order by source_message_id`,
    [
      fixture.fixtureNamespace,
      fixture.caseId,
      fixture.roomId,
      sourceMessageIds,
    ],
  );
  const operationIds = operations.rows.map((row) => String(row.operation_id));
  const publications = operationIds.length
    ? await fixture.connection.pool.query<JsonRecord>(
        `select operation_id::text, output_message_id::text,
                output_revision::text, output_sequence::text
           from shared_runtime_publications
          where fixture_namespace = $1
            and case_id = $2::uuid
            and room_id = $3::uuid
            and operation_id = any($4::uuid[])
          order by operation_id`,
        [
          fixture.fixtureNamespace,
          fixture.caseId,
          fixture.roomId,
          operationIds,
        ],
      )
    : { rows: [] as JsonRecord[] };
  return { operations: operations.rows, publications: publications.rows };
}

async function readHumanCommandReceipts(
  fixture: SharedRuntimeApplicationFixture,
  inputs: readonly Readonly<{ messageId: string; idempotencyKey: string }>[],
) {
  const targetIds = inputs.map((input) => input.messageId);
  const keys = inputs.map((input) => input.idempotencyKey);
  const result = await fixture.connection.pool.query<JsonRecord>(
    `select id::text, actor_user_id::text, command_type, idempotency_key,
            target_id::text, resulting_version::text
       from operation_receipts
      where fixture_namespace = $1
        and target_id = any($2::uuid[])
        and idempotency_key = any($3::text[])
      order by target_id`,
    [fixture.fixtureNamespace, targetIds, keys],
  );
  return result.rows;
}

type SharedOperationProductSnapshot = Readonly<{
  operation_id: string;
  operation_state: string;
  intervention_status: string;
  failure_kind: string | null;
  output_is_null: boolean;
  display_message_id: string | null;
  completed_at: string | null;
}>;

async function readSharedOperationProductSnapshot(
  fixture: SharedRuntimeApplicationFixture,
  sourceMessageId: string,
): Promise<SharedOperationProductSnapshot | null> {
  const result =
    await fixture.connection.pool.query<SharedOperationProductSnapshot>(
      `select operation.operation_id::text as operation_id,
            operation.state as operation_state,
            intervention.status::text as intervention_status,
            intervention.failure_kind,
            intervention.output is null as output_is_null,
            intervention.display_message_id::text as display_message_id,
            intervention.completed_at::text as completed_at
       from shared_runtime_operations as operation
       join ai_interventions as intervention
         on intervention.fixture_namespace = operation.fixture_namespace
        and intervention.id = operation.operation_id
      where operation.fixture_namespace = $1
        and operation.case_id = $2::uuid
        and operation.room_id = $3::uuid
        and operation.source_message_id = $4::uuid`,
      [
        fixture.fixtureNamespace,
        fixture.caseId,
        fixture.roomId,
        sourceMessageId,
      ],
    );
  return result.rows[0] ?? null;
}

type SharedOperationLeaseSnapshot = Readonly<{
  operation_state: string;
  lease_expires_at: string | null;
  lease_active: boolean;
  database_now: string;
}>;

async function readSharedOperationLeaseSnapshot(
  fixture: SharedRuntimeApplicationFixture,
  operationId: string,
): Promise<SharedOperationLeaseSnapshot> {
  const result =
    await fixture.connection.pool.query<SharedOperationLeaseSnapshot>(
      `select state as operation_state,
            lease_expires_at::text as lease_expires_at,
            coalesce(lease_expires_at > clock_timestamp(), false) as lease_active,
            clock_timestamp()::text as database_now
       from shared_runtime_operations
      where fixture_namespace = $1
        and case_id = $2::uuid
        and room_id = $3::uuid
        and operation_id = $4::uuid`,
      [fixture.fixtureNamespace, fixture.caseId, fixture.roomId, operationId],
    );
  const snapshot = result.rows[0];
  if (!snapshot) throw new Error("Expected the Shared operation lease row.");
  return snapshot;
}

type ProviderReplyAttempt = Readonly<{
  graph_id: string;
  node_id: string;
  ordinal: string;
  purpose: string;
  attempt_id: string | null;
  provider_outcome: string | null;
  provider_terminal_at: string | null;
}>;

async function readProviderReplyAttempt(
  fixture: SharedRuntimeApplicationFixture,
  operationId: string,
): Promise<ProviderReplyAttempt[]> {
  const result = await fixture.connection.pool.query<ProviderReplyAttempt>(
    `select graph.graph_id::text as graph_id,
            binding.node_id::text as node_id,
            binding.ordinal::text as ordinal,
            binding.purpose,
            attempt.attempt_id::text as attempt_id,
            attempt.provider_outcome,
            attempt.provider_terminal_at::text as provider_terminal_at
       from provider_operation_graphs as graph
       join provider_runtime_node_bindings as binding
         on binding.fixture_namespace = graph.fixture_namespace
        and binding.graph_id = graph.graph_id
       left join provider_exposure_attempts as attempt
         on attempt.fixture_namespace = binding.fixture_namespace
        and attempt.graph_id = binding.graph_id
        and attempt.node_id = binding.node_id
      where graph.fixture_namespace = $1
        and graph.operation_id = $2::uuid
        and binding.purpose = 'reply'
      order by binding.ordinal`,
    [fixture.fixtureNamespace, operationId],
  );
  return result.rows;
}

type ProviderAttemptEvent = Readonly<{
  sequence: string;
  kind: string;
  source: string | null;
  outcome_kind: string | null;
}>;

async function readProviderAttemptEvents(
  fixture: SharedRuntimeApplicationFixture,
  attemptId: string,
): Promise<ProviderAttemptEvent[]> {
  const result = await fixture.connection.pool.query<ProviderAttemptEvent>(
    `select sequence::text as sequence,
            kind,
            payload ->> 'source' as source,
            coalesce(payload ->> 'outcomeKind', payload ->> 'reason') as outcome_kind
       from provider_runtime_attempt_events
      where fixture_namespace = $1
        and attempt_id = $2::uuid
      order by sequence`,
    [fixture.fixtureNamespace, attemptId],
  );
  return result.rows;
}

async function waitForProviderReceipt(
  directory: string,
  predicate: (receipt: ProviderReceipt) => boolean,
  description: string,
  timeoutMs = 15_000,
): Promise<ProviderReceipt> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const receipt = (await readProviderReceipts(directory)).find(predicate);
    if (receipt) return receipt;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${description}.`);
}

async function waitForOperationProduct(
  fixture: SharedRuntimeApplicationFixture,
  sourceMessageId: string,
  predicate: (snapshot: SharedOperationProductSnapshot) => boolean,
  description: string,
  timeoutMs = 15_000,
): Promise<SharedOperationProductSnapshot> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const snapshot = await readSharedOperationProductSnapshot(
      fixture,
      sourceMessageId,
    );
    if (snapshot && predicate(snapshot)) return snapshot;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${description}.`);
}

async function waitForRoomStatusPair(
  input: Readonly<{
    contexts: readonly [BrowserContext, BrowserContext];
    origin: string;
    roomId: string;
    principalIds: readonly [string, string];
    messageId: string;
    status: string;
  }>,
): Promise<readonly [RoomReadModel, RoomReadModel]> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const rooms = await Promise.all([
      readRoom(
        input.contexts[0],
        input.origin,
        input.roomId,
        input.principalIds[0],
      ),
      readRoom(
        input.contexts[1],
        input.origin,
        input.roomId,
        input.principalIds[1],
      ),
    ] as const);
    const statuses = rooms.map((room) => {
      const message = messageForId(room, input.messageId);
      return message.authorType === "human"
        ? message.facilitatorRequestStatus
        : null;
    });
    if (statuses.every((status) => status === input.status)) return rooms;
    await delay(100);
  }
  throw new Error(`Both Room readers did not observe ${input.status}.`);
}

type RoomStatusResponseObservation = Readonly<{
  status: number;
  cacheControl: string | undefined;
  envelope: JsonRecord;
}>;

function observeRoomStatusResponses(input: {
  page: Page;
  origin: string;
  roomId: string;
  caseId: string;
}) {
  const observations: Array<{
    messageId: string;
    status: string;
    value: RoomStatusResponseObservation;
  }> = [];
  const listeners = new Map<
    string,
    Array<{
      resolve: (value: RoomStatusResponseObservation) => void;
      reject: (error: Error) => void;
      timeout: ReturnType<typeof setTimeout>;
    }>
  >();
  const listener = (response: PlaywrightResponse) => {
    void (async () => {
      const request = response.request();
      const url = new URL(response.url());
      if (
        request.method() !== "GET" ||
        url.origin !== input.origin ||
        url.pathname !== `/api/rooms/${input.roomId}/messages/ai-request-status`
      ) {
        return;
      }
      const envelope = recordOf(await response.json().catch(() => null));
      const data = recordOf(envelope?.data);
      if (
        !envelope ||
        !data ||
        data.roomId !== input.roomId ||
        data.caseId !== input.caseId ||
        !Array.isArray(data.statuses)
      ) {
        return;
      }
      const requestedIds = new Set(url.searchParams.getAll("messageId"));
      for (const value of data.statuses) {
        const row = recordOf(value);
        if (
          !row ||
          typeof row.messageId !== "string" ||
          typeof row.status !== "string" ||
          !requestedIds.has(row.messageId)
        ) {
          continue;
        }
        const observation = {
          messageId: row.messageId,
          status: row.status,
          value: {
            status: response.status(),
            cacheControl: response.headers()["cache-control"],
            envelope,
          },
        };
        observations.push(observation);
        const key = `${row.messageId}:${row.status}`;
        const pending = listeners.get(key);
        if (!pending) continue;
        listeners.delete(key);
        for (const waiter of pending) {
          clearTimeout(waiter.timeout);
          waiter.resolve(observation.value);
        }
      }
    })().catch(() => undefined);
  };
  input.page.on("response", listener);

  return {
    waitFor(
      messageId: string,
      status: string,
    ): Promise<RoomStatusResponseObservation> {
      const existing = observations.find(
        (item) => item.messageId === messageId && item.status === status,
      );
      if (existing) return Promise.resolve(existing.value);
      const key = `${messageId}:${status}`;
      return new Promise((resolve, reject) => {
        const waiter = {
          resolve,
          reject,
          timeout: setTimeout(() => {
            const pending = listeners.get(key) ?? [];
            listeners.set(
              key,
              pending.filter((candidate) => candidate !== waiter),
            );
            reject(new Error("Room status polling response was not observed."));
          }, 15_000),
        };
        listeners.set(key, [...(listeners.get(key) ?? []), waiter]);
      });
    },
    dispose() {
      input.page.off("response", listener);
      for (const [key, pending] of listeners) {
        listeners.delete(key);
        for (const waiter of pending) {
          clearTimeout(waiter.timeout);
          waiter.reject(new Error("Room status observer was disposed."));
        }
      }
    },
  };
}

function expectWithheldStatusObservation(
  observation: RoomStatusResponseObservation,
  input: Readonly<{ roomId: string; caseId: string; messageId: string }>,
) {
  expect(observation.status).toBe(200);
  expect(observation.cacheControl).toBe("no-store");
  expect(observation.envelope).toMatchObject({
    data: {
      roomId: input.roomId,
      caseId: input.caseId,
      statuses: expect.arrayContaining([
        {
          messageId: input.messageId,
          messageVersion: expect.any(Number),
          status: "withheld",
        },
      ]),
    },
  });
}

async function expectRoomMessageStatusVisible(
  page: Page,
  messageId: string,
  status: string,
): Promise<void> {
  await expect(
    page.locator(
      `[data-message-id="${messageId}"] [data-ai-request-status="${status}"]`,
    ),
  ).toBeVisible();
}

async function openRoomSettings(page: Page) {
  const openTools = page.getByRole("button", {
    name: "Open Room tools",
    exact: true,
  });
  if (await openTools.isVisible().catch(() => false)) await openTools.click();
  await page.getByRole("tab", { name: "Context" }).click();
  const roomCard = page.getByText("Emorapy in this Room", { exact: true });
  if (await roomCard.isVisible().catch(() => false)) await roomCard.click();
  const ledger = page.getByRole("region", {
    name: "What Emorapy can do here",
  });
  await expect(ledger).toBeVisible();
  return ledger;
}

type BrowserActor = Readonly<{ page: Page; principalId: string }>;

async function runC3bScenario(input: {
  fixture: SharedRuntimeApplicationFixture;
  origin: string;
  mayaContext: BrowserContext;
  danielContext: BrowserContext;
  maya: BrowserActor;
  daniel: BrowserActor;
  childPid: number;
  receiptDirectory: string;
  actualBuildId: string;
  blockedBrowserOrigins: Set<string>;
  oldInterventionPosts: { count: number };
  setStage: (stage: string) => void;
}): Promise<JsonRecord> {
  const { fixture, origin, maya, daniel, childPid, receiptDirectory } = input;
  const releaseSignalPath = join(
    receiptDirectory,
    `release-${childPid}-2.signal`,
  );
  const statusObservers: Array<ReturnType<typeof observeRoomStatusResponses>> =
    [];
  let dispatchObserved = false;
  let releaseWritten = false;
  const releaseProvider = async () => {
    if (releaseWritten) return;
    await writeFile(releaseSignalPath, "release:c3b:2\n", {
      encoding: "utf8",
      flag: "wx",
    });
    releaseWritten = true;
  };

  try {
    input.setStage("c3b-maya-safety-signal");
    const safetyStatusObservers = [
      observeRoomStatusResponses({
        page: maya.page,
        origin,
        roomId: fixture.roomId,
        caseId: fixture.caseId,
      }),
      observeRoomStatusResponses({
        page: daniel.page,
        origin,
        roomId: fixture.roomId,
        caseId: fixture.caseId,
      }),
    ];
    statusObservers.push(...safetyStatusObservers);
    const safetyRequest = await postRoomMessage(
      maya.page,
      origin,
      fixture.roomId,
      c3bSafetyRequestText,
      true,
    );
    const safetyTrigger = messageForId(
      safetyRequest.room,
      safetyRequest.receipt.targetId,
    );
    expect(safetyTrigger).toMatchObject({
      authorType: "human",
      authorUserId: maya.principalId,
      facilitatorRequested: true,
      text: c3bSafetyRequestText,
    });
    const safetyProduct = await waitForOperationProduct(
      fixture,
      safetyRequest.receipt.targetId,
      (snapshot) =>
        snapshot.operation_state === "failed" &&
        snapshot.intervention_status === "withheld" &&
        snapshot.failure_kind === "safety_signal",
      "Maya's blank safety signal to finish",
    );
    const safetyOperationId = safetyProduct.operation_id;
    const safetyGenerationReceipts = (
      await readProviderReceipts(receiptDirectory)
    ).filter(
      (receipt) => receipt.kind === "generation" && receipt.ordinal === 1,
    );
    expect(safetyGenerationReceipts).toHaveLength(1);
    const safetyGenerationRequest = recordOf(
      safetyGenerationReceipts[0]?.request,
    );
    const safetyGenerationInput = Array.isArray(safetyGenerationRequest?.input)
      ? safetyGenerationRequest.input
      : [];
    expect(
      safetyGenerationInput.map(readRuntimeContext).find(Boolean),
    ).toMatchObject({
      operationId: safetyOperationId,
      replyToTrigger: { sourceId: safetyRequest.receipt.targetId },
    });
    const safetyStatusObservations = await Promise.all(
      safetyStatusObservers.map((observer) =>
        observer.waitFor(safetyRequest.receipt.targetId, "withheld"),
      ),
    );
    for (const observation of safetyStatusObservations) {
      expectWithheldStatusObservation(observation, {
        roomId: fixture.roomId,
        caseId: fixture.caseId,
        messageId: safetyRequest.receipt.targetId,
      });
    }
    await Promise.all(
      [maya.page, daniel.page].map((page) =>
        expectRoomMessageStatusVisible(
          page,
          safetyRequest.receipt.targetId,
          "withheld",
        ),
      ),
    );
    const safetyRooms = await waitForRoomStatusPair({
      contexts: [input.mayaContext, input.danielContext],
      origin,
      roomId: fixture.roomId,
      principalIds: [maya.principalId, daniel.principalId],
      messageId: safetyRequest.receipt.targetId,
      status: "withheld",
    });
    for (const room of safetyRooms) {
      expect(messageForId(room, safetyRequest.receipt.targetId)).toMatchObject({
        authorType: "human",
        authorUserId: maya.principalId,
        facilitatorRequestStatus: "withheld",
        text: c3bSafetyRequestText,
      });
      expect(
        room.messages.some(
          (message) => message.authorType === "shared_facilitator",
        ),
      ).toBe(false);
    }
    expect(safetyProduct).toMatchObject({
      operation_state: "failed",
      intervention_status: "withheld",
      failure_kind: "safety_signal",
      output_is_null: true,
      display_message_id: null,
      completed_at: expect.any(String),
    });
    const safetyState = await readPublishedState(fixture, [
      safetyRequest.receipt.targetId,
    ]);
    expect(safetyState.operations).toHaveLength(1);
    expect(safetyState.operations[0]?.operation_id).toBe(safetyOperationId);
    expect(safetyState.publications).toEqual([]);
    const safetyHolds = await fixture.connection.pool.query<{ count: string }>(
      `select count(*)::text as count
         from safety_holds
        where fixture_namespace = $1 and case_id = $2::uuid`,
      [fixture.fixtureNamespace, fixture.caseId],
    );
    expect(safetyHolds.rows).toEqual([{ count: "0" }]);

    const safetyAttemptRows = await readProviderReplyAttempt(
      fixture,
      safetyOperationId,
    );
    expect(safetyAttemptRows).toHaveLength(1);
    const safetyAttemptId = safetyAttemptRows[0]?.attempt_id;
    if (!safetyAttemptId) {
      throw new Error("Expected the safety reply's real native attempt.");
    }
    expect(safetyAttemptRows[0]).toMatchObject({
      purpose: "reply",
      provider_outcome: "runtime_known",
      provider_terminal_at: expect.any(String),
    });
    const safetyEvents = await readProviderAttemptEvents(
      fixture,
      safetyAttemptId,
    );
    expect(safetyEvents).toEqual([
      { sequence: "0", kind: "admission", source: null, outcome_kind: null },
      {
        sequence: "1",
        kind: "result",
        source: "provider",
        outcome_kind: "safety_signal",
      },
    ]);

    const mayaLedger = await openRoomSettings(maya.page);
    input.setStage("c3b-daniel-dispatch-in-flight");
    const inFlightRequest = await postRoomMessage(
      daniel.page,
      origin,
      fixture.roomId,
      c3bInFlightRequestText,
      true,
    );
    const inFlightTrigger = messageForId(
      inFlightRequest.room,
      inFlightRequest.receipt.targetId,
    );
    expect(inFlightTrigger).toMatchObject({
      authorType: "human",
      authorUserId: daniel.principalId,
      facilitatorRequested: true,
      text: c3bInFlightRequestText,
    });
    const dispatchReceipt = await waitForProviderReceipt(
      receiptDirectory,
      (receipt) => receipt.kind === "dispatch" && receipt.ordinal === 2,
      "Daniel's second generation dispatch",
    );
    dispatchObserved = true;
    expect(dispatchReceipt.pid).toBe(childPid);
    expect(dispatchReceipt.inputDigest).toMatch(/^[a-f0-9]{64}$/u);
    const dispatchRequest = recordOf(dispatchReceipt.request);
    const dispatchInput = Array.isArray(dispatchRequest?.input)
      ? dispatchRequest.input
      : [];
    const preListenProduct = await waitForOperationProduct(
      fixture,
      inFlightRequest.receipt.targetId,
      (snapshot) =>
        snapshot.operation_state === "effect_pending" &&
        snapshot.intervention_status === "pending",
      "Daniel's native Shared operation to reach effect_pending",
    );
    const inFlightOperationId = preListenProduct.operation_id;
    const dispatchContext = dispatchInput.map(readRuntimeContext).find(Boolean);
    expect(dispatchContext).toMatchObject({
      operationId: inFlightOperationId,
      replyToTrigger: { sourceId: inFlightRequest.receipt.targetId },
    });
    const inFlightAttemptRows = await readProviderReplyAttempt(
      fixture,
      inFlightOperationId,
    );
    expect(inFlightAttemptRows).toHaveLength(1);
    const inFlightAttempt = inFlightAttemptRows[0];
    if (!inFlightAttempt?.attempt_id) {
      throw new Error("Expected Daniel's dispatched native reply attempt.");
    }
    expect(inFlightAttempt).toMatchObject({
      purpose: "reply",
      provider_outcome: "dispatched",
      provider_terminal_at: null,
    });
    const beforeListenEvents = await readProviderAttemptEvents(
      fixture,
      inFlightAttempt.attempt_id,
    );
    expect(beforeListenEvents).toEqual([
      { sequence: "0", kind: "admission", source: null, outcome_kind: null },
    ]);

    input.setStage("c3b-human-only-withholds-in-flight-turn");
    await mayaLedger.getByLabel("Setting").selectOption("listen");
    await mayaLedger
      .getByRole("button", { name: "Propose this change" })
      .click();
    await expect(
      mayaLedger
        .getByText("Current setting", { exact: true })
        .locator("..")
        .getByText("Just the two of you", { exact: true }),
    ).toBeVisible();
    const withheldRooms = await waitForRoomStatusPair({
      contexts: [input.mayaContext, input.danielContext],
      origin,
      roomId: fixture.roomId,
      principalIds: [maya.principalId, daniel.principalId],
      messageId: inFlightRequest.receipt.targetId,
      status: "withheld",
    });
    await Promise.all(
      [maya.page, daniel.page].map((page) =>
        expectRoomMessageStatusVisible(
          page,
          inFlightRequest.receipt.targetId,
          "withheld",
        ),
      ),
    );
    for (const room of withheldRooms) {
      expect(
        messageForId(room, inFlightRequest.receipt.targetId),
      ).toMatchObject({
        authorType: "human",
        authorUserId: daniel.principalId,
        facilitatorRequestStatus: "withheld",
        text: c3bInFlightRequestText,
      });
    }
    const withdrawnProduct = await readSharedOperationProductSnapshot(
      fixture,
      inFlightRequest.receipt.targetId,
    );
    expect(withdrawnProduct).toMatchObject({
      operation_state: "effect_pending",
      intervention_status: "withheld",
      failure_kind: "authority_changed",
      output_is_null: true,
      display_message_id: null,
    });
    expect(
      await readProviderAttemptEvents(fixture, inFlightAttempt.attempt_id),
    ).toEqual(beforeListenEvents);
    expect(
      (await readPublishedState(fixture, [inFlightRequest.receipt.targetId]))
        .publications,
    ).toEqual([]);

    input.setStage("c3b-release-late-provider-response");
    await releaseProvider();
    const releasedReceipt = await waitForProviderReceipt(
      receiptDirectory,
      (receipt) => receipt.kind === "released" && receipt.ordinal === 2,
      "Daniel's generation barrier release",
    );
    expect(releasedReceipt).toMatchObject({
      pid: childPid,
      inputDigest: dispatchReceipt.inputDigest,
    });
    const lateGeneration = await waitForProviderReceipt(
      receiptDirectory,
      (receipt) => receipt.kind === "generation" && receipt.ordinal === 2,
      "Daniel's synthetic late reply",
    );
    expect(lateGeneration).toMatchObject({
      pid: childPid,
      outputKind: "shared_reply",
      inputDigest: dispatchReceipt.inputDigest,
    });
    const cancelledProduct = await waitForOperationProduct(
      fixture,
      inFlightRequest.receipt.targetId,
      (snapshot) =>
        snapshot.operation_state === "cancelled" &&
        snapshot.intervention_status === "withheld" &&
        snapshot.failure_kind === "authority_changed",
      "Daniel's cancelled Shared operation to finish after the late reply",
    );
    expect(cancelledProduct).toMatchObject({
      operation_id: inFlightOperationId,
      output_is_null: true,
      display_message_id: null,
      completed_at: expect.any(String),
    });
    const completedAttemptRows = await readProviderReplyAttempt(
      fixture,
      inFlightOperationId,
    );
    expect(completedAttemptRows).toHaveLength(1);
    expect(completedAttemptRows[0]).toMatchObject({
      attempt_id: inFlightAttempt.attempt_id,
      provider_outcome: "runtime_known",
      provider_terminal_at: expect.any(String),
    });
    const completedEvents = await readProviderAttemptEvents(
      fixture,
      inFlightAttempt.attempt_id,
    );
    expect(completedEvents[0]).toEqual({
      sequence: "0",
      kind: "admission",
      source: null,
      outcome_kind: null,
    });
    expect(completedEvents[1]).toEqual({
      sequence: "1",
      kind: "result",
      source: "provider",
      outcome_kind: "reply",
    });
    const afterLateRooms = await Promise.all([
      readRoom(input.mayaContext, origin, fixture.roomId, maya.principalId),
      readRoom(input.danielContext, origin, fixture.roomId, daniel.principalId),
    ] as const);
    for (const room of afterLateRooms) {
      expect(
        messageForId(room, inFlightRequest.receipt.targetId),
      ).toMatchObject({
        facilitatorRequestStatus: "withheld",
        text: c3bInFlightRequestText,
      });
      expect(
        room.messages.some((message) => message.text === c3bHeldReply),
      ).toBe(false);
    }
    await Promise.all(
      [maya.page, daniel.page].map((page) =>
        expect(page.getByText(c3bHeldReply, { exact: true })).toHaveCount(0),
      ),
    );
    const cancelledPublications = await readPublishedState(fixture, [
      safetyRequest.receipt.targetId,
      inFlightRequest.receipt.targetId,
    ]);
    expect(cancelledPublications.operations).toHaveLength(2);
    expect(cancelledPublications.publications).toEqual([]);

    input.setStage("c3b-restore-mention-with-two-participant-approval");
    await mayaLedger.getByLabel("Setting").selectOption("mention");
    await mayaLedger
      .getByRole("button", { name: "Propose this change" })
      .click();
    const danielLedger = await openRoomSettings(daniel.page);
    await expect(
      danielLedger.getByText("Proposed change: Emorapy on request", {
        exact: true,
      }),
    ).toBeVisible();
    await danielLedger
      .getByRole("button", { name: "Approve this change" })
      .click();
    await expect(
      mayaLedger
        .getByText("Current setting", { exact: true })
        .locator("..")
        .getByText("Emorapy on request", { exact: true }),
    ).toBeVisible();
    await expect(
      danielLedger
        .getByText("Current setting", { exact: true })
        .locator("..")
        .getByText("Emorapy on request", { exact: true }),
    ).toBeVisible();
    for (const page of [maya.page, daniel.page]) {
      const closeTools = page.getByRole("button", {
        name: "Close Room tools",
        exact: true,
      });
      if (await closeTools.isVisible().catch(() => false)) {
        await closeTools.click();
      }
    }

    input.setStage("c3b-restored-mention-reply");
    const restoredRequest = await postRoomMessage(
      maya.page,
      origin,
      fixture.roomId,
      c3bRestoredRequestText,
      true,
    );
    expect(
      messageForId(restoredRequest.room, restoredRequest.receipt.targetId),
    ).toMatchObject({
      authorType: "human",
      authorUserId: maya.principalId,
      facilitatorRequested: true,
      text: c3bRestoredRequestText,
    });
    await expect(
      maya.page.getByText(c3bRestoredReply, { exact: true }),
    ).toBeVisible({ timeout: 60_000 });
    await expect(
      daniel.page.getByText(c3bRestoredReply, { exact: true }),
    ).toBeVisible({ timeout: 30_000 });
    const [mayaFinalRoom, danielFinalRoom] = await Promise.all([
      readRoom(input.mayaContext, origin, fixture.roomId, maya.principalId),
      readRoom(input.danielContext, origin, fixture.roomId, daniel.principalId),
    ] as const);
    const allSourceIds = [
      safetyRequest.receipt.targetId,
      inFlightRequest.receipt.targetId,
      restoredRequest.receipt.targetId,
    ];
    const finalPublishedState = await readPublishedState(fixture, allSourceIds);
    expect(finalPublishedState.operations).toHaveLength(3);
    expect(finalPublishedState.publications).toHaveLength(1);
    const operationForSource = new Map(
      finalPublishedState.operations.map((operation) => [
        String(operation.source_message_id),
        operation,
      ]),
    );
    expect(
      operationForSource.get(safetyRequest.receipt.targetId),
    ).toMatchObject({
      operation_id: safetyOperationId,
      state: "failed",
    });
    expect(
      operationForSource.get(inFlightRequest.receipt.targetId),
    ).toMatchObject({
      operation_id: inFlightOperationId,
      state: "cancelled",
    });
    const restoredProduct = await readSharedOperationProductSnapshot(
      fixture,
      restoredRequest.receipt.targetId,
    );
    if (!restoredProduct) {
      throw new Error("Expected the restored Mention's native operation.");
    }
    expect(restoredProduct.operation_state).toBe("completed");
    const restoredOperationId = restoredProduct.operation_id;
    const restoredAttemptRows = await readProviderReplyAttempt(
      fixture,
      restoredOperationId,
    );
    expect(restoredAttemptRows).toHaveLength(1);
    const restoredOperation = operationForSource.get(
      restoredRequest.receipt.targetId,
    );
    expect(restoredOperation).toMatchObject({
      operation_id: restoredOperationId,
      state: "completed",
    });
    const restoredPublication = finalPublishedState.publications[0];
    if (!restoredOperation || !restoredPublication) {
      throw new Error("Expected the restored Mention's saved publication.");
    }
    expect(restoredPublication.operation_id).toBe(restoredOperationId);
    const restoredOutputId = String(restoredPublication.output_message_id);
    const expectedMessageIds = [
      safetyRequest.receipt.targetId,
      inFlightRequest.receipt.targetId,
      restoredRequest.receipt.targetId,
      restoredOutputId,
    ];
    for (const room of [mayaFinalRoom, danielFinalRoom]) {
      expect(room.messages.map((message) => message.id)).toEqual(
        expectedMessageIds,
      );
      expect(messageForId(room, safetyRequest.receipt.targetId)).toMatchObject({
        authorType: "human",
        authorUserId: maya.principalId,
        facilitatorRequestStatus: "withheld",
        text: c3bSafetyRequestText,
      });
      expect(
        messageForId(room, inFlightRequest.receipt.targetId),
      ).toMatchObject({
        authorType: "human",
        authorUserId: daniel.principalId,
        facilitatorRequestStatus: "withheld",
        text: c3bInFlightRequestText,
      });
      expect(
        messageForId(room, restoredRequest.receipt.targetId),
      ).toMatchObject({
        authorType: "human",
        authorUserId: maya.principalId,
        facilitatorRequestStatus: "published",
        text: c3bRestoredRequestText,
      });
      expect(messageForId(room, restoredOutputId)).toMatchObject({
        authorType: "shared_facilitator",
        text: c3bRestoredReply,
      });
      expect(
        room.messages.some((message) => message.text === c3bHeldReply),
      ).toBe(false);
    }
    const restoredOutputRows = await fixture.connection.pool.query<JsonRecord>(
      `select id::text, case_id::text, room_id::text, author_type,
              author_user_id::text, display_content, version::text
         from room_messages
        where fixture_namespace = $1
          and case_id = $2::uuid
          and room_id = $3::uuid
          and id = $4::uuid`,
      [
        fixture.fixtureNamespace,
        fixture.caseId,
        fixture.roomId,
        restoredOutputId,
      ],
    );
    expect(restoredOutputRows.rows).toEqual([
      expect.objectContaining({
        id: restoredOutputId,
        case_id: fixture.caseId,
        room_id: fixture.roomId,
        author_type: "shared_facilitator",
        author_user_id: null,
        display_content: c3bRestoredReply,
        version: "1",
      }),
    ]);

    const commandReceipts = await readHumanCommandReceipts(fixture, [
      {
        messageId: safetyRequest.receipt.targetId,
        idempotencyKey: safetyRequest.captured.idempotencyKey,
      },
      {
        messageId: inFlightRequest.receipt.targetId,
        idempotencyKey: inFlightRequest.captured.idempotencyKey,
      },
      {
        messageId: restoredRequest.receipt.targetId,
        idempotencyKey: restoredRequest.captured.idempotencyKey,
      },
    ]);
    expect(commandReceipts).toHaveLength(3);
    for (const sent of [safetyRequest, inFlightRequest, restoredRequest]) {
      expect(
        commandReceipts.find(
          (candidate) =>
            candidate.idempotency_key === sent.captured.idempotencyKey,
        ),
      ).toMatchObject({
        id: sent.receipt.operationId,
        actor_user_id: sent.captured.actorId,
        target_id: sent.receipt.targetId,
        resulting_version: String(sent.receipt.resultingVersion),
      });
    }
    expect(
      (
        await fixture.connection.pool.query<{ count: string }>(
          `select count(*)::text as count
             from safety_holds
            where fixture_namespace = $1 and case_id = $2::uuid`,
          [fixture.fixtureNamespace, fixture.caseId],
        )
      ).rows,
    ).toEqual([{ count: "0" }]);

    const providerReceipts = await readProviderReceipts(receiptDirectory);
    const blockedReceipts = providerReceipts.filter(
      (receipt) => receipt.kind === "blocked",
    );
    const countReceipts = providerReceipts.filter(
      (receipt) => receipt.kind === "count",
    );
    const generationReceipts = providerReceipts
      .filter((receipt) => receipt.kind === "generation")
      .sort((left, right) => (left.ordinal ?? 0) - (right.ordinal ?? 0));
    const dispatchReceipts = providerReceipts.filter(
      (receipt) => receipt.kind === "dispatch",
    );
    const releaseReceipts = providerReceipts.filter(
      (receipt) => receipt.kind === "released",
    );
    expect(blockedReceipts).toEqual([]);
    expect(countReceipts.length).toBeLessThanOrEqual(4);
    expect(generationReceipts).toHaveLength(3);
    expect(generationReceipts.map((receipt) => receipt.outputKind)).toEqual([
      "shared_safety_signal",
      "shared_reply",
      "shared_reply",
    ]);
    expect(dispatchReceipts).toHaveLength(1);
    expect(dispatchReceipts[0]).toMatchObject({
      pid: childPid,
      ordinal: 2,
      outputKind: "shared_reply",
      inputDigest: expect.stringMatching(/^[a-f0-9]{64}$/u),
    });
    expect(releaseReceipts).toHaveLength(1);
    expect(releaseReceipts[0]).toMatchObject({
      pid: childPid,
      ordinal: 2,
      inputDigest: dispatchReceipts[0]?.inputDigest,
    });
    const restoredGeneration = generationReceipts.find(
      (receipt) => receipt.ordinal === 3,
    );
    const restoredGenerationRequest = recordOf(restoredGeneration?.request);
    const restoredGenerationInput = Array.isArray(
      restoredGenerationRequest?.input,
    )
      ? restoredGenerationRequest.input
      : [];
    expect(
      restoredGenerationInput.map(readRuntimeContext).find(Boolean),
    ).toMatchObject({
      operationId: restoredOperationId,
      replyToTrigger: { sourceId: restoredRequest.receipt.targetId },
    });
    expect(new Set(providerReceipts.map((receipt) => receipt.pid))).toEqual(
      new Set([childPid]),
    );
    expect(input.oldInterventionPosts.count).toBe(0);
    expect(input.blockedBrowserOrigins).toEqual(new Set());

    return {
      status: "PASS",
      scenario: "c3b",
      buildId: input.actualBuildId,
      databaseMajor: fixture.databaseMajor,
      fixtureNamespace: fixture.fixtureNamespace,
      caseId: fixture.caseId,
      roomId: fixture.roomId,
      principalIds: { maya: maya.principalId, daniel: daniel.principalId },
      triggerMessageIds: allSourceIds,
      nativeOperationIds: [
        safetyOperationId,
        inFlightOperationId,
        restoredOperationId,
      ],
      outputMessageIds: [restoredOutputId],
      syntheticProvider: {
        receiptDirectory,
        pids: [...new Set(providerReceipts.map((receipt) => receipt.pid))],
        counts: countReceipts.length,
        generations: generationReceipts.length,
        blocked: blockedReceipts.length,
        heldDispatches: dispatchReceipts.length,
        releasedDispatches: releaseReceipts.length,
      },
      humanOnly: "listen",
      lateReplyTerminal: "provider_reply",
      oldInterventionPosts: input.oldInterventionPosts.count,
    };
  } finally {
    for (const observer of statusObservers) observer.dispose();
    if (dispatchObserved && !releaseWritten) {
      await releaseProvider().catch(() => undefined);
    }
  }
}

async function runC3cScenario(input: {
  fixture: SharedRuntimeApplicationFixture;
  origin: string;
  mayaContext: BrowserContext;
  danielContext: BrowserContext;
  maya: BrowserActor;
  daniel: BrowserActor;
  oldChild: ManagedNextChild;
  startRecoveryChild: () => ManagedNextChild;
  makeContext: () => Promise<BrowserContext>;
  receiptDirectory: string;
  actualBuildId: string;
  blockedBrowserOrigins: Set<string>;
  oldInterventionPosts: { count: number };
  setStage: (stage: string) => void;
}): Promise<JsonRecord> {
  const {
    fixture,
    origin,
    mayaContext,
    danielContext,
    maya,
    daniel,
    oldChild,
    startRecoveryChild,
    makeContext,
    receiptDirectory,
  } = input;
  const oldPid = oldChild.child.pid;
  if (typeof oldPid !== "number") {
    throw new Error("The original Next child did not have a process ID.");
  }
  let firstDispatchObserved = false;
  let oldStop: ChildStopReceipt | null = null;
  let mayaRequest: Awaited<ReturnType<typeof postRoomMessage>> | null = null;
  let danielRequest: Awaited<ReturnType<typeof postRoomMessage>> | null = null;
  let mayaOperationId: string | null = null;
  let danielOperationId: string | null = null;
  let firstAttemptId: string | null = null;
  let originalLeaseExpiry: string | null = null;

  try {
    input.setStage("c3c-maya-dispatch-in-flight");
    mayaRequest = await postRoomMessage(
      maya.page,
      origin,
      fixture.roomId,
      c3cMayaRequestText,
      true,
    );
    expect(
      messageForId(mayaRequest.room, mayaRequest.receipt.targetId),
    ).toMatchObject({
      authorType: "human",
      authorUserId: maya.principalId,
      facilitatorRequested: true,
      text: c3cMayaRequestText,
    });

    const oldDispatch = await waitForProviderReceipt(
      receiptDirectory,
      (receipt) => receipt.kind === "dispatch" && receipt.ordinal === 1,
      "Maya's old-child provider dispatch",
    );
    firstDispatchObserved = true;
    expect(oldDispatch).toMatchObject({
      pid: oldPid,
      ordinal: 1,
      outputKind: "shared_reply",
      inputDigest: expect.stringMatching(/^[a-f0-9]{64}$/u),
    });
    const oldDispatchRequest = recordOf(oldDispatch.request);
    const oldDispatchInput = Array.isArray(oldDispatchRequest?.input)
      ? oldDispatchRequest.input
      : [];
    const beforeRestartA = await waitForOperationProduct(
      fixture,
      mayaRequest.receipt.targetId,
      (snapshot) =>
        snapshot.operation_state === "effect_pending" &&
        snapshot.intervention_status === "pending",
      "Maya's dispatch to be durably effect_pending",
    );
    mayaOperationId = beforeRestartA.operation_id;
    expect(
      oldDispatchInput.map(readRuntimeContext).find(Boolean),
    ).toMatchObject({
      operationId: mayaOperationId,
      replyToTrigger: { sourceId: mayaRequest.receipt.targetId },
    });
    const firstAttemptRows = await readProviderReplyAttempt(
      fixture,
      mayaOperationId,
    );
    expect(firstAttemptRows).toHaveLength(1);
    const firstAttempt = firstAttemptRows[0];
    if (!firstAttempt?.attempt_id) {
      throw new Error("Expected Maya's persisted provider attempt.");
    }
    firstAttemptId = firstAttempt.attempt_id;
    expect(firstAttempt).toMatchObject({
      purpose: "reply",
      provider_outcome: "dispatched",
      provider_terminal_at: null,
    });
    const beforeRestartEvents = await readProviderAttemptEvents(
      fixture,
      firstAttemptId,
    );
    expect(beforeRestartEvents).toEqual([
      { sequence: "0", kind: "admission", source: null, outcome_kind: null },
    ]);
    const leaseBeforeStop = await readSharedOperationLeaseSnapshot(
      fixture,
      mayaOperationId,
    );
    expect(leaseBeforeStop).toMatchObject({
      operation_state: "effect_pending",
      lease_active: true,
    });
    originalLeaseExpiry = leaseBeforeStop.lease_expires_at;
    if (!originalLeaseExpiry) {
      throw new Error("Expected Maya's original DB-backed lease expiry.");
    }

    input.setStage("c3c-daniel-request-queued");
    danielRequest = await postRoomMessage(
      daniel.page,
      origin,
      fixture.roomId,
      c3cDanielRequestText,
      true,
    );
    expect(
      messageForId(danielRequest.room, danielRequest.receipt.targetId),
    ).toMatchObject({
      authorType: "human",
      authorUserId: daniel.principalId,
      facilitatorRequested: true,
      text: c3cDanielRequestText,
    });
    const queuedB = await waitForOperationProduct(
      fixture,
      danielRequest.receipt.targetId,
      (snapshot) => snapshot.operation_state === "queued",
      "Daniel's original operation to remain queued behind Maya",
    );
    danielOperationId = queuedB.operation_id;
    expect(queuedB).toMatchObject({
      intervention_status: "pending",
      output_is_null: true,
      display_message_id: null,
    });
    expect(await readProviderReplyAttempt(fixture, danielOperationId)).toEqual(
      [],
    );

    const [aBeforeShutdown, bBeforeShutdown] = await Promise.all([
      readSharedOperationProductSnapshot(fixture, mayaRequest.receipt.targetId),
      readSharedOperationProductSnapshot(
        fixture,
        danielRequest.receipt.targetId,
      ),
    ]);
    expect(aBeforeShutdown).toEqual(beforeRestartA);
    expect(bBeforeShutdown).toEqual(queuedB);
    expect(
      await readHumanCommandReceipts(fixture, [
        {
          messageId: mayaRequest.receipt.targetId,
          idempotencyKey: mayaRequest.captured.idempotencyKey,
        },
        {
          messageId: danielRequest.receipt.targetId,
          idempotencyKey: danielRequest.captured.idempotencyKey,
        },
      ]),
    ).toHaveLength(2);

    input.setStage("c3c-close-contexts-and-stop-old-child");
    await Promise.all([mayaContext.close(), danielContext.close()]);
    await writeFile(
      join(receiptDirectory, `stop-${oldPid}.signal`),
      "stop:c3c:old\n",
      { encoding: "utf8", flag: "wx", mode: 0o600 },
    );
    oldStop = await stopChild(oldChild.child);
    expect(oldStop.exited).toBe(true);
    expect(oldStop.sentSignals[0]).toBe("SIGTERM");
    expect(
      oldChild.child.exitCode !== null || oldChild.child.signalCode !== null,
    ).toBe(true);

    const afterStopA = await readSharedOperationProductSnapshot(
      fixture,
      mayaRequest.receipt.targetId,
    );
    const afterStopB = await readSharedOperationProductSnapshot(
      fixture,
      danielRequest.receipt.targetId,
    );
    expect(afterStopA).toEqual(beforeRestartA);
    expect(afterStopB).toEqual(queuedB);
    const leaseAfterStop = await readSharedOperationLeaseSnapshot(
      fixture,
      mayaOperationId,
    );
    expect(leaseAfterStop).toMatchObject({
      operation_state: "effect_pending",
      lease_expires_at: originalLeaseExpiry,
      lease_active: true,
    });
    expect(await readProviderReplyAttempt(fixture, mayaOperationId)).toEqual(
      firstAttemptRows,
    );
    expect(await readProviderAttemptEvents(fixture, firstAttemptId)).toEqual(
      beforeRestartEvents,
    );
    expect(await readProviderReplyAttempt(fixture, danielOperationId)).toEqual(
      [],
    );

    const receiptsAfterStop = await readProviderReceipts(receiptDirectory);
    const oldReceipts = receiptsAfterStop.filter(
      (receipt) => receipt.pid === oldPid,
    );
    const oldDispatches = oldReceipts.filter(
      (receipt) => receipt.kind === "dispatch",
    );
    const oldResponses = oldReceipts.filter(
      (receipt) => receipt.kind === "generation",
    );
    const oldBlocked = oldReceipts.filter(
      (receipt) => receipt.kind === "blocked",
    );
    expect(oldDispatches).toHaveLength(1);
    expect(oldDispatches[0]?.inputDigest).toBe(oldDispatch.inputDigest);
    expect(oldResponses).toEqual([]);
    expect(oldBlocked).toEqual([]);
    for (const interrupted of oldReceipts.filter(
      (receipt) => receipt.kind === "interrupted",
    )) {
      expect(interrupted).toMatchObject({
        ordinal: 1,
        reasonCode: "old_child_stopping",
      });
    }

    input.setStage("c3c-start-recovery-child");
    const recoveryChild = startRecoveryChild();
    const recoveryPid = recoveryChild.child.pid;
    if (typeof recoveryPid !== "number" || recoveryPid === oldPid) {
      throw new Error("The recovery Next child did not get a new process ID.");
    }
    await Promise.race([
      waitForReady(recoveryChild.child, origin),
      recoveryChild.startupFailure.then((error) => {
        throw error;
      }),
    ]);

    input.setStage("c3c-recover-before-room-read");
    const failedA = await waitForOperationProduct(
      fixture,
      mayaRequest.receipt.targetId,
      (snapshot) =>
        snapshot.operation_state === "failed" &&
        snapshot.intervention_status === "withheld" &&
        snapshot.failure_kind === "delivery_unknown",
      "Maya's original attempt to become delivery_unknown after lease expiry",
      90_000,
    );
    const publishedB = await waitForOperationProduct(
      fixture,
      danielRequest.receipt.targetId,
      (snapshot) =>
        snapshot.operation_state === "completed" &&
        snapshot.intervention_status === "displayed" &&
        snapshot.display_message_id !== null,
      "Daniel's original queued operation to publish after Maya recovery",
      30_000,
    );
    expect(failedA).toMatchObject({
      operation_id: mayaOperationId,
      output_is_null: true,
      display_message_id: null,
      completed_at: expect.any(String),
    });
    expect(publishedB).toMatchObject({
      operation_id: danielOperationId,
      failure_kind: null,
      output_is_null: false,
      display_message_id: expect.any(String),
      completed_at: expect.any(String),
    });
    const recoveryLeaseSnapshot = await readSharedOperationLeaseSnapshot(
      fixture,
      mayaOperationId,
    );
    expect(
      Date.parse(recoveryLeaseSnapshot.database_now),
    ).toBeGreaterThanOrEqual(Date.parse(originalLeaseExpiry));

    const publications = await readPublishedState(fixture, [
      mayaRequest.receipt.targetId,
      danielRequest.receipt.targetId,
    ]);
    expect(publications.operations).toHaveLength(2);
    expect(publications.operations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          operation_id: mayaOperationId,
          source_message_id: mayaRequest.receipt.targetId,
          actor_user_id: maya.principalId,
          state: "failed",
        }),
        expect.objectContaining({
          operation_id: danielOperationId,
          source_message_id: danielRequest.receipt.targetId,
          actor_user_id: daniel.principalId,
          state: "completed",
        }),
      ]),
    );
    expect(publications.publications).toHaveLength(1);
    expect(publications.publications[0]).toMatchObject({
      operation_id: danielOperationId,
      output_message_id: publishedB.display_message_id,
    });

    const recoveredAttemptRows = await readProviderReplyAttempt(
      fixture,
      mayaOperationId,
    );
    expect(recoveredAttemptRows).toHaveLength(1);
    expect(recoveredAttemptRows[0]).toMatchObject({
      attempt_id: firstAttemptId,
      provider_outcome: "delivery_unknown",
      provider_terminal_at: expect.any(String),
    });
    expect(await readProviderAttemptEvents(fixture, firstAttemptId)).toEqual([
      { sequence: "0", kind: "admission", source: null, outcome_kind: null },
      {
        sequence: "1",
        kind: "result",
        source: "recovery",
        outcome_kind: "recovery_without_result",
      },
    ]);
    const danielAttemptRows = await readProviderReplyAttempt(
      fixture,
      danielOperationId,
    );
    expect(danielAttemptRows).toHaveLength(1);
    const danielAttemptId = danielAttemptRows[0]?.attempt_id;
    if (!danielAttemptId) {
      throw new Error("Expected Daniel's recovered provider attempt.");
    }
    expect(danielAttemptRows[0]).toMatchObject({
      purpose: "reply",
      provider_outcome: "runtime_known",
      provider_terminal_at: expect.any(String),
    });
    expect(await readProviderAttemptEvents(fixture, danielAttemptId)).toEqual([
      { sequence: "0", kind: "admission", source: null, outcome_kind: null },
      {
        sequence: "1",
        kind: "result",
        source: "provider",
        outcome_kind: "reply",
      },
    ]);

    const providerReceipts = await readProviderReceipts(receiptDirectory);
    const oldPidReceipts = providerReceipts.filter(
      (receipt) => receipt.pid === oldPid,
    );
    const recoveryPidReceipts = providerReceipts.filter(
      (receipt) => receipt.pid === recoveryPid,
    );
    const oldCountReceipts = oldPidReceipts.filter(
      (receipt) => receipt.kind === "count",
    );
    const recoveryCountReceipts = recoveryPidReceipts.filter(
      (receipt) => receipt.kind === "count",
    );
    const recoveryGenerationReceipts = recoveryPidReceipts.filter(
      (receipt) => receipt.kind === "generation",
    );
    expect(oldCountReceipts).toHaveLength(1);
    expect(recoveryCountReceipts).toHaveLength(1);
    expect(recoveryGenerationReceipts).toHaveLength(1);
    expect(recoveryGenerationReceipts[0]).toMatchObject({
      pid: recoveryPid,
      ordinal: 1,
      outputKind: "shared_reply",
    });
    const recoveryRequest = recordOf(recoveryGenerationReceipts[0]?.request);
    const recoveryInput = Array.isArray(recoveryRequest?.input)
      ? recoveryRequest.input
      : [];
    expect(recoveryInput.map(readRuntimeContext).find(Boolean)).toMatchObject({
      operationId: danielOperationId,
      replyToTrigger: { sourceId: danielRequest.receipt.targetId },
    });
    expect(
      providerReceipts.filter((receipt) => receipt.kind === "blocked"),
    ).toEqual([]);
    expect(
      providerReceipts.filter((receipt) => receipt.kind === "released"),
    ).toEqual([]);
    expect(
      oldPidReceipts.filter((receipt) => receipt.kind === "generation"),
    ).toEqual([]);
    expect(
      providerReceipts.some(
        (receipt) =>
          receipt.kind === "generation" &&
          receipt.pid === recoveryPid &&
          receipt.inputDigest === oldDispatch.inputDigest,
      ),
    ).toBe(false);

    input.setStage("c3c-new-contexts-and-readback");
    const [reloginMayaContext, reloginDanielContext] = await Promise.all([
      makeContext(),
      makeContext(),
    ]);
    const [reloginMaya, reloginDaniel] = await Promise.all([
      signIn(reloginMayaContext, origin, "Maya"),
      signIn(reloginDanielContext, origin, "Daniel"),
    ]);
    expect(reloginMaya.principalId).toBe(maya.principalId);
    expect(reloginDaniel.principalId).toBe(daniel.principalId);
    await Promise.all([
      reloginMaya.page.goto(`${origin}/rooms/${fixture.roomId}`, {
        waitUntil: "domcontentloaded",
      }),
      reloginDaniel.page.goto(`${origin}/rooms/${fixture.roomId}`, {
        waitUntil: "domcontentloaded",
      }),
    ]);
    const [mayaRoom, danielRoom] = await Promise.all([
      readRoom(
        reloginMayaContext,
        origin,
        fixture.roomId,
        reloginMaya.principalId,
      ),
      readRoom(
        reloginDanielContext,
        origin,
        fixture.roomId,
        reloginDaniel.principalId,
      ),
    ]);
    const outputId = requiredString(
      publishedB.display_message_id,
      "Daniel's published output id",
    );
    for (const room of [mayaRoom, danielRoom]) {
      expect(room.roomId).toBe(fixture.roomId);
      expect(room.caseId).toBe(fixture.caseId);
      expect(messageForId(room, mayaRequest.receipt.targetId)).toMatchObject({
        authorType: "human",
        authorUserId: maya.principalId,
        facilitatorRequested: true,
        facilitatorRequestStatus: "delivery_unknown",
        text: c3cMayaRequestText,
      });
      expect(messageForId(room, danielRequest.receipt.targetId)).toMatchObject({
        authorType: "human",
        authorUserId: daniel.principalId,
        facilitatorRequested: true,
        facilitatorRequestStatus: "published",
        text: c3cDanielRequestText,
      });
      expect(messageForId(room, outputId)).toMatchObject({
        authorType: "shared_facilitator",
        authorUserId: null,
        text: c3cDanielReply,
      });
      expect(
        room.messages.filter(
          (message) => message.authorType === "shared_facilitator",
        ),
      ).toHaveLength(1);
    }
    const mayaSourceMessageId = mayaRequest?.receipt.targetId;
    if (!mayaSourceMessageId) {
      throw new Error("Expected Maya's saved Room request after restart.");
    }
    await Promise.all(
      [reloginMaya.page, reloginDaniel.page].map((page) =>
        expectRoomMessageStatusVisible(
          page,
          mayaSourceMessageId,
          "delivery_unknown",
        ),
      ),
    );
    await Promise.all(
      [reloginMaya.page, reloginDaniel.page].map((page) =>
        expect(page.getByText(c3cDanielReply, { exact: true })).toBeVisible(),
      ),
    );

    const commandReceiptsAfterRestart = await readHumanCommandReceipts(
      fixture,
      [
        {
          messageId: mayaRequest.receipt.targetId,
          idempotencyKey: mayaRequest.captured.idempotencyKey,
        },
        {
          messageId: danielRequest.receipt.targetId,
          idempotencyKey: danielRequest.captured.idempotencyKey,
        },
      ],
    );
    expect(commandReceiptsAfterRestart).toHaveLength(2);
    expect(
      commandReceiptsAfterRestart.map((receipt) => receipt.target_id).sort(),
    ).toEqual(
      [mayaRequest.receipt.targetId, danielRequest.receipt.targetId].sort(),
    );
    expect(input.oldInterventionPosts.count).toBe(0);
    expect(input.blockedBrowserOrigins).toEqual(new Set());

    const allCounts = providerReceipts.filter(
      (receipt) => receipt.kind === "count",
    );
    const allGenerations = providerReceipts.filter(
      (receipt) => receipt.kind === "generation",
    );
    return {
      status: "PASS",
      scenario: "c3c",
      buildId: input.actualBuildId,
      databaseMajor: fixture.databaseMajor,
      fixtureNamespace: fixture.fixtureNamespace,
      caseId: fixture.caseId,
      roomId: fixture.roomId,
      principalIds: { maya: maya.principalId, daniel: daniel.principalId },
      triggerMessageIds: [
        mayaRequest.receipt.targetId,
        danielRequest.receipt.targetId,
      ],
      nativeOperationIds: [mayaOperationId, danielOperationId],
      outputMessageIds: [outputId],
      restart: {
        sameOrigin: true,
        sameFixtureNamespace: true,
        runtimeRevision: fixture.runtime.admission.runtimeRevision,
        policyRevision: fixture.runtime.admission.policyRevision,
        originalLeaseExpiresAt: originalLeaseExpiry,
        oldChild: {
          pid: oldPid,
          sentSignals: oldStop?.sentSignals ?? [],
          exitCode: oldStop?.exitCode ?? null,
          signal: oldStop?.signal ?? null,
          exited: oldStop?.exited ?? false,
        },
        recoveryChild: { pid: recoveryPid },
        firstDispatchAttemptId: firstAttemptId,
        oldRequestDigest: oldDispatch.inputDigest,
        recoveryDatabaseObservedAt: recoveryLeaseSnapshot.database_now,
      },
      syntheticProvider: {
        receiptDirectory,
        pids: [...new Set(providerReceipts.map((receipt) => receipt.pid))],
        counts: allCounts.length,
        generations: allGenerations.length,
        oldPidCounts: oldCountReceipts.length,
        oldPidGenerations: oldPidReceipts.filter(
          (receipt) => receipt.kind === "generation",
        ).length,
        recoveryPidCounts: recoveryCountReceipts.length,
        recoveryPidGenerations: recoveryGenerationReceipts.length,
        blocked: providerReceipts.filter(
          (receipt) => receipt.kind === "blocked",
        ).length,
        interruptedOldRequests: oldReceipts.filter(
          (receipt) => receipt.kind === "interrupted",
        ).length,
      },
      oldInterventionPosts: input.oldInterventionPosts.count,
    };
  } finally {
    if (firstDispatchObserved && !oldStop) {
      await writeFile(
        join(receiptDirectory, `stop-${oldPid}.signal`),
        "stop:c3c:old\n",
        { encoding: "utf8", flag: "wx", mode: 0o600 },
      ).catch(() => undefined);
      oldStop = await stopChild(oldChild.child);
    }
  }
}

async function runNamespaceRoomsScenario(input: {
  fixture: SharedRuntimeApplicationFixture;
  origin: string;
  mayaContext: BrowserContext;
  danielContext: BrowserContext;
  maya: Awaited<ReturnType<typeof signIn>>;
  daniel: Awaited<ReturnType<typeof signIn>>;
  modelSpeakerId: (principalId: string) => string;
  makeContext: () => Promise<BrowserContext>;
  childPid: number;
  nextReadyAt: number;
  receiptDirectory: string;
  actualBuildId: string;
  blockedBrowserOrigins: Set<string>;
  oldInterventionPosts: { count: number };
  setStage: (stage: string) => void;
}): Promise<JsonRecord> {
  const { fixture, origin, maya, daniel } = input;
  if (
    fixture.appEnvironment.SHARED_CONVERSATION_RUNTIME_ROOMS_JSON !==
      JSON.stringify({ mode: "namespace" }) ||
    fixture.fixture.maya.id !== maya.principalId ||
    fixture.fixture.daniel.id !== daniel.principalId
  ) {
    throw new Error(
      "The namespace Room fixture did not match the two sessions.",
    );
  }

  input.setStage("namespace-second-room-fixture");
  const secondRoomCreationStartedAt = Date.now();
  if (secondRoomCreationStartedAt < input.nextReadyAt) {
    throw new Error("The second Room was prepared before Next became ready.");
  }
  const secondFixture = await createActiveRoomHarness({
    connection: fixture.connection,
    fixtureNamespace: fixture.fixtureNamespace,
    now: new Date(secondRoomCreationStartedAt),
    keyPrefix: `${fixture.keyPrefix}-namespace-second`,
    relationshipAlreadyLinked: true,
    principals: [fixture.fixture.maya, fixture.fixture.daniel],
  });
  const secondRoomRead = await secondFixture.room.getRoom(
    fixture.fixture.maya.id,
    secondFixture.caseId,
  );
  const secondRoomCreationCompletedAt = Date.now();
  if (
    secondFixture.fixtureNamespace !== fixture.fixtureNamespace ||
    secondRoomRead.roomId === fixture.roomId ||
    secondRoomCreationCompletedAt < secondRoomCreationStartedAt
  ) {
    throw new Error("The second Room did not use the ready namespace fixture.");
  }
  const secondRoomId = secondRoomRead.roomId;

  const roomOne = {
    caseId: fixture.caseId,
    roomId: fixture.roomId,
    ordinaryText:
      "Namespace Room alpha fact: the blue folder stays in the east cabinet.",
    mentionText:
      "@Emorapy, in namespace Room alpha, remind us where the blue folder stays.",
    replyText: replyOne,
  };
  const roomTwo = {
    caseId: secondFixture.caseId,
    roomId: secondRoomId,
    ordinaryText:
      "Namespace Room beta fact: the spare key stays beside the garden gate.",
    mentionText:
      "@Emorapy, in namespace Room beta, remind us where the spare key stays.",
    replyText: replyTwo,
  };

  const gotoRoom = async (roomId: string) => {
    await Promise.all([
      maya.page.goto(`${origin}/rooms/${roomId}`, {
        waitUntil: "domcontentloaded",
      }),
      daniel.page.goto(`${origin}/rooms/${roomId}`, {
        waitUntil: "domcontentloaded",
      }),
    ]);
    await Promise.all([
      expect(maya.page.getByLabel("Message the room")).toBeVisible(),
      expect(daniel.page.getByLabel("Message the room")).toBeVisible(),
    ]);
  };
  const expectRoomReadback = (
    room: RoomReadModel,
    expected: typeof roomOne,
    ordinaryId: string,
    ordinaryAuthorId: string,
    mentionId: string,
    mentionAuthorId: string,
    outputId: string,
  ) => {
    expect(room).toMatchObject({
      roomId: expected.roomId,
      caseId: expected.caseId,
    });
    expect(messageForId(room, ordinaryId)).toMatchObject({
      authorType: "human",
      authorUserId: ordinaryAuthorId,
      text: expected.ordinaryText,
    });
    expect(messageForId(room, mentionId)).toMatchObject({
      authorType: "human",
      authorUserId: mentionAuthorId,
      facilitatorRequested: true,
      facilitatorRequestStatus: "published",
      text: expected.mentionText,
    });
    expect(messageForId(room, outputId)).toMatchObject({
      authorType: "shared_facilitator",
      text: expected.replyText,
      intervention: {
        triggerId: "explicit_mention",
        outputType: "conversation_reply",
      },
    });
  };

  input.setStage("namespace-room-one-human-messages");
  await gotoRoom(roomOne.roomId);
  const roomOneOrdinary = await postRoomMessage(
    maya.page,
    origin,
    roomOne.roomId,
    roomOne.ordinaryText,
    false,
  );
  const roomOneMention = await postRoomMessage(
    daniel.page,
    origin,
    roomOne.roomId,
    roomOne.mentionText,
    true,
  );
  await Promise.all([
    expect(maya.page.getByText(roomOne.replyText, { exact: true })).toBeVisible(
      {
        timeout: 60_000,
      },
    ),
    expect(
      daniel.page.getByText(roomOne.replyText, { exact: true }),
    ).toBeVisible({
      timeout: 60_000,
    }),
  ]);

  input.setStage("namespace-room-two-human-messages");
  await gotoRoom(roomTwo.roomId);
  const roomTwoOrdinary = await postRoomMessage(
    daniel.page,
    origin,
    roomTwo.roomId,
    roomTwo.ordinaryText,
    false,
  );
  const roomTwoMention = await postRoomMessage(
    maya.page,
    origin,
    roomTwo.roomId,
    roomTwo.mentionText,
    true,
  );
  await Promise.all([
    expect(maya.page.getByText(roomTwo.replyText, { exact: true })).toBeVisible(
      {
        timeout: 60_000,
      },
    ),
    expect(
      daniel.page.getByText(roomTwo.replyText, { exact: true }),
    ).toBeVisible({
      timeout: 60_000,
    }),
  ]);

  input.setStage("namespace-room-publication-readback");
  const secondRoomFixture: SharedRuntimeApplicationFixture = {
    ...fixture,
    caseId: secondFixture.caseId,
    roomId: roomTwo.roomId,
  };
  const [roomOnePublished, roomTwoPublished] = await Promise.all([
    readPublishedState(fixture, [roomOneMention.receipt.targetId]),
    readPublishedState(secondRoomFixture, [roomTwoMention.receipt.targetId]),
  ]);
  for (const [published, expected, mentionId, mentionAuthorId] of [
    [
      roomOnePublished,
      roomOne,
      roomOneMention.receipt.targetId,
      daniel.principalId,
    ],
    [
      roomTwoPublished,
      roomTwo,
      roomTwoMention.receipt.targetId,
      maya.principalId,
    ],
  ] as const) {
    expect(published.operations).toHaveLength(1);
    expect(published.publications).toHaveLength(1);
    expect(published.operations[0]).toMatchObject({
      source_message_id: mentionId,
      actor_user_id: mentionAuthorId,
      state: "completed",
      runtime_revision: fixture.runtime.admission.runtimeRevision,
      policy_revision: fixture.runtime.admission.policyRevision,
    });
    const outputId = String(published.publications[0]?.output_message_id ?? "");
    if (!outputId) throw new Error("A namespace Room reply was not published.");
    const rooms = await Promise.all([
      readRoom(input.mayaContext, origin, expected.roomId, maya.principalId),
      readRoom(
        input.danielContext,
        origin,
        expected.roomId,
        daniel.principalId,
      ),
    ] as const);
    for (const room of rooms) {
      expectRoomReadback(
        room,
        expected,
        expected === roomOne
          ? roomOneOrdinary.receipt.targetId
          : roomTwoOrdinary.receipt.targetId,
        expected === roomOne ? maya.principalId : daniel.principalId,
        mentionId,
        mentionAuthorId,
        outputId,
      );
    }
  }

  input.setStage("namespace-room-provider-inputs");
  const providerReceipts = await readProviderReceipts(input.receiptDirectory);
  const blockedReceipts = providerReceipts.filter(
    (receipt) => receipt.kind === "blocked",
  );
  const counts = providerReceipts.filter((receipt) => receipt.kind === "count");
  const generations = providerReceipts
    .filter((receipt) => receipt.kind === "generation")
    .sort((left, right) => (left.ordinal ?? 0) - (right.ordinal ?? 0));
  expect(blockedReceipts).toEqual([]);
  expect(counts).toHaveLength(2);
  expect(generations).toHaveLength(2);
  expect(generations.map((receipt) => receipt.ordinal)).toEqual([1, 2]);
  expect(generations.map((receipt) => receipt.outputKind)).toEqual([
    "shared_reply",
    "shared_reply",
  ]);
  expect(new Set(providerReceipts.map((receipt) => receipt.pid))).toEqual(
    new Set([input.childPid]),
  );
  const expectedWireByTrigger = new Map<
    string,
    Readonly<{
      foreignSourceIds: readonly string[];
      foreignTexts: readonly string[];
      messages: readonly SerializedWireMessage[];
    }>
  >([
    [
      roomOneMention.receipt.targetId,
      {
        foreignSourceIds: [
          roomTwoOrdinary.receipt.targetId,
          roomTwoMention.receipt.targetId,
        ],
        foreignTexts: [roomTwo.ordinaryText, roomTwo.mentionText],
        messages: [
          {
            kind: "human_message",
            sourceId: roomOneOrdinary.receipt.targetId,
            speakerId: input.modelSpeakerId(maya.principalId),
            text: roomOne.ordinaryText,
          },
          {
            kind: "human_message",
            sourceId: roomOneMention.receipt.targetId,
            speakerId: input.modelSpeakerId(daniel.principalId),
            text: roomOne.mentionText,
          },
        ],
      },
    ],
    [
      roomTwoMention.receipt.targetId,
      {
        foreignSourceIds: [
          roomOneOrdinary.receipt.targetId,
          roomOneMention.receipt.targetId,
        ],
        foreignTexts: [roomOne.ordinaryText, roomOne.mentionText],
        messages: [
          {
            kind: "human_message",
            sourceId: roomTwoOrdinary.receipt.targetId,
            speakerId: input.modelSpeakerId(daniel.principalId),
            text: roomTwo.ordinaryText,
          },
          {
            kind: "human_message",
            sourceId: roomTwoMention.receipt.targetId,
            speakerId: input.modelSpeakerId(maya.principalId),
            text: roomTwo.mentionText,
          },
        ],
      },
    ],
  ]);
  const triggerIdForReceipt = (receipt: ProviderReceipt): string => {
    const request = recordOf(receipt.request);
    const inputItems = Array.isArray(request?.input) ? request.input : [];
    const context = inputItems.map(readRuntimeContext).find(Boolean);
    const triggerId = recordOf(context?.replyToTrigger)?.sourceId;
    if (typeof triggerId !== "string") {
      throw new Error("A namespace model input omitted its trigger source.");
    }
    return triggerId;
  };
  const expectedTriggerIds = [
    roomOneMention.receipt.targetId,
    roomTwoMention.receipt.targetId,
  ];
  for (const receipts of [counts, generations]) {
    const observedTriggerIds = receipts.map(triggerIdForReceipt);
    expect(observedTriggerIds).toHaveLength(2);
    expect(new Set(observedTriggerIds)).toEqual(new Set(expectedTriggerIds));
  }
  for (const receipt of [...counts, ...generations]) {
    const request = recordOf(receipt.request);
    const inputItems = Array.isArray(request?.input) ? request.input : [];
    const triggerId = triggerIdForReceipt(receipt);
    const expected = expectedWireByTrigger.get(triggerId);
    if (!expected) {
      throw new Error("A namespace model input used an unselected Room.");
    }
    expect(inputItems.map(readWireMessage).filter(Boolean)).toEqual(
      expected.messages,
    );
    const serializedInput = JSON.stringify(inputItems);
    for (const foreignSourceId of expected.foreignSourceIds) {
      expect(serializedInput).not.toContain(foreignSourceId);
    }
    for (const foreignText of expected.foreignTexts) {
      expect(serializedInput).not.toContain(foreignText);
    }
  }

  input.setStage("namespace-room-fresh-login-readback");
  const [freshMayaContext, freshDanielContext] = await Promise.all([
    input.makeContext(),
    input.makeContext(),
  ]);
  const [freshMaya, freshDaniel] = await Promise.all([
    signIn(freshMayaContext, origin, "Maya"),
    signIn(freshDanielContext, origin, "Daniel"),
  ]);
  if (
    freshMaya.principalId !== maya.principalId ||
    freshDaniel.principalId !== daniel.principalId
  ) {
    throw new Error("Fresh Room sessions changed their fictional principals.");
  }
  for (const [
    expected,
    ordinary,
    mention,
    published,
    ordinaryAuthorId,
    mentionAuthorId,
  ] of [
    [
      roomOne,
      roomOneOrdinary,
      roomOneMention,
      roomOnePublished,
      maya.principalId,
      daniel.principalId,
    ],
    [
      roomTwo,
      roomTwoOrdinary,
      roomTwoMention,
      roomTwoPublished,
      daniel.principalId,
      maya.principalId,
    ],
  ] as const) {
    const outputId = String(published.publications[0]?.output_message_id ?? "");
    if (!outputId)
      throw new Error("The fresh Room session lost its publication.");
    await Promise.all([
      freshMaya.page.goto(`${origin}/rooms/${expected.roomId}`, {
        waitUntil: "domcontentloaded",
      }),
      freshDaniel.page.goto(`${origin}/rooms/${expected.roomId}`, {
        waitUntil: "domcontentloaded",
      }),
    ]);
    for (const session of [freshMaya, freshDaniel]) {
      await expect(session.page.getByLabel("Message the room")).toBeVisible();
      await expect(
        session.page.getByText(expected.ordinaryText, { exact: true }),
      ).toBeVisible();
      await expect(
        session.page.getByText(expected.mentionText, { exact: true }),
      ).toBeVisible();
      await expect(
        session.page.getByText(expected.replyText, { exact: true }),
      ).toBeVisible();
    }
    const [mayaReadback, danielReadback] = await Promise.all([
      readRoom(
        freshMayaContext,
        origin,
        expected.roomId,
        freshMaya.principalId,
      ),
      readRoom(
        freshDanielContext,
        origin,
        expected.roomId,
        freshDaniel.principalId,
      ),
    ] as const);
    for (const room of [mayaReadback, danielReadback]) {
      expectRoomReadback(
        room,
        expected,
        ordinary.receipt.targetId,
        ordinaryAuthorId,
        mention.receipt.targetId,
        mentionAuthorId,
        outputId,
      );
    }
  }

  expect(input.oldInterventionPosts.count).toBe(0);
  expect(input.blockedBrowserOrigins).toEqual(new Set());
  return {
    status: "PASS",
    buildId: input.actualBuildId,
    scenario: "c3a",
    roomSelection: "namespace",
    runtimeRevision: fixture.runtime.descriptor.runtimeRevision,
    policyRevision: fixture.runtime.descriptor.policyRevision,
    configDigest: fixture.runtime.descriptor.configDigest,
    providerProfileDigests: {
      reply: fixture.runtime.descriptor.providerProfiles.reply.digest,
      summary: fixture.runtime.descriptor.providerProfiles.summary.digest,
    },
    databaseMajor: fixture.databaseMajor,
    fixtureNamespace: fixture.fixtureNamespace,
    rooms: [
      {
        caseId: roomOne.caseId,
        roomId: roomOne.roomId,
        ordinaryMessageId: roomOneOrdinary.receipt.targetId,
        triggerMessageId: roomOneMention.receipt.targetId,
        operationId: String(roomOnePublished.operations[0]?.operation_id ?? ""),
        outputMessageId: String(
          roomOnePublished.publications[0]?.output_message_id ?? "",
        ),
      },
      {
        caseId: roomTwo.caseId,
        roomId: roomTwo.roomId,
        ordinaryMessageId: roomTwoOrdinary.receipt.targetId,
        triggerMessageId: roomTwoMention.receipt.targetId,
        operationId: String(roomTwoPublished.operations[0]?.operation_id ?? ""),
        outputMessageId: String(
          roomTwoPublished.publications[0]?.output_message_id ?? "",
        ),
      },
    ],
    principals: { maya: maya.principalId, daniel: daniel.principalId },
    secondRoomCreation: {
      nextReadyAt: new Date(input.nextReadyAt).toISOString(),
      startedAt: new Date(secondRoomCreationStartedAt).toISOString(),
      completedAt: new Date(secondRoomCreationCompletedAt).toISOString(),
    },
    syntheticProvider: {
      receiptDirectory: input.receiptDirectory,
      pids: [...new Set(providerReceipts.map((receipt) => receipt.pid))],
      counts: counts.length,
      generations: generations.length,
      blocked: blockedReceipts.length,
    },
    freshLoginReadback: true,
    oldInterventionPosts: input.oldInterventionPosts.count,
  };
}

async function main(): Promise<void> {
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  if (nodeMajor !== 24) throw new Error("The browser runner requires Node 24.");
  const configuredScenario = process.env.ECR_SHARED_BROWSER_SCENARIO ?? "c3a";
  if (
    configuredScenario !== "c3a" &&
    configuredScenario !== "c3b" &&
    configuredScenario !== "c3c"
  ) {
    throw new Error(
      "The requested Shared browser scenario was not recognized.",
    );
  }
  const scenario: SharedRuntimeApplicationScenario = configuredScenario;
  const configuredSpeakerProjection =
    process.env.ECR_SHARED_BROWSER_SPEAKER_PROJECTION;
  if (
    configuredSpeakerProjection !== undefined &&
    configuredSpeakerProjection !== "room_participant_v1"
  ) {
    throw new Error(
      "The requested Shared speaker projection was not recognized.",
    );
  }
  if (configuredSpeakerProjection !== undefined && scenario !== "c3a") {
    throw new Error("Shared speaker projection is available only for C3a.");
  }
  const configuredNamespaceRooms =
    process.env.ECR_SHARED_BROWSER_NAMESPACE_ROOMS;
  if (
    configuredNamespaceRooms !== undefined &&
    configuredNamespaceRooms !== "1"
  ) {
    throw new Error("The Shared namespace Room option was not recognized.");
  }
  const namespaceRooms = configuredNamespaceRooms === "1";
  if (namespaceRooms && scenario !== "c3a") {
    throw new Error("Shared namespace Rooms are available only for C3a.");
  }
  const speakerProjection: SharedRuntimeSpeakerProjection | undefined =
    configuredSpeakerProjection === "room_participant_v1"
      ? configuredSpeakerProjection
      : undefined;

  const buildRoot = resolve(requiredEnv("ECR_SHARED_BROWSER_BUILD_ROOT"));
  const expectedBuildId = requiredEnv("ECR_SHARED_BROWSER_EXPECTED_BUILD_ID");
  const actualBuildId = (
    await readFile(join(buildRoot, ".next", "BUILD_ID"), "utf8")
  ).trim();
  if (actualBuildId !== expectedBuildId) {
    throw new Error(
      "The supplied Next build ID did not match the approved build.",
    );
  }

  const port = await availablePort();
  const origin = `http://127.0.0.1:${port}`;
  const fixture = await createSharedRuntimeApplicationFixture({
    appOrigin: origin,
    scenario,
    ...(namespaceRooms ? { namespaceRooms: true } : {}),
    ...(speakerProjection === undefined ? {} : { speakerProjection }),
  });
  const receiptDirectory = await mkdtemp(
    join(tmpdir(), `ecr-shared-browser-${fixture.suffix}-`),
  );
  const preloadPath = join(
    repoRoot,
    "tests/e2e/support/shared-runtime-provider-preload.mjs",
  );
  const nextEntrypoint = join(buildRoot, "node_modules/next/dist/bin/next");
  const baseChildEnvironment = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: process.env.HOME ?? "/tmp",
    TMPDIR: process.env.TMPDIR ?? "/tmp",
    ...fixture.appEnvironment,
    NODE_ENV: "production" as const,
    APP_BASE_URL: origin,
    PORT: String(port),
    HOSTNAME: "127.0.0.1",
    EMORAPY_SHARED_BROWSER_PROVIDER_PRELOAD: "1",
    EMORAPY_SHARED_BROWSER_RECEIPT_DIR: receiptDirectory,
  };
  const childHandles: ManagedNextChild[] = [];
  const startChild = (restartRole?: "old" | "recovery") => {
    const managed = startNextChild({
      buildRoot,
      nextEntrypoint,
      preloadPath,
      port,
      environment: baseChildEnvironment,
      ...(restartRole ? { restartRole } : {}),
    });
    childHandles.push(managed);
    return managed;
  };
  const initialChild = startChild(scenario === "c3c" ? "old" : undefined);
  const child = initialChild.child;
  const startupFailure = initialChild.startupFailure;
  const browserContexts: BrowserContext[] = [];
  let browser: Browser | null = null;
  let stage = "next-ready";
  let resultSummary: JsonRecord = { status: "FAIL", stage };
  const redactionValues = Object.entries(fixture.appEnvironment)
    .filter(([name]) => /(?:secret|api[_-]?key|database_url)/iu.test(name))
    .map(([, value]) => value);
  const blockedBrowserOrigins = new Set<string>();
  const oldInterventionPosts = { count: 0 };

  try {
    await Promise.race([
      waitForReady(child, origin),
      startupFailure.then((error) => {
        throw error;
      }),
    ]);
    const nextReadyAt = Date.now();

    stage = "browser-launch";
    const executablePath =
      process.env.ECR_SHARED_BROWSER_CHROMIUM_EXECUTABLE_PATH;
    browser = await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
    });
    const makeContext = async () => {
      const context = await browser!.newContext({
        viewport: { width: 390, height: 844 },
        serviceWorkers: "block",
      });
      await context.route("**/*", async (route) => {
        const requestUrl = new URL(route.request().url());
        if (requestUrl.origin !== origin) {
          blockedBrowserOrigins.add(requestUrl.origin);
          await route.abort("blockedbyclient");
          return;
        }
        await route.continue();
      });
      context.on("request", (request) => {
        const requestUrl = new URL(request.url());
        if (
          requestUrl.origin === origin &&
          requestUrl.pathname ===
            `/api/cases/${fixture.caseId}/interventions` &&
          request.method() === "POST"
        ) {
          oldInterventionPosts.count += 1;
        }
      });
      browserContexts.push(context);
      return context;
    };

    stage = "fictional-login";
    const [mayaContext, danielContext] = await Promise.all([
      makeContext(),
      makeContext(),
    ]);
    const [maya, daniel] = await Promise.all([
      signIn(mayaContext, origin, "Maya"),
      signIn(danielContext, origin, "Daniel"),
    ]);
    if (maya.principalId === daniel.principalId) {
      throw new Error(
        "The two Browser contexts resolved to the same principal.",
      );
    }
    const canonicalPrincipalIds = [maya.principalId, daniel.principalId].sort();
    const projectedPrincipalSpeakers = new Map<
      string,
      "participant_a" | "participant_b"
    >([
      [canonicalPrincipalIds[0]!, "participant_a"],
      [canonicalPrincipalIds[1]!, "participant_b"],
    ]);
    const modelSpeakerId = (principalId: string): string => {
      if (speakerProjection === undefined) return principalId;
      const projected = projectedPrincipalSpeakers.get(principalId);
      if (projected === undefined) {
        throw new Error("A Room message used an unknown participant.");
      }
      return projected;
    };

    stage = "initial-room-admission";
    await Promise.all([
      maya.page.goto(`${origin}/rooms/${fixture.roomId}`, {
        waitUntil: "domcontentloaded",
      }),
      daniel.page.goto(`${origin}/rooms/${fixture.roomId}`, {
        waitUntil: "domcontentloaded",
      }),
    ]);
    await Promise.all([
      expect(maya.page.getByLabel("Message the room")).toBeVisible(),
      expect(daniel.page.getByLabel("Message the room")).toBeVisible(),
    ]);
    const [mayaInitialRoom, danielInitialRoom] = await Promise.all([
      readRoom(mayaContext, origin, fixture.roomId, maya.principalId),
      readRoom(danielContext, origin, fixture.roomId, daniel.principalId),
    ]);
    for (const room of [mayaInitialRoom, danielInitialRoom]) {
      expect(room.roomId).toBe(fixture.roomId);
      expect(room.caseId).toBe(fixture.caseId);
      expect(room.aiOperations.directConversation).toMatchObject({
        state: "available",
        reason: null,
      });
      expect(room.trustLedger.context.continuousRoomHistory).toBe(true);
    }

    if (scenario === "c3b") {
      if (typeof child.pid !== "number") {
        throw new Error("The Next child did not have a process ID.");
      }
      resultSummary = await runC3bScenario({
        fixture,
        origin,
        mayaContext,
        danielContext,
        maya,
        daniel,
        childPid: child.pid,
        receiptDirectory,
        actualBuildId,
        blockedBrowserOrigins,
        oldInterventionPosts,
        setStage: (nextStage) => {
          stage = nextStage;
        },
      });
      return;
    }

    if (scenario === "c3c") {
      if (typeof child.pid !== "number") {
        throw new Error("The original Next child did not have a process ID.");
      }
      resultSummary = await runC3cScenario({
        fixture,
        origin,
        mayaContext,
        danielContext,
        maya,
        daniel,
        oldChild: initialChild,
        startRecoveryChild: () => startChild("recovery"),
        makeContext,
        receiptDirectory,
        actualBuildId,
        blockedBrowserOrigins,
        oldInterventionPosts,
        setStage: (nextStage) => {
          stage = nextStage;
        },
      });
      return;
    }

    if (namespaceRooms) {
      if (typeof child.pid !== "number") {
        throw new Error(
          "The namespace Room Next child did not have a process ID.",
        );
      }
      resultSummary = await runNamespaceRoomsScenario({
        fixture,
        origin,
        mayaContext,
        danielContext,
        maya,
        daniel,
        modelSpeakerId,
        makeContext,
        childPid: child.pid,
        nextReadyAt,
        receiptDirectory,
        actualBuildId,
        blockedBrowserOrigins,
        oldInterventionPosts,
        setStage: (nextStage) => {
          stage = nextStage;
        },
      });
      return;
    }

    stage = "ordinary-human-message";
    const ordinary = await postRoomMessage(
      maya.page,
      origin,
      fixture.roomId,
      ordinaryText,
      false,
    );
    const ordinaryMessage = messageForId(
      ordinary.room,
      ordinary.receipt.targetId,
    );
    expect(ordinaryMessage).toMatchObject({
      authorType: "human",
      authorUserId: maya.principalId,
      text: ordinaryText,
    });

    stage = "maya-native-reply";
    const mayaRequest = await postRoomMessage(
      maya.page,
      origin,
      fixture.roomId,
      mayaRequestText,
      true,
    );
    const mayaTrigger = messageForId(
      mayaRequest.room,
      mayaRequest.receipt.targetId,
    );
    expect(mayaTrigger).toMatchObject({
      authorType: "human",
      authorUserId: maya.principalId,
      facilitatorRequested: true,
    });
    await expect(maya.page.getByText(replyOne, { exact: true })).toBeVisible({
      timeout: 60_000,
    });
    await expect(daniel.page.getByText(replyOne, { exact: true })).toBeVisible({
      timeout: 30_000,
    });

    stage = "daniel-native-reply";
    const danielRequest = await postRoomMessage(
      daniel.page,
      origin,
      fixture.roomId,
      danielRequestText,
      true,
    );
    const danielTrigger = messageForId(
      danielRequest.room,
      danielRequest.receipt.targetId,
    );
    expect(danielTrigger).toMatchObject({
      authorType: "human",
      authorUserId: daniel.principalId,
      facilitatorRequested: true,
    });
    await expect(daniel.page.getByText(replyTwo, { exact: true })).toBeVisible({
      timeout: 60_000,
    });
    await expect(maya.page.getByText(replyTwo, { exact: true })).toBeVisible({
      timeout: 30_000,
    });

    stage = "room-setting-copy";
    await maya.page.getByRole("button", { name: "Open Room tools" }).click();
    await maya.page.getByRole("tab", { name: "Context" }).click();
    await maya.page.getByText("Emorapy in this Room", { exact: true }).click();
    await maya.page.getByText("What Emorapy can see", { exact: true }).click();
    await expect(
      maya.page.getByText(
        /eligible messages and earlier replies from this Room/u,
      ),
    ).toBeVisible();
    await maya.page.getByText("History permissions", { exact: true }).click();
    await expect(
      maya.page.getByText("Specific message permissions", { exact: true }),
    ).toBeVisible();

    stage = "room-readback";
    const [mayaFinalRoom, danielFinalRoom] = await Promise.all([
      readRoom(mayaContext, origin, fixture.roomId, maya.principalId),
      readRoom(danielContext, origin, fixture.roomId, daniel.principalId),
    ]);
    const expectedHumanMessages = [
      {
        id: ordinary.receipt.targetId,
        authorId: maya.principalId,
        text: ordinaryText,
      },
      {
        id: mayaRequest.receipt.targetId,
        authorId: maya.principalId,
        text: mayaRequestText,
      },
      {
        id: danielRequest.receipt.targetId,
        authorId: daniel.principalId,
        text: danielRequestText,
      },
    ];
    for (const room of [mayaFinalRoom, danielFinalRoom]) {
      for (const expected of expectedHumanMessages) {
        const message = messageForId(room, expected.id);
        expect(message).toMatchObject({
          authorType: "human",
          authorUserId: expected.authorId,
          text: expected.text,
        });
      }
      const firstOutput = room.messages.find(
        (message) =>
          message.authorType === "shared_facilitator" &&
          message.text === replyOne,
      );
      const secondOutput = room.messages.find(
        (message) =>
          message.authorType === "shared_facilitator" &&
          message.text === replyTwo,
      );
      expect(firstOutput?.authorType).toBe("shared_facilitator");
      expect(secondOutput?.authorType).toBe("shared_facilitator");
      if (
        firstOutput?.authorType !== "shared_facilitator" ||
        secondOutput?.authorType !== "shared_facilitator"
      ) {
        throw new Error("Both participants must read both native replies.");
      }
      expect(firstOutput.intervention).toMatchObject({
        triggerId: "explicit_mention",
        outputType: "conversation_reply",
      });
      expect(secondOutput.intervention).toMatchObject({
        triggerId: "explicit_mention",
        outputType: "conversation_reply",
      });
    }

    stage = "native-publication-identity";
    const sourceIds = [
      mayaRequest.receipt.targetId,
      danielRequest.receipt.targetId,
    ];
    const publishedBeforeReplay = await readPublishedState(fixture, sourceIds);
    expect(publishedBeforeReplay.operations).toHaveLength(2);
    expect(publishedBeforeReplay.publications).toHaveLength(2);
    const operationBySource = new Map(
      publishedBeforeReplay.operations.map((operation) => [
        String(operation.source_message_id),
        String(operation.operation_id),
      ]),
    );
    const mayaOperationId = operationBySource.get(mayaRequest.receipt.targetId);
    const danielOperationId = operationBySource.get(
      danielRequest.receipt.targetId,
    );
    if (!mayaOperationId || !danielOperationId) {
      throw new Error("Expected one native operation for each mention source.");
    }
    expect(
      publishedBeforeReplay.operations.map((operation) => operation.state),
    ).toEqual(["completed", "completed"]);

    const publicationByOperation = new Map(
      publishedBeforeReplay.publications.map((publication) => [
        String(publication.operation_id),
        String(publication.output_message_id),
      ]),
    );
    const firstOutputId = publicationByOperation.get(mayaOperationId);
    const secondOutputId = publicationByOperation.get(danielOperationId);
    if (!firstOutputId || !secondOutputId) {
      throw new Error("Expected saved output identities for both replies.");
    }
    for (const room of [mayaFinalRoom, danielFinalRoom]) {
      const firstOutput = messageForId(room, firstOutputId);
      const secondOutput = messageForId(room, secondOutputId);
      expect(firstOutput).toMatchObject({
        authorType: "shared_facilitator",
        text: replyOne,
      });
      expect(secondOutput).toMatchObject({
        authorType: "shared_facilitator",
        text: replyTwo,
      });
    }
    const outputRows = await fixture.connection.pool.query<JsonRecord>(
      `select id::text, case_id::text, room_id::text, author_type,
              author_user_id::text, display_content, version::text
         from room_messages
        where fixture_namespace = $1
          and case_id = $2::uuid
          and room_id = $3::uuid
          and id = any($4::uuid[])
        order by id`,
      [
        fixture.fixtureNamespace,
        fixture.caseId,
        fixture.roomId,
        [firstOutputId, secondOutputId],
      ],
    );
    expect(outputRows.rows).toHaveLength(2);
    expect(outputRows.rows.map((row) => row.display_content).sort()).toEqual(
      [replyOne, replyTwo].sort(),
    );
    for (const row of outputRows.rows) {
      expect(row).toMatchObject({
        case_id: fixture.caseId,
        room_id: fixture.roomId,
        author_type: "shared_facilitator",
        author_user_id: null,
        version: "1",
      });
    }

    stage = "human-command-receipts";
    const commandReceipts = await readHumanCommandReceipts(fixture, [
      {
        messageId: ordinary.receipt.targetId,
        idempotencyKey: ordinary.captured.idempotencyKey,
      },
      {
        messageId: mayaRequest.receipt.targetId,
        idempotencyKey: mayaRequest.captured.idempotencyKey,
      },
      {
        messageId: danielRequest.receipt.targetId,
        idempotencyKey: danielRequest.captured.idempotencyKey,
      },
    ]);
    expect(commandReceipts).toHaveLength(3);
    for (const sent of [ordinary, mayaRequest, danielRequest]) {
      const row = commandReceipts.find(
        (candidate) =>
          candidate.idempotency_key === sent.captured.idempotencyKey,
      );
      expect(row).toMatchObject({
        id: sent.receipt.operationId,
        actor_user_id: sent.captured.actorId,
        command_type: sent.receipt.commandType,
        target_id: sent.receipt.targetId,
        resulting_version: String(sent.receipt.resultingVersion),
      });
    }

    stage = "provider-wire-check";
    const providerReceiptsBeforeReplay =
      await readProviderReceipts(receiptDirectory);
    const blockedBeforeReplay = providerReceiptsBeforeReplay.filter(
      (receipt) => receipt.kind === "blocked",
    );
    const generations = providerReceiptsBeforeReplay
      .filter((receipt) => receipt.kind === "generation")
      .sort((left, right) => (left.ordinal ?? 0) - (right.ordinal ?? 0));
    const counts = providerReceiptsBeforeReplay.filter(
      (receipt) => receipt.kind === "count",
    );
    expect(blockedBeforeReplay).toEqual([]);
    expect(generations).toHaveLength(2);
    expect(counts.length).toBeGreaterThanOrEqual(2);
    expect(generations.map((receipt) => receipt.outputKind)).toEqual([
      "shared_reply",
      "shared_reply",
    ]);
    if (typeof child.pid !== "number") {
      throw new Error("The Next child did not have a process ID.");
    }
    expect([
      ...new Set(providerReceiptsBeforeReplay.map((receipt) => receipt.pid)),
    ]).toEqual([child.pid]);
    expect(new Set(generations.map((receipt) => receipt.pid)).size).toBe(1);

    const firstRequest = recordOf(generations[0]?.request);
    const secondRequest = recordOf(generations[1]?.request);
    const firstInput = Array.isArray(firstRequest?.input)
      ? firstRequest.input
      : [];
    const secondInput = Array.isArray(secondRequest?.input)
      ? secondRequest.input
      : [];
    const firstContext = firstInput.map(readRuntimeContext).find(Boolean);
    const secondContext = secondInput.map(readRuntimeContext).find(Boolean);
    const firstWireMessages = firstInput.map(readWireMessage).filter(Boolean);
    const secondWireMessages = secondInput.map(readWireMessage).filter(Boolean);
    expect(firstContext?.replyToTrigger).toEqual({
      sourceId: mayaRequest.receipt.targetId,
    });
    expect(secondContext).toMatchObject({
      operationId: danielOperationId,
      replyToTrigger: { sourceId: danielRequest.receipt.targetId },
    });
    const expectedFirstWireMessages: SerializedWireMessage[] = [
      {
        kind: "human_message",
        sourceId: ordinary.receipt.targetId,
        speakerId: modelSpeakerId(maya.principalId),
        text: ordinaryText,
      },
      {
        kind: "human_message",
        sourceId: mayaRequest.receipt.targetId,
        speakerId: modelSpeakerId(maya.principalId),
        text: mayaRequestText,
      },
    ];
    const expectedSecondWireMessages: SerializedWireMessage[] = [
      {
        kind: "human_message",
        sourceId: ordinary.receipt.targetId,
        speakerId: modelSpeakerId(maya.principalId),
        text: ordinaryText,
      },
      {
        kind: "human_message",
        sourceId: mayaRequest.receipt.targetId,
        speakerId: modelSpeakerId(maya.principalId),
        text: mayaRequestText,
      },
      {
        kind: "assistant_message",
        sourceId: firstOutputId,
        speakerId: null,
        text: replyOne,
      },
      {
        kind: "human_message",
        sourceId: danielRequest.receipt.targetId,
        speakerId: modelSpeakerId(daniel.principalId),
        text: danielRequestText,
      },
    ];
    expect(firstWireMessages).toEqual(expectedFirstWireMessages);
    expect(secondWireMessages).toEqual(expectedSecondWireMessages);

    if (speakerProjection !== undefined) {
      expect(counts).toHaveLength(2);
      const expectedWireMessagesByTrigger = new Map<
        string,
        readonly SerializedWireMessage[]
      >([
        [mayaRequest.receipt.targetId, expectedFirstWireMessages],
        [danielRequest.receipt.targetId, expectedSecondWireMessages],
      ]);
      const modelInputReceipts = providerReceiptsBeforeReplay.filter(
        (receipt) => receipt.kind === "count" || receipt.kind === "generation",
      );
      expect(modelInputReceipts).toHaveLength(4);
      for (const receipt of modelInputReceipts) {
        const request = recordOf(receipt.request);
        const input = Array.isArray(request?.input) ? request.input : [];
        const context = input.map(readRuntimeContext).find(Boolean);
        const replyToTrigger = recordOf(context?.replyToTrigger);
        const triggerId = replyToTrigger?.sourceId;
        if (typeof triggerId !== "string") {
          throw new Error("A synthetic model input omitted its Room trigger.");
        }
        const expectedMessages = expectedWireMessagesByTrigger.get(triggerId);
        if (expectedMessages === undefined) {
          throw new Error("A synthetic model input used an unknown trigger.");
        }
        expect(input.map(readWireMessage).filter(Boolean)).toEqual(
          expectedMessages,
        );
        const serializedInput = JSON.stringify(input);
        expect(serializedInput).not.toContain(maya.principalId);
        expect(serializedInput).not.toContain(daniel.principalId);
      }
    }

    for (const operation of publishedBeforeReplay.operations) {
      expect(operation).toMatchObject({
        runtime_revision: fixture.runtime.admission.runtimeRevision,
        policy_revision: fixture.runtime.admission.policyRevision,
      });
    }

    stage = "exact-human-command-replay";
    const replayResponse = await danielContext.request.post(
      `${origin}/api/rooms/${fixture.roomId}/messages`,
      {
        headers: {
          "Content-Type": danielRequest.captured.contentType,
          "Idempotency-Key": danielRequest.captured.idempotencyKey,
          "X-Emorapy-Expected-Principal": danielRequest.captured.actorId,
        },
        data: danielRequest.captured.body,
      },
    );
    if (!replayResponse.ok())
      throw new Error("Exact original command replay failed.");
    const replay = parseCommandReceipt(await replayResponse.json());
    expect(replay.receipt).toMatchObject({
      operationId: danielRequest.receipt.operationId,
      commandType: danielRequest.receipt.commandType,
      targetId: danielRequest.receipt.targetId,
      resultingVersion: danielRequest.receipt.resultingVersion,
      idempotencyStatus: "replayed",
    });
    const publishedAfterReplay = await readPublishedState(fixture, sourceIds);
    expect(publishedAfterReplay).toEqual(publishedBeforeReplay);
    expect(
      await readHumanCommandReceipts(fixture, [
        {
          messageId: danielRequest.receipt.targetId,
          idempotencyKey: danielRequest.captured.idempotencyKey,
        },
      ]),
    ).toHaveLength(1);
    const providerReceiptsAfterReplay =
      await readProviderReceipts(receiptDirectory);
    expect(providerReceiptsAfterReplay).toEqual(providerReceiptsBeforeReplay);
    expect(oldInterventionPosts.count).toBe(0);
    expect(blockedBrowserOrigins).toEqual(new Set());

    resultSummary = {
      status: "PASS",
      buildId: actualBuildId,
      scenario,
      speakerProjection: speakerProjection ?? null,
      runtimeRevision: fixture.runtime.descriptor.runtimeRevision,
      policyRevision: fixture.runtime.descriptor.policyRevision,
      configDigest: fixture.runtime.descriptor.configDigest,
      providerProfileDigests: {
        reply: fixture.runtime.descriptor.providerProfiles.reply.digest,
        summary: fixture.runtime.descriptor.providerProfiles.summary.digest,
      },
      databaseMajor: fixture.databaseMajor,
      fixtureNamespace: fixture.fixtureNamespace,
      caseId: fixture.caseId,
      roomId: fixture.roomId,
      principalIds: { maya: maya.principalId, daniel: daniel.principalId },
      triggerMessageIds: [
        mayaRequest.receipt.targetId,
        danielRequest.receipt.targetId,
      ],
      nativeOperationIds: [mayaOperationId, danielOperationId],
      outputMessageIds: [firstOutputId, secondOutputId],
      syntheticProvider: {
        receiptDirectory,
        pids: [
          ...new Set(providerReceiptsAfterReplay.map((receipt) => receipt.pid)),
        ],
        counts: counts.length,
        generations: generations.length,
        blocked: 0,
      },
      exactCommandReplay: replay.receipt.idempotencyStatus,
      oldInterventionPosts: oldInterventionPosts.count,
    };
  } catch (error) {
    const name = error instanceof Error ? error.name : "UnknownError";
    resultSummary = {
      status: "FAIL",
      stage,
      errorName: name,
      safeMessage: firstSafeErrorLine(error, redactionValues),
      buildId: actualBuildId,
      nextPid: child.pid ?? null,
      fixtureNamespace: fixture.fixtureNamespace,
      caseId: fixture.caseId,
      roomId: fixture.roomId,
      receiptDirectory,
    };
    process.exitCode = 1;
  } finally {
    for (const context of browserContexts) {
      await context.close().catch(() => undefined);
    }
    await browser?.close().catch(() => undefined);
    const childStops = await Promise.all(
      childHandles.map((managed) => stopChild(managed.child)),
    );
    const childLogPaths: string[] = [];
    for (const [index, managed] of childHandles.entries()) {
      const childLogPath = join(
        receiptDirectory,
        index === 0
          ? "next-child.log"
          : `next-child-${managed.child.pid ?? index}.log`,
      );
      await writeChildLog(managed, childLogPath, redactionValues);
      childLogPaths.push(childLogPath);
    }
    await fixture.close().catch(() => undefined);
    const finalSummary = {
      ...resultSummary,
      nextChild: {
        pid: child.pid ?? null,
        exitCode: child.exitCode,
        signal: child.signalCode,
      },
      nextChildren: childHandles.map((managed, index) => ({
        pid: managed.child.pid ?? null,
        exitCode: managed.child.exitCode,
        signal: managed.child.signalCode,
        exited: childStops[index]?.exited ?? false,
      })),
      childLog: childLogPaths[0] ?? null,
      childLogs: childLogPaths,
      receiptDirectory,
    };
    const finalJson = JSON.stringify(finalSummary, null, 2);
    await writeFile(
      join(receiptDirectory, "browser-run.json"),
      `${finalJson}\n`,
      { encoding: "utf8", mode: 0o600 },
    );
    if (resultSummary.status === "PASS") console.log(finalJson);
    else console.error(finalJson);
  }
}

void main().catch((error: unknown) => {
  const errorName = error instanceof Error ? error.name : "UnknownError";
  console.error(
    JSON.stringify({
      status: "FAIL",
      stage: "runner-startup",
      errorName,
      safeMessage: firstSafeErrorLine(error, []),
    }),
  );
  process.exitCode = 1;
});
