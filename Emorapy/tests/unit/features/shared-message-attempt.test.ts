import { describe, expect, it } from "vitest";

import {
  readConfirmedMessageReceipt,
  type MessageAttempt,
} from "@/features/room/shared-message-attempt";

const attempt: MessageAttempt = {
  actorId: "3b2f1cf7-d86a-4b38-8337-ea9b53679cf6",
  roomId: "ae2f70fe-79e6-44ea-851f-fd047845ca00",
  caseId: "c37b6db5-cde5-4190-a1dd-fae18804f342",
  key: "room_message_fictional_key",
  composerRevision: 4,
  body: {
    clientMessageId: "e276ccf7-3395-409e-8176-b0eae7947e14",
    text: "A fictional message.",
    facilitatorRequested: false,
    requestKind: null,
    replyTo: null,
  },
};

function message() {
  return {
    id: attempt.body.clientMessageId,
    authorType: "human",
    authorUserId: attempt.actorId,
    authorDisplayName: "Maya",
    authorAvatarKey: "maya",
    isCurrentUser: true,
    messageType: "human",
    text: attempt.body.text,
    facilitatorRequested: false,
    facilitatorRequestKind: null,
    status: "saved",
    version: 1,
    createdAt: "2026-10-27T11:00:00.000Z",
    exactContextLinks: [],
  };
}

function payload() {
  return {
    data: {
      roomId: attempt.roomId,
      caseId: attempt.caseId,
      roomVersion: 9,
      participants: [
        { id: attempt.actorId, isCurrentUser: true },
        { id: "daniel", isCurrentUser: false },
      ],
      messages: [message()],
    },
    receipt: {
      operationId: "61583609-780d-44a3-b7ea-6f31ac252014",
      commandType: "room_message.send",
      targetId: attempt.body.clientMessageId,
      resultingVersion: 9,
      idempotencyStatus: "created",
      committedAt: "2026-10-27T11:00:00.000Z",
    },
  };
}

describe("[EMO-ACTIVE-069] human message receipt boundary", () => {
  it("accepts a matching created receipt and original human message", () => {
    const value = payload();
    expect(readConfirmedMessageReceipt(value, attempt)).toMatchObject({
      room: value.data,
      message: value.data.messages[0],
      resultingVersion: 9,
      idempotencyStatus: "created",
    });
  });

  it("accepts a replay whose current paginated Room omits the old message", () => {
    const value = payload();
    value.receipt.idempotencyStatus = "replayed";
    value.data.roomVersion = 15;
    value.data.messages = [];
    expect(readConfirmedMessageReceipt(value, attempt)).toMatchObject({
      room: value.data,
      message: null,
      resultingVersion: 9,
      idempotencyStatus: "replayed",
    });
  });

  it.each([
    ["empty actor", { actorId: "" }],
    ["malformed Room", { roomId: "bad-room" }],
    ["malformed Case", { caseId: "bad-case" }],
    ["invalid key", { key: "short" }],
    ["invalid composer revision", { composerRevision: -1 }],
  ])("rejects an invalid immutable attempt with %s", (_name, difference) => {
    expect(
      readConfirmedMessageReceipt(payload(), { ...attempt, ...difference }),
    ).toBeNull();
  });

  it("rejects an invalid attempt message ID even if receipt and Room match it", () => {
    const badAttempt = {
      ...attempt,
      body: { ...attempt.body, clientMessageId: "not-a-message-id" },
    };
    const value = payload();
    value.receipt.targetId = badAttempt.body.clientMessageId;
    value.data.messages = [
      { ...message(), id: badAttempt.body.clientMessageId },
    ];
    expect(readConfirmedMessageReceipt(value, badAttempt)).toBeNull();
  });

  it.each([
    ["missing payload", null],
    ["missing receipt", { data: payload().data }],
    ["missing Room", { receipt: payload().receipt }],
    ["non-object receipt", { data: payload().data, receipt: [] }],
  ])("rejects %s", (_name, value) => {
    expect(readConfirmedMessageReceipt(value, attempt)).toBeNull();
  });

  it.each([
    ["command type", { commandType: "shared_source.change" }],
    ["target", { targetId: "another-message" }],
    ["empty operation", { operationId: "" }],
    ["malformed operation", { operationId: "not-a-uuid" }],
    ["timestamp", { committedAt: "not-a-date" }],
    ["status", { idempotencyStatus: "not_applicable" }],
    ["zero version", { resultingVersion: 0 }],
    ["fractional version", { resultingVersion: 1.5 }],
    ["unsafe version", { resultingVersion: Number.MAX_SAFE_INTEGER + 1 }],
    ["future version", { resultingVersion: 10 }],
  ])("rejects a mismatched receipt %s", (_name, difference) => {
    const value = payload();
    Object.assign(value.receipt, difference);
    expect(readConfirmedMessageReceipt(value, attempt)).toBeNull();
  });

  it.each([
    ["another Room", { roomId: "another-room" }],
    ["another Case", { caseId: "another-case" }],
    ["invalid Room version", { roomVersion: 0 }],
    ["missing actor", { participants: [] }],
    [
      "different actor",
      { participants: [{ id: "daniel", isCurrentUser: true }] },
    ],
    [
      "two current actors",
      {
        participants: [
          { id: attempt.actorId, isCurrentUser: true },
          { id: "daniel", isCurrentUser: true },
        ],
      },
    ],
    ["missing messages", { messages: null }],
    ["invalid message entry", { messages: [null] }],
  ])("rejects an untrusted Room with %s", (_name, difference) => {
    const value = payload();
    Object.assign(value.data, difference);
    expect(readConfirmedMessageReceipt(value, attempt)).toBeNull();
  });

  it.each([
    ["author", { authorUserId: "daniel" }],
    ["author type", { authorType: "shared_facilitator" }],
    ["not current user", { isCurrentUser: false }],
    ["message type", { messageType: "other" }],
    ["unsaved status", { status: "pending" }],
    ["text", { text: "A different fictional message." }],
    ["AI requested", { facilitatorRequested: true }],
    ["request kind", { facilitatorRequestKind: "direct_conversation" }],
    ["missing request kind", { facilitatorRequestKind: undefined }],
  ])(
    "rejects the visible message with a mismatched %s",
    (_name, difference) => {
      const value = payload();
      value.data.messages = [Object.assign(message(), difference)];
      expect(readConfirmedMessageReceipt(value, attempt)).toBeNull();
    },
  );

  it("rejects multiple entries claiming the submitted message ID", () => {
    const value = payload();
    value.data.messages.push(message());
    expect(readConfirmedMessageReceipt(value, attempt)).toBeNull();
  });

  it("requires an exact reply link when the attempt included a reply", () => {
    const replyAttempt: MessageAttempt = {
      ...attempt,
      body: {
        ...attempt.body,
        replyTo: { messageId: "source-message", messageVersion: 3 },
      },
    };
    const value = payload();
    const visible = message();
    value.data.messages = [visible];
    expect(readConfirmedMessageReceipt(value, replyAttempt)).toBeNull();
    Object.assign(visible, {
      exactContextLinks: [
        { kind: "reply", messageId: "source-message", messageVersion: 3 },
      ],
    });
    expect(readConfirmedMessageReceipt(value, replyAttempt)).not.toBeNull();
    Object.assign(visible, {
      exactContextLinks: [
        { kind: "reply", messageId: "source-message", messageVersion: 4 },
      ],
    });
    expect(readConfirmedMessageReceipt(value, replyAttempt)).toBeNull();
  });

  it("rejects a reply link on a human message submitted without one", () => {
    const value = payload();
    const visible = message();
    value.data.messages = [visible];
    Object.assign(visible, {
      exactContextLinks: [
        { kind: "reply", messageId: "source-message", messageVersion: 3 },
      ],
    });
    expect(readConfirmedMessageReceipt(value, attempt)).toBeNull();
  });

  it("validates a selected-message Guide attempt against its own exact intent", () => {
    const guideAttempt: MessageAttempt = {
      ...attempt,
      body: {
        ...attempt.body,
        text: "@Emorapy, help us clarify this selected message.",
        facilitatorRequested: true,
        requestKind: "selected_message_clarification",
        replyTo: { messageId: "source-message", messageVersion: 3 },
      },
    };
    const value = payload();
    const visible = message();
    value.data.messages = [visible];
    Object.assign(visible, {
      text: guideAttempt.body.text,
      facilitatorRequested: true,
      facilitatorRequestKind: "selected_message_clarification",
      exactContextLinks: [
        { kind: "reply", messageId: "source-message", messageVersion: 3 },
      ],
    });
    expect(readConfirmedMessageReceipt(value, guideAttempt)).not.toBeNull();
    Object.assign(visible, { facilitatorRequestKind: "direct_conversation" });
    expect(readConfirmedMessageReceipt(value, guideAttempt)).toBeNull();
  });
});
