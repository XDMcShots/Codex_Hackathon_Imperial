import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { personalTodoResultLimit } from "@/server/ai/conversation-runtime/contracts/read-tools";
import type { TodoSnapshot } from "@/server/domain/support-workspace/contracts";
import {
  privateCurrentSegmentOnlyEffectPreviewVersion,
  type PrivateThreadReadModel,
} from "@/shared/contracts/private-conversation";

import type { PrivateRuntimeApplicationFixture } from "./private-runtime-application-fixture";

type ProviderReceipt = {
  kind: "count" | "generation" | "blocked";
  reasonCode?: string;
  request?: {
    input: Record<string, unknown>[];
    tools: { name: string }[];
  };
};

export async function verifyTodoChatConnection(
  origin: string,
  fixture: PrivateRuntimeApplicationFixture,
  receiptDirectory: string,
) {
  async function request(
    path: string,
    headers?: Record<string, string>,
    body?: unknown,
  ) {
    const response = await fetch(`${origin}${path}`, {
      headers: {
        ...headers,
        ...(body === undefined
          ? {}
          : { "Content-Type": "application/json", Origin: origin }),
      },
      ...(body === undefined
        ? {}
        : { method: "POST", body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(60_000),
      redirect: "error",
    });
    return response;
  }

  async function data<T>(response: Response): Promise<T> {
    assert.equal(
      response.status,
      200,
      `${new URL(response.url).pathname}: HTTP ${response.status}`,
    );
    return ((await response.json()) as { data: T }).data;
  }

  async function signIn(key: "maya" | "daniel", expectedId: string) {
    const response = await request("/api/demo/session", undefined, {
      fictionalPrincipalKey: key,
    });
    assert.equal((await data<{ id: string }>(response)).id, expectedId);
    const cookie = response.headers.getSetCookie()[0]?.split(";", 1)[0];
    assert(cookie && cookie.startsWith("emorapy_session="));
    return { Cookie: cookie, "X-Emorapy-Expected-Principal": expectedId };
  }

  function newKey(headers: Record<string, string>) {
    return { ...headers, "Idempotency-Key": randomUUID() };
  }

  async function receiptsFor(sourceId: string) {
    const matching: ProviderReceipt[] = [];
    for (const name of await readdir(receiptDirectory)) {
      if (!name.endsWith(".jsonl")) continue;
      const lines = (await readFile(join(receiptDirectory, name), "utf8"))
        .trim()
        .split("\n");
      for (const line of lines) {
        const receipt = JSON.parse(line) as ProviderReceipt;
        assert.notEqual(receipt.kind, "blocked", receipt.reasonCode);
        const first = receipt.request?.input[0]?.content;
        assert.equal(typeof first, "string");
        if (JSON.parse(String(first)).replyToTrigger?.sourceId === sourceId) {
          matching.push(receipt);
        }
      }
    }
    return matching;
  }

  const owner = await signIn("maya", fixture.owner.id);
  const other = await signIn("daniel", fixture.nonOwner.id);
  const todoPath = "/api/support-workspace?view=todo";
  const ownerMarker = `Fictional owner task ${randomUUID()}`;
  const foreignMarker = `Fictional other account task ${randomUUID()}`;
  const taskDetails = {
    description: `Fictional private details ${randomUUID()}`,
    date: "2032-02-29",
    time: "23:58",
  };
  let ownerTodo = await data<TodoSnapshot>(await request(todoPath, owner));
  const otherTodo = await data<TodoSnapshot>(
    await request(todoPath, other, {
      operation: "add",
      revision: "missing",
      title: foreignMarker,
    }),
  );
  for (let index = 0; index <= personalTodoResultLimit; index++) {
    ownerTodo = await data<TodoSnapshot>(
      await request(todoPath, owner, {
        operation: "add",
        revision: ownerTodo.revision,
        title: `${ownerMarker} #${index}`,
        ...(index === 0 ? taskDetails : {}),
      }),
    );
  }
  const firstTask = ownerTodo.items[0]!;
  ownerTodo = await data<TodoSnapshot>(
    await request(todoPath, owner, {
      operation: "complete",
      id: firstTask.id,
      revision: ownerTodo.revision,
      completed: true,
    }),
  );
  assert.equal(ownerTodo.items.length, personalTodoResultLimit + 1);
  assert.deepEqual(ownerTodo.items[0], {
    ...firstTask,
    ...taskDetails,
    completed: true,
  });

  async function chat(thread: PrivateThreadReadModel, text: string) {
    const path = `/api/private/threads/${thread.id}`;
    const { messageId } = await data<{ messageId: string }>(
      await request(`${path}/messages`, owner, {
        text,
        clientMessageId: randomUUID(),
        expectedThreadVersion: thread.version,
      }),
    );
    const run = await data<PrivateThreadReadModel>(
      await request(`${path}/runs`, newKey(owner), {
        sourceMessageId: messageId,
        taskId: "AI-PRI-CONVERSE-001",
      }),
    );
    assert.equal(run.latestRun?.status, "validated");
    const readback = await data<PrivateThreadReadModel>(
      await request(path, owner),
    );
    const reply = readback.messages.at(-1);
    assert.equal(reply?.authorType, "private_ai");
    const { rows } = await fixture.connection.pool.query(
      "select state from private_runtime_publications where fixture_namespace = $1 and thread_id = $2 and output_message_id = $3",
      [fixture.fixtureNamespace, thread.id, reply?.id],
    );
    assert.deepEqual(rows, [{ state: "published" }]);
    return { readback, reply, receipts: await receiptsFor(messageId) };
  }

  const thread = await data<PrivateThreadReadModel>(
    await fetch(`${origin}/api/private/threads`, {
      method: "POST",
      headers: newKey(owner),
      signal: AbortSignal.timeout(60_000),
      redirect: "error",
    }),
  );
  const normal = await chat(thread, "What is on my saved To-do list?");
  assert.equal(
    normal.reply?.content,
    `Synthetic Personal To-do reply: ${firstTask.title}`,
  );
  assert.deepEqual(
    normal.receipts.map(({ kind }) => kind),
    ["count", "generation", "count", "generation"],
  );
  const todoToolNames = ["search_history", "read_source", "read_todo"];
  const expectedTasks = ownerTodo.items
    .slice(0, personalTodoResultLimit)
    .map(({ title, completed }) => ({ title, completed }));
  for (const [index, receipt] of normal.receipts.entries()) {
    const input = receipt.request!.input;
    assert.deepEqual(
      receipt.request!.tools.map(({ name }) => name),
      todoToolNames,
    );
    const serialized = JSON.stringify(input);
    assert(!serialized.includes(foreignMarker));
    for (const detail of Object.values(taskDetails)) {
      assert(!serialized.includes(detail));
    }
    for (const { id } of [...ownerTodo.items, ...otherTodo.items]) {
      assert(!serialized.includes(id));
    }
    assert(!serialized.includes(ownerTodo.revision));
    assert(!serialized.includes(otherTodo.revision));
    if (index < 2) {
      assert(!serialized.includes(ownerMarker));
      assert(!input.some(({ type }) => type === "function_call_output"));
      continue;
    }
    const calls = input.filter(({ type }) => type === "function_call");
    const outputs = input.filter(({ type }) => type === "function_call_output");
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.name, "read_todo");
    assert.equal(calls[0]?.arguments, "{}");
    assert.equal(outputs.length, 1);
    assert.equal(outputs[0]?.call_id, calls[0]?.call_id);
    assert.deepEqual(JSON.parse(String(outputs[0]?.output)), {
      kind: "personal_todo",
      callId: calls[0]?.call_id,
      status: "ok",
      tasks: expectedTasks,
      truncated: true,
    });
  }
  assert.deepEqual(
    normal.receipts[2]?.request?.input,
    normal.receipts[3]?.request?.input,
  );

  const current = normal.readback;
  const limited = await data<PrivateThreadReadModel>(
    await request(
      `/api/private/threads/${current.id}/context-modes/current-segment-only`,
      newKey(owner),
      {
        effectPreviewVersion: privateCurrentSegmentOnlyEffectPreviewVersion,
        expectedThreadVersion: current.version,
        expectedContextSegmentId: current.currentContextSegmentId,
        expectedContinuityEpoch: current.continuityEpoch,
        expectedEligibilityEpoch: current.eligibilityEpoch,
        expectedModeVersion: current.contextModeVersion,
      },
    ),
  );
  assert.equal(limited.contextMode, "current_segment_only");
  const limitedChat = await chat(limited, "What is on my saved To-do list?");
  assert.deepEqual(
    limitedChat.receipts.map(({ kind }) => kind),
    ["count", "generation"],
  );
  for (const receipt of limitedChat.receipts) {
    assert.deepEqual(
      receipt.request!.tools.map(({ name }) => name),
      ["search_history", "read_source"],
    );
    assert(!JSON.stringify(receipt.request!.input).includes(ownerMarker));
    assert(!JSON.stringify(receipt.request!.input).includes(foreignMarker));
  }
  assert.deepEqual(await data(await request(todoPath, owner)), ownerTodo);
  assert.deepEqual(await data(await request(todoPath, other)), otherTodo);
  console.log(
    "To-do Chat check passed: bounded owner data in a counted continuation, generation, publication/readback, current conversation only, and unchanged workspace revisions.",
  );
}
