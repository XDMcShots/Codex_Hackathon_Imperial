import { describe, expect, it, vi } from "vitest";

import { createCanonicalSourceReader } from "@/server/ai/conversation-runtime/canonical-source-reader";
import type {
  CanonicalSourceAuthorityView,
  CanonicalSourceReadPort,
  CanonicalSourceReadInput,
} from "@/server/ai/conversation-runtime/contracts/source-access";
import type {
  SourceRef,
  TurnIdentity,
} from "@/server/ai/conversation-runtime/contracts/turn";
import {
  personalWireInput,
  sharedWireInput,
} from "../../fixtures/conversation-runtime/wire";

const excludedBodyCanary = "excluded-source-body-canary";

function reverseObjectKeys<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => reverseObjectKeys(item)) as T;
  }
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .reverse()
      .map(([key, child]) => [key, reverseObjectKeys(child)]),
  ) as T;
}

function humanRef(
  turn: TurnIdentity,
  sourceId: string,
  seq: string,
  actorId = turn.actorId,
): SourceRef {
  return {
    threadId: turn.threadId,
    sourceId,
    revision: "1",
    seq,
    author: { kind: "human", actorId },
    eligibilityRevision: turn.authority.eligibilityRevision,
  };
}

function assistantRef(
  turn: TurnIdentity,
  sourceId: string,
  seq: string,
): SourceRef {
  return {
    threadId: turn.threadId,
    sourceId,
    revision: "1",
    seq,
    author: { kind: "assistant", actorId: null },
    eligibilityRevision: turn.authority.eligibilityRevision,
  };
}

function sourcePort(
  view: CanonicalSourceAuthorityView,
  contents: ReadonlyMap<string, string>,
) {
  const inspect = vi.fn<CanonicalSourceReadPort["inspect"]>(async () => ({
    status: "available",
    view,
  }));
  const readContents = vi.fn<CanonicalSourceReadPort["readContents"]>(
    async ({ expectedViewDigest, refs }) => ({
      status: "read",
      viewDigest: expectedViewDigest,
      items: [...refs]
        .reverse()
        .map((ref) => ({ ref, content: contents.get(ref.sourceId) ?? "" })),
    }),
  );
  const port: CanonicalSourceReadPort = { inspect, readContents };
  return { port, inspect, readContents };
}

function personalSourceFixture(
  options: {
    ownerId?: string;
    turn?: TurnIdentity;
    sequences?: Partial<{
      firstHuman: string;
      assistant: string;
      excluded: string;
      laterHuman: string;
    }>;
  } = {},
) {
  const turn = structuredClone(options.turn ?? personalWireInput().turn);
  const sequences = {
    firstHuman: "1",
    assistant: "2",
    excluded: "3",
    laterHuman: "6",
    ...options.sequences,
  };
  const sources: CanonicalSourceAuthorityView["sources"] = [
    {
      ref: humanRef(turn, "human-before-assistant", sequences.firstHuman),
      epoch: turn.epoch,
      publication: "human_committed",
      provenance: "native",
      eligibility: "eligible",
    },
    {
      ref: assistantRef(turn, "published-assistant", sequences.assistant),
      epoch: turn.epoch,
      publication: "assistant_published",
      provenance: "native",
      eligibility: "eligible",
    },
    {
      ref: humanRef(turn, "excluded-source-canary", sequences.excluded),
      epoch: turn.epoch,
      publication: "human_committed",
      provenance: "native",
      eligibility: "excluded",
    },
    {
      ref: structuredClone(turn.trigger.source),
      epoch: turn.epoch,
      publication: "human_committed",
      provenance: "native",
      eligibility: "eligible",
    },
    {
      ref: humanRef(turn, "later-human-within-watermark", sequences.laterHuman),
      epoch: turn.epoch,
      publication: "human_committed",
      provenance: "native",
      eligibility: "eligible",
    },
  ];
  const view: CanonicalSourceAuthorityView = {
    schemaVersion: "source_authority_view/1",
    threadId: turn.threadId,
    mode: "personal",
    epoch: turn.epoch,
    ownerId: options.ownerId ?? turn.actorId,
    relationshipId: null,
    participants: [...turn.participants].sort(),
    authority: structuredClone(turn.authority),
    domainAuthorityDigest: "d".repeat(64),
    availableThroughSeq: turn.readThroughSeq,
    completeness: "complete",
    sources,
  };
  const contents = new Map([
    ["human-before-assistant", "Earlier human message."],
    ["published-assistant", "Published assistant reply."],
    [turn.trigger.source.sourceId, "Current human trigger."],
    ["later-human-within-watermark", "Later human message."],
    ["excluded-source-canary", excludedBodyCanary],
  ]);
  const { port, inspect, readContents } = sourcePort(view, contents);
  const input: CanonicalSourceReadInput = {
    principalId: turn.actorId,
    turn,
    scopeId: "scope-source-reader-1",
  };
  return { turn, view, port, input, inspect, readContents, contents };
}

function sharedSourceFixture(options: { participants?: string[] } = {}) {
  const turn = structuredClone(sharedWireInput().turn);
  const [firstParticipant, secondParticipant] = [...turn.participants].sort();
  if (firstParticipant === undefined || secondParticipant === undefined) {
    throw new Error("expected two shared participants");
  }
  const firstHuman = humanRef(
    turn,
    "shared-first-human",
    "9007199254740993",
    firstParticipant,
  );
  const assistant = assistantRef(
    turn,
    "shared-published-assistant",
    "9007199254740994",
  );
  const secondHuman = turn.trigger.source;
  const laterHuman = humanRef(
    turn,
    "shared-later-human",
    turn.readThroughSeq,
    firstParticipant,
  );
  const sources: CanonicalSourceAuthorityView["sources"] = [
    {
      ref: firstHuman,
      epoch: turn.epoch,
      publication: "human_committed",
      provenance: "native",
      eligibility: "eligible",
    },
    {
      ref: assistant,
      epoch: turn.epoch,
      publication: "assistant_published",
      provenance: "native",
      eligibility: "eligible",
    },
    {
      ref: structuredClone(secondHuman),
      epoch: turn.epoch,
      publication: "human_committed",
      provenance: "native",
      eligibility: "eligible",
    },
    {
      ref: laterHuman,
      epoch: turn.epoch,
      publication: "human_committed",
      provenance: "native",
      eligibility: "eligible",
    },
  ];
  const view: CanonicalSourceAuthorityView = {
    schemaVersion: "source_authority_view/1",
    threadId: turn.threadId,
    mode: "shared",
    epoch: turn.epoch,
    ownerId: null,
    relationshipId: sharedWireInput().scope.relationshipId,
    participants: options.participants ?? [firstParticipant, secondParticipant],
    authority: structuredClone(turn.authority),
    domainAuthorityDigest: "c".repeat(64),
    availableThroughSeq: turn.readThroughSeq,
    completeness: "complete",
    sources,
  };
  const contents = new Map([
    [firstHuman.sourceId, "First participant's message."],
    [assistant.sourceId, "Published assistant answer."],
    [secondHuman.sourceId, "Second participant's trigger."],
    [laterHuman.sourceId, "Later participant message."],
  ]);
  const { port, inspect, readContents } = sourcePort(view, contents);
  const input: CanonicalSourceReadInput = {
    principalId: turn.actorId,
    turn,
    scopeId: "scope-shared-source-reader-1",
  };
  return {
    turn,
    firstParticipant,
    secondParticipant,
    firstHuman,
    assistant,
    secondHuman,
    laterHuman,
    view,
    contents,
    port,
    inspect,
    readContents,
    input,
  };
}

describe("canonical conversation source reader", () => {
  it("returns ordered Personal canonical messages and reads only eligible refs", async () => {
    const { turn, port, input, inspect, readContents } =
      personalSourceFixture();
    const read = createCanonicalSourceReader(port);

    const result = await read(input);

    expect(result).toMatchObject({
      status: "allowed",
      scope: {
        schemaVersion: "scope/1",
        scopeId: "scope-source-reader-1",
        threadId: turn.threadId,
        epoch: turn.epoch,
        audience: [turn.actorId],
        relationshipId: null,
        purpose: "conversation",
        authorityRevisions: {
          membership: turn.authority.membershipRevision,
          eligibility: turn.authority.eligibilityRevision,
          profilePolicies: [],
        },
        profileProjections: [],
        result: "allowed",
        scopeDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
      readStamp: {
        viewDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
        readThroughSeq: turn.readThroughSeq,
      },
      excludedCount: 1,
    });
    if (result.status !== "allowed") {
      throw new Error("expected canonical source read to be allowed");
    }

    const expectedIds = [
      "human-before-assistant",
      "published-assistant",
      turn.trigger.source.sourceId,
      "later-human-within-watermark",
    ];
    expect(result.messages.map(({ id }) => id)).toEqual(expectedIds);
    expect(result.messages.map(({ role }) => role)).toEqual([
      "user",
      "assistant",
      "user",
      "user",
    ]);
    expect(result.messages.map(({ content }) => content)).toEqual([
      "Earlier human message.",
      "Published assistant reply.",
      "Current human trigger.",
      "Later human message.",
    ]);
    expect(result.messages.map(({ speakerId }) => speakerId)).toEqual([
      turn.actorId,
      null,
      turn.actorId,
      turn.actorId,
    ]);
    expect(result.messages.map(({ sourceRef }) => sourceRef)).toEqual(
      result.scope.dependencyRefs,
    );
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.scope)).toBe(true);
    expect(Object.isFrozen(result.scope.dependencyRefs)).toBe(true);
    expect(Object.isFrozen(result.messages)).toBe(true);
    expect(Object.isFrozen(result.messages[0])).toBe(true);
    expect(Object.isFrozen(result.messages[0]?.sourceRef)).toBe(true);
    expect(result.messages[0]?.sourceRef).not.toBe(
      result.scope.dependencyRefs[0],
    );
    expect(
      result.messages.filter(({ id }) => id === turn.trigger.source.sourceId),
    ).toHaveLength(1);
    expect(
      result.messages.every(
        ({ toolCalls, toolCallId }) =>
          toolCalls.length === 0 && toolCallId === null,
      ),
    ).toBe(true);
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(readContents).toHaveBeenCalledTimes(1);
    const readRequest = readContents.mock.calls[0]?.[0];
    expect(readRequest?.refs).toEqual(result.scope.dependencyRefs);
    expect(readRequest?.refs.map(({ sourceId }) => sourceId)).toEqual(
      expectedIds,
    );
    expect(readRequest?.expectedViewDigest).toBe(result.scope.scopeDigest);
    expect(JSON.stringify(result)).not.toContain(excludedBodyCanary);
  });

  it("denies principal mismatch before calling either port method", async () => {
    const { port, input, inspect, readContents } = personalSourceFixture();
    const read = createCanonicalSourceReader(port);

    const result = await read({ ...input, principalId: "different-person" });

    expect(result).toEqual({ status: "denied" });
    expect(inspect).not.toHaveBeenCalled();
    expect(readContents).not.toHaveBeenCalled();
  });

  it("denies a Personal view with the wrong owner before reading any body", async () => {
    const { port, input, inspect, readContents } = personalSourceFixture({
      ownerId: "other-person",
    });
    const read = createCanonicalSourceReader(port);

    const result = await read(input);

    expect(result).toEqual({ status: "denied" });
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(readContents).not.toHaveBeenCalled();
  });

  it("rejects invalid host input before calling either port method", async () => {
    const fixture = personalSourceFixture();

    const invalidInput = {
      ...fixture.input,
      maxSources: 0,
    };
    const result = await createCanonicalSourceReader(fixture.port)(
      invalidInput,
    );

    expect(result).toEqual({
      status: "unavailable",
      reason: "invalid_input",
    });
    expect(fixture.inspect).not.toHaveBeenCalled();
    expect(fixture.readContents).not.toHaveBeenCalled();
  });

  it("rejects a malformed authority view before reading any body", async () => {
    const fixture = personalSourceFixture();
    const malformedView = {
      ...fixture.view,
      schemaVersion: "source_authority_view/2",
    } as unknown as CanonicalSourceAuthorityView;
    const inspect = vi.fn<CanonicalSourceReadPort["inspect"]>(async () => ({
      status: "available",
      view: malformedView,
    }));
    const port = { ...fixture.port, inspect };

    const result = await createCanonicalSourceReader(port)(fixture.input);

    expect(result).toEqual({
      status: "unavailable",
      reason: "invalid_view",
    });
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(fixture.readContents).not.toHaveBeenCalled();
  });

  it.each([
    { label: "epoch", field: "epoch" as const },
    { label: "membership revision", field: "membershipRevision" as const },
  ])(
    "stops before reading bodies when the view $label has drifted",
    async ({ field }) => {
      const fixture = personalSourceFixture();
      if (field === "epoch") {
        fixture.view.epoch = (BigInt(fixture.turn.epoch) + 1n).toString();
      } else {
        fixture.view.authority.membershipRevision = (
          BigInt(fixture.turn.authority.membershipRevision) + 1n
        ).toString();
      }

      const result = await createCanonicalSourceReader(fixture.port)(
        fixture.input,
      );

      expect(result).toEqual({
        status: "unavailable",
        reason: "authority_changed",
      });
      expect(fixture.inspect).toHaveBeenCalledTimes(1);
      expect(fixture.readContents).not.toHaveBeenCalled();
    },
  );

  it("reads Shared turns for either participant and rejects mismatched identities", async () => {
    const fixture = sharedSourceFixture();
    const read = createCanonicalSourceReader(fixture.port);
    const secondParticipantResult = await read(fixture.input);

    const firstParticipantTurn = structuredClone(fixture.turn);
    firstParticipantTurn.operationId = "operation-shared-first-participant";
    firstParticipantTurn.operationKey = "idempotency-shared-first-participant";
    firstParticipantTurn.requestDigest = "e".repeat(64);
    firstParticipantTurn.actorId = fixture.firstParticipant;
    firstParticipantTurn.trigger.source = structuredClone(fixture.firstHuman);
    const firstParticipantResult = await read({
      ...fixture.input,
      principalId: fixture.firstParticipant,
      scopeId: "scope-shared-first-participant",
      turn: firstParticipantTurn,
    });

    for (const result of [secondParticipantResult, firstParticipantResult]) {
      expect(result).toMatchObject({
        status: "allowed",
        scope: {
          audience: [fixture.firstParticipant, fixture.secondParticipant],
          relationshipId: "relationship-1",
          purpose: "conversation",
        },
      });
      if (result.status !== "allowed") {
        throw new Error("expected Shared source read to be allowed");
      }
      expect(result.messages.map(({ speakerId }) => speakerId)).toEqual([
        fixture.firstParticipant,
        null,
        fixture.secondParticipant,
        fixture.firstParticipant,
      ]);
    }
    expect(secondParticipantResult.status).toBe("allowed");
    if (secondParticipantResult.status !== "allowed") {
      throw new Error("expected second participant result");
    }
    if (firstParticipantResult.status !== "allowed") {
      throw new Error("expected first participant result");
    }
    expect(
      secondParticipantResult.messages.filter(
        ({ id }) => id === fixture.secondHuman.sourceId,
      ),
    ).toHaveLength(1);
    expect(
      firstParticipantResult.messages.filter(
        ({ id }) => id === fixture.firstHuman.sourceId,
      ),
    ).toHaveLength(1);

    const wrongParticipantsView = structuredClone(fixture.view);
    wrongParticipantsView.participants = [fixture.firstParticipant, "person-3"];
    const wrongParticipantsPort = sourcePort(
      wrongParticipantsView,
      fixture.contents,
    );
    const wrongParticipantsResult = await createCanonicalSourceReader(
      wrongParticipantsPort.port,
    )(fixture.input);
    expect(wrongParticipantsResult).toEqual({ status: "denied" });
    expect(wrongParticipantsPort.readContents).not.toHaveBeenCalled();

    const foreignThreadView = structuredClone(fixture.view);
    const firstSource = foreignThreadView.sources[0];
    if (firstSource === undefined) throw new Error("expected source metadata");
    firstSource.ref.threadId = "foreign-thread";
    const foreignThreadPort = sourcePort(foreignThreadView, fixture.contents);
    const foreignThreadResult = await createCanonicalSourceReader(
      foreignThreadPort.port,
    )(fixture.input);
    expect(foreignThreadResult).toEqual({
      status: "unavailable",
      reason: "invalid_view",
    });
    expect(foreignThreadPort.readContents).not.toHaveBeenCalled();
  });

  it.each([
    { label: "denied", result: "denied" as const },
    { label: "unavailable", result: "unavailable" as const },
    { label: "throws", result: "throws" as const },
  ])("sanitizes inspect $label", async ({ result: kind }) => {
    const fixture = personalSourceFixture();
    const inspectCanary = "synthetic-inspect-exception-canary";
    const inspect = vi.fn<CanonicalSourceReadPort["inspect"]>(async () => {
      if (kind === "throws") throw new Error(inspectCanary);
      if (kind === "denied") return { status: "denied" };
      return { status: "unavailable", reason: inspectCanary };
    });
    const port = { ...fixture.port, inspect };

    const output = await createCanonicalSourceReader(port)(fixture.input);

    expect(output).toEqual(
      kind === "denied"
        ? { status: "denied" }
        : { status: "unavailable", reason: "authority_unavailable" },
    );
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(fixture.readContents).not.toHaveBeenCalled();
    expect(JSON.stringify(output)).not.toContain(inspectCanary);
  });

  it.each([
    { label: "partial source coverage", mode: "partial" as const },
    { label: "insufficient watermark", mode: "watermark" as const },
  ])("fails closed for $label", async ({ mode }) => {
    const fixture = personalSourceFixture();
    const input = fixture.input;
    if (mode === "partial") fixture.view.completeness = "partial";
    if (mode === "watermark") {
      fixture.view.availableThroughSeq = (
        BigInt(fixture.turn.readThroughSeq) - 1n
      ).toString();
    }
    const output = await createCanonicalSourceReader(fixture.port)(input);

    expect(output).toEqual({
      status: "unavailable",
      reason: "incomplete_view",
    });
    expect(fixture.readContents).not.toHaveBeenCalled();
  });

  it("stops when a current source has unknown eligibility", async () => {
    const fixture = personalSourceFixture();
    const assistant = fixture.view.sources[1];
    if (assistant === undefined) throw new Error("expected assistant metadata");
    assistant.eligibility = "unavailable";

    const output = await createCanonicalSourceReader(fixture.port)(
      fixture.input,
    );

    expect(output).toEqual({
      status: "unavailable",
      reason: "authority_unavailable",
    });
    expect(fixture.readContents).not.toHaveBeenCalled();
  });

  it("excludes old, legacy, unpublished, and explicitly excluded metadata without reading bodies", async () => {
    const fixture = personalSourceFixture();
    const [old, legacy, unpublished, , explicitExcluded] = fixture.view.sources;
    if (
      old === undefined ||
      legacy === undefined ||
      unpublished === undefined ||
      explicitExcluded === undefined
    ) {
      throw new Error("expected source metadata for exclusions");
    }
    old.epoch = "1";
    legacy.provenance = "legacy_unknown";
    unpublished.publication = "not_published";
    unpublished.eligibility = "eligible";
    explicitExcluded.eligibility = "excluded";

    const output = await createCanonicalSourceReader(fixture.port)(
      fixture.input,
    );

    expect(output).toMatchObject({ status: "allowed", excludedCount: 4 });
    if (output.status !== "allowed") {
      throw new Error("expected eligible trigger to remain readable");
    }
    expect(output.messages.map(({ id }) => id)).toEqual([
      fixture.turn.trigger.source.sourceId,
    ]);
    expect(fixture.readContents.mock.calls[0]?.[0].refs).toEqual([
      fixture.turn.trigger.source,
    ]);
    expect(JSON.stringify(output)).not.toContain(excludedBodyCanary);
  });

  it.each([
    { label: "missing from metadata", mode: "missing" as const },
    { label: "explicitly excluded", mode: "excluded" as const },
    { label: "changed source revision", mode: "revision" as const },
  ])("denies a trigger $label before reading body", async ({ mode }) => {
    const fixture = personalSourceFixture();
    const trigger = fixture.view.sources[3];
    if (trigger === undefined) throw new Error("expected trigger metadata");
    if (mode === "missing") {
      fixture.view.sources = fixture.view.sources.filter(
        ({ ref }) => ref.sourceId !== fixture.turn.trigger.source.sourceId,
      );
    } else if (mode === "excluded") {
      trigger.eligibility = "excluded";
    } else {
      trigger.ref.revision = "2";
    }

    const output = await createCanonicalSourceReader(fixture.port)(
      fixture.input,
    );

    expect(output).toEqual({ status: "denied" });
    expect(fixture.readContents).not.toHaveBeenCalled();
  });

  it.each([
    { label: "source order", mode: "order" as const },
    { label: "duplicate source id", mode: "source_id" as const },
    { label: "duplicate sequence", mode: "sequence" as const },
  ])("rejects invalid $label metadata", async ({ mode }) => {
    const fixture = personalSourceFixture();
    const first = fixture.view.sources[0];
    const second = fixture.view.sources[1];
    const last = fixture.view.sources[4];
    const previousToLast = fixture.view.sources[3];
    if (
      first === undefined ||
      second === undefined ||
      last === undefined ||
      previousToLast === undefined
    ) {
      throw new Error("expected source metadata for invalid-view case");
    }
    if (mode === "order") {
      fixture.view.sources = [second, first, ...fixture.view.sources.slice(2)];
    } else if (mode === "source_id") {
      last.ref.sourceId = first.ref.sourceId;
    } else {
      last.ref.seq = previousToLast.ref.seq;
    }

    const output = await createCanonicalSourceReader(fixture.port)(
      fixture.input,
    );

    expect(output).toEqual({
      status: "unavailable",
      reason: "invalid_view",
    });
    expect(fixture.readContents).not.toHaveBeenCalled();
  });

  it.each([
    { label: "changed source view", mode: "changed" as const },
    { label: "mismatched view digest", mode: "digest" as const },
  ])("stops after readContents reports $label", async ({ mode }) => {
    const fixture = personalSourceFixture();
    const readContents = vi.fn<CanonicalSourceReadPort["readContents"]>(
      async ({ expectedViewDigest }) => {
        if (mode === "changed") return { status: "changed" };
        return {
          status: "read",
          viewDigest:
            expectedViewDigest === "0".repeat(64)
              ? "1".repeat(64)
              : "0".repeat(64),
          items: [],
        };
      },
    );
    const port = { ...fixture.port, readContents };

    const output = await createCanonicalSourceReader(port)(fixture.input);

    expect(output).toEqual({
      status: "unavailable",
      reason: "authority_changed",
    });
    expect(readContents).toHaveBeenCalledTimes(1);
  });

  it.each([
    { label: "missing row", mode: "missing" as const },
    { label: "extra row", mode: "extra" as const },
    { label: "duplicate row", mode: "duplicate" as const },
    { label: "wrong revision", mode: "revision" as const },
    { label: "wrong author", mode: "author" as const },
  ])("rejects readContents $label as source_changed", async ({ mode }) => {
    const fixture = personalSourceFixture();
    const readContents = vi.fn<CanonicalSourceReadPort["readContents"]>(
      async (input) => {
        const valid = await fixture.readContents(input);
        if (valid.status !== "read") return valid;
        const items = [...valid.items];
        const first = items[0];
        if (first === undefined) throw new Error("expected a read item");
        if (mode === "missing") {
          items.pop();
        } else if (mode === "extra") {
          items.push({
            ref: { ...first.ref, sourceId: "unapproved-source" },
            content: excludedBodyCanary,
          });
        } else if (mode === "duplicate") {
          items.push(structuredClone(first));
        } else if (mode === "revision") {
          items[0] = {
            ...first,
            ref: { ...first.ref, revision: "2" },
          };
        } else {
          items[0] = {
            ...first,
            ref: {
              ...first.ref,
              author: { kind: "human", actorId: "foreign-person" },
            },
          };
        }
        return { ...valid, items };
      },
    );
    const port = { ...fixture.port, readContents };

    const output = await createCanonicalSourceReader(port)(fixture.input);

    expect(output).toEqual({
      status: "unavailable",
      reason: "source_changed",
    });
    expect(readContents).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(output)).not.toContain(excludedBodyCanary);
  });

  it.each([
    { label: "denied", mode: "denied" as const },
    { label: "unavailable", mode: "unavailable" as const },
    { label: "throws", mode: "throws" as const },
  ])("sanitizes readContents $label", async ({ mode }) => {
    const fixture = personalSourceFixture();
    const readCanary = "synthetic-read-exception-canary";
    const readContents = vi.fn<CanonicalSourceReadPort["readContents"]>(
      async () => {
        if (mode === "throws") throw new Error(readCanary);
        if (mode === "denied") return { status: "denied" };
        return { status: "unavailable", reason: readCanary };
      },
    );
    const port = { ...fixture.port, readContents };

    const output = await createCanonicalSourceReader(port)(fixture.input);

    expect(output).toEqual(
      mode === "denied"
        ? { status: "denied" }
        : { status: "unavailable", reason: "read_failed" },
    );
    expect(readContents).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(output)).not.toContain(readCanary);
  });

  it("accepts large decimal sequences with legal gaps in BigInt order", async () => {
    const turn = structuredClone(personalWireInput().turn);
    turn.trigger.source.seq = "10000000000000005";
    turn.readThroughSeq = "10000000000000007";
    const fixture = personalSourceFixture({
      turn,
      sequences: {
        firstHuman: "9007199254740993",
        assistant: "10000000000000000",
        excluded: "10000000000000002",
        laterHuman: "10000000000000007",
      },
    });

    const output = await createCanonicalSourceReader(fixture.port)(
      fixture.input,
    );

    expect(output).toMatchObject({ status: "allowed" });
    expect(
      fixture.readContents.mock.calls[0]?.[0].refs.map(({ seq }) => seq),
    ).toEqual([
      "9007199254740993",
      "10000000000000000",
      "10000000000000005",
      "10000000000000007",
    ]);
  });

  it("captures identity and port methods across deferred inspect and callback mutation", async () => {
    const fixture = personalSourceFixture();
    let releaseInspect!: () => void;
    let markInspectStarted!: () => void;
    const inspectGate = new Promise<void>((resolve) => {
      releaseInspect = resolve;
    });
    const inspectStarted = new Promise<void>((resolve) => {
      markInspectStarted = resolve;
    });
    const inspect = vi.fn<CanonicalSourceReadPort["inspect"]>(
      async (inspectInput) => {
        markInspectStarted();
        await inspectGate;
        Reflect.set(inspectInput.turn, "actorId", "mutated-inspect-actor");
        return { status: "available", view: fixture.view };
      },
    );
    let observedReadInput: {
      principalId: string;
      turn: TurnIdentity;
    } | null = null;
    const readContents = vi.fn<CanonicalSourceReadPort["readContents"]>(
      async (readInput) => {
        observedReadInput = {
          principalId: readInput.principalId,
          turn: structuredClone(readInput.turn),
        };
        const valid = await fixture.readContents({
          ...readInput,
          turn: structuredClone(readInput.turn),
          refs: structuredClone(readInput.refs),
        });
        if (valid.status !== "read") return valid;
        const stableItems = structuredClone(valid.items);
        Reflect.set(readInput.turn, "actorId", "mutated-read-actor");
        const firstReadRef = readInput.refs[0];
        if (firstReadRef !== undefined) {
          Reflect.set(firstReadRef, "sourceId", "mutated-read-source");
        }
        return { ...valid, items: stableItems };
      },
    );
    const port: CanonicalSourceReadPort = { inspect, readContents };
    const replacementReadContents = vi.fn<
      CanonicalSourceReadPort["readContents"]
    >(async () => {
      throw new Error("replacement readContents must not run");
    });
    const read = createCanonicalSourceReader(port);
    const pending = read(fixture.input);

    await inspectStarted;
    Reflect.set(fixture.input, "principalId", "caller-mutated-principal");
    Reflect.set(fixture.input.turn, "actorId", "caller-mutated-actor");
    Reflect.set(
      fixture.input.turn.trigger.source,
      "sourceId",
      "caller-mutated-trigger",
    );
    expect(Reflect.set(port, "readContents", replacementReadContents)).toBe(
      true,
    );
    releaseInspect();

    const output = await pending;

    expect(output).toMatchObject({ status: "allowed" });
    expect(readContents).toHaveBeenCalledTimes(1);
    expect(replacementReadContents).not.toHaveBeenCalled();
    expect(observedReadInput).toMatchObject({
      principalId: "person-1",
      turn: {
        actorId: "person-1",
        trigger: { source: { sourceId: "message-trigger" } },
      },
    });
    if (output.status !== "allowed") {
      throw new Error("expected captured identity to remain allowed");
    }
    expect(output.messages.map(({ id }) => id)).toContain("message-trigger");
    expect(output.scope.audience).toEqual(["person-1"]);
  });

  it("keeps the fingerprint stable for key order and increased watermark coverage", async () => {
    const fixture = personalSourceFixture();
    const read = createCanonicalSourceReader(fixture.port);
    const baseline = await read(fixture.input);
    if (baseline.status !== "allowed") {
      throw new Error("expected baseline read to be allowed");
    }

    fixture.view.availableThroughSeq = "7";
    const increasedCoverage = await read(fixture.input);
    if (increasedCoverage.status !== "allowed") {
      throw new Error("expected increased coverage to remain allowed");
    }
    expect(increasedCoverage.scope.scopeDigest).toBe(
      baseline.scope.scopeDigest,
    );

    const reorderedView = reverseObjectKeys(fixture.view);
    const reorderedPort = sourcePort(reorderedView, fixture.contents);
    const reordered = await createCanonicalSourceReader(reorderedPort.port)(
      fixture.input,
    );
    if (reordered.status !== "allowed") {
      throw new Error("expected reordered metadata to remain allowed");
    }
    expect(reordered.scope.scopeDigest).toBe(baseline.scope.scopeDigest);

    const firstSource = fixture.view.sources[0];
    if (firstSource === undefined) throw new Error("expected source metadata");
    firstSource.ref.revision = "2";
    const revisedSource = await read(fixture.input);
    if (revisedSource.status !== "allowed") {
      throw new Error("expected revised source to remain allowed");
    }
    expect(revisedSource.scope.scopeDigest).not.toBe(
      baseline.scope.scopeDigest,
    );

    fixture.view.domainAuthorityDigest = "e".repeat(64);
    const changedDomainAuthority = await read(fixture.input);
    if (changedDomainAuthority.status !== "allowed") {
      throw new Error("expected changed authority view to remain readable");
    }
    expect(changedDomainAuthority.scope.scopeDigest).not.toBe(
      revisedSource.scope.scopeDigest,
    );
  });
});
