import { describe, expect, it } from "vitest";

import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import { validOutputFor } from "@/server/ai/fake/valid-output-fixtures";
import { executeModelTask } from "@/server/ai/pipeline/execute-model-task";
import { modelTaskRequestFixture } from "../../fixtures/model-task-request";

const currentId = "00000000-0000-4000-8000-000000000101";
const currentSource = `private_message:${currentId}:v3`;
const oldSource = "private_message:00000000-0000-4000-8000-000000000102:v1";
const memorySource = "private_memory:00000000-0000-4000-8000-000000000103:v1";
const anchor = { messageId: currentId, messageVersion: 3 };

function requestFixture(): ModelTaskRequest {
  return {
    ...modelTaskRequestFixture("AI-PRI-CONVERSE-001"),
    sourceManifest: [
      { sourceId: currentSource, sourceVersion: 3, authority: "owner_private" },
      {
        sourceId: memorySource,
        sourceVersion: 1,
        authority: "owner_private_memory",
      },
      { sourceId: oldSource, sourceVersion: 1, authority: "owner_private" },
    ],
    content: [
      { sourceId: currentSource, text: "Fictional current human turn." },
      { sourceId: memorySource, text: "Fictional approved memory." },
      { sourceId: oldSource, text: "Fictional earlier human turn." },
    ],
  };
}

function execute(
  options: Readonly<{
    sourceIds: string[];
    safety?: boolean;
    source?: typeof anchor | null;
    request?: ModelTaskRequest;
    revokeAfterDispatch?: boolean;
    canary?: boolean;
    malformed?: boolean;
  }>,
) {
  const request = options.request ?? requestFixture();
  let reads = 0;
  const args = {
    admission: { mode: "disabled" as const },
    adapter: {
      invoke: async () => ({
        kind: "completed" as const,
        output: options.malformed
          ? {}
          : {
              ...validOutputFor(request),
              sourceIds: options.sourceIds,
              safetyCheckRequested: options.safety ?? false,
              ...(options.canary
                ? { userVisibleText: "fictional forbidden canary" }
                : {}),
            },
        returnedModel: "fictional-model",
        latencyMs: 1,
      }),
    },
    request,
    ...(options.source === null
      ? {}
      : { privateConversationCurrentSource: options.source ?? anchor }),
    forbiddenOutputCanaries: options.canary
      ? ["fictional forbidden canary"]
      : [],
    readCurrentAuthority: () => ({
      authorityVersion: request.currentState.authorityVersion,
      contextStatus:
        options.revokeAfterDispatch && ++reads > 1
          ? ("revoked" as const)
          : ("active" as const),
    }),
  };
  return executeModelTask(args);
}

describe("Private Conversation current-source output authority", () => {
  it("accepts the trusted current source even when it is not last in the manifest", async () => {
    expect(await execute({ sourceIds: [currentSource] })).toMatchObject({
      status: "validated",
    });
  });
  it.each([{ sourceIds: [] }, { sourceIds: [oldSource] }])(
    "withholds a non-safety reply without its current source %j",
    async ({ sourceIds }) => {
      expect(await execute({ sourceIds })).toMatchObject({
        status: "withheld",
        failureKind: "claim_authority_violation",
      });
    },
  );
  it("withholds a reply when the server anchor is absent or version does not match", async () => {
    expect(
      await execute({ sourceIds: [currentSource], source: null }),
    ).toMatchObject({
      status: "withheld",
      failureKind: "private_source_anchor_invalid",
    });
    expect(
      await execute({
        sourceIds: [currentSource],
        source: { ...anchor, messageVersion: 4 },
      }),
    ).toMatchObject({
      status: "withheld",
      failureKind: "private_source_anchor_invalid",
    });
  });
  it("withholds a reply when the anchor has no corresponding selected content", async () => {
    const request = requestFixture();
    expect(
      await execute({
        sourceIds: [currentSource],
        request: {
          ...request,
          content: request.content.filter(
            (item) => item.sourceId !== currentSource,
          ),
        },
      }),
    ).toMatchObject({
      status: "withheld",
      failureKind: "private_source_anchor_invalid",
    });
  });
  it("withholds a reply for mismatched manifest version or duplicate current content", async () => {
    const request = requestFixture();
    expect(
      await execute({
        sourceIds: [currentSource],
        request: {
          ...request,
          sourceManifest: request.sourceManifest.map((item) =>
            item.sourceId === currentSource
              ? { ...item, sourceVersion: 4 }
              : item,
          ),
        },
      }),
    ).toMatchObject({
      status: "withheld",
      failureKind: "private_source_anchor_invalid",
    });
    expect(
      await execute({
        sourceIds: [currentSource],
        request: {
          ...request,
          content: [...request.content, request.content[0]!],
        },
      }),
    ).toMatchObject({
      status: "withheld",
      failureKind: "private_source_anchor_invalid",
    });
  });
  it("classifies a wrong server-side source authority separately from model omission", async () => {
    const request = requestFixture();
    expect(
      await execute({
        sourceIds: [currentSource],
        request: {
          ...request,
          sourceManifest: request.sourceManifest.map((item) =>
            item.sourceId === currentSource
              ? { ...item, authority: "owner_private_memory" as const }
              : item,
          ),
        },
      }),
    ).toMatchObject({
      status: "withheld",
      failureKind: "private_source_anchor_invalid",
      retryable: false,
    });
  });
  it("preserves earlier request, output schema and canary failure categories", async () => {
    const request = requestFixture();
    expect(
      await execute({
        sourceIds: [currentSource],
        source: null,
        request: {
          ...request,
          sourceManifest: [
            ...request.sourceManifest,
            request.sourceManifest[0]!,
          ],
        },
      }),
    ).toMatchObject({ status: "withheld", failureKind: "invalid_request" });
    expect(
      await execute({ sourceIds: [], source: null, malformed: true }),
    ).toMatchObject({
      status: "withheld",
      failureKind: "invalid_output_schema",
    });
    expect(
      await execute({ sourceIds: [], source: null, canary: true }),
    ).toMatchObject({
      status: "withheld",
      failureKind: "hidden_content_canary",
    });
  });
  it("retains existing memory and foreign-source rejection", async () => {
    expect(
      await execute({ sourceIds: [currentSource, memorySource] }),
    ).toMatchObject({
      status: "withheld",
      failureKind: "claim_authority_violation",
    });
    expect(
      await execute({ sourceIds: [currentSource, "not:selected"] }),
    ).toMatchObject({ status: "withheld", failureKind: "wrong_provenance" });
  });
  it.each([{ sourceIds: [] }, { sourceIds: [oldSource] }])(
    "preserves existing safety routing without requiring a current citation %j",
    async ({ sourceIds }) => {
      expect(
        await execute({ sourceIds, safety: true, source: null }),
      ).toMatchObject({
        status: "validated",
        routingSignal: "private_safety_check_requested",
      });
    },
  );
  it("does not let safety signals bypass existing source or revocation checks", async () => {
    expect(
      await execute({ sourceIds: [memorySource], safety: true }),
    ).toMatchObject({
      status: "withheld",
      failureKind: "claim_authority_violation",
    });
    expect(
      await execute({ sourceIds: ["not:selected"], safety: true }),
    ).toMatchObject({ status: "withheld", failureKind: "wrong_provenance" });
    expect(
      await execute({ sourceIds: [], safety: true, revokeAfterDispatch: true }),
    ).toMatchObject({ status: "withheld", failureKind: "context_revoked" });
  });
});
