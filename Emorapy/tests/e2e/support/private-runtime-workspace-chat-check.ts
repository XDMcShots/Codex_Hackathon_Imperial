import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import type {
  MemoryDocument,
  MemoryMutation,
  MemoryRef,
} from "@/server/domain/support-workspace/contracts";
import { standaloneAlphaV1BudgetProfile } from "@/server/runtime-budget/budget-profiles";
import {
  privateCurrentSegmentOnlyEffectPreviewVersion,
  type PrivateThreadReadModel,
} from "@/shared/contracts/private-conversation";
import type { ProfileChatSetting } from "@/shared/contracts/profile-chat";
import type {
  WorkspaceChatRef,
  WorkspaceChatSelection,
  WorkspaceChatSetting,
} from "@/shared/contracts/workspace-chat";

import type { PrivateRuntimeApplicationFixture } from "./private-runtime-application-fixture";

type Receipt = {
  kind: "count" | "generation" | "blocked";
  reasonCode?: string;
  request?: { input: { content?: unknown }[] };
};
type Headers = Record<string, string>;
const documentPath = "/api/support-workspace?view=document";
const permissionPath = "/api/support-workspace?view=workspace-chat";
const profilePath = "/api/support-workspace?view=profile-chat";
const memoryRef = { kind: "memory" } as const;
const profileRef = { kind: "profile" } as const;
const memoryText = "Leave time to rest after a crowded event. WSC-MEMORY-147";
const caseText = "Start by asking to reschedule breakfast. WSC-CASE-258";
const otherText = "Take a short break before answering. WSC-FOREIGN-369";
const profileText = "I prefer short replies. WSC-PROFILE-470";
const memoryExtra = "Unapproved Memory detail. WSC-MEMORY-UNAPPROVED-581";
const caseExtra = "Unapproved Case detail. WSC-CASE-UNAPPROVED-692";
const caseTitle = "WSC-CASE-TITLE-803";
const editedText = "Edited case text. WSC-EDITED-914";

export async function verifyWorkspaceChatConnection(
  origin: string,
  fixture: PrivateRuntimeApplicationFixture,
  receiptDirectory: string,
) {
  let ownerRequests = 0;
  const actorBudget = standaloneAlphaV1BudgetProfile.authenticatedApi.actor;

  async function request(
    path: string,
    headers?: Headers,
    body?: unknown,
    method?: string,
  ) {
    // Pace the later requests while keeping the fixture's normal admission limits.
    if (
      headers?.["X-Emorapy-Expected-Principal"] === fixture.owner.id &&
      ++ownerRequests > actorBudget.burst - 5
    ) {
      await delay(Math.ceil(60_000 / actorBudget.refillPerMinute));
    }
    return fetch(`${origin}${path}`, {
      method: method ?? (body === undefined ? "GET" : "POST"),
      headers: {
        ...headers,
        ...(body === undefined
          ? {}
          : { "Content-Type": "application/json", Origin: origin }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(60_000),
      redirect: "error",
    });
  }

  async function data<T>(response: Response): Promise<T> {
    assert.equal(
      response.status,
      200,
      `${new URL(response.url).pathname} returned HTTP ${response.status}`,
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

  function newKey(headers: Headers) {
    return { ...headers, "Idempotency-Key": randomUUID() };
  }

  async function save(
    headers: Headers,
    ref: MemoryRef,
    markdown: string,
    revision = "missing",
  ) {
    const result = await data<MemoryMutation>(
      await request(documentPath, headers, {
        operation: "save",
        ref,
        markdown,
        revision,
      }),
    );
    return result.document;
  }

  async function createTopic(headers: Headers, title: string) {
    const { revision } = await data<{ revision: string }>(
      await request("/api/support-workspace?view=catalog", headers),
    );
    const { document } = await data<MemoryMutation>(
      await request(documentPath, headers, {
        operation: "create_case",
        title,
        revision,
      }),
    );
    assert.equal(document.ref.kind, "case");
    return document;
  }

  function select(
    ref: WorkspaceChatRef,
    document: MemoryDocument,
    text: string,
  ) {
    const start = document.markdown.indexOf(text);
    assert(start >= 0);
    return { ref, documentRevision: document.revision, start, text };
  }

  const owner = await signIn("maya", fixture.owner.id);
  const other = await signIn("daniel", fixture.nonOwner.id);
  async function permission(headers = owner) {
    return data<WorkspaceChatSetting>(await request(permissionPath, headers));
  }

  async function allow(
    selection: WorkspaceChatSelection,
    revision: string,
    headers = owner,
  ) {
    const result = await data<WorkspaceChatSetting>(
      await request(permissionPath, headers, {
        operation: "allow",
        revision,
        selection,
      }),
    );
    assert.deepEqual(await permission(headers), result);
    assert.deepEqual(result.selection, {
      ...selection,
      title: result.selection?.title,
    });
    return result;
  }

  async function start(headers: Headers) {
    return data<PrivateThreadReadModel>(
      await request("/api/private/threads", newKey(headers), undefined, "POST"),
    );
  }

  async function prepareTurn(
    thread: PrivateThreadReadModel,
    headers: Headers,
    text: string,
  ) {
    const path = `/api/private/threads/${thread.id}`;
    const { messageId } = await data<{ messageId: string }>(
      await request(`${path}/messages`, headers, {
        text,
        clientMessageId: randomUUID(),
        expectedThreadVersion: thread.version,
      }),
    );
    const runHeaders = newKey(headers);
    return {
      path,
      messageId,
      run: () =>
        request(`${path}/runs`, runHeaders, {
          sourceMessageId: messageId,
          taskId: "AI-PRI-CONVERSE-001",
        }),
    };
  }

  async function receiptsFor(sourceId: string) {
    const receipts: Receipt[] = [];
    for (const name of await readdir(receiptDirectory)) {
      if (!name.endsWith(".jsonl")) continue;
      const lines = (await readFile(join(receiptDirectory, name), "utf8"))
        .trim()
        .split("\n");
      for (const line of lines) {
        const receipt = JSON.parse(line) as Receipt;
        assert.notEqual(receipt.kind, "blocked", receipt.reasonCode);
        const content = receipt.request?.input[0]?.content;
        assert.equal(typeof content, "string");
        const envelope = JSON.parse(content as string) as {
          replyToTrigger?: { sourceId?: string };
        };
        if (envelope.replyToTrigger?.sourceId === sourceId)
          receipts.push(receipt);
      }
    }
    return receipts;
  }

  type Expected = Readonly<{
    source: "saved_long_term_memory_excerpt" | "saved_personal_case_excerpt";
    text: string;
  }>;
  function assertProviderInput(
    receipt: Receipt,
    expected?: Expected,
    profile = false,
  ) {
    const input = receipt.request?.input;
    const first = input?.[0]?.content;
    assert.equal(typeof first, "string");
    const { blocks } = JSON.parse(first as string) as {
      blocks: Record<string, unknown>;
    };
    assert.deepEqual(
      blocks.personalWorkspaceExcerpt,
      expected
        ? { purpose: "personal_chat_background", ...expected }
        : undefined,
    );
    assert.deepEqual(
      blocks.personalProfileNote,
      profile
        ? {
            purpose: "personal_chat_background",
            source: "saved_profile_note",
            text: profileText,
          }
        : undefined,
    );
    assert.equal(blocks.caseBrief, null);
    const serialized = JSON.stringify(input);
    for (const text of [
      memoryText,
      caseText,
      otherText,
      profileText,
      memoryExtra,
      caseExtra,
      caseTitle,
      editedText,
    ]) {
      assert.equal(
        serialized.split(text).length - 1,
        expected?.text === text || (profile && text === profileText) ? 1 : 0,
        text,
      );
    }
  }

  async function chat(
    thread: PrivateThreadReadModel,
    headers: Headers,
    text: string,
    expected?: Expected,
    profile = false,
  ) {
    const turn = await prepareTurn(thread, headers, text);
    const result = await data<PrivateThreadReadModel>(await turn.run());
    assert.equal(result.latestRun?.status, "validated");
    const readback = await data<PrivateThreadReadModel>(
      await request(turn.path, headers),
    );
    const reply = readback.messages.at(-1);
    assert.equal(reply?.authorType, "private_ai");
    assert.match(reply?.content ?? "", /^Synthetic Personal reply/u);
    const { rows } = await fixture.connection.pool.query<{ state: string }>(
      "select state from private_runtime_publications where fixture_namespace = $1 and thread_id = $2 and output_message_id = $3",
      [fixture.fixtureNamespace, thread.id, reply?.id],
    );
    assert.deepEqual(rows, [{ state: "published" }]);
    const receipts = await receiptsFor(turn.messageId);
    assert.deepEqual(
      receipts.map(({ kind }) => kind),
      ["count", "generation"],
    );
    receipts.forEach((receipt) =>
      assertProviderInput(receipt, expected, profile),
    );
    assert.deepEqual(receipts[0]?.request?.input, receipts[1]?.request?.input);
    return readback;
  }

  const memory = await save(
    owner,
    memoryRef,
    `${memoryExtra}\n${memoryText}\n`,
  );
  const ownTopic = await createTopic(owner, caseTitle);
  const anotherTopic = await createTopic(other, "Fictional topic");
  assert(ownTopic.ref.kind === "case" && anotherTopic.ref.kind === "case");
  const ownCase = await save(
    owner,
    ownTopic.ref,
    `${ownTopic.markdown}${caseText}\n${caseExtra}\n`,
    ownTopic.revision,
  );
  const otherCase = await save(
    other,
    anotherTopic.ref,
    `${anotherTopic.markdown}${otherText}\n`,
    anotherTopic.revision,
  );
  const memorySelection = select(memoryRef, memory, memoryText);
  const caseSelection = select(ownTopic.ref, ownCase, caseText);
  const otherSelection = select(anotherTopic.ref, otherCase, otherText);
  const initial = await permission();
  assert.deepEqual(initial, {
    revision: "missing",
    selection: null,
    chatAvailable: true,
  });
  assert.equal((await request(permissionPath)).status, 401);
  const approveMemory = {
    operation: "allow",
    revision: initial.revision,
    selection: memorySelection,
  };
  assert.equal(
    (
      await request(
        permissionPath,
        { ...other, "X-Emorapy-Expected-Principal": fixture.owner.id },
        approveMemory,
      )
    ).status,
    401,
  );
  assert.equal(
    (
      await request(permissionPath, owner, {
        ...approveMemory,
        selection: otherSelection,
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await request(permissionPath, owner, {
        ...approveMemory,
        selection: { ...memorySelection, text: "Altered" },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await request(permissionPath, owner, {
        ...approveMemory,
        selection: {
          ...memorySelection,
          start: 0,
          text: memory.markdown.trim(),
        },
      })
    ).status,
    400,
  );

  let thread = await chat(
    await start(owner),
    owner,
    "Can we make a plan for this week?",
  );
  const profile = await save(owner, profileRef, profileText);
  const profileGrant = await data<ProfileChatSetting>(
    await request(profilePath, owner, {
      operation: "allow",
      revision: "missing",
      selection: {
        profileRevision: profile.revision,
        start: 0,
        text: profileText,
      },
    }),
  );
  const memoryGrant = await allow(memorySelection, initial.revision);
  const memoryExpected = {
    source: "saved_long_term_memory_excerpt",
    text: memoryText,
  } as const;
  const caseExpected = {
    source: "saved_personal_case_excerpt",
    text: caseText,
  } as const;
  thread = await chat(
    thread,
    owner,
    "Help me leave some space.",
    memoryExpected,
    true,
  );
  const priorReply = thread.messages.at(-1);

  assert.equal((await permission(other)).selection, null);
  await allow(otherSelection, "missing", other);
  await chat(await start(other), other, "Help me plan a different week.", {
    source: "saved_personal_case_excerpt",
    text: otherText,
  });

  const caseGrant = await allow(caseSelection, memoryGrant.revision);
  assert.equal(caseGrant.selection?.title, caseTitle);
  assert.equal(
    (
      await request(permissionPath, owner, {
        operation: "revoke",
        revision: memoryGrant.revision,
      })
    ).status,
    409,
  );
  await save(
    owner,
    memoryRef,
    `${memory.markdown}Unrelated edit.\n`,
    memory.revision,
  );
  assert.deepEqual(await permission(), caseGrant);
  thread = await chat(
    thread,
    owner,
    "I'd like to adjust my plan.",
    caseExpected,
    true,
  );

  const edited = await save(
    owner,
    ownTopic.ref,
    `${ownTopic.markdown}${editedText}\n`,
    ownCase.revision,
  );
  const afterEdit = await permission();
  assert.equal(afterEdit.selection, null);
  assert.notEqual(afterEdit.revision, caseGrant.revision);
  assert.equal(
    (
      await request(permissionPath, owner, {
        operation: "allow",
        revision: afterEdit.revision,
        selection: caseSelection,
      })
    ).status,
    409,
  );
  const restored = await save(
    owner,
    ownTopic.ref,
    ownCase.markdown,
    edited.revision,
  );
  assert.equal(restored.revision, ownCase.revision);
  assert.deepEqual(await permission(), afterEdit);
  thread = await chat(
    thread,
    owner,
    "Let's think of a different option.",
    undefined,
    true,
  );

  const reapproved = await allow(caseSelection, afterEdit.revision);
  const pending = await prepareTurn(
    thread,
    owner,
    "What is a small step to take?",
  );
  const pendingRun = pending.run();
  const deadline = Date.now() + 45_000;
  let revoked: WorkspaceChatSetting;
  try {
    for (;;) {
      const receipts = await receiptsFor(pending.messageId);
      if (receipts.length) {
        assert.deepEqual(
          receipts.map(({ kind }) => kind),
          ["count"],
        );
        assertProviderInput(receipts[0]!, caseExpected, true);
        break;
      }
      assert(
        Date.now() < deadline,
        "The workspace run did not reach token counting.",
      );
      await delay(25);
    }
    revoked = await data<WorkspaceChatSetting>(
      await request(permissionPath, owner, {
        operation: "revoke",
        revision: reapproved.revision,
      }),
    );
    assert.equal(revoked.selection, null);
  } finally {
    await writeFile(
      join(receiptDirectory, "release-workspace-chat-count"),
      "",
      { flag: "wx", mode: 0o600 },
    );
    await (await pendingRun).body?.cancel();
  }
  await (await pending.run()).body?.cancel();
  assert.deepEqual(
    (await receiptsFor(pending.messageId)).map(({ kind }) => kind),
    ["count"],
  );
  const afterPending = await data<PrivateThreadReadModel>(
    await request(pending.path, owner),
  );
  assert.deepEqual(
    afterPending.messages.find((message) => message.id === priorReply?.id),
    priorReply,
  );
  thread = await chat(
    afterPending,
    owner,
    "I want to keep talking.",
    undefined,
    true,
  );
  assert.deepEqual(
    await data<ProfileChatSetting>(await request(profilePath, owner)),
    profileGrant,
  );

  await allow(caseSelection, revoked.revision);
  const limited = await data<PrivateThreadReadModel>(
    await request(
      `${pending.path}/context-modes/current-segment-only`,
      newKey(owner),
      {
        effectPreviewVersion: privateCurrentSegmentOnlyEffectPreviewVersion,
        expectedThreadVersion: thread.version,
        expectedContextSegmentId: thread.currentContextSegmentId,
        expectedContinuityEpoch: thread.continuityEpoch,
        expectedEligibilityEpoch: thread.eligibilityEpoch,
        expectedModeVersion: thread.contextModeVersion,
      },
    ),
  );
  assert.equal(limited.contextMode, "current_segment_only");
  await chat(limited, owner, "Use this conversation only.");
  console.log(
    "Workspace excerpt check passed: default off, exact Memory and Case requests, owner isolation, Profile coexistence, publication and readback, edit/restore and revoke invalidation, replay, and current conversation only.",
  );
}
