import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  createFinalAnswer,
  createReadSourceCall,
  createSnapshot,
  createUsage,
} from './runtime-loop-fixtures.mjs';

const scriptPath = fileURLToPath(import.meta.url);
const scriptDir = dirname(scriptPath);
const builderPath = join(scriptDir, 'runtime-bundle.mjs');

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (key !== '--reference-root' && key !== '--typebox-root') throw new Error(`Unknown argument: ${key}`);
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`Missing value for ${key}`);
    args[key] = value;
    index += 1;
  }
  if (!args['--reference-root'] || !args['--typebox-root']) {
    throw new Error('Usage: node runtime-loop.mjs --reference-root <pinned-openclaw-root> --typebox-root <typebox-package-root>');
  }
  return args;
}

function buildRuntime(args) {
  const result = spawnSync(process.execPath, [
    builderPath,
    '--reference-root', args['--reference-root'],
    '--typebox-root', args['--typebox-root'],
  ], { encoding: 'utf8', env: {}, maxBuffer: 10 * 1024 * 1024 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `runtime-bundle baseline failed:\n${result.stderr}`);
  const manifest = JSON.parse(result.stdout);
  assert.equal(manifest.ok, true);
  assert.equal(manifest.promptSeam, null, 'loop spike requires the unpatched pinned baseline');
  const artifactPath = join(dirname(manifest.sourceHashManifest.path), 'runtime-bundle.mjs');
  return { manifest, artifactPath };
}

function textOf(message) {
  if (typeof message.content === 'string') return message.content;
  if (!Array.isArray(message.content)) return '';
  return message.content.map((block) => typeof block?.text === 'string' ? block.text : '').join('\n');
}

function createProvider(runtime, responses, options = {}) {
  const stats = { wrapperInvocations: 0, actualProviderCalls: 0, gateRejections: 0, hostPreflightRejections: 0, requests: [] };
  const dependencies = {
    streamSimple: (_model, context, streamOptions) => {
      stats.wrapperInvocations += 1;
      stats.requests.push(structuredClone(context.messages));
      if (streamOptions?.signal?.aborted) {
        stats.gateRejections += 1;
        throw new Error('Synthetic provider effect denied: aborted signal.');
      }
      if (options.effectGate && !options.effectGate()) {
        stats.gateRejections += 1;
        throw new LocalScopeError('Synthetic provider scope gate denied the effect.');
      }
      if (stats.actualProviderCalls >= (options.maxAttempts ?? Number.POSITIVE_INFINITY)) {
        stats.gateRejections += 1;
        throw new Error('Synthetic provider effect denied: attempt cap.');
      }
      const response = responses[stats.actualProviderCalls];
      assert.ok(response, `No synthetic provider response configured for call ${stats.actualProviderCalls + 1}`);
      stats.actualProviderCalls += 1;
      const stream = runtime.createAssistantMessageEventStream();
      queueMicrotask(() => {
        if (response.stopReason === 'error' || response.stopReason === 'aborted') {
          stream.push({ type: 'error', reason: response.stopReason, error: structuredClone(response) });
        } else {
          stream.push({ type: 'done', reason: response.stopReason, message: structuredClone(response) });
        }
        stream.end();
      });
      return stream;
    },
    isLocalError: (error) => error instanceof LocalScopeError,
  };
  return { stats, dependencies };
}

class LocalScopeError extends Error {
  constructor(message) {
    super(message);
    this.name = 'LocalScopeError';
  }
}

function createConfig(runtime) {
  return {
    model: {
      id: 'synthetic-agent-model',
      name: 'Synthetic Agent Model',
      api: 'openai-completions',
      provider: 'openai',
      baseUrl: 'https://synthetic.invalid',
      reasoning: false,
      input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128_000,
      maxTokens: 4_096,
    },
    convertToLlm: runtime.convertToLlm,
  };
}

async function runLoop(runtime, snapshot, provider, tools = [], signal, emit) {
  const context = { ...structuredClone(snapshot), tools };
  const events = [];
  const sink = emit ?? ((event) => { events.push(event); });
  if (emit) {
    const originalEmit = sink;
    const wrappedEmit = async (event) => {
      events.push(event);
      await originalEmit(event);
    };
    const result = await runtime.runAgentLoop([], context, createConfig(runtime), wrappedEmit, signal, undefined, provider.dependencies);
    return { result, context, events, provider: provider.stats };
  }
  const result = await runtime.runAgentLoop([], context, createConfig(runtime), sink, signal, undefined, provider.dependencies);
  return { result, context, events, provider: provider.stats };
}

const READ_SOURCE_SCHEMA = {
  type: 'object',
  properties: { sourceId: { type: 'string' } },
  required: ['sourceId'],
  additionalProperties: false,
};

function createScope(kind, options = {}) {
  return {
    kind,
    epoch: options.epoch ?? 4,
    withdrawn: options.withdrawn ?? false,
    visibleSourceIds: new Set(options.visibleSourceIds ?? ['synthetic-source-1']),
    sources: new Map([
      ['synthetic-source-1', 'SYNTHETIC_SOURCE_BODY: fictional facts only.'],
    ]),
    members: kind === 'shared'
      ? new Set(['shared-participant-a', 'shared-participant-b'])
      : new Set(['personal-owner-1']),
  };
}

function createReadSourceTool(scope, counts, actingMemberId) {
  return {
    name: 'read_source',
    label: 'Read synthetic source',
    description: 'Read one source already admitted to this synthetic scope.',
    parameters: READ_SOURCE_SCHEMA,
    execute: async (toolCallId, args) => {
      counts.executorEntries += 1;
      counts.scopeChecks += 1;
      if (
        scope.withdrawn ||
        !scope.members.has(actingMemberId) ||
        !scope.visibleSourceIds.has(args.sourceId)
      ) {
        throw new LocalScopeError(`Synthetic scope denied source ${String(args.sourceId)}.`);
      }
      counts.sourceReads += 1;
      return {
        content: [{ type: 'text', text: scope.sources.get(args.sourceId) ?? 'Synthetic source not found.' }],
        details: { toolCallId, sourceId: args.sourceId, scopeKind: scope.kind },
      };
    },
  };
}

function toolResultMessages(events, callId) {
  return events.flatMap((event) =>
    event.type === 'message_end' && event.message.role === 'toolResult' && event.message.toolCallId === callId
      ? [event.message]
      : [],
  );
}

async function runWithPublicationGate(runtime, snapshot, provider, tools, scope, options = {}) {
  const startingEpoch = scope?.epoch;
  const publication = { published: 0, rejected: 0, candidateCount: 0 };
  let error;
  let output;
  const emit = options.emit ?? (async (event) => {
    if (options.withdrawOnToolStart && event.type === 'tool_execution_start' && scope) {
      scope.withdrawn = true;
    }
    if (
      options.bumpEpochOnFinalAssistant &&
      event.type === 'message_end' &&
      event.message.role === 'assistant' &&
      event.message.stopReason === 'stop' &&
      scope
    ) {
      scope.epoch += 1;
    }
  });
  if (options.signal?.aborted) {
    provider.stats.hostPreflightRejections += 1;
    return { output, error: options.signal.reason ?? new Error('Synthetic host gate rejected pre-aborted operation.'), publication };
  }
  try {
    output = await runLoop(runtime, snapshot, provider, tools, options.signal, emit);
    const candidate = output.result.findLast(
      (message) => message.role === 'assistant' && message.stopReason === 'stop',
    );
    if (candidate) {
      publication.candidateCount = 1;
      if (scope && (scope.withdrawn || scope.epoch !== startingEpoch)) publication.rejected += 1;
      else publication.published += 1;
    }
  } catch (caught) {
    error = caught;
  }
  return { output, error, publication };
}

function assertContinuationRequest(messages, { callId, triggerMarker, priorAssistantMarker, shared }) {
  assert.equal(messages.filter((message) => textOf(message).includes(triggerMarker)).length, 1, 'current trigger must appear exactly once after the tool result');
  assert.equal(messages.filter((message) => textOf(message).includes(priorAssistantMarker)).length, 1, 'published prior assistant must remain in provider context');
  const callIndex = messages.findIndex((message) =>
    message.role === 'assistant' && message.content.some((block) => block.type === 'toolCall' && block.id === callId),
  );
  const resultIndex = messages.findIndex((message) => message.role === 'toolResult' && message.toolCallId === callId);
  assert.ok(callIndex >= 0 && resultIndex > callIndex, 'second provider request must contain a matching tool call/result pair');
  if (shared) {
    const serialized = JSON.stringify(messages);
    assert.ok(serialized.includes('shared-participant-a'), 'Shared provider context lost participant A provenance marker');
    assert.ok(serialized.includes('shared-participant-b'), 'Shared provider context lost participant B provenance marker');
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const bundle = buildRuntime(args);
  const runtime = await import(pathToFileURL(bundle.artifactPath).href);
  for (const name of ['runAgentLoop', 'convertToLlm', 'createAssistantMessageEventStream']) {
    assert.equal(typeof runtime[name], 'function', `missing baseline export ${name}`);
  }

  const snapshot = createSnapshot('personal');
  const provider = createProvider(runtime, [createFinalAnswer('ordinary')]);
  const ordinary = await runLoop(runtime, snapshot, provider);
  assert.equal(provider.stats.actualProviderCalls, 1);
  assert.equal(ordinary.result.filter((message) => message.role === 'assistant' && textOf(message).includes('FINAL_SYNTHETIC_ANSWER_ordinary')).length, 1);
  const firstRequest = provider.stats.requests[0];
  assert.equal(firstRequest.filter((message) => textOf(message).includes('CURRENT_TRIGGER_PERSONAL_SENTINEL')).length, 1);
  assert.equal(firstRequest.filter((message) => textOf(message).includes('PUBLISHED_PRIOR_ASSISTANT_PERSONAL_SENTINEL')).length, 1);

  const cases = [{
    name: 'ordinary-one-turn-uses-published-assistant-and-current-trigger-once',
    result: 'PASS',
    wrapperInvocations: provider.stats.wrapperInvocations,
    actualProviderCalls: provider.stats.actualProviderCalls,
    toolExecutorEntries: 0,
    sourceReads: 0,
    publication: 0,
    returnedAssistantMessages: ordinary.result.filter((message) => message.role === 'assistant').length,
  }];

  for (const kind of ['personal', 'shared']) {
    const scope = createScope(kind);
    assert.equal(Object.hasOwn(scope, 'creatorId'), false, 'synthetic scope must not privilege a creator');
    const actorId = kind === 'shared' ? 'shared-participant-b' : 'personal-owner-1';
    const callId = `read-${kind}-1`;
    const sourceId = 'synthetic-source-1';
    const counts = { executorEntries: 0, scopeChecks: 0, sourceReads: 0 };
    const tool = createReadSourceTool(scope, counts, actorId);
    const effectGate = () => !scope.withdrawn && scope.members.has(actorId);
    const toolProvider = createProvider(runtime, [
      createReadSourceCall(callId, sourceId),
      createFinalAnswer(kind),
    ], { effectGate });
    const snapshotForTool = createSnapshot(kind);
    const appRun = await runWithPublicationGate(runtime, snapshotForTool, toolProvider, [tool], scope);
    assert.equal(appRun.error, undefined, `${kind} valid tool loop unexpectedly failed: ${appRun.error?.message}`);
    assert.equal(toolProvider.stats.actualProviderCalls, 2, `${kind} tool loop should make one tool request and one final request`);
    assert.equal(toolProvider.stats.wrapperInvocations, 2);
    assert.equal(counts.executorEntries, 1);
    assert.equal(counts.scopeChecks, 1);
    assert.equal(counts.sourceReads, 1);
    assert.equal(appRun.publication.published, 1);
    assert.equal(appRun.publication.rejected, 0);
    const resultMessages = toolResultMessages(appRun.output.events, callId);
    assert.equal(resultMessages.length, 1);
    assert.equal(resultMessages[0].isError, false);
    assert.ok(textOf(resultMessages[0]).includes('SYNTHETIC_SOURCE_BODY'));
    assertContinuationRequest(toolProvider.stats.requests[1], {
      callId,
      triggerMarker: `CURRENT_TRIGGER_${kind.toUpperCase()}_SENTINEL`,
      priorAssistantMarker: `PUBLISHED_PRIOR_ASSISTANT_${kind.toUpperCase()}_SENTINEL`,
      shared: kind === 'shared',
    });
    cases.push({
      name: `${kind}-read-source-validates-executes-and-continues-with-tool-pair`,
      result: 'PASS',
      wrapperInvocations: toolProvider.stats.wrapperInvocations,
      actualProviderCalls: toolProvider.stats.actualProviderCalls,
      toolExecutorEntries: counts.executorEntries,
      sourceReads: counts.sourceReads,
      toolResults: resultMessages.length,
      publication: appRun.publication.published,
    });
  }

  {
    const scope = createScope('personal');
    const counts = { executorEntries: 0, scopeChecks: 0, sourceReads: 0 };
    const tool = createReadSourceTool(scope, counts, 'personal-owner-1');
    const provider = createProvider(runtime, [
      createReadSourceCall('missing-source-id', undefined),
      createFinalAnswer('missing-required-sourceId-recovered'),
    ], { effectGate: () => !scope.withdrawn });
    const appRun = await runWithPublicationGate(runtime, createSnapshot('personal'), provider, [tool], scope);
    assert.equal(appRun.error, undefined, `missing sourceId should return an error tool result and allow a later answer: ${appRun.error?.message}`);
    assert.equal(provider.stats.actualProviderCalls, 2, 'missing sourceId recovery should reach the next synthetic provider response');
    assert.equal(counts.executorEntries, 0, 'TypeBox rejected missing required sourceId before tool executor');
    assert.equal(counts.sourceReads, 0);
    const errors = toolResultMessages(appRun.output.events, 'missing-source-id');
    assert.equal(errors.length, 1);
    assert.equal(errors[0].isError, true);
    assert.ok(appRun.output.result.some((message) => message.role === 'assistant' && textOf(message).includes('FINAL_SYNTHETIC_ANSWER_missing-required-sourceId-recovered')));
    assert.equal(appRun.publication.published, 1);
    cases.push({
      name: 'missing-required-sourceId-is-rejected-before-executor-and-can-recover',
      result: 'PASS',
      wrapperInvocations: provider.stats.wrapperInvocations,
      actualProviderCalls: provider.stats.actualProviderCalls,
      toolExecutorEntries: counts.executorEntries,
      sourceReads: counts.sourceReads,
      errorToolResults: errors.length,
      publication: appRun.publication.published,
    });
  }

  {
    const scope = createScope('shared');
    const counts = { executorEntries: 0, scopeChecks: 0, sourceReads: 0 };
    const actorId = 'shared-participant-b';
    const tool = createReadSourceTool(scope, counts, actorId);
    const provider = createProvider(runtime, [createReadSourceCall('withdrawn-scope-call', 'synthetic-source-1')], {
      effectGate: () => !scope.withdrawn,
    });
    const appRun = await runWithPublicationGate(runtime, createSnapshot('shared'), provider, [tool], scope, {
      withdrawOnToolStart: true,
    });
    assert.ok(appRun.error instanceof LocalScopeError, 'withdrawn scope must stop the loop as a local error');
    assert.equal(provider.stats.actualProviderCalls, 1, 'the first provider response must have occurred before withdrawal');
    assert.equal(counts.executorEntries, 1);
    assert.equal(counts.scopeChecks, 1);
    assert.equal(counts.sourceReads, 0, 'source read must not start after withdrawal');
    assert.equal(appRun.publication.published, 0);
    assert.equal(appRun.publication.candidateCount, 0);
    cases.push({
      name: 'scope-withdrawal-after-tool-start-stops-before-read-and-publication',
      result: 'PASS',
      wrapperInvocations: provider.stats.wrapperInvocations,
      actualProviderCalls: provider.stats.actualProviderCalls,
      toolExecutorEntries: counts.executorEntries,
      sourceReads: counts.sourceReads,
      publication: appRun.publication.published,
    });
  }

  {
    const scope = createScope('personal');
    const counts = { executorEntries: 0, scopeChecks: 0, sourceReads: 0 };
    const tool = createReadSourceTool(scope, counts, 'personal-owner-1');
    const provider = createProvider(runtime, [
      createReadSourceCall('attempt-cap-call', 'synthetic-source-1'),
      createFinalAnswer('must-not-be-called-after-cap'),
    ], { maxAttempts: 1, effectGate: () => !scope.withdrawn });
    const appRun = await runWithPublicationGate(runtime, createSnapshot('personal'), provider, [tool], scope);
    assert.ok(appRun.error instanceof Error, 'attempt cap must stop the second provider effect');
    assert.equal(provider.stats.wrapperInvocations, 2, 'second wrapper invocation should be counted separately');
    assert.equal(provider.stats.actualProviderCalls, 1, 'attempt cap must reject before the second actual synthetic provider call');
    assert.equal(provider.stats.gateRejections, 1);
    assert.equal(counts.executorEntries, 1);
    assert.equal(counts.sourceReads, 1);
    assert.equal(appRun.publication.published, 0);
    cases.push({
      name: 'attempt-cap-one-denies-second-provider-effect',
      result: 'PASS',
      wrapperInvocations: provider.stats.wrapperInvocations,
      actualProviderCalls: provider.stats.actualProviderCalls,
      toolExecutorEntries: counts.executorEntries,
      sourceReads: counts.sourceReads,
      gateRejections: provider.stats.gateRejections,
      publication: appRun.publication.published,
    });
  }

  {
    const controller = new AbortController();
    controller.abort(new Error('Synthetic operation pre-aborted before provider access.'));
    const provider = createProvider(runtime, [createFinalAnswer('must-not-be-called-after-abort')]);
    const appRun = await runWithPublicationGate(runtime, createSnapshot('personal'), provider, [], undefined, {
      signal: controller.signal,
    });
    assert.equal(provider.stats.hostPreflightRejections, 1);
    assert.equal(provider.stats.wrapperInvocations, 0);
    assert.equal(provider.stats.actualProviderCalls, 0);
    assert.equal(appRun.publication.published, 0);
    cases.push({
      name: 'host-preabort-gate-denies-provider-and-publication',
      result: 'PASS',
      hostPreflightRejections: provider.stats.hostPreflightRejections,
      wrapperInvocations: provider.stats.wrapperInvocations,
      actualProviderCalls: provider.stats.actualProviderCalls,
      toolExecutorEntries: 0,
      sourceReads: 0,
      publication: appRun.publication.published,
    });
  }

  {
    const scope = createScope('personal');
    const startingEpoch = scope.epoch;
    const provider = createProvider(runtime, [createFinalAnswer('late-candidate')], {
      effectGate: () => !scope.withdrawn,
    });
    const appRun = await runWithPublicationGate(runtime, createSnapshot('personal'), provider, [], scope, {
      bumpEpochOnFinalAssistant: true,
    });
    assert.equal(appRun.error, undefined);
    assert.equal(provider.stats.actualProviderCalls, 1);
    assert.equal(scope.epoch, startingEpoch + 1, 'scope epoch should change before runAgentLoop settles');
    assert.equal(appRun.publication.candidateCount, 1, 'loop should return a candidate for the host gate to inspect');
    assert.equal(appRun.publication.published, 0, 'late candidate must not publish after epoch change');
    assert.equal(appRun.publication.rejected, 1);
    cases.push({
      name: 'scope-epoch-change-rejects-late-assistant-candidate',
      result: 'PASS',
      wrapperInvocations: provider.stats.wrapperInvocations,
      actualProviderCalls: provider.stats.actualProviderCalls,
      candidateCount: appRun.publication.candidateCount,
      publication: appRun.publication.published,
      publicationRejected: appRun.publication.rejected,
    });
  }

  console.log(JSON.stringify({
    ok: true,
    mode: 'offline-agent-loop-spike',
    referenceHead: bundle.manifest.referenceHead,
    node: process.version,
    bundleSha256: bundle.manifest.bundleSha256,
    sourceManifestSha256: bundle.manifest.sourceHashManifest.sha256,
    cases,
    count: cases.length,
    usageShape: createUsage(),
  }, null, 2));
}

main().catch((error) => {
  console.error(error?.stack ?? error);
  process.exitCode = 1;
});
