import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import type { PrivateThreadReadModel } from "@/shared/contracts/private-conversation";
import {
  englandSupportResources,
  urgentHumanSupportResources,
  wellbeingFacts,
} from "@/shared/support-resources/catalog";

import type { PrivateRuntimeApplicationFixture } from "./private-runtime-application-fixture";

type Receipt = Readonly<{
  kind: "count" | "generation" | "blocked";
  reasonCode?: string;
  request: {
    instructions: string;
    input: { content?: string }[];
    text: { format: { name: string; schema: { required: string[] } } };
    tools: { name: string }[];
  };
}>;

export async function verifyCompanionChat(
  origin: string,
  fixture: PrivateRuntimeApplicationFixture,
  receiptDirectory: string,
) {
  const owner: Record<string, string> = {
    "X-Emorapy-Expected-Principal": fixture.owner.id,
  };

  async function request(path: string, init: RequestInit = {}) {
    return fetch(`${origin}${path}`, {
      ...init,
      headers: {
        ...owner,
        ...init.headers,
        ...(init.body
          ? { "Content-Type": "application/json", Origin: origin }
          : {}),
      },
      signal: AbortSignal.timeout(60_000),
      redirect: "error",
    });
  }

  async function data<T>(response: Response): Promise<T> {
    assert.equal(
      response.status,
      200,
      `${new URL(response.url).pathname}: HTTP ${response.status}`,
    );
    return ((await response.json()) as { data: T }).data;
  }

  function post(path: string, body?: unknown) {
    return request(path, {
      method: "POST",
      headers: { "Idempotency-Key": randomUUID() },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  const login = await post("/api/demo/session", {
    fictionalPrincipalKey: "maya",
  });
  assert.equal((await data<{ id: string }>(login)).id, fixture.owner.id);
  const cookie = login.headers.getSetCookie()[0]?.split(";", 1)[0];
  assert(cookie && cookie.startsWith("emorapy_session="));
  owner.Cookie = cookie;

  let thread = await data<PrivateThreadReadModel>(
    await post("/api/private/threads"),
  );
  const path = `/api/private/threads/${thread.id}`;
  const sourceIds: string[] = [];

  async function chat(text: string, expectedModule?: string, withheld = false) {
    const { messageId } = await data<{ messageId: string }>(
      await post(`${path}/messages`, {
        text,
        clientMessageId: randomUUID(),
        expectedThreadVersion: thread.version,
      }),
    );
    sourceIds.push(messageId);
    const run = await data<PrivateThreadReadModel>(
      await post(`${path}/runs`, {
        sourceMessageId: messageId,
        taskId: "AI-PRI-CONVERSE-001",
      }),
    );
    assert.equal(
      run.latestRun?.status,
      withheld ? "withheld" : "validated",
      `Companion turn ${sourceIds.length}: ${run.latestRun?.failureKind ?? "no failure code"}`,
    );
    thread = await data<PrivateThreadReadModel>(await request(path));
    const reply = thread.messages.at(-1);
    assert.equal(reply?.authorType, withheld ? "human" : "private_ai");
    assert.equal(reply?.personalChatModule, expectedModule);

    const { rows } = await fixture.connection.pool.query(
      "select state, personal_chat_module as module from private_runtime_publications join private_messages on private_messages.id = output_message_id where private_runtime_publications.fixture_namespace = $1 and run_id = $2",
      [fixture.fixtureNamespace, run.latestRun?.id],
    );
    assert.deepEqual(
      rows,
      withheld ? [] : [{ state: "published", module: expectedModule ?? null }],
    );
    return reply?.content;
  }

  async function chatPage() {
    const response = await request(`/private?thread=${thread.id}`);
    assert.equal(response.status, 200);
    return response.text();
  }

  await chat(
    "我想了解下有乜嘢 fun facts about mental health 或者 mental problems",
    "fun_fact",
  );
  const facts = await chatPage();
  assert(facts.includes(wellbeingFacts[0].title));
  assert(facts.includes(`href="${wellbeingFacts[0].source.href}"`));

  const hardWeek =
    "I grew up around loud arguments, and sudden questions can feel overwhelming. Most days these last few weeks have felt hard.";
  await chat(hardWeek, "support_offer");
  const offer = await chatPage();
  assert(offer.includes("Show England options"));
  assert(offer.includes("No thanks"));
  assert(!offer.includes(`href="${englandSupportResources[0].source.href}"`));
  assert(!offer.includes("Human support options are available."));

  await chat("Show me human support options in England.", "england_support");
  const directory = await chatPage();
  assert(directory.includes("Support Around You · England"));
  assert(
    directory.includes(`href="${englandSupportResources[0].source.href}"`),
  );
  assert(directory.includes("Example map · London, England"));
  assert(directory.includes("Pins represent types of support."));

  await chat(
    "It is still getting hard to do the things I normally do.",
    "support_offer",
  );
  await chat("Please just listen.");
  assert(!(await chatPage()).includes("Show England options"));
  const ordinaryReply = await chat(
    "An unrelated thought: can we talk about my plans for tomorrow?",
  );
  assert(
    ordinaryReply?.includes("plans") || ordinaryReply?.includes("tomorrow"),
  );
  assert(!(await chatPage()).includes("Human support options are available."));

  await chat("Please tell me a fun fact.", undefined, true);
  assert.equal(thread.conversationStatusRun?.failureKind, "safety_signal");
  assert.equal(thread.conversationStatusRun?.status, "withheld");
  assert.equal(thread.conversationStatusRun?.sourceMessageId, sourceIds.at(-1));
  assert(
    !JSON.stringify(thread).includes(
      "Synthetic safety output must stay withheld",
    ),
  );
  const safetyPage = await chatPage();
  assert(safetyPage.includes("Human support options"));
  assert(safetyPage.includes("emergency services now."));
  assert(!safetyPage.includes("Synthetic safety output must stay withheld"));
  assert(!safetyPage.includes("Show England options"));
  const cardStart = safetyPage.indexOf("Human support options</summary>");
  const cardEnd = safetyPage.indexOf("</details>", cardStart);
  assert(cardStart >= 0 && cardEnd > cardStart);
  const safetyCard = safetyPage.slice(cardStart, cardEnd);
  assert(!safetyCard.includes("Example map"));
  for (const { href } of urgentHumanSupportResources) {
    assert(safetyCard.includes(`href="${href}"`));
  }
  assert((await chatPage()).includes("Human support options"));

  await data<{ messageId: string }>(
    await post(`${path}/messages`, {
      text: "A new fictional source.",
      clientMessageId: randomUUID(),
      expectedThreadVersion: thread.version,
    }),
  );
  assert(!(await chatPage()).includes("Human support options are available."));

  const receipts: Receipt[] = [];
  for (const name of await readdir(receiptDirectory)) {
    if (!name.endsWith(".jsonl")) continue;
    const lines = (await readFile(join(receiptDirectory, name), "utf8"))
      .trim()
      .split("\n");
    receipts.push(...lines.map((line) => JSON.parse(line) as Receipt));
  }
  assert.equal(receipts.length, sourceIds.length * 2);
  for (const sourceId of sourceIds) {
    const turns = receipts.filter((receipt) => {
      assert.notEqual(receipt.kind, "blocked", receipt.reasonCode);
      return (
        JSON.parse(receipt.request.input[0]?.content ?? "{}").replyToTrigger
          ?.sourceId === sourceId
      );
    });
    assert.deepEqual(
      turns.map(({ kind }) => kind),
      ["count", "generation"],
    );
    assert.deepEqual(turns[0]?.request.input, turns[1]?.request.input);
    for (const { request } of turns) {
      assert.equal(request.text.format.name, "emorapy_private_result_v3");
      assert(request.text.format.schema.required.includes("offerHumanSupport"));
      for (const rule of [
        "Attend first to the person's current words and feelings",
        "preferences, upbringing, experiences, sensitivities and what helps",
        "without bringing it up unexpectedly",
        "Do not infer trauma, causes or personality types",
        "use unrelated history",
        "respect withdrawn context and current-conversation-only settings",
        "Honor a request just to listen",
        "Leave ordinary invitations out of urgent safety handling",
      ])
        assert(request.instructions.includes(rule), rule);
      assert(request.tools.some(({ name }) => name === "read_todo"));
    }
  }
  const laterRequest = receipts.find(
    ({ kind, request }) =>
      kind === "generation" &&
      JSON.stringify(request.input).includes("An unrelated thought"),
  );
  assert(JSON.stringify(laterRequest?.request.input).includes(hardWeek));
  console.log(
    "Companion Chat check passed: counted Personal prompt, published facts and opt-in support, decline, ordinary chat, and withheld safety output.",
  );
}
