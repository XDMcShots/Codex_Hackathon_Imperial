import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import type { TodoSnapshot } from "@/server/domain/support-workspace/contracts";
import { personalTodoSuggestionRequest } from "@/shared/contracts/personal-chat-todo";
import type { PrivateThreadReadModel } from "@/shared/contracts/private-conversation";

import type { PrivateRuntimeApplicationFixture } from "./private-runtime-application-fixture";

export async function verifyPersonalChatTodoSave(
  origin: string,
  fixture: PrivateRuntimeApplicationFixture,
) {
  async function request(
    path: string,
    headers?: Record<string, string>,
    body?: unknown,
  ) {
    const options: RequestInit = {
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
    };
    for (let attempt = 0; ; attempt++) {
      const response = await fetch(`${origin}${path}`, options);
      if (response.status !== 429 || attempt === 2) return response;
      // This fixture drives more authenticated requests than the local burst limit.
      const payload = await response.clone().json();
      if (payload.error?.code !== "rate_limited") return response;
      await response.body?.cancel();
      await delay(550);
    }
  }

  async function data<T>(response: Response): Promise<T> {
    const payload = await response.json();
    assert.equal(
      response.status,
      200,
      `${new URL(response.url).pathname}: ${JSON.stringify(payload.error)}`,
    );
    return payload.data as T;
  }

  async function denied(response: Response, status: number, code: string) {
    assert.equal(response.status, status);
    assert.equal((await response.json()).error.code, code);
  }

  async function signIn(key: "maya" | "daniel", id: string) {
    const response = await request("/api/demo/session", undefined, {
      fictionalPrincipalKey: key,
    });
    assert.equal((await data<{ id: string }>(response)).id, id);
    const cookie = response.headers.getSetCookie()[0]?.split(";", 1)[0];
    assert(cookie && cookie.startsWith("emorapy_session="));
    return { Cookie: cookie, "X-Emorapy-Expected-Principal": id };
  }

  const owner = await signIn("maya", fixture.owner.id);
  const other = await signIn("daniel", fixture.nonOwner.id);
  const todoPath = "/api/support-workspace?view=todo";
  const decisionPath = "/api/support-workspace?view=chat-todo";
  let thread = await data<PrivateThreadReadModel>(
    await fetch(`${origin}/api/private/threads`, {
      method: "POST",
      headers: { ...owner, "Idempotency-Key": randomUUID() },
      signal: AbortSignal.timeout(60_000),
    }),
  );
  const threadPath = `/api/private/threads/${thread.id}`;
  const readTodo = async () =>
    data<TodoSnapshot>(await request(todoPath, owner));
  const readThread = async () =>
    data<PrivateThreadReadModel>(await request(threadPath, owner));

  async function chat(
    text: string,
    status: "validated" | "withheld" = "validated",
  ) {
    const { messageId } = await data<{ messageId: string }>(
      await request(`${threadPath}/messages`, owner, {
        text,
        clientMessageId: randomUUID(),
        expectedThreadVersion: thread.version,
      }),
    );
    const run = await data<PrivateThreadReadModel>(
      await request(
        `${threadPath}/runs`,
        {
          ...owner,
          "Idempotency-Key": randomUUID(),
        },
        { sourceMessageId: messageId, taskId: "AI-PRI-CONVERSE-001" },
      ),
    );
    assert.equal(run.latestRun?.status, status);
    thread = await readThread();
    const message = thread.messages.at(-1);
    assert(message);
    const { rows } = await fixture.connection.pool.query<{ state: string }>(
      "select state from private_runtime_publications where fixture_namespace = $1 and thread_id = $2 and output_message_id = $3",
      [fixture.fixtureNamespace, thread.id, message.id],
    );
    assert.deepEqual(
      rows,
      status === "validated" ? [{ state: "published" }] : [],
    );
    return {
      message,
      reply: {
        threadId: thread.id,
        threadVersion: thread.version,
        segmentId: thread.currentContextSegmentId,
        messageId: message.id,
        messageVersion: message.version,
      },
    };
  }

  async function suggest(text: string, title = "Take a two-minute walk") {
    const { message, reply } = await chat(text);
    assert.equal(message.personalTodoAction?.kind, "suggestion");
    assert.equal(message.personalTodoAction.title, title);
    return {
      reply,
      decision: {
        operation: "save",
        workspaceRevision: message.personalTodoAction.workspaceRevision,
      },
    };
  }

  const initial = { items: [], revision: "missing" };
  const invitation = await chat("I’m a bit down and today feels long.");
  assert.deepEqual(invitation.message.personalTodoAction, { kind: "invite" });
  await denied(
    await request(decisionPath, owner, {
      reply: invitation.reply,
      decision: { operation: "save", workspaceRevision: "missing" },
    }),
    404,
    "not_found",
  );
  assert.deepEqual(await readTodo(), initial);

  const directRequest = "幫我加一個去吃美食的Todo";
  const directTitle = "去吃美食";
  const confirmation = await suggest(directRequest, directTitle);
  assert.deepEqual(await readTodo(), initial);
  await denied(
    await request(decisionPath, undefined, confirmation),
    401,
    "unauthenticated",
  );
  await denied(
    await request(decisionPath, other, confirmation),
    404,
    "not_found",
  );
  await denied(
    await request(decisionPath, owner, {
      ...confirmation,
      reply: {
        ...confirmation.reply,
        messageVersion: confirmation.reply.messageVersion + 1,
      },
    }),
    404,
    "not_found",
  );
  const saves = await Promise.all([
    request(decisionPath, owner, confirmation),
    request(decisionPath, owner, confirmation),
  ]);
  for (const response of saves)
    assert.deepEqual(await data(response), { status: "saved" });
  const added = await readTodo();
  assert.deepEqual(added.items, [
    {
      id: confirmation.reply.messageId,
      title: directTitle,
      completed: false,
    },
  ]);
  assert.equal(
    (await readThread()).messages.at(-1)?.personalTodoAction,
    undefined,
  );
  const removed = await data<TodoSnapshot>(
    await request(todoPath, owner, {
      operation: "delete",
      id: confirmation.reply.messageId,
      revision: added.revision,
    }),
  );
  assert.deepEqual(removed.items, []);
  assert.notEqual(removed.revision, initial.revision);
  await denied(
    await request(decisionPath, owner, confirmation),
    409,
    "stale_version",
  );
  await denied(
    await request(decisionPath, owner, {
      ...confirmation,
      decision: { operation: "save", workspaceRevision: removed.revision },
    }),
    409,
    "stale_version",
  );
  assert.deepEqual(await readTodo(), removed);

  // The activity button submits this separate request for a model suggestion.
  const dismissed = await suggest(personalTodoSuggestionRequest);
  assert.deepEqual(
    await data(
      await request(decisionPath, owner, {
        reply: dismissed.reply,
        decision: { operation: "dismiss" },
      }),
    ),
    { status: "dismissed" },
  );
  assert.equal(
    (await readThread()).messages.at(-1)?.personalTodoAction,
    undefined,
  );
  await denied(await request(decisionPath, owner, dismissed), 404, "not_found");
  assert.deepEqual(await readTodo(), removed);

  const suggestionRequest =
    "Could you suggest a small next step to add to my To-do list?";
  const stale = await suggest(suggestionRequest);
  const concurrent = await data<TodoSnapshot>(
    await request(todoPath, owner, {
      operation: "add",
      title: "A task from the To-do page",
      revision: removed.revision,
    }),
  );
  await denied(await request(decisionPath, owner, stale), 409, "stale_version");
  assert.deepEqual(await readTodo(), concurrent);

  const revoked = await suggest(suggestionRequest);
  await denied(await request(decisionPath, owner, stale), 404, "not_found");
  const revocation = await fixture.connection.pool.query(
    "update private_runtime_publications set state = 'revoked' where fixture_namespace = $1 and thread_id = $2 and output_message_id = $3",
    [fixture.fixtureNamespace, thread.id, revoked.reply.messageId],
  );
  assert.equal(revocation.rowCount, 1);
  assert.equal(
    (await readThread()).messages.at(-1)?.personalTodoAction,
    undefined,
  );
  await denied(await request(decisionPath, owner, revoked), 404, "not_found");

  const ordinary = await chat("Can we talk about what happened today?");
  assert.equal(ordinary.message.personalTodoAction, undefined);
  const listening = await chat("No thanks, I just want you to listen.");
  assert.equal(listening.message.personalTodoAction, undefined);
  const withheld = await chat(directRequest, "withheld");
  assert.equal(withheld.message.authorType, "human");
  assert.equal(withheld.message.personalTodoAction, undefined);
  await denied(
    await request(decisionPath, owner, {
      reply: withheld.reply,
      decision: revoked.decision,
    }),
    404,
    "not_found",
  );
  assert.deepEqual(await readTodo(), concurrent);
  assert.deepEqual(await data(await request(todoPath, other)), initial);
  console.log(
    "Personal Chat To-do save check passed: published direct Cantonese request and activity suggestions, owner confirmation, duplicate and removed-task replay, dismissal, stale revisions, revocation, account separation, and withheld output.",
  );
}
