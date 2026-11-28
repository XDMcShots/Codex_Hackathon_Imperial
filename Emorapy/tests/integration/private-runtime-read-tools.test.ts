import { createHash, randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createScopedConversationReadTools,
  ScopedReadToolsConfigurationError,
  type ScopedConversationReadToolLimits,
} from "@/server/ai/conversation-runtime/scoped-read-tools";
import { toolResultSchema } from "@/server/ai/conversation-runtime/contracts/read-tools";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import { readPrivateContextAuthorityUsing } from "@/server/domain/private/private-context-authority-read-model";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { createPrivateRuntimeContextSourceLoader } from "@/server/domain/private/private-runtime-context-source-loader";
import { createPrivateRuntimeExecutionStore } from "@/server/domain/private/private-runtime-execution-store";
import { createPrivateRuntimeSourceReadPort } from "@/server/domain/private/private-runtime-source-read-port";
import type { CanonicalSourceReadPort } from "@/server/ai/conversation-runtime/contracts/source-access";
import { privateFutureUseWithdrawalEffectPreviewVersion } from "@/shared/contracts/private-conversation";

const environment = parseDemoSessionEnvironment(process.env);
const sourceContentReadBatchSize = 16;
const toolLimits = {
  scanPageSources: 2,
  maxSearchResults: 1,
  excerptCodePoints: 8,
  readPageCodePoints: 5,
  maxQueryCodePoints: 80,
  maxCursorBytes: 1_024,
} as const;

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function hasUnpairedSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const current = value.charCodeAt(index);
    if (current >= 0xd800 && current <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      index += 1;
    } else if (current >= 0xdc00 && current <= 0xdfff) {
      return true;
    }
  }
  return false;
}

async function createReadToolsFixture(
  database: DatabaseConnection["database"],
) {
  const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-runtime-read-tools-${randomUUID()}`;
  const [owner, otherOwner] = await seedFictionalPrincipals(
    database,
    fixtureNamespace,
  );
  if (!owner || !otherOwner) {
    throw new Error("Expected two fictional owner principals.");
  }

  const conversation = createPrivateConversationService({
    database,
    fixtureNamespace,
    privateLifecycleEnabled: true,
  });
  const contents = [
    `中文開頭🙂 Greek ΟΣ and dotted İ NEEDLE first ${randomUUID()} 尾端`,
    `English prefix NEEDLE second ${randomUUID()} 🧭`,
    `Emoji 🧑‍🚀 NeEdLe third ${randomUUID()} 中文`,
    `第四筆 🇹🇼 needle fourth ${randomUUID()} ending`,
  ];
  const sourceIds: string[] = [];
  for (const [index, text] of contents.entries()) {
    const thread = await conversation.getOrCreateDailyThread(owner.id);
    const appended = await conversation.appendHumanMessage(
      owner.id,
      thread.id,
      {
        text,
        clientMessageId: `read_tools_${index}_${randomUUID()}`,
        expectedThreadVersion: thread.version,
      },
    );
    sourceIds.push(appended.messageId);
  }

  const otherOwnerThread = await conversation.getOrCreateDailyThread(
    otherOwner.id,
  );
  const otherOwnerSource = await conversation.appendHumanMessage(
    otherOwner.id,
    otherOwnerThread.id,
    {
      text: `Other owner source ${randomUUID()}`,
      clientMessageId: `read_tools_foreign_${randomUUID()}`,
      expectedThreadVersion: otherOwnerThread.version,
    },
  );

  const thread = await conversation.getOrCreateDailyThread(owner.id);
  const model = await readPrivateContextAuthorityUsing(database, {
    fixtureNamespace,
    ownerUserId: owner.id,
    threadId: thread.id,
  });
  const triggerId = sourceIds.at(-1);
  if (!triggerId) throw new Error("Expected a final human trigger source.");
  const pendingRun = model.modelRunSourceBindings.find(
    (binding) =>
      binding.sourceMessageId === triggerId && binding.status === "withheld",
  );
  if (!pendingRun) throw new Error("Expected a pending source trigger run.");

  const executionStore = createPrivateRuntimeExecutionStore({
    database,
    fixtureNamespace,
    leaseDurationMs: 30_000,
  });
  const admitted = await executionStore.admit({
    principalId: owner.id,
    threadId: thread.id,
    operationId: pendingRun.runId,
    operationKey: `read_tools_${randomUUID()}`,
    requestDigest: digest(`read-tools-request:${randomUUID()}`),
    runtimeRevision: "runtime-v1",
    policyRevision: "policy-v1",
    expectedEpoch: model.authority.continuityEpoch,
  });
  if (admitted.status !== "admitted") {
    throw new Error("Expected the source turn to be admitted.");
  }
  const acquired = await executionStore.acquire({
    principalId: owner.id,
    threadId: thread.id,
    operationId: pendingRun.runId,
    workerId: `read-tools-worker-${randomUUID()}`,
  });
  if (acquired.status !== "acquired") {
    throw new Error("Expected the source turn to be claimed.");
  }

  const loader = createPrivateRuntimeContextSourceLoader({
    database,
    fixtureNamespace,
    supportedPublicationRuntimeRevisions: [acquired.turn.runtimeRevision],
    sourceContentReadBatchSize,
    checkpointMode: "source_validated",
  });
  const loaded = await loader.load({
    principalId: owner.id,
    turn: acquired.turn,
    scopeId: `read-tools-scope-${randomUUID()}`,
  });
  if (loaded.status !== "allowed") {
    throw new Error("Expected the claimed source turn to load its scope.");
  }

  return {
    fixtureNamespace,
    ownerId: owner.id,
    otherOwnerId: otherOwner.id,
    threadId: thread.id,
    turn: acquired.turn,
    scope: loaded.scope,
    readStamp: loaded.readStamp,
    contents,
    sourceIds,
    foreignSourceId: otherOwnerSource.messageId,
    conversation,
    async withdrawSource(sourceId: string) {
      const current = await readPrivateContextAuthorityUsing(database, {
        fixtureNamespace,
        ownerUserId: owner.id,
        threadId: thread.id,
      });
      const message = current.messages.find(({ id }) => id === sourceId);
      if (!message) throw new Error("Expected a source to withdraw.");
      return conversation.withdrawMessageFutureUse(
        owner.id,
        message.id,
        {
          effectPreviewVersion: privateFutureUseWithdrawalEffectPreviewVersion,
          expectedThreadId: thread.id,
          expectedMessageVersion: message.version,
          expectedFutureModelUseState: "eligible",
          expectedFutureModelUseVersion: message.futureModelUseVersion,
          expectedEligibilityEpoch: current.authority.eligibilityEpoch,
        },
        `read_tools_withdraw_${randomUUID()}`,
      );
    },
  } as const;
}

function createSourcePort(
  database: DatabaseConnection["database"],
  fixture: Awaited<ReturnType<typeof createReadToolsFixture>>,
) {
  return createPrivateRuntimeSourceReadPort({
    database,
    fixtureNamespace: fixture.fixtureNamespace,
    supportedPublicationRuntimeRevisions: [fixture.turn.runtimeRevision],
    sourceContentReadBatchSize,
  });
}

function createReadTools(
  sourcePort: Parameters<
    typeof createScopedConversationReadTools
  >[0]["sourcePort"],
  fixture: Awaited<ReturnType<typeof createReadToolsFixture>>,
  scope = fixture.scope,
) {
  return createScopedConversationReadTools({
    sourcePort,
    principalId: fixture.ownerId,
    turn: fixture.turn,
    scope,
    readStamp: fixture.readStamp,
    limits: toolLimits,
  });
}

function serverContext(
  fixture: Awaited<ReturnType<typeof createReadToolsFixture>>,
  callId: string = randomUUID(),
  turn = fixture.turn,
  scope = fixture.scope,
) {
  return { turn, scope, attemptId: "fixture-attempt", callId } as const;
}

describe("private runtime scoped read tools", () => {
  let connection: DatabaseConnection | undefined;

  beforeAll(() => {
    connection = createDatabaseConnection(environment);
  });

  afterAll(async () => {
    await connection?.close();
  });

  it("reads exact Unicode pages and exhausts search pages without skipping hits", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createReadToolsFixture(connection.database);
    const sourcePort = createPrivateRuntimeSourceReadPort({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      supportedPublicationRuntimeRevisions: [fixture.turn.runtimeRevision],
      sourceContentReadBatchSize,
    });
    const tools = createScopedConversationReadTools({
      sourcePort,
      principalId: fixture.ownerId,
      turn: fixture.turn,
      scope: fixture.scope,
      readStamp: fixture.readStamp,
      limits: toolLimits,
    });
    const attemptId = randomUUID();
    const server = (callId: string) => ({
      turn: fixture.turn,
      scope: fixture.scope,
      attemptId,
      callId,
    });

    const latestThread = await fixture.conversation.getOrCreateDailyThread(
      fixture.ownerId,
    );
    const lateMarker = `lateonly${randomUUID().replaceAll("-", "")}`;
    const lateAppend = await fixture.conversation.appendHumanMessage(
      fixture.ownerId,
      fixture.threadId,
      {
        text: `After-watermark ${lateMarker}`,
        clientMessageId: `read_tools_late_${randomUUID()}`,
        expectedThreadVersion: latestThread.version,
      },
    );

    const refs = fixture.sourceIds.map((sourceId) => {
      const ref = fixture.scope.dependencyRefs.find(
        (candidate) => candidate.sourceId === sourceId,
      );
      if (!ref)
        throw new Error("Expected each appended source in the turn scope.");
      return ref;
    });

    for (const [sourceIndex, ref] of refs.entries()) {
      let cursor: string | null = null;
      let output = "";
      let pageCount = 0;
      do {
        const result = toolResultSchema.parse(
          await tools.readSource(
            { sourceId: ref.sourceId, revision: ref.revision, cursor },
            server(randomUUID()),
          ),
        );
        expect(result.status).toBe("ok");
        expect(result.items).toHaveLength(1);
        const item = result.items[0];
        if (!item) throw new Error("Expected one source page.");
        expect(item.ref).toEqual(ref);
        expect(item.text.length).toBeGreaterThan(0);
        expect(Array.from(item.text).length).toBeLessThanOrEqual(
          toolLimits.readPageCodePoints,
        );
        expect(hasUnpairedSurrogate(item.text)).toBe(false);
        expect(item.isExcerpt).toBe(true);
        expect(result.truncated).toBe(true);
        expect(item.nextCursor).toBe(result.nextCursor);
        output += item.text;
        cursor = result.nextCursor;
        pageCount += 1;
        expect(pageCount).toBeLessThan(20);
      } while (cursor !== null);
      expect(pageCount).toBeGreaterThan(1);
      expect(output).toBe(fixture.contents[sourceIndex]);
    }

    let searchCursor: string | null = null;
    const searchedSourceIds: string[] = [];
    let searchPageCount = 0;
    do {
      const result = toolResultSchema.parse(
        await tools.searchHistory(
          { query: "needle", cursor: searchCursor },
          server(randomUUID()),
        ),
      );
      expect(result.status).toBe("ok");
      expect(result.items).toHaveLength(1);
      const item = result.items[0];
      if (!item) throw new Error("Expected one search result per result page.");
      expect(item.ref).toEqual(refs[searchPageCount]);
      const originalContent = fixture.contents[searchPageCount];
      if (!originalContent) throw new Error("Expected ordered source content.");
      expect(originalContent.includes(item.text)).toBe(true);
      expect(item.text.toLocaleLowerCase()).toContain("needle");
      expect(item.nextCursor).toBeNull();
      expect(item.isExcerpt).toBe(true);
      expect(Array.from(item.text).length).toBeLessThanOrEqual(
        toolLimits.excerptCodePoints,
      );
      expect(result.truncated).toBe(true);
      searchedSourceIds.push(item.ref.sourceId);
      searchCursor = result.nextCursor;
      searchPageCount += 1;
      expect(searchPageCount).toBeLessThan(20);
    } while (searchCursor !== null);
    expect(searchedSourceIds).toEqual(fixture.sourceIds);

    const greekCase = toolResultSchema.parse(
      await tools.searchHistory(
        { query: "ΟΣ", cursor: null },
        server(randomUUID()),
      ),
    );
    expect(greekCase.status).toBe("ok");
    expect(greekCase.items[0]?.ref).toEqual(refs[0]);
    expect(greekCase.items[0]?.text).toContain("ΟΣ");

    const expandedLowercase = toolResultSchema.parse(
      await tools.searchHistory(
        { query: "i\u0307", cursor: null },
        server(randomUUID()),
      ),
    );
    expect(expandedLowercase.status).toBe("ok");
    expect(expandedLowercase.items[0]?.ref).toEqual(refs[0]);
    expect(expandedLowercase.items[0]?.text).toContain("İ");

    const lateSource = toolResultSchema.parse(
      await tools.readSource(
        { sourceId: lateAppend.messageId, revision: null, cursor: null },
        server(randomUUID()),
      ),
    );
    expect(lateSource).toMatchObject({
      status: "not_available",
      items: [],
      nextCursor: null,
      reason: expect.any(String),
    });
    let lateCursor: string | null = null;
    let latePageCount = 0;
    do {
      const lateSearch = toolResultSchema.parse(
        await tools.searchHistory(
          { query: lateMarker, cursor: lateCursor },
          server(randomUUID()),
        ),
      );
      expect(lateSearch).toMatchObject({
        status: "empty",
        items: [],
        reason: null,
      });
      if (lateSearch.nextCursor !== null) {
        expect(lateSearch.truncated).toBe(true);
      } else {
        expect(lateSearch.truncated).toBe(false);
      }
      lateCursor = lateSearch.nextCursor;
      latePageCount += 1;
      expect(latePageCount).toBeLessThan(10);
    } while (lateCursor !== null);
    expect(latePageCount).toBe(2);
  });

  it("returns no body for foreign, out-of-scope, or unknown source ids", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createReadToolsFixture(connection.database);
    const tools = createReadTools(
      createSourcePort(connection.database, fixture),
      fixture,
    );
    const foreignIds = [fixture.foreignSourceId, randomUUID(), " "];
    const outputs = [];
    for (const sourceId of foreignIds) {
      outputs.push(
        toolResultSchema.parse(
          await tools.readSource(
            { sourceId, revision: null, cursor: null },
            serverContext(fixture, "synthetic-call-id"),
          ),
        ),
      );
    }

    expect(outputs).toHaveLength(foreignIds.length);
    for (const output of outputs) {
      expect(output).toMatchObject({
        status: "not_available",
        items: [],
        nextCursor: null,
        truncated: false,
        reason: "source_not_available",
      });
    }
  });

  it("binds cursors to tool kind, source, query, and exact scope", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createReadToolsFixture(connection.database);
    const sourcePort = createSourcePort(connection.database, fixture);
    const tools = createReadTools(sourcePort, fixture);
    const firstRef = fixture.scope.dependencyRefs[0];
    const secondRef = fixture.scope.dependencyRefs[1];
    if (!firstRef || !secondRef) {
      throw new Error("Expected multiple source refs in the captured scope.");
    }

    const firstSearch = toolResultSchema.parse(
      await tools.searchHistory(
        { query: "needle", cursor: null },
        serverContext(fixture),
      ),
    );
    expect(firstSearch.status).toBe("ok");
    expect(firstSearch.nextCursor).not.toBeNull();
    const searchCursor = firstSearch.nextCursor;
    if (!searchCursor)
      throw new Error("Expected a search continuation cursor.");

    const refreshedLoader = createPrivateRuntimeContextSourceLoader({
      database: connection.database,
      fixtureNamespace: fixture.fixtureNamespace,
      supportedPublicationRuntimeRevisions: [fixture.turn.runtimeRevision],
      sourceContentReadBatchSize,
      checkpointMode: "source_validated",
    });
    const refreshed = await refreshedLoader.load({
      principalId: fixture.ownerId,
      turn: fixture.turn,
      scopeId: `read-tools-reloaded-scope-${randomUUID()}`,
    });
    expect(refreshed.status).toBe("allowed");
    if (refreshed.status !== "allowed") {
      throw new Error("Expected the same admitted turn to reload its scope.");
    }
    expect(refreshed.scope.scopeId).not.toBe(fixture.scope.scopeId);
    const normalizedRefreshedScope = structuredClone(refreshed.scope);
    normalizedRefreshedScope.scopeId = fixture.scope.scopeId;
    expect(normalizedRefreshedScope).toEqual(fixture.scope);
    expect(refreshed.readStamp).toEqual(fixture.readStamp);

    const refreshedTools = createScopedConversationReadTools({
      sourcePort,
      principalId: fixture.ownerId,
      turn: fixture.turn,
      scope: refreshed.scope,
      readStamp: refreshed.readStamp,
      limits: toolLimits,
    });
    const originalSearchContinuation = toolResultSchema.parse(
      await tools.searchHistory(
        { query: "needle", cursor: searchCursor },
        serverContext(fixture),
      ),
    );
    const refreshedSearchContinuation = toolResultSchema.parse(
      await refreshedTools.searchHistory(
        { query: "needle", cursor: searchCursor },
        serverContext(fixture, randomUUID(), fixture.turn, refreshed.scope),
      ),
    );
    const { callId: originalSearchCallId, ...originalSearchPage } =
      originalSearchContinuation;
    const { callId: refreshedSearchCallId, ...refreshedSearchPage } =
      refreshedSearchContinuation;
    expect(refreshedSearchCallId).not.toBe(originalSearchCallId);
    expect(refreshedSearchPage).toEqual(originalSearchPage);
    expect(refreshedSearchContinuation.status).toBe("ok");
    expect(refreshedSearchContinuation.items[0]?.ref.sourceId).toBe(
      secondRef.sourceId,
    );

    const wrongQuery = toolResultSchema.parse(
      await tools.searchHistory(
        { query: "different query", cursor: searchCursor },
        serverContext(fixture),
      ),
    );
    expect(wrongQuery).toMatchObject({
      status: "error",
      items: [],
      reason: "cursor_query_mismatch",
    });

    const wrongKind = toolResultSchema.parse(
      await tools.readSource(
        { sourceId: firstRef.sourceId, revision: null, cursor: searchCursor },
        serverContext(fixture),
      ),
    );
    expect(wrongKind).toMatchObject({
      status: "error",
      items: [],
      reason: "cursor_kind_mismatch",
    });

    const malformed = toolResultSchema.parse(
      await tools.searchHistory(
        { query: "needle", cursor: "not-a-valid-cursor!" },
        serverContext(fixture),
      ),
    );
    expect(malformed).toMatchObject({
      status: "error",
      items: [],
      reason: "invalid_cursor",
    });

    const alternateTurn = {
      ...fixture.turn,
      operationId: randomUUID(),
    };
    const alternateOperationTools = createScopedConversationReadTools({
      sourcePort,
      principalId: fixture.ownerId,
      turn: alternateTurn,
      scope: refreshed.scope,
      readStamp: refreshed.readStamp,
      limits: toolLimits,
    });
    const wrongOperation = toolResultSchema.parse(
      await alternateOperationTools.searchHistory(
        { query: "needle", cursor: searchCursor },
        serverContext(fixture, randomUUID(), alternateTurn, refreshed.scope),
      ),
    );
    expect(wrongOperation).toMatchObject({
      status: "error",
      items: [],
      reason: "cursor_scope_mismatch",
    });

    const changedScope = structuredClone(refreshed.scope);
    const changedProfile = changedScope.profileProjections[0];
    if (changedProfile) {
      changedProfile.profileRevision =
        changedProfile.profileRevision === "0" ? "1" : "0";
    } else {
      changedScope.profileProjections.push({
        ownerId: fixture.ownerId,
        profileRevision: "0",
        policyRevision: "0",
        entries: [],
      });
    }
    const changedScopeTools = createReadTools(
      sourcePort,
      fixture,
      changedScope,
    );
    const wrongSubstantiveScope = toolResultSchema.parse(
      await changedScopeTools.searchHistory(
        { query: "needle", cursor: searchCursor },
        serverContext(fixture, randomUUID(), fixture.turn, changedScope),
      ),
    );
    expect(wrongSubstantiveScope).toMatchObject({
      status: "error",
      items: [],
      reason: "cursor_scope_mismatch",
    });

    const wrongServerScope = toolResultSchema.parse(
      await tools.searchHistory(
        { query: "needle", cursor: null },
        serverContext(fixture, randomUUID(), fixture.turn, refreshed.scope),
      ),
    );
    expect(wrongServerScope).toMatchObject({
      status: "error",
      items: [],
      reason: "invalid_server_context",
    });

    const firstRead = toolResultSchema.parse(
      await tools.readSource(
        { sourceId: firstRef.sourceId, revision: null, cursor: null },
        serverContext(fixture),
      ),
    );
    expect(firstRead.status).toBe("ok");
    expect(firstRead.nextCursor).not.toBeNull();
    const originalReadContinuation = toolResultSchema.parse(
      await tools.readSource(
        {
          sourceId: firstRef.sourceId,
          revision: null,
          cursor: firstRead.nextCursor,
        },
        serverContext(fixture),
      ),
    );
    const refreshedReadContinuation = toolResultSchema.parse(
      await refreshedTools.readSource(
        {
          sourceId: firstRef.sourceId,
          revision: null,
          cursor: firstRead.nextCursor,
        },
        serverContext(fixture, randomUUID(), fixture.turn, refreshed.scope),
      ),
    );
    const { callId: originalReadCallId, ...originalReadPage } =
      originalReadContinuation;
    const { callId: refreshedReadCallId, ...refreshedReadPage } =
      refreshedReadContinuation;
    expect(refreshedReadCallId).not.toBe(originalReadCallId);
    expect(refreshedReadPage).toEqual(originalReadPage);
    expect(refreshedReadContinuation.status).toBe("ok");
    const wrongSource = toolResultSchema.parse(
      await tools.readSource(
        {
          sourceId: secondRef.sourceId,
          revision: null,
          cursor: firstRead.nextCursor,
        },
        serverContext(fixture),
      ),
    );
    expect(wrongSource).toMatchObject({
      status: "error",
      items: [],
      reason: "cursor_source_mismatch",
    });
  });

  it("captures policy inputs before awaiting and keeps factory values immutable", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createReadToolsFixture(connection.database);
    const originalPort = createSourcePort(connection.database, fixture);
    let inspectCount = 0;
    let readCount = 0;
    const mutablePort: {
      inspect: CanonicalSourceReadPort["inspect"];
      readContents: CanonicalSourceReadPort["readContents"];
    } = {
      inspect: async (input) => {
        inspectCount += 1;
        return originalPort.inspect(input);
      },
      readContents: async (input) => {
        readCount += 1;
        return originalPort.readContents(input);
      },
    };
    const mutableTurn = structuredClone(fixture.turn);
    const mutableScope = structuredClone(fixture.scope);
    const mutableReadStamp: {
      viewDigest: string;
      readThroughSeq: string;
    } = { ...fixture.readStamp };
    const mutableLimits: ScopedConversationReadToolLimits = {
      ...toolLimits,
    };
    const tools = createScopedConversationReadTools({
      sourcePort: mutablePort,
      principalId: fixture.ownerId,
      turn: mutableTurn,
      scope: mutableScope,
      readStamp: mutableReadStamp,
      limits: mutableLimits,
    });

    mutableTurn.operationKey = "changed-after-factory";
    mutableScope.scopeId = "changed-after-factory";
    mutableReadStamp.viewDigest = "0".repeat(64);
    mutableLimits.readPageCodePoints = 1;
    mutablePort.inspect = async () => ({ status: "denied" });
    mutablePort.readContents = async () => ({ status: "denied" });

    const firstRef = fixture.scope.dependencyRefs[0];
    if (!firstRef) throw new Error("Expected a source in the captured scope.");
    const events: string[] = [];
    const eagerArguments = Object.defineProperties(
      { revision: null, cursor: null },
      {
        sourceId: {
          enumerable: true,
          get() {
            events.push("arguments");
            return firstRef.sourceId;
          },
        },
      },
    );
    const eagerServer = Object.defineProperties(
      {
        turn: fixture.turn,
        scope: fixture.scope,
        attemptId: "synthetic-attempt-id",
      },
      {
        callId: {
          enumerable: true,
          get() {
            events.push("server");
            return "synthetic-call-id";
          },
        },
      },
    );
    const pendingRead = tools.readSource(
      eagerArguments as unknown as Parameters<typeof tools.readSource>[0],
      eagerServer as unknown as Parameters<typeof tools.readSource>[1],
    );
    expect(events).toEqual(["server", "arguments"]);
    const read = toolResultSchema.parse(await pendingRead);
    expect(read.status).toBe("ok");
    expect(Array.from(read.items[0]?.text ?? "")).toHaveLength(
      toolLimits.readPageCodePoints,
    );
    expect(inspectCount).toBe(1);
    expect(readCount).toBe(1);

    expect(() =>
      createScopedConversationReadTools({
        sourcePort: originalPort,
        principalId: fixture.ownerId,
        turn: fixture.turn,
        scope: fixture.scope,
        readStamp: fixture.readStamp,
        limits: { ...toolLimits, readPageCodePoints: 0 },
      }),
    ).toThrow(ScopedReadToolsConfigurationError);
  });

  it("distinguishes empty search from incomplete or failed source reads", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createReadToolsFixture(connection.database);
    const originalPort = createSourcePort(connection.database, fixture);
    const tools = createReadTools(originalPort, fixture);
    const absentQuery = `absent${randomUUID().replaceAll("-", "")}`;
    let emptyCursor: string | null = null;
    let emptyPageCount = 0;
    do {
      const empty = toolResultSchema.parse(
        await tools.searchHistory(
          {
            query: absentQuery,
            cursor: emptyCursor,
          },
          serverContext(fixture),
        ),
      );
      expect(empty.status).toBe("empty");
      expect(empty.items).toEqual([]);
      emptyCursor = empty.nextCursor;
      emptyPageCount += 1;
      expect(emptyPageCount).toBeLessThan(10);
    } while (emptyCursor !== null);
    expect(emptyPageCount).toBe(2);

    const partialPort: CanonicalSourceReadPort = {
      inspect: async (input) => {
        const inspected = await originalPort.inspect(input);
        if (inspected.status !== "available") return inspected;
        return {
          status: "available",
          view: { ...inspected.view, completeness: "partial" },
        };
      },
      readContents: originalPort.readContents.bind(originalPort),
    };
    const partial = toolResultSchema.parse(
      await createReadTools(partialPort, fixture).searchHistory(
        { query: "needle", cursor: null },
        serverContext(fixture),
      ),
    );
    expect(partial).toMatchObject({
      status: "error",
      items: [],
      reason: "incomplete_view",
    });

    const failedPort: CanonicalSourceReadPort = {
      inspect: async (input) => {
        await originalPort.inspect(input);
        throw new Error("synthetic source read failure");
      },
      readContents: originalPort.readContents.bind(originalPort),
    };
    const failed = toolResultSchema.parse(
      await createReadTools(failedPort, fixture).searchHistory(
        { query: "not found", cursor: null },
        serverContext(fixture),
      ),
    );
    expect(failed).toMatchObject({
      status: "error",
      items: [],
      reason: "source_unavailable",
    });

    const deniedPort: CanonicalSourceReadPort = {
      inspect: async (input) => {
        await originalPort.inspect(input);
        return { status: "denied" };
      },
      readContents: originalPort.readContents.bind(originalPort),
    };
    const denied = toolResultSchema.parse(
      await createReadTools(deniedPort, fixture).searchHistory(
        { query: "needle", cursor: null },
        serverContext(fixture),
      ),
    );
    expect(denied).toMatchObject({
      status: "not_available",
      items: [],
      reason: "scope_not_available",
    });
  });

  it("discards a source when native withdrawal lands between inspect and body read", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createReadToolsFixture(connection.database);
    const originalPort = createSourcePort(connection.database, fixture);
    const ref = fixture.scope.dependencyRefs[0];
    if (!ref) throw new Error("Expected a source in the captured scope.");
    let withdrawalCompleted = false;
    let inspectCompleted = false;
    const racingPort: CanonicalSourceReadPort = {
      inspect: async (input) => {
        const inspected = await originalPort.inspect(input);
        inspectCompleted = true;
        return inspected;
      },
      readContents: async (input) => {
        expect(inspectCompleted).toBe(true);
        await fixture.withdrawSource(ref.sourceId);
        withdrawalCompleted = true;
        return originalPort.readContents(input);
      },
    };
    const raced = toolResultSchema.parse(
      await createReadTools(racingPort, fixture).readSource(
        { sourceId: ref.sourceId, revision: ref.revision, cursor: null },
        serverContext(fixture),
      ),
    );
    expect(withdrawalCompleted).toBe(true);
    expect(raced).toMatchObject({
      status: "stale",
      items: [],
      nextCursor: null,
      reason: "source_changed",
    });
  });

  it("rejects a cursor after its source view changes", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");

    const fixture = await createReadToolsFixture(connection.database);
    const tools = createReadTools(
      createSourcePort(connection.database, fixture),
      fixture,
    );
    const ref = fixture.scope.dependencyRefs[0];
    if (!ref) throw new Error("Expected a source in the captured scope.");
    const firstPage = toolResultSchema.parse(
      await tools.readSource(
        { sourceId: ref.sourceId, revision: ref.revision, cursor: null },
        serverContext(fixture),
      ),
    );
    expect(firstPage.status).toBe("ok");
    expect(firstPage.nextCursor).not.toBeNull();
    await fixture.withdrawSource(ref.sourceId);

    const stalePage = toolResultSchema.parse(
      await tools.readSource(
        {
          sourceId: ref.sourceId,
          revision: ref.revision,
          cursor: firstPage.nextCursor,
        },
        serverContext(fixture),
      ),
    );
    expect(stalePage).toMatchObject({
      status: "stale",
      items: [],
      reason: "source_changed",
    });
  });
});
