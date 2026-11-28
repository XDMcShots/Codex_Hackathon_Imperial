import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { buildInterviewProfileChange } from "@/features/personal-interview/interview-flow";
import type { MemoryMutation } from "@/server/domain/support-workspace/contracts";
import {
  privateCurrentSegmentOnlyEffectPreviewVersion,
  type PrivateThreadReadModel,
} from "@/shared/contracts/private-conversation";
import type { ProfileChatSetting } from "@/shared/contracts/profile-chat";

import type { PrivateRuntimeApplicationFixture } from "./private-runtime-application-fixture";

type ProviderReceipt = {
  kind: "count" | "generation" | "blocked";
  reasonCode?: string;
  request?: { input: { content?: unknown }[] };
};

const approvedText =
  "When planning a walk, leave room for a quiet break. PROFILE-APPROVED-741";
const otherText = "A separate Profile detail. PROFILE-UNAPPROVED-582";
const profilePath = "/api/support-workspace?view=document";
const permissionPath = "/api/support-workspace?view=profile-chat";
const profile = { kind: "profile" } as const;

export async function verifyProfileChatConnection(
  origin: string,
  fixture: PrivateRuntimeApplicationFixture,
  receiptDirectory: string,
) {
  function request(
    path: string,
    headers?: Record<string, string>,
    body?: unknown,
  ) {
    return fetch(`${origin}${path}`, {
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
  }

  async function success<T>(response: Response): Promise<T> {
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
    assert.equal((await success<{ id: string }>(response)).id, expectedId);
    const cookie = response.headers.getSetCookie()[0]?.split(";", 1)[0];
    assert(cookie && cookie.startsWith("emorapy_session="));
    return { Cookie: cookie, "X-Emorapy-Expected-Principal": expectedId };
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
        if (typeof first !== "string") continue;
        const envelope = JSON.parse(first) as {
          replyToTrigger?: { sourceId?: string };
        };
        if (envelope.replyToTrigger?.sourceId === sourceId)
          matching.push(receipt);
      }
    }
    return matching;
  }

  function assertProviderInput(receipt: ProviderReceipt, allowed: boolean) {
    const input = receipt.request?.input;
    const first = input?.[0]?.content;
    assert.equal(typeof first, "string");
    const { blocks } = JSON.parse(first as string) as {
      blocks: Record<string, unknown>;
    };
    assert.deepEqual(
      blocks.personalProfileNote,
      allowed
        ? {
            purpose: "personal_chat_background",
            source: "saved_profile_note",
            text: approvedText,
          }
        : undefined,
    );
    const serialized = JSON.stringify(input);
    assert.equal(
      serialized.split("PROFILE-APPROVED-741").length - 1,
      allowed ? 1 : 0,
    );
    assert.equal(serialized.includes("PROFILE-UNAPPROVED-582"), false);
  }

  const owner = await signIn("maya", fixture.owner.id);
  const other = await signIn("daniel", fixture.nonOwner.id);

  function newKey(headers: Record<string, string>) {
    return { ...headers, "Idempotency-Key": randomUUID() };
  }

  async function start(headers: Record<string, string>) {
    const response = await fetch(`${origin}/api/private/threads`, {
      method: "POST",
      headers: newKey(headers),
    });
    return success<PrivateThreadReadModel>(response);
  }

  async function prepareTurn(
    thread: PrivateThreadReadModel,
    headers: Record<string, string>,
    text: string,
  ) {
    const path = `/api/private/threads/${thread.id}`;
    const { messageId } = await success<{ messageId: string }>(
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

  async function chat(
    thread: PrivateThreadReadModel,
    headers: Record<string, string>,
    text: string,
    allowed = false,
  ) {
    const turn = await prepareTurn(thread, headers, text);
    const result = await success<PrivateThreadReadModel>(await turn.run());
    assert.equal(result.latestRun?.status, "validated");
    const readback = await success<PrivateThreadReadModel>(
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
    assert.deepEqual(receipts.map(({ kind }) => kind).sort(), [
      "count",
      "generation",
    ]);
    receipts.forEach((receipt) => assertProviderInput(receipt, allowed));
    return readback;
  }

  async function saveProfile(markdown: string, revision: string) {
    return (
      await success<MemoryMutation>(
        await request(profilePath, owner, {
          operation: "save",
          ref: profile,
          revision,
          markdown,
        }),
      )
    ).document;
  }

  const existing = await saveProfile(otherText, "missing");
  const interview = buildInterviewProfileChange(existing, approvedText);
  assert(interview);
  const { document: saved } = await success<MemoryMutation>(
    await request(profilePath, owner, interview),
  );
  const selection = {
    profileRevision: saved.revision,
    start: saved.markdown.length - approvedText.length - 1,
    text: approvedText,
  };
  const readPermission = async () =>
    success<ProfileChatSetting>(await request(permissionPath, owner));
  const initial = await readPermission();
  assert.equal(initial.chatAvailable, true);
  assert.equal(initial.selection, null);
  let thread = await chat(
    await start(owner),
    owner,
    "First, help me choose a walking route.",
  );

  const approve = {
    operation: "allow",
    revision: initial.revision,
    selection,
  } as const;
  assert.equal((await request(permissionPath, other, approve)).status, 409);
  assert.equal(
    (
      await request(permissionPath, owner, {
        ...approve,
        selection: { ...selection, text: "Altered" },
      })
    ).status,
    400,
  );
  const allowed = await success<ProfileChatSetting>(
    await request(permissionPath, owner, approve),
  );
  assert.deepEqual(allowed.selection, selection);
  assert.deepEqual(await readPermission(), allowed);
  thread = await chat(thread, owner, "Can we make the route practical?", true);
  await chat(
    await start(other),
    other,
    "Help me choose a fictional route too.",
  );

  const edited = await saveProfile(
    `${saved.markdown}\nA separate edit.`,
    saved.revision,
  );
  assert.equal((await readPermission()).selection, null);
  const restored = await saveProfile(saved.markdown, edited.revision);
  assert.equal(restored.revision, saved.revision);
  const afterEdit = await readPermission();
  assert.equal(afterEdit.selection, null);
  assert.notEqual(afterEdit.revision, allowed.revision);
  const reapproved = await success<ProfileChatSetting>(
    await request(permissionPath, owner, {
      ...approve,
      revision: afterEdit.revision,
    }),
  );

  const pending = await prepareTurn(
    thread,
    owner,
    "Please use the current facts for my fictional test walk.",
  );
  const pendingRun = pending.run();
  const deadline = Date.now() + 45_000;
  try {
    for (;;) {
      const matches = await receiptsFor(pending.messageId);
      if (matches.length) {
        assert.deepEqual(
          matches.map(({ kind }) => kind),
          ["count"],
        );
        assertProviderInput(matches[0]!, true);
        break;
      }
      assert(
        Date.now() < deadline,
        "The Profile Chat run did not reach token counting.",
      );
      await delay(25);
    }
    const revoked = await success<ProfileChatSetting>(
      await request(permissionPath, owner, {
        operation: "revoke",
        revision: reapproved.revision,
      }),
    );
    assert.equal(revoked.selection, null);
  } finally {
    await writeFile(join(receiptDirectory, "release-profile-chat-count"), "", {
      flag: "wx",
      mode: 0o600,
    });
    await (await pendingRun).body?.cancel();
  }
  await (await pending.run()).body?.cancel();
  assert.deepEqual(
    (await receiptsFor(pending.messageId)).map(({ kind }) => kind),
    ["count"],
  );
  thread = await chat(
    await success<PrivateThreadReadModel>(await request(pending.path, owner)),
    owner,
    "Can you help with the route after the update?",
  );

  const current = await readPermission();
  await success<ProfileChatSetting>(
    await request(permissionPath, owner, {
      ...approve,
      revision: current.revision,
    }),
  );
  const limited = await success<PrivateThreadReadModel>(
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
  await chat(limited, owner, "Use this conversation only for my next reply.");

  console.log(
    "Profile Chat check passed: explicit approval, exact counted and generated input, publication/readback, owner isolation, edit/restore invalidation, revocation before dispatch and replay, and current conversation only.",
  );
}
