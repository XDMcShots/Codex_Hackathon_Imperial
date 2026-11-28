import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { spawn, type ChildProcessByStdio } from "node:child_process";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

import { request, type APIRequestContext } from "@playwright/test";

import {
  sharedAiSourceTimeCompatibilityRevision,
  sharedAiSourceTimeSelectorRevision,
} from "@/server/config/shared-ai-source-time-environment";
import { parseSharedConversationRuntimeEnvironment } from "@/server/config/shared-conversation-runtime-environment";
import { parseSharedConversationRuntimeDeploymentPolicy } from "@/server/config/shared-conversation-runtime-policy";
import { parseOpenAIEnvironment } from "@/server/config/openai-environment";
import { createHardenedOpenAIResponsesRawBoundary } from "@/server/ai/openai/hardened-openai-responses-boundary";
import { createSharedConversationRuntime } from "@/server/domain/room/shared-conversation-runtime";
import { createSharedRuntimeProductPolicy } from "@/server/domain/room/shared-runtime-product-policy";
import {
  sharedCaseBriefMemoryRuntimeRevision,
  sharedCaseMemoryRuntimeRevision,
} from "@/server/domain/room/shared-runtime-revisions";
import { createRoomService } from "@/server/domain/room/room-service";
import { createSharedSpeakerProjection } from "@/server/ai/conversation-runtime/shared-speaker-projection";
import { readPublishedSharedCaseBriefAuthorityUsing } from "@/server/domain/room/shared-runtime-case-brief-maintenance-authority";
import { createSharedRuntimeCaseBriefStore } from "@/server/domain/room/shared-runtime-case-brief-store";
import type {
  RoomMessageReadModel,
  RoomReadModel,
} from "@/shared/contracts/room";
import { createConversationRuntimeAttemptService } from "@/server/runtime/conversation-runtime-attempt-service";
import {
  createSharedRuntimeApplicationFixture,
  type SharedRuntimeCaseMemoryFixture,
  type SharedRuntimeApplicationFixture,
} from "./support/shared-runtime-application-fixture";

type JsonRecord = Record<string, unknown>;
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
type SerializedWireMessage = Readonly<{
  kind: "human_message" | "assistant_message";
  sourceId: string;
  speakerId: string | null;
  text: string;
}>;
type CommandReceipt = Readonly<{
  operationId: string;
  commandType: string;
  targetId: string;
  resultingVersion: number;
  idempotencyStatus: "not_applicable" | "created" | "replayed";
}>;
type OperationRow = Readonly<{
  operation_id: string;
  source_message_id: string;
  actor_user_id: string;
  state: string;
  runtime_revision: string;
  policy_revision: string;
  operation_key: string;
  shared_case_memory_dependencies: unknown;
}>;
type PublicationRow = Readonly<{
  operation_id: string;
  output_message_id: string;
  output_revision: string;
  output_sequence: string;
}>;
type HeadRow = Readonly<{
  case_id: string;
  relationship_id: string;
  history_policy_revision: string;
  history_start_sequence: string;
  continuity_epoch: string;
  fence: string;
  created_at: string;
}>;
type ChildOutput = {
  stdout: Buffer[];
  stderr: Buffer[];
  stdoutBytes: number;
  stderrBytes: number;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
};
type ManagedChild = Readonly<{
  child: ChildProcessByStdio<null, Readable, Readable>;
  output: ChildOutput;
  startupFailure: Promise<Error>;
}>;
type ChildExit = Readonly<{
  role: "old-paused" | "new-enabled" | "rollback-paused";
  pid: number;
  sentSignals: readonly NodeJS.Signals[];
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  exited: boolean;
  logPath: string;
}>;
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const replyText =
  "Synthetic Shared reply one: I heard Maya's opening and request.";
const oldPolicyOrdinaryText =
  "Daniel ordinary message: I prefer the smaller option because it leaves us room to adjust.";
const newPolicyRequestText =
  "@Emorapy, continue from the earlier Room conversation and suggest one next step.";
const rollbackOrdinaryText =
  "Maya ordinary message during rollback: we can keep the same plan for now.";
const rollbackMentionText =
  "@Emorapy, do not create another operation while admission is paused.";

function recordOf(value: unknown): JsonRecord | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error("Expected " + label + ".");
  }
  return value;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolvePromise) =>
    setTimeout(resolvePromise, milliseconds),
  );
}

function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}

function safeErrorMessage(
  error: unknown,
  secretValues: readonly string[],
): string {
  let value = error instanceof Error ? error.message : "Unknown failure.";
  value = value.split(/\r?\n/u, 1)[0] ?? "Unknown failure.";
  value = value.replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/giu, "[DATABASE_URL]");
  value = value.replace(
    /(authorization\s*[:=]\s*)(?:bearer\s+)?[^\s,;]+/giu,
    "$1[REDACTED]",
  );
  value = value.replace(
    /((?:set-)?cookie\s*[:=]\s*)[^\r\n]+/giu,
    "$1[REDACTED]",
  );
  for (const secret of secretValues) {
    if (secret.length > 0) value = value.replaceAll(secret, "[REDACTED]");
  }
  return value.slice(0, 300);
}

function readWireMessage(item: unknown): SerializedWireMessage | null {
  const wireItem = recordOf(item);
  if (wireItem?.type !== "message" || typeof wireItem.content !== "string") {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(wireItem.content) as unknown;
  } catch {
    return null;
  }
  const message = recordOf(parsed);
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
  let parsed: unknown;
  try {
    parsed = JSON.parse(wireItem.content) as unknown;
  } catch {
    return null;
  }
  const context = recordOf(parsed);
  return context?.kind === "runtime_context" ? context : null;
}

function commandEnvelope(value: unknown): Readonly<{
  room: RoomReadModel;
  receipt: CommandReceipt;
}> {
  const envelope = recordOf(value);
  const room = recordOf(envelope?.data);
  const rawReceipt = recordOf(envelope?.receipt);
  assert.ok(room && Array.isArray(room.messages) && rawReceipt);
  const status = rawReceipt.idempotencyStatus;
  assert.ok(
    status === "not_applicable" ||
      status === "created" ||
      status === "replayed",
  );
  assert.equal(typeof rawReceipt.resultingVersion, "number");
  return {
    room: room as unknown as RoomReadModel,
    receipt: {
      operationId: requiredString(rawReceipt.operationId, "command receipt id"),
      commandType: requiredString(rawReceipt.commandType, "command type"),
      targetId: requiredString(rawReceipt.targetId, "command target id"),
      resultingVersion: rawReceipt.resultingVersion as number,
      idempotencyStatus: status,
    },
  };
}

function messageForId(
  room: RoomReadModel,
  messageId: string,
): RoomMessageReadModel {
  const message = room.messages.find((candidate) => candidate.id === messageId);
  assert.ok(message, "Expected the Room message " + messageId + ".");
  return message;
}

async function readRoom(
  context: APIRequestContext,
  origin: string,
  fixture: SharedRuntimeApplicationFixture,
  principalId: string,
): Promise<RoomReadModel> {
  const response = await context.get(origin + "/api/rooms/" + fixture.roomId, {
    headers: { "X-Emorapy-Expected-Principal": principalId },
  });
  assert.equal(response.status(), 200, "Authorized Room read failed.");
  const envelope = recordOf(await response.json());
  const data = recordOf(envelope?.data);
  assert.ok(data && Array.isArray(data.messages));
  assert.equal(data.roomId, fixture.roomId);
  assert.equal(data.caseId, fixture.caseId);
  return data as unknown as RoomReadModel;
}

async function readBothRooms(input: {
  mayaContext: APIRequestContext;
  danielContext: APIRequestContext;
  origin: string;
  fixture: SharedRuntimeApplicationFixture;
  principals: Readonly<{ maya: string; daniel: string }>;
}): Promise<Readonly<{ maya: RoomReadModel; daniel: RoomReadModel }>> {
  const [maya, daniel] = await Promise.all([
    readRoom(
      input.mayaContext,
      input.origin,
      input.fixture,
      input.principals.maya,
    ),
    readRoom(
      input.danielContext,
      input.origin,
      input.fixture,
      input.principals.daniel,
    ),
  ]);
  assert.deepEqual(
    maya.messages.map((message) => message.id),
    daniel.messages.map((message) => message.id),
  );
  return { maya, daniel };
}

async function createDemoSession(
  context: APIRequestContext,
  origin: string,
  name: "Maya" | "Daniel",
): Promise<string> {
  const session = await context.post(origin + "/api/demo/session", {
    data: { fictionalPrincipalKey: name.toLowerCase() },
  });
  assert.equal(session.status(), 200, name + " demo session creation failed.");
  const sessionEnvelope = recordOf(await session.json());
  const sessionData = recordOf(sessionEnvelope?.data);
  const issuedPrincipalId = requiredString(
    sessionData?.id,
    name + " session principal id",
  );
  const response = await context.get(origin + "/api/me");
  assert.equal(response.status(), 200, "Demo account identity read failed.");
  const envelope = recordOf(await response.json());
  const data = recordOf(envelope?.data);
  const principalId = requiredString(data?.id, name + " principal id");
  assert.equal(principalId, issuedPrincipalId);
  return principalId;
}

async function sendHttpMessage(input: {
  context: APIRequestContext;
  origin: string;
  fixture: SharedRuntimeApplicationFixture;
  principalId: string;
  idempotencyKey: string;
  body: Readonly<{
    text: string;
    clientMessageId: string;
    expectedRoomVersion: number;
    facilitatorRequested: boolean;
    requestKind: "direct_conversation" | null;
  }>;
}) {
  return input.context.post(
    input.origin + "/api/rooms/" + input.fixture.roomId + "/messages",
    {
      headers: {
        "X-Emorapy-Expected-Principal": input.principalId,
        "Idempotency-Key": input.idempotencyKey,
      },
      data: input.body,
    },
  );
}

async function sendAtCurrentRoomVersion(input: {
  context: APIRequestContext;
  origin: string;
  fixture: SharedRuntimeApplicationFixture;
  principalId: string;
  idempotencyKey: string;
  body: Omit<
    Parameters<typeof sendHttpMessage>[0]["body"],
    "expectedRoomVersion"
  >;
}): Promise<
  Readonly<{ status: number; body: unknown; expectedRoomVersion: number }>
> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const room = await readRoom(
      input.context,
      input.origin,
      input.fixture,
      input.principalId,
    );
    const response = await sendHttpMessage({
      ...input,
      body: { ...input.body, expectedRoomVersion: room.roomVersion },
    });
    const body: unknown = await response.json();
    const error = recordOf(recordOf(body)?.error);
    if (response.status() !== 409 || error?.code !== "stale_version") {
      return {
        status: response.status(),
        body,
        expectedRoomVersion: room.roomVersion,
      };
    }
  }
  throw new Error("The Room kept changing during a bounded human send.");
}

async function readOperations(
  fixture: SharedRuntimeApplicationFixture,
): Promise<OperationRow[]> {
  const result = await fixture.connection.pool.query<OperationRow>(
    "select operation_id::text as operation_id, source_message_id::text as source_message_id, " +
      "actor_user_id::text as actor_user_id, state, runtime_revision, policy_revision, operation_key, " +
      "shared_case_memory_dependencies " +
      "from shared_runtime_operations where fixture_namespace = $1 and case_id = $2::uuid " +
      "and room_id = $3::uuid order by created_at, operation_id",
    [fixture.fixtureNamespace, fixture.caseId, fixture.roomId],
  );
  return result.rows;
}

async function operationForSource(
  fixture: SharedRuntimeApplicationFixture,
  sourceMessageId: string,
): Promise<OperationRow> {
  const rows = (await readOperations(fixture)).filter(
    (row) => row.source_message_id === sourceMessageId,
  );
  assert.equal(rows.length, 1, "Expected one native operation for the source.");
  return rows[0]!;
}

async function publicationsForOperations(
  fixture: SharedRuntimeApplicationFixture,
  operationIds: readonly string[],
): Promise<PublicationRow[]> {
  if (operationIds.length === 0) return [];
  const result = await fixture.connection.pool.query<PublicationRow>(
    "select operation_id::text as operation_id, output_message_id::text as output_message_id, " +
      "output_revision::text as output_revision, output_sequence::text as output_sequence " +
      "from shared_runtime_publications where fixture_namespace = $1 and case_id = $2::uuid " +
      "and room_id = $3::uuid and operation_id = any($4::uuid[]) order by operation_id",
    [fixture.fixtureNamespace, fixture.caseId, fixture.roomId, operationIds],
  );
  return result.rows;
}

async function readHead(
  fixture: SharedRuntimeApplicationFixture,
): Promise<HeadRow[]> {
  const result = await fixture.connection.pool.query<HeadRow>(
    "select case_id::text as case_id, relationship_id::text as relationship_id, " +
      "history_policy_revision, history_start_sequence::text as history_start_sequence, " +
      "continuity_epoch::text as continuity_epoch, fence::text as fence, created_at::text as created_at " +
      "from shared_runtime_room_heads where fixture_namespace = $1 and room_id = $2::uuid",
    [fixture.fixtureNamespace, fixture.roomId],
  );
  return result.rows;
}

async function readCommandReceipt(
  fixture: SharedRuntimeApplicationFixture,
  targetId: string,
  idempotencyKey: string,
) {
  const result = await fixture.connection.pool.query<{
    id: string;
    actor_user_id: string;
    command_type: string;
    idempotency_key: string;
    target_id: string;
    resulting_version: string;
  }>(
    "select id::text as id, actor_user_id::text as actor_user_id, command_type, idempotency_key, " +
      "target_id::text as target_id, resulting_version::text as resulting_version " +
      "from operation_receipts where fixture_namespace = $1 and target_id = $2::uuid " +
      "and idempotency_key = $3",
    [fixture.fixtureNamespace, targetId, idempotencyKey],
  );
  assert.equal(
    result.rows.length,
    1,
    "Expected one persisted human command receipt.",
  );
  return result.rows[0]!;
}

async function waitForPublishedOperation(
  fixture: SharedRuntimeApplicationFixture,
  operationId: string,
): Promise<Readonly<{ operation: OperationRow; publication: PublicationRow }>> {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const operations = await readOperations(fixture);
    const operation = operations.find(
      (row) => row.operation_id === operationId,
    );
    if (!operation) throw new Error("The native Shared operation disappeared.");
    const publications = await publicationsForOperations(fixture, [
      operationId,
    ]);
    if (operation.state === "completed" && publications.length === 1) {
      return { operation, publication: publications[0]! };
    }
    if (operation.state === "failed" || operation.state === "cancelled") {
      throw new Error("The native Shared operation ended without publication.");
    }
    await delay(150);
  }
  throw new Error(
    "The native Shared operation did not publish before timeout.",
  );
}

async function readProviderReceipts(
  directory: string,
): Promise<ProviderReceipt[]> {
  let files: string[];
  try {
    files = (await readdir(directory))
      .filter((name) => /^pid-\d+\.jsonl$/u.test(name))
      .sort();
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return [];
    }
    throw error;
  }
  const receipts: ProviderReceipt[] = [];
  for (const file of files) {
    const contents = await readFile(join(directory, file), "utf8");
    for (const line of contents.split("\n").filter(Boolean)) {
      const value = recordOf(JSON.parse(line));
      assert.ok(value && typeof value.pid === "number");
      assert.ok(
        value.kind === "blocked" ||
          value.kind === "count" ||
          value.kind === "dispatch" ||
          value.kind === "generation" ||
          value.kind === "interrupted" ||
          value.kind === "released",
      );
      receipts.push(value as unknown as ProviderReceipt);
    }
  }
  return receipts;
}

async function waitForProviderReceipt(
  directory: string,
  predicate: (receipt: ProviderReceipt) => boolean,
  label: string,
): Promise<ProviderReceipt> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const receipt = (await readProviderReceipts(directory)).find(predicate);
    if (receipt) return receipt;
    await delay(100);
  }
  throw new Error("Timed out waiting for synthetic " + label + ".");
}

function assertOneProviderTurn(
  receipts: readonly ProviderReceipt[],
  pid: number,
): Readonly<{ count: ProviderReceipt; generation: ProviderReceipt }> {
  const processReceipts = receipts.filter((receipt) => receipt.pid === pid);
  const counts = processReceipts.filter((receipt) => receipt.kind === "count");
  const generations = processReceipts.filter(
    (receipt) => receipt.kind === "generation",
  );
  assert.equal(counts.length, 1);
  assert.equal(generations.length, 1);
  assert.deepEqual(
    processReceipts.filter((receipt) => receipt.kind === "blocked"),
    [],
  );
  assert.equal(generations[0]?.outputKind, "shared_reply");
  return { count: counts[0]!, generation: generations[0]! };
}

function requestInput(receipt: ProviderReceipt): unknown[] {
  const request = recordOf(receipt.request);
  assert.ok(Array.isArray(request?.input));
  return request.input;
}

function runtimeContextForProviderReceipt(
  receipt: ProviderReceipt,
): JsonRecord {
  const contexts = requestInput(receipt)
    .map(readRuntimeContext)
    .filter((context): context is JsonRecord => context !== null);
  assert.equal(contexts.length, 1, "Expected one runtime context envelope.");
  return contexts[0]!;
}

function instructionsDigestForReceipt(receipt: ProviderReceipt): string | null {
  const request = recordOf(receipt.request);
  return typeof request?.instructionsDigest === "string"
    ? request.instructionsDigest
    : null;
}

function assertNoCaseMemoryInput(
  receipt: ProviderReceipt,
  privateReflectionCanary: string,
): void {
  const context = runtimeContextForProviderReceipt(receipt);
  const blocks = recordOf(context.blocks);
  assert.ok(blocks, "Expected the runtime context blocks.");
  assert.equal(blocks?.sharedCaseMemory, undefined);
  assert.equal(
    JSON.stringify(requestInput(receipt)).includes(privateReflectionCanary),
    false,
  );
}

function assertCaseMemoryInput(
  receipt: ProviderReceipt,
  input: Readonly<{
    memory: SharedRuntimeCaseMemoryFixture;
    speakerId: string;
    instructionsDigest: string;
    principalIds: readonly string[];
    privateReflectionCanary: string;
  }>,
): void {
  const context = runtimeContextForProviderReceipt(receipt);
  const blocks = recordOf(context.blocks);
  assert.ok(blocks, "Expected the runtime context blocks.");
  assert.deepEqual(blocks?.sharedCaseMemory, [
    {
      speakerId: input.speakerId,
      purpose: "repair_conversation",
      text: input.memory.exactText,
    },
  ]);
  assert.equal(instructionsDigestForReceipt(receipt), input.instructionsDigest);
  const serialized = JSON.stringify(requestInput(receipt));
  for (const value of [
    input.memory.itemId,
    input.memory.approvalReceiptId,
    input.memory.contentHash,
    input.memory.authorUserId,
    input.memory.relationshipId,
    input.privateReflectionCanary,
    ...input.principalIds,
  ]) {
    assert.equal(serialized.includes(value), false);
  }
}

function assertCaseBriefInput(
  receipt: ProviderReceipt,
  input: Readonly<{
    brief: JsonRecord;
    instructionsDigest: string;
  }>,
): void {
  const context = runtimeContextForProviderReceipt(receipt);
  const blocks = recordOf(context.blocks);
  assert.ok(blocks, "Expected the runtime context blocks.");
  assert.deepEqual(blocks?.caseBrief, input.brief);
  assert.equal(instructionsDigestForReceipt(receipt), input.instructionsDigest);
}

function expectedWireFromRoom(
  room: RoomReadModel,
  speakers: ReadonlyMap<string, "participant_a" | "participant_b">,
): SerializedWireMessage[] {
  return room.messages.map((message) => {
    if (message.authorType === "human") {
      const speakerId = speakers.get(message.authorUserId);
      assert.ok(speakerId, "A Room message used an unknown participant.");
      return {
        kind: "human_message",
        sourceId: message.id,
        speakerId,
        text: message.text,
      };
    }
    return {
      kind: "assistant_message",
      sourceId: message.id,
      speakerId: null,
      text: message.text,
    };
  });
}

function assertProjectedInput(
  receipt: ProviderReceipt,
  expectedOperationId: string,
  expectedTriggerId: string,
  expectedMessages: readonly SerializedWireMessage[],
  principalIds: readonly [string, string],
): void {
  const input = requestInput(receipt);
  const contexts = input
    .map(readRuntimeContext)
    .filter((context): context is JsonRecord => context !== null);
  assert.equal(contexts.length, 1, "Expected one runtime context envelope.");
  const context = contexts[0]!;
  assert.equal(context.operationId, expectedOperationId);
  const replyToTrigger = recordOf(context.replyToTrigger);
  assert.equal(replyToTrigger?.sourceId, expectedTriggerId);
  const messages = input
    .map(readWireMessage)
    .filter((message): message is SerializedWireMessage => message !== null);
  assert.deepEqual(messages, expectedMessages);
  const serialized = JSON.stringify(input);
  for (const principalId of principalIds) {
    assert.equal(
      serialized.includes(principalId),
      false,
      "The projected model input included a raw Room actor ID.",
    );
  }
}

async function availablePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    server.listen(0, "127.0.0.1", () => resolvePromise());
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>((resolvePromise, rejectPromise) => {
    server.close((error) => (error ? rejectPromise(error) : resolvePromise()));
  });
  return address.port;
}

async function waitForPortFree(port: number): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const server = createServer();
    const available = await new Promise<boolean>(
      (resolvePromise, rejectPromise) => {
        server.once("error", (error: NodeJS.ErrnoException) => {
          if (error.code === "EADDRINUSE") resolvePromise(false);
          else rejectPromise(error);
        });
        server.listen(port, "127.0.0.1", () => resolvePromise(true));
      },
    );
    if (available) {
      await new Promise<void>((resolvePromise, rejectPromise) => {
        server.close((error) =>
          error ? rejectPromise(error) : resolvePromise(),
        );
      });
      return;
    }
    await delay(100);
  }
  throw new Error(
    "The previous Next process did not release its loopback port.",
  );
}

async function waitForReady(
  child: ChildProcessByStdio<null, Readable, Readable>,
  origin: string,
): Promise<void> {
  const deadline = Date.now() + 90_000;
  let lastStatus: number | null = null;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error("Next exited before application readiness.");
    }
    try {
      const response = await fetch(origin + "/api/ready", {
        signal: AbortSignal.timeout(2_000),
      });
      lastStatus = response.status;
      await response.body?.cancel();
      if (response.status === 200) return;
    } catch {
      // Only poll the selected loopback application origin.
    }
    await delay(250);
  }
  throw new Error(
    "Next readiness timed out with status " + (lastStatus ?? "none") + ".",
  );
}

function startNextChild(input: {
  buildRoot: string;
  nextEntrypoint: string;
  preloadPath: string;
  port: number;
  environment: NodeJS.ProcessEnv;
}): ManagedChild {
  const child = spawn(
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
  ) as ChildProcessByStdio<null, Readable, Readable>;
  const output: ChildOutput = {
    stdout: [],
    stderr: [],
    stdoutBytes: 0,
    stderrBytes: 0,
    stdoutTruncated: false,
    stderrTruncated: false,
  };
  const limit = 500_000;
  const capture = (stream: "stdout" | "stderr", chunk: Buffer | string) => {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    const current =
      stream === "stdout" ? output.stdoutBytes : output.stderrBytes;
    const available = Math.max(0, limit - current);
    if (stream === "stdout") {
      if (available > 0) output.stdout.push(bytes.subarray(0, available));
      output.stdoutBytes = current + bytes.byteLength;
      if (bytes.byteLength > available) output.stdoutTruncated = true;
    } else {
      if (available > 0) output.stderr.push(bytes.subarray(0, available));
      output.stderrBytes = current + bytes.byteLength;
      if (bytes.byteLength > available) output.stderrTruncated = true;
    }
  };
  child.stdout.on("data", (chunk: Buffer | string) => capture("stdout", chunk));
  child.stderr.on("data", (chunk: Buffer | string) => capture("stderr", chunk));
  const startupFailure = new Promise<Error>((_resolve, reject) => {
    child.once("error", reject);
  });
  return { child, output, startupFailure };
}

async function stopChild(
  child: ChildProcessByStdio<null, Readable, Readable>,
): Promise<Omit<ChildExit, "role" | "pid" | "logPath">> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return {
      sentSignals: [],
      exitCode: child.exitCode,
      signal: child.signalCode,
      exited: true,
    };
  }
  let resolveExit!: () => void;
  const exited = new Promise<void>((resolvePromise) => {
    resolveExit = resolvePromise;
  });
  child.once("exit", resolveExit);
  const sentSignals: NodeJS.Signals[] = [];
  child.kill("SIGTERM");
  sentSignals.push("SIGTERM");
  await Promise.race([exited, delay(8_000)]);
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

function redactedChildLog(
  managed: ManagedChild,
  secretValues: readonly string[],
): string {
  let value =
    "[stdout]\n" +
    Buffer.concat(managed.output.stdout).toString("utf8") +
    (managed.output.stdoutTruncated ? "\n[stdout truncated]" : "") +
    "\n[stderr]\n" +
    Buffer.concat(managed.output.stderr).toString("utf8") +
    (managed.output.stderrTruncated ? "\n[stderr truncated]" : "");
  value = value.replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/giu, "[DATABASE_URL]");
  value = value.replace(
    /(authorization\s*[:=]\s*)(?:bearer\s+)?[^\s,;]+/giu,
    "$1[REDACTED]",
  );
  value = value.replace(
    /((?:set-)?cookie\s*[:=]\s*)[^\r\n]+/giu,
    "$1[REDACTED]",
  );
  for (const secret of secretValues) {
    if (secret.length > 0) value = value.replaceAll(secret, "[REDACTED]");
  }
  return value;
}

function parseJsonString(value: string, label: string): JsonRecord {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value) as unknown;
  } catch {
    throw new Error("The " + label + " JSON was malformed.");
  }
  const record = recordOf(parsed);
  assert.ok(record, "The " + label + " JSON was not an object.");
  return record;
}

async function main(): Promise<void> {
  assert.equal(
    Number(process.versions.node.split(".")[0]),
    24,
    "The cutover runner requires Node 24.",
  );
  const caseMemoryOption = process.env.ECR_SHARED_POLICY_CUTOVER_CASE_MEMORY;
  if (caseMemoryOption !== undefined && caseMemoryOption !== "1") {
    throw new Error(
      "ECR_SHARED_POLICY_CUTOVER_CASE_MEMORY must be unset or 1.",
    );
  }
  const caseMemoryCutover = caseMemoryOption === "1";
  const caseBriefOption = process.env.ECR_SHARED_POLICY_CUTOVER_CASE_BRIEF;
  if (caseBriefOption !== undefined && caseBriefOption !== "1") {
    throw new Error("ECR_SHARED_POLICY_CUTOVER_CASE_BRIEF must be unset or 1.");
  }
  const caseBriefCutover = caseBriefOption === "1";
  if (caseBriefCutover && !caseMemoryCutover) {
    throw new Error(
      "ECR_SHARED_POLICY_CUTOVER_CASE_BRIEF requires Case Memory cutover.",
    );
  }
  const buildRoot = resolve(
    requiredString(process.env.ECR_SHARED_BROWSER_BUILD_ROOT, "build root"),
  );
  const expectedBuildId = requiredString(
    process.env.ECR_SHARED_BROWSER_EXPECTED_BUILD_ID,
    "expected build ID",
  );
  const actualBuildId = (
    await readFile(join(buildRoot, ".next", "BUILD_ID"), "utf8")
  ).trim();
  assert.equal(actualBuildId, expectedBuildId);

  const port = await availablePort();
  const origin = "http://127.0.0.1:" + port;
  const fixture = await createSharedRuntimeApplicationFixture({
    appOrigin: origin,
    scenario: "c3a",
    ...(caseMemoryCutover ? { caseMemoryFixture: true } : {}),
  });
  assert.equal(fixture.caseMemory !== null, caseMemoryCutover);
  const receiptDirectory = await mkdtemp(
    join(tmpdir(), "ecr-shared-cutover-" + fixture.suffix + "-"),
  );
  const receiptPath = join(receiptDirectory, "runner-receipt.json");
  const preloadPath = join(
    repoRoot,
    "tests/e2e/support/shared-runtime-provider-preload.mjs",
  );
  const nextEntrypoint = join(buildRoot, "node_modules/next/dist/bin/next");
  const secretValues = Object.entries(fixture.appEnvironment)
    .filter(([name]) => /(?:secret|api[_-]?key|database_url)/iu.test(name))
    .map(([, value]) => value);
  const apiContexts: APIRequestContext[] = [];
  const childExits: ChildExit[] = [];
  let activeChild: ManagedChild | null = null;
  let activeRole: ChildExit["role"] | null = null;
  let stage = "fixture";
  let status: "PASS" | "FAIL" = "FAIL";
  let failure: Readonly<{ name: string; message: string }> | null = null;
  let oldPolicyRevision: string | null = null;
  let newPolicyRevision: string | null = null;
  let oldOperationId: string | null = null;
  let newOperationId: string | null = null;
  let oldOutputMessageId: string | null = null;
  let newOutputMessageId: string | null = null;
  let caseMemoryReplyInstructionsDigest: string | null = null;
  let caseBriefIssueId: string | null = null;
  let caseBriefSourceId: string | null = null;
  let expectedCaseBriefProjection: JsonRecord | null = null;
  let principals: Readonly<{ maya: string; daniel: string }> | null = null;

  const finishChild = async (role: ChildExit["role"]): Promise<ChildExit> => {
    const managed = activeChild;
    assert.ok(managed && typeof managed.child.pid === "number");
    const pid = managed.child.pid;
    const stopped = await stopChild(managed.child);
    const logPath = join(receiptDirectory, "next-" + role + "-" + pid + ".log");
    await writeFile(logPath, redactedChildLog(managed, secretValues), {
      encoding: "utf8",
      mode: 0o600,
    });
    const report: ChildExit = { role, pid, ...stopped, logPath };
    childExits.push(report);
    activeChild = null;
    activeRole = null;
    assert.equal(report.exited, true, "The Next process did not stop.");
    await waitForPortFree(port);
    return report;
  };

  const startChild = async (
    role: ChildExit["role"],
    environment: NodeJS.ProcessEnv,
  ): Promise<number> => {
    stage = role + "-startup";
    const managed = startNextChild({
      buildRoot,
      nextEntrypoint,
      preloadPath,
      port,
      environment,
    });
    activeChild = managed;
    activeRole = role;
    assert.ok(typeof managed.child.pid === "number");
    const pid = managed.child.pid;
    await Promise.race([
      waitForReady(managed.child, origin),
      managed.startupFailure.then((error) => {
        throw error;
      }),
    ]);
    return pid;
  };

  const applicationEnvironment = (
    policyJson: string,
    admissionMode: "enabled" | "paused",
    expectedInstructionsDigest?: string,
  ): NodeJS.ProcessEnv => ({
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: process.env.HOME ?? "/tmp",
    TMPDIR: process.env.TMPDIR ?? "/tmp",
    ...fixture.appEnvironment,
    NODE_ENV: "production",
    APP_BASE_URL: origin,
    PORT: String(port),
    HOSTNAME: "127.0.0.1",
    EMORAPY_SHARED_BROWSER_PROVIDER_PRELOAD: "1",
    EMORAPY_SHARED_BROWSER_RECEIPT_DIR: receiptDirectory,
    EMORAPY_SHARED_BROWSER_SCENARIO: "c3a",
    ...(expectedInstructionsDigest === undefined
      ? {}
      : {
          EMORAPY_SHARED_BROWSER_EXPECTED_INSTRUCTIONS_DIGEST:
            expectedInstructionsDigest,
        }),
    ...(caseMemoryCutover
      ? { ECR_SHARED_POLICY_CUTOVER_CASE_MEMORY: "1" }
      : {}),
    SHARED_CONVERSATION_RUNTIME_MODE: "ecr_v1",
    SHARED_CONVERSATION_RUNTIME_POLICY_JSON: policyJson,
    SHARED_CONVERSATION_RUNTIME_ADMISSION_MODE: admissionMode,
    NEXT_TELEMETRY_DISABLED: "1",
  });

  try {
    stage = "policy-fixture";
    const oldPolicyJson = requiredString(
      fixture.appEnvironment.SHARED_CONVERSATION_RUNTIME_POLICY_JSON,
      "old Shared policy",
    );
    const oldPolicy = parseJsonString(
      oldPolicyJson,
      "old Shared deployment policy",
    );
    const policyRevision = requiredString(
      oldPolicy.revision,
      "old policy revision",
    );
    const newPolicy = {
      ...oldPolicy,
      revision:
        policyRevision +
        (caseBriefCutover
          ? "-case-brief-case-memory-projection"
          : caseMemoryCutover
            ? "-case-memory-projection"
            : "-participant-projection"),
      sharedSpeakerProjection: "room_participant_v1",
      ...(caseMemoryCutover
        ? { sharedCaseMemoryProjection: "case_approved_perspectives_v1" }
        : {}),
      ...(caseBriefCutover
        ? { sharedCaseBriefProjection: "case_brief_room_participants_v1" }
        : {}),
    };
    const newPolicyJson = JSON.stringify(newPolicy);
    const newPolicyEnvironment = {
      ...fixture.appEnvironment,
      SHARED_CONVERSATION_RUNTIME_MODE: "ecr_v1",
      SHARED_CONVERSATION_RUNTIME_POLICY_JSON: newPolicyJson,
      SHARED_CONVERSATION_RUNTIME_ADMISSION_MODE: "enabled",
    };
    const newConfiguration =
      parseSharedConversationRuntimeEnvironment(newPolicyEnvironment);
    assert.equal(newConfiguration.mode, "ecr_v1");
    const newRuntime = createSharedConversationRuntime({
      database: fixture.connection.database,
      environment: newPolicyEnvironment,
      deploymentPolicy: newConfiguration.deploymentPolicy,
      fetch: async () => {
        throw new Error("Provider access is disabled during policy setup.");
      },
    });
    const openAI = parseOpenAIEnvironment(newPolicyEnvironment);
    const policyBoundary = createHardenedOpenAIResponsesRawBoundary({
      environment: newPolicyEnvironment,
      profile: {
        credentialProfileKey: openAI.OPENAI_CREDENTIAL_PROFILE_KEY,
        apiKey: openAI.OPENAI_API_KEY,
        organization: openAI.OPENAI_ATTESTED_ORGANIZATION,
        project: openAI.OPENAI_ATTESTED_PROJECT,
        timeoutMs: openAI.MODEL_TIMEOUT_MS,
      },
      fetch: async () => {
        throw new Error("Provider access is disabled during policy proof.");
      },
    });
    const productPolicy = createSharedRuntimeProductPolicy({
      deployment: parseSharedConversationRuntimeDeploymentPolicy(
        newConfiguration.deploymentPolicy,
      ),
      openAI,
      boundary: policyBoundary,
    });
    assert.deepEqual(newRuntime.descriptor, productPolicy.descriptor);
    if (caseMemoryCutover) {
      caseMemoryReplyInstructionsDigest = digest(
        productPolicy.policy.instructions,
      );
      assert.equal(
        newRuntime.admission.runtimeRevision,
        caseBriefCutover
          ? sharedCaseBriefMemoryRuntimeRevision
          : sharedCaseMemoryRuntimeRevision,
      );
    }
    oldPolicyRevision = fixture.runtime.admission.policyRevision;
    newPolicyRevision = newRuntime.admission.policyRevision;
    assert.notEqual(newPolicyRevision, oldPolicyRevision);
    const attemptService = createConversationRuntimeAttemptService({
      database: fixture.connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
    });
    const profileGateResults = [];
    for (const [index, profile] of [
      newRuntime.descriptor.providerProfiles.reply,
      newRuntime.descriptor.providerProfiles.summary,
    ].entries()) {
      const result = await attemptService.registerProfileGate({
        profile,
        decision: {
          reasonCode:
            index === 0
              ? "synthetic_cutover_reply_profile"
              : "synthetic_cutover_summary_profile",
          decisionDigest: digest(
            "shared-policy-cutover:" + fixture.suffix + ":" + profile.digest,
          ),
        },
      });
      assert.ok(result.status === "registered" || result.status === "existing");
      profileGateResults.push({
        profileDigest: profile.digest,
        status: result.status,
      });
    }

    stage = "prepare-original-queued-intent";
    const roomService = createRoomService({
      database: fixture.connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      cursorSecret: fixture.fixture.cursorSecret,
      now: () => new Date(),
      sourceTimeEnvironment: {
        mode: "enforced",
        expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
        selectorRevision: sharedAiSourceTimeSelectorRevision,
      },
      sharedRuntimeHistoryPolicy: "ecr_shared_history/1",
      sharedRuntimeAdmission: fixture.runtime.admission,
    });
    const initialRoom = await roomService.getRoom(
      fixture.fixture.maya.id,
      fixture.caseId,
    );
    const oldTriggerId = randomUUID();
    const oldIdempotencyKey = "shared-cutover-old-" + fixture.suffix;
    const oldTriggerText =
      "@Emorapy, answer Maya's opening request before the policy switch.";
    const oldTrigger = await roomService.sendMessage(
      fixture.fixture.maya.id,
      fixture.caseId,
      {
        text: oldTriggerText,
        clientMessageId: oldTriggerId,
        expectedRoomVersion: initialRoom.roomVersion,
        facilitatorRequested: true,
        requestKind: "direct_conversation",
        idempotencyKey: oldIdempotencyKey,
      },
    );
    assert.equal(oldTrigger.receipt.targetId, oldTriggerId);
    assert.equal(oldTrigger.receipt.idempotencyStatus, "created");
    const oldOperation = await operationForSource(fixture, oldTriggerId);
    assert.equal(oldOperation.actor_user_id, fixture.fixture.maya.id);
    assert.equal(oldOperation.state, "queued");
    assert.equal(
      oldOperation.runtime_revision,
      fixture.runtime.admission.runtimeRevision,
    );
    if (caseMemoryCutover) {
      assert.equal(oldOperation.shared_case_memory_dependencies, null);
    }
    assert.equal(oldOperation.policy_revision, oldPolicyRevision);
    oldOperationId = oldOperation.operation_id;
    const originalHead = await readHead(fixture);
    assert.equal(originalHead.length, 1);

    stage = "old-paused-startup";
    const oldPausedPid = await startChild(
      "old-paused",
      applicationEnvironment(oldPolicyJson, "paused"),
    );
    const mayaContext = await request.newContext({
      baseURL: origin,
      extraHTTPHeaders: { Origin: origin },
    });
    const danielContext = await request.newContext({
      baseURL: origin,
      extraHTTPHeaders: { Origin: origin },
    });
    apiContexts.push(mayaContext, danielContext);
    stage = "formal-demo-sessions";
    const [maya, daniel] = await Promise.all([
      createDemoSession(mayaContext, origin, "Maya"),
      createDemoSession(danielContext, origin, "Daniel"),
    ]);
    principals = { maya, daniel };
    assert.notEqual(maya, daniel);

    stage = "old-policy-paused-read-and-denial";
    const { maya: mayaOldRead, daniel: danielOldRead } = await readBothRooms({
      mayaContext,
      danielContext,
      origin,
      fixture,
      principals: { maya, daniel },
    });
    for (const room of [mayaOldRead, danielOldRead]) {
      assert.equal(room.aiOperations.directConversation.state, "not_available");
      assert.ok(room.messages.some((message) => message.id === oldTriggerId));
    }
    const beforeBlockedMentionOperations = await readOperations(fixture);
    assert.equal(beforeBlockedMentionOperations.length, 1);
    const originalOperationIds = beforeBlockedMentionOperations.map(
      (operation) => operation.operation_id,
    );
    const deniedMentionId = randomUUID();
    const deniedMention = await sendAtCurrentRoomVersion({
      context: danielContext,
      origin,
      fixture,
      principalId: daniel,
      idempotencyKey: "shared-cutover-denied-old-" + fixture.suffix,
      body: {
        text: rollbackMentionText,
        clientMessageId: deniedMentionId,
        facilitatorRequested: true,
        requestKind: "direct_conversation",
      },
    });
    const deniedMentionError = recordOf(recordOf(deniedMention.body)?.error);
    assert.equal(deniedMention.status, 503);
    assert.equal(deniedMentionError?.code, "model_unavailable");
    const afterBlockedMentionOperations = await readOperations(fixture);
    assert.deepEqual(
      afterBlockedMentionOperations.map((operation) => operation.operation_id),
      originalOperationIds,
    );
    assert.equal(
      afterBlockedMentionOperations.some(
        (operation) => operation.source_message_id === deniedMentionId,
      ),
      false,
    );
    const deniedMessageRead = await readRoom(
      danielContext,
      origin,
      fixture,
      daniel,
    );
    assert.equal(
      deniedMessageRead.messages.some(
        (message) => message.id === deniedMentionId,
      ),
      false,
    );

    stage = "old-policy-paused-human-append";
    const oldPolicyHumanId = randomUUID();
    const ordinaryResponse = await sendAtCurrentRoomVersion({
      context: danielContext,
      origin,
      fixture,
      principalId: daniel,
      idempotencyKey: "shared-cutover-ordinary-" + fixture.suffix,
      body: {
        text: oldPolicyOrdinaryText,
        clientMessageId: oldPolicyHumanId,
        facilitatorRequested: false,
        requestKind: null,
      },
    });
    assert.equal(ordinaryResponse.status, 200);
    const ordinaryResult = commandEnvelope(ordinaryResponse.body);
    assert.equal(ordinaryResult.receipt.targetId, oldPolicyHumanId);
    assert.equal(ordinaryResult.receipt.idempotencyStatus, "created");
    assert.equal(
      messageForId(ordinaryResult.room, oldPolicyHumanId).text,
      oldPolicyOrdinaryText,
    );
    assert.deepEqual(
      (await readOperations(fixture)).map(
        (operation) => operation.operation_id,
      ),
      originalOperationIds,
    );

    stage = "old-policy-worker-publication";
    const oldPublished = await waitForPublishedOperation(
      fixture,
      oldOperationId,
    );
    assert.equal(oldPublished.operation.policy_revision, oldPolicyRevision);
    assert.equal(oldPublished.operation.actor_user_id, maya);
    const oldOutputId = oldPublished.publication.output_message_id;
    oldOutputMessageId = oldOutputId;
    await waitForProviderReceipt(
      receiptDirectory,
      (receipt) =>
        receipt.kind === "generation" &&
        receipt.pid === oldPausedPid &&
        receipt.ordinal === 1,
      "old-policy reply generation",
    );
    const oldProviderTurn = assertOneProviderTurn(
      await readProviderReceipts(receiptDirectory),
      oldPausedPid,
    );
    if (caseMemoryCutover) {
      assertNoCaseMemoryInput(
        oldProviderTurn.count,
        "MAYA_V7B_PRIVATE_REFLECTION_CANARY",
      );
      assertNoCaseMemoryInput(
        oldProviderTurn.generation,
        "MAYA_V7B_PRIVATE_REFLECTION_CANARY",
      );
      const oldCountInstructionsDigest = instructionsDigestForReceipt(
        oldProviderTurn.count,
      );
      assert.ok(oldCountInstructionsDigest);
      assert.equal(
        instructionsDigestForReceipt(oldProviderTurn.generation),
        oldCountInstructionsDigest,
      );
      assert.notEqual(
        oldCountInstructionsDigest,
        caseMemoryReplyInstructionsDigest,
      );
    }
    const { maya: mayaAfterOld, daniel: danielAfterOld } = await readBothRooms({
      mayaContext,
      danielContext,
      origin,
      fixture,
      principals: { maya, daniel },
    });
    for (const room of [mayaAfterOld, danielAfterOld]) {
      assert.equal(
        messageForId(room, oldOutputId).authorType,
        "shared_facilitator",
      );
      assert.equal(messageForId(room, oldOutputId).text, replyText);
      assert.equal(messageForId(room, oldTriggerId).authorUserId, maya);
      assert.equal(messageForId(room, oldPolicyHumanId).authorUserId, daniel);
    }

    if (caseBriefCutover) {
      stage = "save-case-brief-from-v1-publication";
      const publicationRows = await fixture.connection.pool.query<{
        receipt_id: string;
        attempt_id: string;
        runtime_revision: string;
        policy_revision: string;
      }>(
        "select receipt_id::text as receipt_id, attempt_id::text as attempt_id, " +
          "runtime_revision, policy_revision from shared_runtime_publications " +
          "where fixture_namespace = $1 and room_id = $2::uuid " +
          "and operation_id = $3::uuid and output_message_id = $4::uuid",
        [fixture.fixtureNamespace, fixture.roomId, oldOperationId, oldOutputId],
      );
      assert.equal(publicationRows.rows.length, 1);
      const originalPublication = publicationRows.rows[0]!;
      assert.equal(
        originalPublication.runtime_revision,
        oldOperation.runtime_revision,
      );
      assert.equal(
        originalPublication.policy_revision,
        oldOperation.policy_revision,
      );
      const maintenanceOrigin = {
        principalId: oldOperation.actor_user_id,
        threadId: fixture.roomId,
        operationId: oldOperationId!,
        publicationReceiptId: originalPublication.receipt_id,
        attemptId: originalPublication.attempt_id,
        runtimeRevision: originalPublication.runtime_revision,
        policyRevision: originalPublication.policy_revision,
        expectedBriefRevision: "0",
      };
      const maintenanceAuthority =
        await fixture.connection.database.transaction((transaction) =>
          readPublishedSharedCaseBriefAuthorityUsing(transaction, {
            fixtureNamespace: fixture.fixtureNamespace,
            ...maintenanceOrigin,
          }),
        );
      assert.equal(maintenanceAuthority.status, "available");
      if (maintenanceAuthority.status !== "available") {
        throw new Error(
          "The original v1 publication did not retain CaseBrief maintenance authority.",
        );
      }
      const mayaMentionSource = maintenanceAuthority.sourceRefs.find(
        (sourceRef) => sourceRef.sourceId === oldTriggerId,
      );
      assert.ok(mayaMentionSource);
      assert.deepEqual(mayaMentionSource.author, {
        kind: "human",
        actorId: maya,
      });
      const issueId = randomUUID();
      const issueSummary =
        "Maya's original request remains the open question for this Room.";
      const mayaPerspective =
        "Maya asked for one next step from the shared conversation.";
      const delta = {
        baseRevision: "0",
        epoch: maintenanceAuthority.epoch,
        throughSeq: mayaMentionSource.seq,
        scopeDigest: maintenanceAuthority.scope.scopeDigest,
        sourceRefs: [mayaMentionSource],
        changes: [
          {
            op: "upsert_issue" as const,
            targetId: issueId,
            value: {
              id: issueId,
              summary: issueSummary,
              status: "open" as const,
              perspectives: [
                {
                  actorId: maya,
                  statement: mayaPerspective,
                  sourceRefs: [mayaMentionSource],
                },
              ],
              hypotheses: [],
              sourceRefs: [mayaMentionSource],
              supersedes: [],
            },
          },
        ],
      };
      const caseBriefStore = createSharedRuntimeCaseBriefStore({
        database: fixture.connection.database,
        fixtureNamespace: fixture.fixtureNamespace,
      });
      const briefWrite = await caseBriefStore.applyPublishedDelta({
        ...maintenanceOrigin,
        delta,
      });
      assert.deepEqual(briefWrite, { status: "applied", revision: "1" });
      const speakers = createSharedSpeakerProjection([maya, daniel]);
      assert.ok(speakers);
      const mayaSpeaker = speakers.get(maya);
      assert.ok(mayaSpeaker);
      const briefWireRef = {
        sourceId: mayaMentionSource.sourceId,
        revision: mayaMentionSource.revision,
      };
      caseBriefIssueId = issueId;
      caseBriefSourceId = mayaMentionSource.sourceId;
      expectedCaseBriefProjection = {
        revision: "1",
        issues: [
          {
            id: issueId,
            summary: issueSummary,
            status: "open",
            perspectives: [
              {
                speakerId: mayaSpeaker,
                text: mayaPerspective,
                sourceRefs: [briefWireRef],
              },
            ],
            hypotheses: [],
            sourceRefs: [briefWireRef],
            supersedes: [],
          },
        ],
        openQuestions: [],
        progress: [],
      };
    }

    stage = "old-command-http-replay";
    const oldReplayResponse = await sendHttpMessage({
      context: mayaContext,
      origin,
      fixture,
      principalId: maya,
      idempotencyKey: oldIdempotencyKey,
      body: {
        text: oldTriggerText,
        clientMessageId: oldTriggerId,
        expectedRoomVersion: initialRoom.roomVersion,
        facilitatorRequested: true,
        requestKind: "direct_conversation",
      },
    });
    assert.equal(oldReplayResponse.status(), 200);
    const oldReplay = commandEnvelope(await oldReplayResponse.json());
    assert.equal(oldReplay.receipt.operationId, oldTrigger.receipt.operationId);
    assert.equal(oldReplay.receipt.commandType, oldTrigger.receipt.commandType);
    assert.equal(oldReplay.receipt.targetId, oldTrigger.receipt.targetId);
    assert.equal(
      oldReplay.receipt.resultingVersion,
      oldTrigger.receipt.resultingVersion,
    );
    assert.equal(oldReplay.receipt.idempotencyStatus, "replayed");
    const persistedOldReceipt = await readCommandReceipt(
      fixture,
      oldTriggerId,
      oldIdempotencyKey,
    );
    assert.equal(persistedOldReceipt.id, oldTrigger.receipt.operationId);
    assert.equal(persistedOldReceipt.actor_user_id, maya);
    assert.equal(persistedOldReceipt.target_id, oldTriggerId);
    assert.equal(
      persistedOldReceipt.resulting_version,
      String(oldTrigger.receipt.resultingVersion),
    );
    await finishChild("old-paused");

    stage = "register-new-policy-profile";
    const newProfileGates = profileGateResults.map((item) => item.status);
    assert.equal(newProfileGates.length, 2);
    const newEnabledPid = await startChild(
      "new-enabled",
      applicationEnvironment(
        newPolicyJson,
        "enabled",
        caseMemoryReplyInstructionsDigest ?? undefined,
      ),
    );
    stage = "new-policy-http-mention";
    const { maya: mayaBeforeNew, daniel: danielBeforeNew } =
      await readBothRooms({
        mayaContext,
        danielContext,
        origin,
        fixture,
        principals: { maya, daniel },
      });
    for (const room of [mayaBeforeNew, danielBeforeNew]) {
      assert.equal(room.aiOperations.directConversation.state, "available");
      assert.ok(room.messages.some((message) => message.id === oldOutputId));
    }
    const newTriggerId = randomUUID();
    const newIdempotencyKey = "shared-cutover-new-" + fixture.suffix;
    const newTriggerBody = {
      text: newPolicyRequestText,
      clientMessageId: newTriggerId,
      facilitatorRequested: true,
      requestKind: "direct_conversation" as const,
    };
    const newTriggerResponse = await sendAtCurrentRoomVersion({
      context: danielContext,
      origin,
      fixture,
      principalId: daniel,
      idempotencyKey: newIdempotencyKey,
      body: newTriggerBody,
    });
    assert.equal(newTriggerResponse.status, 200);
    const newTrigger = commandEnvelope(newTriggerResponse.body);
    assert.equal(newTrigger.receipt.targetId, newTriggerId);
    assert.equal(newTrigger.receipt.idempotencyStatus, "created");
    assert.equal(
      messageForId(newTrigger.room, newTriggerId).authorUserId,
      daniel,
    );
    const newOperation = await operationForSource(fixture, newTriggerId);
    newOperationId = newOperation.operation_id;
    assert.notEqual(newOperationId, oldOperationId);
    assert.equal(newOperation.actor_user_id, daniel);
    assert.equal(newOperation.policy_revision, newPolicyRevision);
    if (caseMemoryCutover) {
      assert.equal(
        newOperation.runtime_revision,
        caseBriefCutover
          ? sharedCaseBriefMemoryRuntimeRevision
          : sharedCaseMemoryRuntimeRevision,
      );
    } else {
      assert.equal(newOperation.shared_case_memory_dependencies, null);
    }

    stage = "new-policy-worker-publication";
    const newPublished = await waitForPublishedOperation(
      fixture,
      newOperationId,
    );
    assert.equal(newPublished.operation.policy_revision, newPolicyRevision);
    if (caseMemoryCutover) {
      const memory = fixture.caseMemory;
      assert.ok(memory, "Expected the approved Case Memory fixture.");
      assert.equal(
        newPublished.operation.runtime_revision,
        caseBriefCutover
          ? sharedCaseBriefMemoryRuntimeRevision
          : sharedCaseMemoryRuntimeRevision,
      );
      assert.deepEqual(newPublished.operation.shared_case_memory_dependencies, [
        {
          itemId: memory.itemId,
          itemVersion: memory.itemVersion,
          approvalReceiptId: memory.approvalReceiptId,
          contentHash: memory.contentHash,
        },
      ]);
    }
    const newOutputId = newPublished.publication.output_message_id;
    newOutputMessageId = newOutputId;
    await waitForProviderReceipt(
      receiptDirectory,
      (receipt) =>
        receipt.kind === "generation" &&
        receipt.pid === newEnabledPid &&
        receipt.ordinal === 1,
      "new-policy reply generation",
    );
    const newProviderTurn = assertOneProviderTurn(
      await readProviderReceipts(receiptDirectory),
      newEnabledPid,
    );

    const { maya: mayaBeforeReplyRead, daniel: danielBeforeReplyRead } =
      await readBothRooms({
        mayaContext,
        danielContext,
        origin,
        fixture,
        principals: { maya, daniel },
      });
    for (const room of [mayaBeforeReplyRead, danielBeforeReplyRead]) {
      assert.equal(messageForId(room, oldOutputId).text, replyText);
      assert.equal(messageForId(room, newOutputId).text, replyText);
      assert.equal(
        messageForId(room, newOutputId).authorType,
        "shared_facilitator",
      );
    }
    const speakers = createSharedSpeakerProjection([maya, daniel]);
    assert.ok(speakers, "Expected a two-participant Shared speaker map.");
    const danielSpeaker = speakers.get(daniel);
    assert.ok(danielSpeaker);
    const previousConversationMessages = expectedWireFromRoom(
      danielBeforeNew,
      speakers,
    );
    assert.deepEqual(
      previousConversationMessages.map((message) => message.sourceId).sort(),
      [oldTriggerId, oldPolicyHumanId, oldOutputId].sort(),
    );
    const expectedNewWire: SerializedWireMessage[] = [
      ...previousConversationMessages,
      {
        kind: "human_message",
        sourceId: newTriggerId,
        speakerId: danielSpeaker,
        text: newPolicyRequestText,
      },
    ];
    assertProjectedInput(
      newProviderTurn.count,
      newOperationId,
      newTriggerId,
      expectedNewWire,
      [maya, daniel],
    );
    assertProjectedInput(
      newProviderTurn.generation,
      newOperationId,
      newTriggerId,
      expectedNewWire,
      [maya, daniel],
    );
    if (caseMemoryCutover) {
      const memory = fixture.caseMemory;
      assert.ok(memory, "Expected the approved Case Memory fixture.");
      assert.ok(caseMemoryReplyInstructionsDigest);
      const memorySpeaker = speakers.get(memory.authorUserId);
      assert.ok(memorySpeaker, "Expected the memory author Room label.");
      for (const receipt of [
        newProviderTurn.count,
        newProviderTurn.generation,
      ]) {
        assertCaseMemoryInput(receipt, {
          memory,
          speakerId: memorySpeaker,
          instructionsDigest: caseMemoryReplyInstructionsDigest,
          principalIds: [maya, daniel],
          privateReflectionCanary: "MAYA_V7B_PRIVATE_REFLECTION_CANARY",
        });
      }
    }
    if (caseBriefCutover) {
      assert.ok(
        expectedCaseBriefProjection,
        "Expected the revision-1 Brief saved from the original v1 publication.",
      );
      const briefIssues = expectedCaseBriefProjection.issues;
      assert.ok(Array.isArray(briefIssues));
      assert.equal(recordOf(briefIssues[0])?.id, caseBriefIssueId);
      assert.ok(caseBriefSourceId);
      for (const receipt of [
        newProviderTurn.count,
        newProviderTurn.generation,
      ]) {
        assertCaseBriefInput(receipt, {
          brief: expectedCaseBriefProjection,
          instructionsDigest: caseMemoryReplyInstructionsDigest!,
        });
      }
    }

    await finishChild("new-enabled");
    const beforeRollbackOperations = await readOperations(fixture);
    assert.equal(beforeRollbackOperations.length, 2);
    assert.ok(
      beforeRollbackOperations.every((row) => row.state === "completed"),
    );
    const beforeRollbackHead = await readHead(fixture);
    assert.equal(beforeRollbackHead.length, 1);

    stage = "rollback-old-policy-paused";
    const rollbackPid = await startChild(
      "rollback-paused",
      applicationEnvironment(oldPolicyJson, "paused"),
    );
    stage = "rollback-readback-and-ordinary-human";
    const { maya: mayaRollbackRead, daniel: danielRollbackRead } =
      await readBothRooms({
        mayaContext,
        danielContext,
        origin,
        fixture,
        principals: { maya, daniel },
      });
    for (const room of [mayaRollbackRead, danielRollbackRead]) {
      assert.equal(messageForId(room, oldOutputId).text, replyText);
      assert.equal(messageForId(room, newOutputId).text, replyText);
      assert.equal(
        messageForId(room, oldPolicyHumanId).text,
        oldPolicyOrdinaryText,
      );
      assert.equal(room.aiOperations.directConversation.state, "not_available");
    }
    if (caseMemoryCutover) {
      stage = caseBriefCutover
        ? "rollback-v4-command-replay"
        : "rollback-v2-command-replay";
      const replayResponse = await sendHttpMessage({
        context: danielContext,
        origin,
        fixture,
        principalId: daniel,
        idempotencyKey: newIdempotencyKey,
        body: {
          ...newTriggerBody,
          expectedRoomVersion: newTriggerResponse.expectedRoomVersion,
        },
      });
      assert.equal(replayResponse.status(), 200);
      const replay = commandEnvelope(await replayResponse.json());
      assert.equal(replay.receipt.operationId, newTrigger.receipt.operationId);
      assert.equal(replay.receipt.commandType, newTrigger.receipt.commandType);
      assert.equal(replay.receipt.targetId, newTrigger.receipt.targetId);
      assert.equal(
        replay.receipt.resultingVersion,
        newTrigger.receipt.resultingVersion,
      );
      assert.equal(replay.receipt.idempotencyStatus, "replayed");
      assert.equal(
        messageForId(replay.room, newTriggerId).text,
        newPolicyRequestText,
      );
      const persistedReplay = await readCommandReceipt(
        fixture,
        newTriggerId,
        newIdempotencyKey,
      );
      assert.equal(persistedReplay.id, newTrigger.receipt.operationId);
      assert.equal(persistedReplay.actor_user_id, daniel);
      assert.equal(persistedReplay.target_id, newTriggerId);
      assert.equal(
        persistedReplay.resulting_version,
        String(newTrigger.receipt.resultingVersion),
      );
      const rollbackReceipts = await readProviderReceipts(receiptDirectory);
      assert.equal(
        rollbackReceipts.filter((receipt) => receipt.pid === rollbackPid)
          .length,
        0,
        "The v2 command replay must not send Provider requests during rollback.",
      );
    }
    const rollbackHumanId = randomUUID();
    const rollbackHumanResponse = await sendAtCurrentRoomVersion({
      context: mayaContext,
      origin,
      fixture,
      principalId: maya,
      idempotencyKey: "shared-cutover-rollback-human-" + fixture.suffix,
      body: {
        text: rollbackOrdinaryText,
        clientMessageId: rollbackHumanId,
        facilitatorRequested: false,
        requestKind: null,
      },
    });
    assert.equal(rollbackHumanResponse.status, 200);
    const rollbackHuman = commandEnvelope(rollbackHumanResponse.body);
    assert.equal(rollbackHuman.receipt.targetId, rollbackHumanId);
    assert.equal(rollbackHuman.receipt.idempotencyStatus, "created");
    assert.equal(
      messageForId(rollbackHuman.room, rollbackHumanId).text,
      rollbackOrdinaryText,
    );
    const headAfterOrdinary = await readHead(fixture);
    assert.deepEqual(headAfterOrdinary, beforeRollbackHead);

    stage = "rollback-denied-new-mention";
    const beforeRollbackDenialOperations = await readOperations(fixture);
    const rollbackMentionId = randomUUID();
    const rollbackMentionResponse = await sendAtCurrentRoomVersion({
      context: danielContext,
      origin,
      fixture,
      principalId: daniel,
      idempotencyKey: "shared-cutover-rollback-mention-" + fixture.suffix,
      body: {
        text: rollbackMentionText,
        clientMessageId: rollbackMentionId,
        facilitatorRequested: true,
        requestKind: "direct_conversation",
      },
    });
    const rollbackError = recordOf(
      recordOf(rollbackMentionResponse.body)?.error,
    );
    assert.equal(rollbackMentionResponse.status, 503);
    assert.equal(rollbackError?.code, "model_unavailable");
    assert.deepEqual(
      await readOperations(fixture),
      beforeRollbackDenialOperations,
    );
    assert.equal(
      (await readHead(fixture)).length,
      1,
      "Rollback must retain the existing native Room head.",
    );
    assert.deepEqual(await readHead(fixture), beforeRollbackHead);

    const finalReceipts = await readProviderReceipts(receiptDirectory);
    assert.deepEqual(
      finalReceipts.filter((receipt) => receipt.kind === "blocked"),
      [],
    );
    assert.equal(
      finalReceipts.filter((receipt) => receipt.kind === "count").length,
      2,
    );
    assert.equal(
      finalReceipts.filter((receipt) => receipt.kind === "generation").length,
      2,
    );
    assert.equal(
      finalReceipts.filter((receipt) => receipt.pid === rollbackPid).length,
      0,
      "The rollback process must make zero Provider requests.",
    );
    assert.deepEqual(
      [...new Set(finalReceipts.map((receipt) => receipt.pid))].sort(
        (a, b) => a - b,
      ),
      [oldPausedPid, newEnabledPid].sort((a, b) => a - b),
    );
    const finalOperations = await readOperations(fixture);
    assert.deepEqual(finalOperations, beforeRollbackOperations);
    const finalPublications = await publicationsForOperations(fixture, [
      oldOperationId,
      newOperationId,
    ]);
    assert.equal(finalPublications.length, 2);
    assert.deepEqual(
      finalPublications.map((row) => row.output_message_id).sort(),
      [oldOutputId, newOutputId].sort(),
    );
    const { maya: mayaFinal, daniel: danielFinal } = await readBothRooms({
      mayaContext,
      danielContext,
      origin,
      fixture,
      principals: { maya, daniel },
    });
    for (const room of [mayaFinal, danielFinal]) {
      assert.equal(messageForId(room, oldOutputId).text, replyText);
      assert.equal(messageForId(room, newOutputId).text, replyText);
      assert.equal(
        messageForId(room, rollbackHumanId).text,
        rollbackOrdinaryText,
      );
      assert.equal(
        room.messages.some((message) => message.id === rollbackMentionId),
        false,
      );
    }
    status = "PASS";
    stage = "complete";
    await finishChild("rollback-paused");
    assert.equal(childExits.length, 3);
    assert.equal(
      new Set(childExits.map((child) => child.pid)).size,
      3,
      "Each policy phase must run in a distinct Next process.",
    );

    const operations = finalOperations.map((operation) => ({
      operationId: operation.operation_id,
      sourceMessageId: operation.source_message_id,
      actorUserId: operation.actor_user_id,
      state: operation.state,
      runtimeRevision: operation.runtime_revision,
      policyRevision: operation.policy_revision,
    }));
    const providerSummary = {
      counts: finalReceipts.filter((receipt) => receipt.kind === "count")
        .length,
      generations: finalReceipts.filter(
        (receipt) => receipt.kind === "generation",
      ).length,
      blocked: finalReceipts.filter((receipt) => receipt.kind === "blocked")
        .length,
      pids: [...new Set(finalReceipts.map((receipt) => receipt.pid))],
    };
    const result = {
      schemaVersion: "shared_policy_cutover_receipt/1",
      status,
      stage,
      buildId: actualBuildId,
      fixtureNamespace: fixture.fixtureNamespace,
      caseId: fixture.caseId,
      roomId: fixture.roomId,
      databaseMajor: fixture.databaseMajor,
      principals,
      policyRevisions: {
        old: oldPolicyRevision,
        new: newPolicyRevision,
      },
      operations,
      outputMessageIds: [oldOutputMessageId, newOutputMessageId],
      childProcesses: childExits,
      provider: providerSummary,
      newProfileGates: profileGateResults,
      exactOldCommandReplay: oldReplay.receipt.idempotencyStatus,
      ...(caseMemoryCutover
        ? {
            caseMemory: {
              runtimeRevision: caseBriefCutover
                ? sharedCaseBriefMemoryRuntimeRevision
                : sharedCaseMemoryRuntimeRevision,
              dependencies:
                newPublished.operation.shared_case_memory_dependencies,
              replyInstructionsDigest: caseMemoryReplyInstructionsDigest,
            },
            ...(caseBriefCutover
              ? {
                  caseBrief: {
                    revision: "1",
                    issueId: caseBriefIssueId,
                    sourceId: caseBriefSourceId,
                  },
                  exactV4CommandReplay: "replayed",
                }
              : { exactV2CommandReplay: "replayed" }),
          }
        : {}),
      receiptDirectory,
    };
    await writeFile(receiptPath, JSON.stringify(result, null, 2) + "\n", {
      encoding: "utf8",
      mode: 0o600,
    });
    process.stdout.write(
      JSON.stringify({ status, receiptPath, ...providerSummary }) + "\n",
    );
  } catch (error) {
    status = "FAIL";
    failure = {
      name: errorName(error),
      message: safeErrorMessage(error, secretValues),
    };
  } finally {
    if (activeChild !== null && activeRole !== null) {
      try {
        const role = activeRole;
        await finishChild(role);
      } catch {
        // The final receipt records the observed process status.
      }
    }
    for (const context of apiContexts) {
      await context.dispose().catch(() => undefined);
    }
    await fixture.close().catch(() => undefined);
  }

  if (status === "FAIL") {
    const failedReceipt = {
      schemaVersion: "shared_policy_cutover_receipt/1",
      status,
      stage,
      buildId: actualBuildId,
      fixtureNamespace: fixture.fixtureNamespace,
      caseId: fixture.caseId,
      roomId: fixture.roomId,
      principals,
      policyRevisions: {
        old: oldPolicyRevision,
        new: newPolicyRevision,
      },
      operationIds: [oldOperationId, newOperationId],
      outputMessageIds: [oldOutputMessageId, newOutputMessageId],
      childProcesses: childExits,
      failure,
      receiptDirectory,
    };
    await writeFile(
      receiptPath,
      JSON.stringify(failedReceipt, null, 2) + "\n",
      {
        encoding: "utf8",
        mode: 0o600,
      },
    );
    process.stderr.write(
      JSON.stringify({ status, stage, failure, receiptPath }) + "\n",
    );
    process.exitCode = 1;
  }
}

void main().catch((error: unknown) => {
  process.stderr.write(
    JSON.stringify({
      status: "FAIL",
      stage: "bootstrap",
      errorName: errorName(error),
      message: safeErrorMessage(error, []),
    }) + "\n",
  );
  process.exitCode = 1;
});
