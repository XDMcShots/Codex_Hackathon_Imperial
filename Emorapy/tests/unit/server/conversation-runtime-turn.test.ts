import { describe, expect, it } from "vitest";
import {
  parseTurnIdentity,
  sourceRefSchema,
  turnIdentitySchema,
} from "@/server/ai/conversation-runtime/contracts/turn";

function personalTurn() {
  return {
    schemaVersion: "turn/1",
    operationId: "operation-1",
    operationKey: "idempotency-1",
    requestDigest: "a".repeat(64),
    threadId: "thread-personal",
    mode: "personal",
    epoch: "3",
    trigger: {
      source: {
        threadId: "thread-personal",
        sourceId: "message-1",
        revision: "1",
        seq: "9007199254740993",
        author: { kind: "human", actorId: "person-1" },
        eligibilityRevision: "4",
      },
      kind: "personal_send",
    },
    actorId: "person-1",
    participants: ["person-1"],
    readThroughSeq: "9007199254740994",
    runtimeRevision: "runtime-1",
    policyRevision: "policy-1",
    authority: {
      membershipRevision: "4",
      eligibilityRevision: "5",
      continuityEpoch: "3",
      fence: "7",
    },
  };
}

function sharedTurn() {
  return {
    ...personalTurn(),
    threadId: "room-1",
    mode: "shared",
    trigger: {
      source: {
        ...personalTurn().trigger.source,
        threadId: "room-1",
        author: { kind: "human", actorId: "person-2" },
      },
      kind: "shared_direct_mention",
    },
    actorId: "person-2",
    participants: ["person-1", "person-2"],
  };
}

function thrownBy(action: () => unknown): unknown {
  try {
    action();
    return undefined;
  } catch (error) {
    return error;
  }
}

describe("conversation runtime turn identity", () => {
  it("accepts a Personal turn with a sequence above Number.MAX_SAFE_INTEGER", () => {
    const result = parseTurnIdentity(personalTurn());

    expect(result).toMatchObject({ ok: true });
    if (result.ok) {
      expect(result.value.trigger.source.seq).toBe("9007199254740993");
      expect(result.value.participants).toEqual(["person-1"]);
    }
  });

  it("accepts a Shared turn and preserves participant order", () => {
    const turn = sharedTurn();
    const result = parseTurnIdentity(turn);

    expect(result).toMatchObject({ ok: true });
    if (result.ok) expect(result.value.participants).toEqual(turn.participants);
  });

  it("compares large sequence strings numerically without Number precision loss", () => {
    const turn = personalTurn();
    turn.trigger.source.seq = "9007199254740993";
    turn.readThroughSeq = "9007199254740992";

    expect(parseTurnIdentity(turn)).toMatchObject({
      ok: false,
      error: { code: "invalid_contract" },
    });
  });

  it("returns invalid_contract for a non-decimal trigger sequence without throwing", () => {
    const turn = personalTurn();
    turn.trigger.source.seq = "abc";

    const parserError = thrownBy(() => parseTurnIdentity(turn));
    const schemaError = thrownBy(() => turnIdentitySchema.safeParse(turn));

    expect(parserError).toBeUndefined();
    expect(schemaError).toBeUndefined();
    expect(parseTurnIdentity(turn)).toMatchObject({
      ok: false,
      error: { code: "invalid_contract" },
    });
    expect(turnIdentitySchema.safeParse(turn).success).toBe(false);
  });

  it("returns invalid_contract for a non-decimal read watermark without throwing", () => {
    const turn = personalTurn();
    turn.readThroughSeq = "1.2";

    const parserError = thrownBy(() => parseTurnIdentity(turn));
    const schemaError = thrownBy(() => turnIdentitySchema.safeParse(turn));

    expect(parserError).toBeUndefined();
    expect(schemaError).toBeUndefined();
    expect(parseTurnIdentity(turn)).toMatchObject({
      ok: false,
      error: { code: "invalid_contract" },
    });
    expect(turnIdentitySchema.safeParse(turn).success).toBe(false);
  });

  it("distinguishes unsupported schema versions from malformed contracts", () => {
    expect(
      parseTurnIdentity({ ...personalTurn(), schemaVersion: "turn/2" }),
    ).toMatchObject({
      ok: false,
      error: { code: "unsupported_version" },
    });
    const missingVersion = personalTurn();
    delete (missingVersion as { schemaVersion?: string }).schemaVersion;
    expect(parseTurnIdentity(missingVersion)).toMatchObject({
      ok: false,
      error: { code: "invalid_contract" },
    });
  });

  it("rejects missing and additional fields at every contract level", () => {
    const missing = personalTurn();
    delete (missing as { operationKey?: string }).operationKey;
    const extra = { ...personalTurn(), ownerId: "forged-owner" };
    const nestedExtra = {
      ...personalTurn(),
      trigger: {
        ...personalTurn().trigger,
        source: {
          ...personalTurn().trigger.source,
          content: "private transcript text",
        },
      },
    };

    for (const turn of [missing, extra, nestedExtra]) {
      expect(parseTurnIdentity(turn)).toMatchObject({
        ok: false,
        error: { code: "invalid_contract" },
      });
    }
  });

  it("rejects non-canonical decimal strings and malformed digests", () => {
    const candidates = [
      { ...personalTurn(), epoch: "03" },
      {
        ...personalTurn(),
        trigger: {
          ...personalTurn().trigger,
          source: { ...personalTurn().trigger.source, seq: "-1" },
        },
      },
      { ...personalTurn(), readThroughSeq: 2 },
      { ...personalTurn(), requestDigest: "A".repeat(64) },
    ];

    for (const turn of candidates) {
      expect(parseTurnIdentity(turn)).toMatchObject({
        ok: false,
        error: { code: "invalid_contract" },
      });
    }
  });

  it("rejects repeated participants and participant counts that do not match mode", () => {
    const candidates = [
      { ...personalTurn(), participants: ["person-1", "person-1"] },
      { ...personalTurn(), participants: ["person-1", "person-2"] },
      { ...sharedTurn(), participants: ["person-2"] },
      { ...sharedTurn(), participants: ["person-1", "person-2", "person-3"] },
      { ...sharedTurn(), participants: ["person-1", "person-2", "person-2"] },
    ];

    for (const turn of candidates) {
      expect(parseTurnIdentity(turn)).toMatchObject({
        ok: false,
        error: { code: "invalid_contract" },
      });
    }
  });

  it("requires the actor to be one of the ordered participants", () => {
    expect(
      parseTurnIdentity({ ...personalTurn(), actorId: "person-2" }),
    ).toMatchObject({ ok: false, error: { code: "invalid_contract" } });
  });

  it("requires a human trigger from the actor in the same thread", () => {
    const base = personalTurn();
    const candidates = [
      {
        ...base,
        trigger: {
          ...base.trigger,
          source: {
            ...base.trigger.source,
            author: { kind: "human", actorId: "person-2" },
          },
        },
      },
      {
        ...base,
        trigger: {
          ...base.trigger,
          source: { ...base.trigger.source, threadId: "another-thread" },
        },
      },
      {
        ...base,
        trigger: {
          ...base.trigger,
          source: {
            ...base.trigger.source,
            author: { kind: "assistant", actorId: null },
          },
        },
      },
    ];

    for (const turn of candidates) {
      expect(parseTurnIdentity(turn)).toMatchObject({
        ok: false,
        error: { code: "invalid_contract" },
      });
    }
  });

  it("requires human sources to carry an actor id and assistant/tool sources to omit it", () => {
    const source = personalTurn().trigger.source;
    const candidates = [
      { ...source, author: { kind: "human", actorId: null } },
      { ...source, author: { kind: "assistant", actorId: "person-1" } },
      { ...source, author: { kind: "tool", actorId: "person-1" } },
    ];

    for (const candidate of candidates) {
      expect(sourceRefSchema.safeParse(candidate).success).toBe(false);
    }
  });

  it("requires the trigger kind to match Personal or Shared mode", () => {
    expect(
      parseTurnIdentity({
        ...personalTurn(),
        trigger: { ...personalTurn().trigger, kind: "shared_direct_mention" },
      }),
    ).toMatchObject({ ok: false, error: { code: "invalid_contract" } });
    expect(
      parseTurnIdentity({
        ...sharedTurn(),
        trigger: { ...sharedTurn().trigger, kind: "personal_send" },
      }),
    ).toMatchObject({ ok: false, error: { code: "invalid_contract" } });
  });

  it("does not expose input values in validation errors", () => {
    const privateText = "private transcript text";
    const turn = {
      ...personalTurn(),
      privateTranscript: privateText,
      epoch: privateText,
    };

    expect(JSON.stringify(parseTurnIdentity(turn))).not.toContain(privateText);
  });
});
