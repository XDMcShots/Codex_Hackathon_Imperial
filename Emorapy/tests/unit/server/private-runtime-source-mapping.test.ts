import { describe, expect, it, vi } from "vitest";

import { createCanonicalSourceReader } from "@/server/ai/conversation-runtime/canonical-source-reader";
import type { CanonicalSourceReadPort } from "@/server/ai/conversation-runtime/contracts/source-access";
import {
  privateRuntimePublicationSchema,
  mapPrivateRuntimeSources,
  provePrivateRuntimeCheckpointPrefix,
} from "@/server/domain/private/private-runtime-source-mapping";
import {
  effectivePrivateMessageFutureUse,
  PrivateContextAuthorityReconciliationError,
  reconcilePrivateContextAuthority,
} from "@/server/domain/private/private-context-authority";
import { privateRuntimeMemoryFeatureRevision } from "@/server/domain/private/private-runtime-capabilities";
import {
  privateSourceMappingAppendFixture,
  privateSourceMappingFixture,
  privateSourceMappingMissingDependencyFixture,
  privateSourceMappingTransitiveFixture,
} from "../../fixtures/conversation-runtime/private-source-mapping";

function asV3MemoryMappingInput(
  input: ReturnType<typeof privateSourceMappingFixture>["input"],
) {
  return {
    ...input,
    turn: {
      ...input.turn,
      runtimeRevision: privateRuntimeMemoryFeatureRevision,
    },
    supportedPublicationRuntimeRevisions: [privateRuntimeMemoryFeatureRevision],
    publications: input.publications.map((publication) => ({
      ...publication,
      runtimeRevision: privateRuntimeMemoryFeatureRevision,
    })),
  };
}

function sourceReaderForFixture(
  fixture: ReturnType<typeof privateSourceMappingFixture>,
) {
  return createCanonicalSourceReader({
    inspect: async () => mapPrivateRuntimeSources(fixture.input),
    readContents: async ({ expectedViewDigest, refs }) => ({
      status: "read",
      viewDigest: expectedViewDigest,
      items: refs.map((ref) => {
        const content = fixture.contents.get(ref.sourceId);
        if (content === undefined) {
          throw new Error("missing synthetic canonical content");
        }
        return { ref, content };
      }),
    }),
  } satisfies CanonicalSourceReadPort);
}

function availableView(result: ReturnType<typeof mapPrivateRuntimeSources>) {
  if (result.status !== "available") {
    throw new Error("expected an available source authority view");
  }
  return result.view;
}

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

describe("Personal runtime source mapping", () => {
  it("proves exact ordered eligible refs before the current trigger", () => {
    const fixture = privateSourceMappingFixture({ includePublication: true });
    const mapped = mapPrivateRuntimeSources(fixture.input);
    const view = availableView(mapped);
    const proof = provePrivateRuntimeCheckpointPrefix(fixture.input, "2");

    expect(proof).toMatchObject({
      status: "proven",
      throughSeq: "2",
      prefixDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    if (proof.status !== "proven") {
      throw new Error("expected a proven prefix");
    }
    expect(proof.sourceRefs).toEqual(
      view.sources.slice(0, 2).map(({ ref }) => ref),
    );
    expect(proof.sourceRefs.map(({ sourceId }) => sourceId)).toEqual([
      "private-runtime-human-1",
      "private-runtime-ai-1",
    ]);
    expect(proof.prefixDigest).not.toBe(view.domainAuthorityDigest);
    expect(proof.sourceRefs.map(({ sourceId }) => sourceId)).not.toContain(
      fixture.input.turn.trigger.source.sourceId,
    );
  });

  it("keeps a prefix proof stable across a later append and a new execution fence", () => {
    const fixture = privateSourceMappingFixture({ includePublication: true });
    const appended = privateSourceMappingAppendFixture();
    const operationId = "private-runtime-operation-next";
    const otherExecutionInput = {
      ...fixture.input,
      turn: {
        ...fixture.input.turn,
        operationId,
        authority: { ...fixture.input.turn.authority, fence: "10" },
      },
      executionClaim: {
        ...fixture.input.executionClaim!,
        operationId,
        fence: "10",
      },
    };

    const original = provePrivateRuntimeCheckpointPrefix(fixture.input, "2");
    const afterAppend = provePrivateRuntimeCheckpointPrefix(
      appended.input,
      "2",
    );
    const otherExecution = provePrivateRuntimeCheckpointPrefix(
      otherExecutionInput,
      "2",
    );

    expect(original.status).toBe("proven");
    expect(afterAppend.status).toBe("proven");
    expect(otherExecution.status).toBe("proven");
    if (
      original.status !== "proven" ||
      afterAppend.status !== "proven" ||
      otherExecution.status !== "proven"
    ) {
      throw new Error("expected stable prefix proofs");
    }
    expect(afterAppend.prefixDigest).toBe(original.prefixDigest);
    expect(otherExecution.prefixDigest).toBe(original.prefixDigest);
  });

  it("binds prefix source, receipt, and domain authority changes", () => {
    const fixture = privateSourceMappingFixture({ includePublication: true });
    const original = provePrivateRuntimeCheckpointPrefix(fixture.input, "2");
    const receipt = fixture.publications[0];
    const ai = fixture.model.messages.find(
      ({ id }) => id === "private-runtime-ai-1",
    );
    if (receipt === undefined || ai === undefined) {
      throw new Error("expected receipt-backed assistant source");
    }
    const revisedSourceModel = {
      ...fixture.model,
      messages: fixture.model.messages.map((message) =>
        message.id === ai.id
          ? { ...message, version: message.version + 1 }
          : message,
      ),
    };
    const revisedSource = provePrivateRuntimeCheckpointPrefix(
      {
        ...fixture.input,
        model: revisedSourceModel,
        publications: [
          {
            ...receipt,
            output: {
              ...receipt.output,
              revision: String(ai.version + 1),
            },
          },
        ],
      },
      "2",
    );
    const revisedReceipt = provePrivateRuntimeCheckpointPrefix(
      {
        ...fixture.input,
        publications: [{ ...receipt, revision: "2" }],
      },
      "2",
    );
    const revisedAuthorityModel = {
      ...fixture.model,
      authority: {
        ...fixture.model.authority,
        correctionVersion: fixture.model.authority.correctionVersion + 1,
      },
    };
    const revisedAuthority = provePrivateRuntimeCheckpointPrefix(
      { ...fixture.input, model: revisedAuthorityModel },
      "2",
    );

    expect(original.status).toBe("proven");
    expect(revisedSource.status).toBe("proven");
    expect(revisedReceipt.status).toBe("proven");
    expect(revisedAuthority.status).toBe("proven");
    if (
      original.status !== "proven" ||
      revisedSource.status !== "proven" ||
      revisedReceipt.status !== "proven" ||
      revisedAuthority.status !== "proven"
    ) {
      throw new Error("expected valid changed prefix proofs");
    }
    expect(revisedSource.prefixDigest).not.toBe(original.prefixDigest);
    expect(revisedReceipt.prefixDigest).not.toBe(original.prefixDigest);
    expect(revisedAuthority.prefixDigest).not.toBe(original.prefixDigest);
  });

  it("rejects trigger, unknown, empty, and invalid authority prefixes", () => {
    const fixture = privateSourceMappingFixture({ includePublication: true });
    const noPublication = privateSourceMappingFixture();
    const emptyPrefix = privateSourceMappingFixture({
      withdrawnFirstHuman: true,
    });
    const appended = privateSourceMappingAppendFixture();
    const invalidAuthorityModel = {
      ...fixture.model,
      authority: { ...fixture.model.authority, contextModeVersion: 0 },
    };
    const gapModel = {
      ...appended.model,
      messages: appended.model.messages.map((message) =>
        message.id === "private-runtime-human-2"
          ? { ...message, threadSequence: 4 }
          : message.id === "private-runtime-human-after-watermark"
            ? { ...message, threadSequence: 5 }
            : message,
      ),
    };
    const gapInput = {
      ...appended.input,
      model: gapModel,
      turn: {
        ...appended.input.turn,
        trigger: {
          ...appended.input.turn.trigger,
          source: { ...appended.input.turn.trigger.source, seq: "4" },
        },
        readThroughSeq: "5",
      },
    };

    expect(provePrivateRuntimeCheckpointPrefix(fixture.input, "3")).toEqual({
      status: "unavailable",
      reason: "invalid_input",
    });
    expect(provePrivateRuntimeCheckpointPrefix(fixture.input, "4")).toEqual({
      status: "unavailable",
      reason: "invalid_input",
    });
    expect(provePrivateRuntimeCheckpointPrefix(fixture.input, "0")).toEqual({
      status: "unavailable",
      reason: "invalid_input",
    });
    const excludedTail = provePrivateRuntimeCheckpointPrefix(
      noPublication.input,
      "2",
    );
    expect(excludedTail.status).toBe("proven");
    if (excludedTail.status !== "proven") {
      throw new Error("expected a proof ending at an excluded source");
    }
    expect(excludedTail.sourceRefs.map(({ sourceId }) => sourceId)).toEqual([
      "private-runtime-human-1",
    ]);
    expect(
      excludedTail.sourceRefs.map(({ sourceId }) => sourceId),
    ).not.toContain("private-runtime-ai-1");
    expect(provePrivateRuntimeCheckpointPrefix(gapInput, "3")).toEqual({
      status: "unavailable",
      reason: "invalid_input",
    });
    expect(provePrivateRuntimeCheckpointPrefix(emptyPrefix.input, "2")).toEqual(
      { status: "unavailable", reason: "invalid_input" },
    );
    expect(
      provePrivateRuntimeCheckpointPrefix(
        { ...fixture.input, model: invalidAuthorityModel },
        "2",
      ),
    ).toEqual({ status: "unavailable", reason: "invalid_authority" });
  });

  it("maps a receipt-backed assistant between the human source and current trigger", async () => {
    const fixture = privateSourceMappingFixture({ includePublication: true });
    const rawModelBeforeMapping = structuredClone(fixture.model);
    const oldReconciliation = reconcilePrivateContextAuthority(fixture.model);
    const mapped = mapPrivateRuntimeSources(fixture.input);
    const result = await sourceReaderForFixture(fixture)(fixture.readInput);

    expect(mapped.status).toBe("available");
    expect(result).toMatchObject({
      status: "allowed",
      messages: [
        { id: "private-runtime-human-1", role: "user" },
        { id: "private-runtime-ai-1", role: "assistant", speakerId: null },
        { id: "private-runtime-human-2", role: "user" },
      ],
    });
    if (result.status !== "allowed") {
      throw new Error("expected canonical Personal messages");
    }
    if (mapped.status !== "available") {
      throw new Error("expected an available source authority view");
    }
    expect(mapped.view.sources[1]).toMatchObject({
      ref: {
        sourceId: "private-runtime-ai-1",
        revision: "1",
        seq: "2",
        author: { kind: "assistant", actorId: null },
        eligibilityRevision: "1",
      },
      provenance: "native",
      eligibility: "eligible",
    });
    expect(result.messages.map(({ content }) => content)).toEqual([
      "A private human message.",
      "A published private assistant reply.",
      "The current private human trigger.",
    ]);
    expect(fixture.model).toEqual(rawModelBeforeMapping);
    expect(fixture.model.messages[1]).toMatchObject({
      futureModelUseState: "legacy_unknown",
      futureModelUseVersion: 0,
      contextAuthorityProvenance: "new_write",
    });
    expect(reconcilePrivateContextAuthority(fixture.model)).toEqual(
      oldReconciliation,
    );
    expect(JSON.stringify(mapped)).not.toContain("A private human message.");
  });

  it("keeps the compatible raw AI row excluded without a publication receipt", async () => {
    const fixture = privateSourceMappingFixture();
    const mapped = mapPrivateRuntimeSources(fixture.input);
    const result = await sourceReaderForFixture(fixture)(fixture.readInput);

    expect(mapped.status).toBe("available");
    expect(result).toMatchObject({
      status: "allowed",
      messages: [
        { id: "private-runtime-human-1", role: "user" },
        { id: "private-runtime-human-2", role: "user" },
      ],
    });
    if (mapped.status !== "available") {
      throw new Error("expected an available source authority view");
    }
    expect(mapped.view.sources[1]).toMatchObject({
      provenance: "legacy_unknown",
      eligibility: "excluded",
    });
    expect(fixture.model.messages[1]).toMatchObject({
      futureModelUseState: "legacy_unknown",
      futureModelUseVersion: 0,
      contextAuthorityProvenance: "new_write",
    });
  });

  it("fails closed for a v3 source when Memory eligibility is missing or unavailable", async () => {
    const fixture = privateSourceMappingFixture({ includePublication: true });
    const input = asV3MemoryMappingInput(fixture.input);
    const receipt = input.publications[0];
    if (!receipt) throw new Error("Expected the v3 publication receipt.");

    const missing = mapPrivateRuntimeSources(input);
    expect(missing.status).toBe("available");
    if (missing.status !== "available") {
      throw new Error("Expected the metadata view for missing eligibility.");
    }
    expect(
      missing.view.sources.find(
        ({ ref }) => ref.sourceId === receipt.output.sourceId,
      ),
    ).toMatchObject({
      publication: "assistant_published",
      eligibility: "unavailable",
    });

    const unavailable = mapPrivateRuntimeSources({
      ...input,
      memorySourceEligibility: [
        { receiptId: receipt.receiptId, status: "unavailable" },
      ],
    });
    expect(unavailable.status).toBe("available");
    if (unavailable.status !== "available") {
      throw new Error("Expected the unavailable Memory metadata view.");
    }
    expect(
      unavailable.view.sources.find(
        ({ ref }) => ref.sourceId === receipt.output.sourceId,
      ),
    ).toMatchObject({ eligibility: "unavailable" });
  });

  it("does not require Memory metadata after an earlier source dependency is excluded", () => {
    const fixture = privateSourceMappingTransitiveFixture();
    const input = asV3MemoryMappingInput(fixture.input);
    const firstReceipt = input.publications[0];
    const secondReceipt = input.publications[1];
    if (!firstReceipt || !secondReceipt) {
      throw new Error("Expected two v3 publication receipts.");
    }

    const mapped = mapPrivateRuntimeSources({
      ...input,
      memorySourceEligibility: [
        { receiptId: firstReceipt.receiptId, status: "changed" },
      ],
    });
    expect(mapped.status).toBe("available");
    if (mapped.status !== "available") {
      throw new Error("Expected the transitive exclusion view.");
    }
    expect(
      mapped.view.sources.find(
        ({ ref }) => ref.sourceId === firstReceipt.output.sourceId,
      ),
    ).toMatchObject({ eligibility: "excluded" });
    expect(
      mapped.view.sources.find(
        ({ ref }) => ref.sourceId === secondReceipt.output.sourceId,
      ),
    ).toMatchObject({ eligibility: "excluded" });
  });

  it("rejects unknown, duplicate, and non-publication Memory eligibility records", () => {
    const fixture = privateSourceMappingFixture({ includePublication: true });
    const input = asV3MemoryMappingInput(fixture.input);
    const receipt = input.publications[0];
    if (!receipt) throw new Error("Expected the v3 publication receipt.");

    expect(
      mapPrivateRuntimeSources({
        ...input,
        memorySourceEligibility: [
          { receiptId: receipt.receiptId, status: "pending" },
        ],
      }),
    ).toMatchObject({ status: "unavailable" });
    expect(
      mapPrivateRuntimeSources({
        ...input,
        memorySourceEligibility: [
          { receiptId: receipt.receiptId, status: "current" },
          { receiptId: receipt.receiptId, status: "changed" },
        ],
      }),
    ).toMatchObject({ status: "unavailable" });
    expect(
      mapPrivateRuntimeSources({
        ...input,
        memorySourceEligibility: [
          { receiptId: "unknown-publication-receipt", status: "current" },
        ],
      }),
    ).toMatchObject({ status: "unavailable" });
  });

  it("denies a principal mismatch without reading canonical bodies", async () => {
    const fixture = privateSourceMappingFixture({ includePublication: true });
    const input = { ...fixture.input, principalId: "another-principal" };
    const mapped = mapPrivateRuntimeSources(input);
    const result = await createCanonicalSourceReader({
      inspect: async () => mapped,
      readContents: async () => {
        throw new Error("body must not be read");
      },
    })(fixture.readInput);

    expect(mapped).toEqual({ status: "denied" });
    expect(result).toEqual({ status: "denied" });
  });

  it("rejects an out-of-order reconciled model instead of sorting its sources", () => {
    const fixture = privateSourceMappingFixture({ includePublication: true });
    const [first, second, third] = fixture.model.messages;
    if (first === undefined || second === undefined || third === undefined) {
      throw new Error("expected three source rows");
    }
    const model = {
      ...structuredClone(fixture.model),
      messages: [first, third, second],
    };

    expect(reconcilePrivateContextAuthority(model).status).toBe("reconciled");
    expect(mapPrivateRuntimeSources({ ...fixture.input, model })).toEqual({
      status: "unavailable",
      reason: "invalid_authority",
    });
  });

  it("withdraws a human dependency from new-runtime assistant continuity", async () => {
    const fixture = privateSourceMappingFixture({
      includePublication: true,
      withdrawnFirstHuman: true,
    });
    const mapped = mapPrivateRuntimeSources(fixture.input);
    const readContents = async ({
      expectedViewDigest,
      refs,
    }: Parameters<CanonicalSourceReadPort["readContents"]>[0]) => ({
      status: "read" as const,
      viewDigest: expectedViewDigest,
      items: refs.map((ref) => ({
        ref,
        content: fixture.contents.get(ref.sourceId) ?? "",
      })),
    });
    const reader = createCanonicalSourceReader({
      inspect: async () => mapped,
      readContents,
    });
    const result = await reader(fixture.readInput);

    expect(mapped.status).toBe("available");
    expect(result).toMatchObject({
      status: "allowed",
      messages: [{ id: "private-runtime-human-2" }],
    });
    expect(fixture.model.messages[0]?.futureModelUseState).toBe("withdrawn");
    expect(fixture.model.messages[1]).toMatchObject({
      futureModelUseState: "legacy_unknown",
      futureModelUseVersion: 0,
    });
  });

  it("accepts an opaque receipt id and requires a positive revision", () => {
    const fixture = privateSourceMappingFixture({ includePublication: true });
    const publication = fixture.publications[0];
    if (publication === undefined) throw new Error("expected receipt fixture");

    expect(privateRuntimePublicationSchema.safeParse(publication).success).toBe(
      true,
    );
    expect(
      privateRuntimePublicationSchema.safeParse({
        ...publication,
        receiptId: "6c86d355-73de-41b7-9487-5963e73fae83",
      }).success,
    ).toBe(true);
    expect(
      privateRuntimePublicationSchema.safeParse({
        ...publication,
        revision: "0",
      }).success,
    ).toBe(false);
  });

  it("reads the complete ordered source view beyond the former total-source cap", async () => {
    const fixture = privateSourceMappingFixture({ includePublication: true });
    const mapped = mapPrivateRuntimeSources(fixture.input);
    const result = await sourceReaderForFixture(fixture)(fixture.readInput);

    expect(mapped).toMatchObject({
      status: "available",
      view: {
        completeness: "complete",
        availableThroughSeq: "3",
        sources: [
          { ref: { sourceId: "private-runtime-human-1" } },
          { ref: { sourceId: "private-runtime-ai-1" } },
          { ref: { sourceId: "private-runtime-human-2" } },
        ],
      },
    });
    if (mapped.status !== "available") {
      throw new Error("expected source authority views");
    }
    expect(mapped.view.sources).toHaveLength(3);
    expect(result).toMatchObject({
      status: "allowed",
      messages: [
        { id: "private-runtime-human-1" },
        { id: "private-runtime-ai-1" },
        { id: "private-runtime-human-2" },
      ],
    });
  });

  it("withdraws transitive assistant dependencies without reading their bodies", async () => {
    const baseline = privateSourceMappingTransitiveFixture();
    const baselineMapped = mapPrivateRuntimeSources(baseline.input);
    const baselineResult = await sourceReaderForFixture(baseline)(
      baseline.readInput,
    );
    const secondReceipt = baseline.publications[1];

    expect(availableView(baselineMapped).sources[1]).toMatchObject({
      ref: { sourceId: "private-runtime-ai-1" },
      provenance: "native",
      eligibility: "eligible",
    });
    expect(availableView(baselineMapped).sources[3]).toMatchObject({
      ref: { sourceId: "private-runtime-ai-2" },
      provenance: "native",
      eligibility: "eligible",
    });
    expect(secondReceipt?.dependencies.map(({ sourceId }) => sourceId)).toEqual(
      ["private-runtime-ai-1", "private-runtime-human-2"],
    );
    expect(baselineResult).toMatchObject({
      status: "allowed",
      messages: [
        { id: "private-runtime-human-1" },
        { id: "private-runtime-ai-1" },
        { id: "private-runtime-human-2" },
        { id: "private-runtime-ai-2" },
        { id: "private-runtime-human-3" },
      ],
    });

    const fixture = privateSourceMappingTransitiveFixture({
      withdrawnFirstHuman: true,
    });
    const mapped = mapPrivateRuntimeSources(fixture.input);
    const readContents = vi.fn<CanonicalSourceReadPort["readContents"]>(
      async ({ expectedViewDigest, refs }) => ({
        status: "read",
        viewDigest: expectedViewDigest,
        items: refs.map((ref) => ({
          ref,
          content: fixture.contents.get(ref.sourceId) ?? "",
        })),
      }),
    );
    const reader = createCanonicalSourceReader({
      inspect: async () => mapped,
      readContents,
    });

    expect(reconcilePrivateContextAuthority(fixture.model).status).toBe(
      "reconciled",
    );
    expect(mapped.status).toBe("available");
    const view = availableView(mapped);
    expect(view.sources[1]).toMatchObject({
      ref: { sourceId: "private-runtime-ai-1" },
      provenance: "native",
      eligibility: "excluded",
    });
    expect(view.sources[3]).toMatchObject({
      ref: { sourceId: "private-runtime-ai-2" },
      provenance: "native",
      eligibility: "excluded",
    });

    const result = await reader(fixture.readInput);

    expect(result).toMatchObject({
      status: "allowed",
      messages: [
        { id: "private-runtime-human-2" },
        { id: "private-runtime-human-3" },
      ],
    });
    const readRefs = readContents.mock.calls[0]?.[0].refs.map(
      ({ sourceId }) => sourceId,
    );
    expect(readRefs).toEqual([
      "private-runtime-human-2",
      "private-runtime-human-3",
    ]);
    expect(readRefs).not.toContain("private-runtime-ai-1");
    expect(readRefs).not.toContain("private-runtime-ai-2");
  });

  it("excludes assistant continuity after a human source revision changes", async () => {
    const fixture = privateSourceMappingFixture({ includePublication: true });
    const model = {
      ...fixture.model,
      messages: fixture.model.messages.map((message, index) =>
        index === 0 ? { ...message, version: 2 } : message,
      ),
    };
    const correctedFixture = {
      ...fixture,
      input: { ...fixture.input, model },
    };
    const mapped = mapPrivateRuntimeSources(correctedFixture.input);
    const result = await sourceReaderForFixture(correctedFixture)(
      correctedFixture.readInput,
    );

    expect(reconcilePrivateContextAuthority(model).status).toBe("reconciled");
    expect(availableView(mapped).sources[1]).toMatchObject({
      ref: { sourceId: "private-runtime-ai-1" },
      provenance: "native",
      eligibility: "excluded",
    });
    expect(result).toMatchObject({
      status: "allowed",
      messages: [
        { id: "private-runtime-human-1" },
        { id: "private-runtime-human-2" },
      ],
    });
    expect(availableView(mapped).domainAuthorityDigest).not.toBe(
      availableView(mapPrivateRuntimeSources(fixture.input))
        .domainAuthorityDigest,
    );
  });

  it("keeps a missing legal-gap dependency native and unavailable before body reads", async () => {
    const fixture = privateSourceMappingMissingDependencyFixture();
    const mapped = mapPrivateRuntimeSources(fixture.input);
    const readContents = vi.fn<CanonicalSourceReadPort["readContents"]>(
      async () => {
        throw new Error("unknown dependency must stop before reading bodies");
      },
    );
    const reader = createCanonicalSourceReader({
      inspect: async () => mapped,
      readContents,
    });

    expect(reconcilePrivateContextAuthority(fixture.model).status).toBe(
      "reconciled",
    );
    expect(availableView(mapped).sources[1]).toMatchObject({
      ref: { sourceId: "private-runtime-ai-1" },
      provenance: "native",
      eligibility: "unavailable",
    });
    const result = await reader(fixture.readInput);
    expect(result).toEqual({
      status: "unavailable",
      reason: "authority_unavailable",
    });
    expect(readContents).not.toHaveBeenCalled();
  });

  it.each([
    { label: "null claim", mode: "null" as const },
    { label: "revoked claim", mode: "revoked" as const },
    { label: "wrong fence", mode: "fence" as const },
  ])("rejects an $label before mapping sources", ({ mode }) => {
    const fixture = privateSourceMappingFixture({ includePublication: true });
    const executionClaim =
      mode === "null"
        ? null
        : mode === "revoked"
          ? { ...fixture.input.executionClaim!, state: "revoked" as const }
          : { ...fixture.input.executionClaim!, fence: "10" };

    expect(
      mapPrivateRuntimeSources({ ...fixture.input, executionClaim }),
    ).toEqual({
      status: "unavailable",
      reason: "execution_unavailable",
    });
  });

  it("rejects archived thread authority", () => {
    const fixture = privateSourceMappingFixture({ includePublication: true });
    const thread = { ...fixture.model.thread, status: "archived" as const };
    const model = {
      ...fixture.model,
      thread,
      messages: fixture.model.messages.map((message) => ({
        ...message,
        effectiveFutureUse: effectivePrivateMessageFutureUse(
          thread,
          fixture.model.authority,
          message,
        ),
      })),
    };

    expect(reconcilePrivateContextAuthority(model).status).toBe("reconciled");
    expect(mapPrivateRuntimeSources({ ...fixture.input, model })).toEqual({
      status: "unavailable",
      reason: "authority_changed",
    });
  });

  it("rejects a stale lifecycle membership revision", () => {
    const fixture = privateSourceMappingFixture({ includePublication: true });
    const model = {
      ...fixture.model,
      authority: {
        ...fixture.model.authority,
        lifecycleVersion: fixture.model.authority.lifecycleVersion + 1,
        updatedAt: "2026-08-01T12:04:00.000Z",
      },
    };

    expect(reconcilePrivateContextAuthority(model).status).toBe("reconciled");
    expect(mapPrivateRuntimeSources({ ...fixture.input, model })).toEqual({
      status: "unavailable",
      reason: "authority_changed",
    });
  });

  it.each([
    { label: "cross-owner", mutate: "owner" as const },
    { label: "wrong output", mutate: "output" as const },
    { label: "wrong run", mutate: "run" as const },
    { label: "duplicate receipt", mutate: "duplicate" as const },
  ])("rejects a receipt with $label binding", ({ mutate }) => {
    const fixture = privateSourceMappingFixture({ includePublication: true });
    const receipt = fixture.publications[0];
    if (receipt === undefined) throw new Error("expected publication receipt");
    const changedReceipt =
      mutate === "owner"
        ? { ...receipt, ownerId: "foreign-owner" }
        : mutate === "output"
          ? {
              ...receipt,
              output: { ...receipt.output, sourceId: "foreign-output" },
            }
          : mutate === "run"
            ? { ...receipt, runId: "foreign-run" }
            : receipt;
    const publications =
      mutate === "duplicate" ? [receipt, { ...receipt }] : [changedReceipt];

    expect(
      mapPrivateRuntimeSources({ ...fixture.input, publications }),
    ).toEqual({ status: "unavailable", reason: "invalid_authority" });
  });

  it("keeps the legacy reconciler from accepting a raw AI row marked eligible", () => {
    const fixture = privateSourceMappingFixture({ includePublication: true });
    const model = {
      ...fixture.model,
      messages: fixture.model.messages.map((message, index) => {
        if (index !== 1) return message;
        const eligibleMessage = {
          ...message,
          futureModelUseState: "eligible" as const,
          futureModelUseVersion: 1,
        };
        return {
          ...eligibleMessage,
          effectiveFutureUse: effectivePrivateMessageFutureUse(
            fixture.model.thread,
            fixture.model.authority,
            eligibleMessage,
          ),
        };
      }),
    };

    expect(() => reconcilePrivateContextAuthority(model)).toThrow(
      PrivateContextAuthorityReconciliationError,
    );
    expect(mapPrivateRuntimeSources({ ...fixture.input, model })).toEqual({
      status: "unavailable",
      reason: "invalid_authority",
    });
  });

  it.each([
    { label: "revoked", mode: "revoked" as const },
    { label: "unsupported runtime", mode: "unsupported" as const },
  ])("excludes a $label publication", ({ mode }) => {
    const fixture = privateSourceMappingFixture({ includePublication: true });
    const receipt = fixture.publications[0];
    if (receipt === undefined) throw new Error("expected publication receipt");
    const publication =
      mode === "revoked"
        ? { ...receipt, state: "revoked" as const }
        : { ...receipt, runtimeRevision: "runtime-unknown" };
    const mapped = mapPrivateRuntimeSources({
      ...fixture.input,
      publications: [publication],
    });

    expect(availableView(mapped).sources[1]).toMatchObject({
      provenance: "legacy_unknown",
      eligibility: "excluded",
    });
  });

  it("accepts a supported prior runtime revision for assistant continuity", () => {
    const fixture = privateSourceMappingFixture({ includePublication: true });
    const turn = { ...fixture.input.turn, runtimeRevision: "runtime-2" };
    const mapped = mapPrivateRuntimeSources({
      ...fixture.input,
      turn,
      supportedPublicationRuntimeRevisions: ["runtime-1", "runtime-2"],
    });

    expect(availableView(mapped).sources[1]).toMatchObject({
      provenance: "native",
      eligibility: "eligible",
    });
  });

  it("keeps prefix fingerprints stable across an ordinary later human append", () => {
    const fixture = privateSourceMappingFixture({ includePublication: true });
    const appended = privateSourceMappingAppendFixture();
    const originalMapped = mapPrivateRuntimeSources(fixture.input);
    const appendedMapped = mapPrivateRuntimeSources(appended.input);

    expect(reconcilePrivateContextAuthority(appended.model).status).toBe(
      "reconciled",
    );
    expect(availableView(appendedMapped).availableThroughSeq).toBe("4");
    expect(availableView(appendedMapped).sources).toHaveLength(3);
    expect(availableView(appendedMapped).domainAuthorityDigest).toBe(
      availableView(originalMapped).domainAuthorityDigest,
    );
  });

  it("binds receipt revision changes while preserving insertion-order semantics and freezing output", () => {
    const fixture = privateSourceMappingFixture({ includePublication: true });
    const inputBeforeMapping = structuredClone(fixture.input);
    const original = mapPrivateRuntimeSources(fixture.input);
    const reordered = mapPrivateRuntimeSources(
      reverseObjectKeys(fixture.input),
    );
    const receipt = fixture.publications[0];
    if (receipt === undefined) throw new Error("expected publication receipt");
    const revised = mapPrivateRuntimeSources({
      ...fixture.input,
      publications: [{ ...receipt, revision: "2" }],
    });
    const originalView = availableView(original);
    const reorderedView = availableView(reordered);
    const revisedView = availableView(revised);

    expect(reorderedView.domainAuthorityDigest).toBe(
      originalView.domainAuthorityDigest,
    );
    expect(revisedView.domainAuthorityDigest).not.toBe(
      originalView.domainAuthorityDigest,
    );
    expect(fixture.input).toEqual(inputBeforeMapping);
    expect(Object.isFrozen(original)).toBe(true);
    expect(Object.isFrozen(originalView)).toBe(true);
    expect(Object.isFrozen(originalView.sources)).toBe(true);
    expect(Object.isFrozen(originalView.sources[1])).toBe(true);
    expect(Object.isFrozen(originalView.sources[1]?.ref)).toBe(true);
    expect(Object.isFrozen(originalView.sources[1]?.ref.author)).toBe(true);
  });
});
