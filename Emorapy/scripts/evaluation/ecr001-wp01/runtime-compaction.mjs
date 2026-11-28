import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  createCompactionFixture,
  createSecondCycleEntries,
  createSplitPreparation,
  summaryResponse,
  usage,
} from './runtime-compaction-fixtures.mjs';

const scriptPath = fileURLToPath(import.meta.url);
const scriptDir = dirname(scriptPath);
const builderPath = join(scriptDir, 'runtime-bundle.mjs');

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (key !== '--reference-root' && key !== '--typebox-root') {
      throw new Error(`Unknown argument: ${key}`);
    }
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`Missing value for ${key}`);
    args[key] = value;
    index += 1;
  }
  if (!args['--reference-root'] || !args['--typebox-root']) {
    throw new Error('Usage: node runtime-compaction.mjs --reference-root <pinned-openclaw-root> --typebox-root <typebox-package-root>');
  }
  return args;
}

function buildRuntime(args, promptSeam) {
  const commandArgs = [builderPath, '--reference-root', args['--reference-root'], '--typebox-root', args['--typebox-root']];
  if (promptSeam) commandArgs.push('--prompt-seam');
  const result = spawnSync(process.execPath, commandArgs, {
    encoding: 'utf8',
    env: {},
    maxBuffer: 10 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `runtime-bundle ${promptSeam ? 'patched' : 'baseline'} failed:\n${result.stderr}`);
  const manifest = JSON.parse(result.stdout);
  assert.equal(manifest.ok, true);
  const artifactPath = join(dirname(manifest.sourceHashManifest.path), 'runtime-bundle.mjs');
  return { manifest, artifactPath };
}

function importRuntime(bundle) {
  return import(pathToFileURL(bundle.artifactPath).href);
}

function messageText(message) {
  if (typeof message.content === 'string') return message.content;
  if (!Array.isArray(message.content)) return '';
  return message.content.flatMap((block) => typeof block?.text === 'string' ? [block.text] : []).join('\n');
}

function normalizeContext(context) {
  return {
    systemPrompt: context.systemPrompt,
    messages: context.messages.map((message) => ({ role: message.role, text: messageText(message) })),
  };
}

function completionHarness(responses = [summaryResponse('SUMMARY_SENTINEL: synthetic summary.')]) {
  const calls = [];
  const usageCalls = [];
  let responseIndex = 0;
  return {
    calls,
    usageCalls,
    runtime: {
      completeSimple: async (_model, context, options) => {
        calls.push({ context: normalizeContext(context), signalAborted: options?.signal?.aborted ?? false });
        const response = responses[Math.min(responseIndex, responses.length - 1)];
        responseIndex += 1;
        return structuredClone(response);
      },
      internalUsageSink: (reportedUsage) => usageCalls.push(structuredClone(reportedUsage)),
    },
  };
}

function prepare(runtime, fixture, entries = fixture.entries, triggerId = fixture.triggerId) {
  const result = runtime.prepareCompaction(
    structuredClone(entries),
    fixture.settings,
    undefined,
    { requestBoundary: { entryId: triggerId, preserve: true } },
  );
  assert.equal(result.ok, true, `prepareCompaction failed: ${result.error?.message}`);
  assert.ok(result.value, 'prepareCompaction returned no candidate');
  return result.value;
}

function assertTriggerOmittedFromSummaryInput(preparation, triggerSentinel) {
  assert.ok(preparation.messagesToSummarize.length > 0, 'fixture did not create summary input');
  assert.ok(!JSON.stringify(preparation.messagesToSummarize).includes(triggerSentinel), 'current trigger entered summary input');
  assert.ok(!JSON.stringify(preparation.turnPrefixMessages).includes(triggerSentinel), 'current trigger entered split prefix input');
}

function appendCompactionRecord(entries, result) {
  return [
    ...structuredClone(entries),
    {
      id: 'compaction-result-1',
      parentId: entries.at(-1).id,
      timestamp: '2026-11-08T13:01:00.000Z',
      type: 'compaction',
      summary: result.summary,
      firstKeptEntryId: result.firstKeptEntryId,
      tokensBefore: result.tokensBefore,
      details: result.details,
    },
  ];
}

function commitCandidate(checkpoint, result) {
  if (result.ok) checkpoint.current = result.value;
}

async function compact(runtime, preparation, model, harness, summaryPrompts, signal) {
  return runtime.compact(
    preparation,
    model,
    undefined,
    undefined,
    undefined,
    signal,
    undefined,
    undefined,
    harness.runtime,
    summaryPrompts,
  );
}

function promptPayload(calls, index = 0) {
  return calls[index]?.context.messages.map((message) => message.text).join('\n') ?? '';
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const baselineBundle = buildRuntime(args, false);
  const patchedBundle = buildRuntime(args, true);
  const baseline = await importRuntime(baselineBundle);
  const patched = await importRuntime(patchedBundle);
  assert.equal(typeof baseline.prepareCompaction, 'function');
  assert.equal(typeof baseline.compact, 'function');
  assert.equal(typeof baseline.buildSessionContext, 'function');
  assert.equal(typeof patched.prepareCompaction, 'function');
  assert.equal(typeof patched.compact, 'function');
  assert.ok(baselineBundle.manifest.promptSeam === null, 'baseline unexpectedly contains prompt seam');
  assert.equal(patchedBundle.manifest.promptSeam?.exactMatches, 3);

  const fixture = createCompactionFixture();
  const preparation = prepare(baseline, fixture);
  assertTriggerOmittedFromSummaryInput(preparation, 'CURRENT_TRIGGER_SENTINEL');
  assert.equal(preparation.previousSummary, undefined);
  assert.equal(preparation.firstKeptEntryId, 'old-user-2', 'real prepare did not retain the complete tool pair as the recent tail');
  assert.equal(preparation.isSplitTurn, false, 'base success fixture unexpectedly split a turn');

  const cases = [];
  const successHarness = completionHarness([summaryResponse('SUMMARY_SENTINEL_V1: old fictional history compacted.')]);
  const success = await compact(baseline, preparation, fixture.model, successHarness);
  assert.equal(success.ok, true, `real compact failed: ${success.error?.message}`);
  assert.equal(successHarness.calls.length, 1, 'expected exactly one synthetic summary completion');
  assert.ok(!promptPayload(successHarness.calls).includes('CURRENT_TRIGGER_SENTINEL'), 'summary provider input contains current trigger');
  assert.ok(!success.value.summary.includes('CURRENT_TRIGGER_SENTINEL'), 'generated summary contains current trigger');
  assert.equal(successHarness.usageCalls.length, 1, 'successful summary usage was not observed');
  const projectedEntries = appendCompactionRecord(fixture.entries, success.value);
  const projected = baseline.buildSessionContext(projectedEntries).messages;
  const triggerCount = projected.filter((message) => messageText(message).includes('CURRENT_TRIGGER_SENTINEL')).length;
  assert.equal(triggerCount, 1, 'retained current trigger must appear exactly once in rebuilt context');
  const toolCallMessage = projected.find((message) => message.role === 'assistant' && message.content.some((block) => block.type === 'toolCall' && block.id === fixture.toolCallId));
  const toolResultMessage = projected.find((message) => message.role === 'toolResult' && message.toolCallId === fixture.toolCallId);
  assert.ok(toolCallMessage, 'retained suffix lost canonical tool call');
  assert.ok(toolResultMessage, 'retained suffix lost matching tool result');
  assert.ok(projected.some((message) => message.role === 'compactionSummary' && message.summary === success.value.summary), 'rebuilt context lost generated summary');
  assert.ok(!projected.some((message) => messageText(message).includes('OLD_HISTORY_SENTINEL')), 'rebuilt context retained compacted source text');
  cases.push({ name: 'real-prepare-compact-project-preserves-trigger-and-tool-pair', result: 'PASS' });

  const secondEntries = createSecondCycleEntries(fixture.entries, success.value);
  const secondPreparation = prepare(baseline, fixture, secondEntries, 'trigger-2');
  assertTriggerOmittedFromSummaryInput(secondPreparation, 'SECOND_TRIGGER_SENTINEL');
  assert.equal(secondPreparation.previousSummary, success.value.summary);
  const secondHarness = completionHarness([summaryResponse('SUMMARY_SENTINEL_V2: prior summary updated.')]);
  const secondResult = await compact(baseline, secondPreparation, fixture.model, secondHarness);
  assert.equal(secondResult.ok, true, `second compaction failed: ${secondResult.error?.message}`);
  assert.ok(promptPayload(secondHarness.calls).includes('SUMMARY_SENTINEL_V1: old fictional history compacted.'), 'second summary completion did not receive previousSummary');
  cases.push({ name: 'second-compaction-receives-previous-summary', result: 'PASS' });

  const baselineDefaultHarness = completionHarness([summaryResponse('DEFAULT_PROMPT_SUMMARY')]);
  const baselineDefaultResult = await compact(baseline, preparation, fixture.model, baselineDefaultHarness);
  assert.equal(baselineDefaultResult.ok, true);
  const baselineDefaultPrompt = promptPayload(baselineDefaultHarness.calls);
  assert.ok(baselineDefaultPrompt.includes('## Goal'), 'untouched upstream no-options call did not use its default history format');
  const patchedDefaultHarness = completionHarness([summaryResponse('DEFAULT_PROMPT_SUMMARY')]);
  const patchedDefaultResult = await compact(patched, preparation, fixture.model, patchedDefaultHarness);
  assert.equal(patchedDefaultResult.ok, true);
  assert.deepEqual(patchedDefaultHarness.calls[0].context, baselineDefaultHarness.calls[0].context, 'patched no-options history prompt differs from baseline');
  cases.push({ name: 'patched-default-history-prompt-matches-upstream', result: 'PASS' });

  const customHistoryHarness = completionHarness([summaryResponse('CUSTOM_HISTORY_SUMMARY')]);
  const customPrompts = {
    history: { kind: 'custom', instructions: 'CUSTOM_HISTORY_SCHEMA: state facts, decisions, and unresolved items.' },
    turnPrefix: { kind: 'custom', instructions: 'CUSTOM_TURN_PREFIX_SCHEMA: state request, early progress, and suffix context.' },
  };
  const customHistoryResult = await compact(patched, preparation, fixture.model, customHistoryHarness, customPrompts);
  assert.equal(customHistoryResult.ok, true);
  const customHistoryPayload = promptPayload(customHistoryHarness.calls);
  assert.ok(customHistoryPayload.includes('CUSTOM_HISTORY_SCHEMA'), 'custom history format did not reach completeSimple');
  assert.ok(!customHistoryPayload.includes('## Goal'), 'custom history format retained upstream coding headings');
  assert.ok(!customHistoryPayload.includes('## Next Steps'), 'custom history format retained upstream next-step heading');
  cases.push({ name: 'custom-history-prompt-reaches-completeSimple-without-default-headings', result: 'PASS' });

  const splitPreparation = createSplitPreparation(preparation);
  const splitDefaultBaseline = completionHarness([
    summaryResponse('DEFAULT_HISTORY_SPLIT_SUMMARY'),
    summaryResponse('DEFAULT_TURN_PREFIX_SUMMARY'),
  ]);
  const splitBaselineResult = await compact(baseline, splitPreparation, fixture.model, splitDefaultBaseline);
  assert.equal(splitBaselineResult.ok, true);
  const splitDefaultPatched = completionHarness([
    summaryResponse('DEFAULT_HISTORY_SPLIT_SUMMARY'),
    summaryResponse('DEFAULT_TURN_PREFIX_SUMMARY'),
  ]);
  const splitPatchedResult = await compact(patched, splitPreparation, fixture.model, splitDefaultPatched);
  assert.equal(splitPatchedResult.ok, true);
  assert.deepEqual(splitDefaultPatched.calls.map((call) => call.context), splitDefaultBaseline.calls.map((call) => call.context), 'patched no-options split prompts differ from upstream defaults');
  assert.equal(splitDefaultPatched.calls.length, 2, 'explicit split preparation did not exercise both summarize callbacks');
  const splitCustomHarness = completionHarness([
    summaryResponse('CUSTOM_HISTORY_SPLIT_SUMMARY'),
    summaryResponse('CUSTOM_TURN_PREFIX_SUMMARY'),
  ]);
  const splitCustomResult = await compact(patched, splitPreparation, fixture.model, splitCustomHarness, customPrompts);
  assert.equal(splitCustomResult.ok, true);
  const customTurnPrefixPayload = promptPayload(splitCustomHarness.calls, 1);
  assert.ok(customTurnPrefixPayload.includes('CUSTOM_TURN_PREFIX_SCHEMA'), 'custom turn-prefix format did not reach completeSimple');
  for (const defaultHeading of ['## Original Request', '## Early Progress', '## Context for Suffix']) {
    assert.ok(!customTurnPrefixPayload.includes(defaultHeading), `custom turn-prefix retained default heading ${defaultHeading}`);
  }
  assert.ok(promptPayload(splitCustomHarness.calls, 0).includes('CUSTOM_HISTORY_SCHEMA'), 'split history call did not receive its custom format');
  cases.push({ name: 'custom-history-and-turn-prefix-prompt-forwarding', result: 'PASS' });

  const invalidResponses = [
    { name: 'empty-summary', response: summaryResponse('   ') },
    { name: 'length-stop', response: summaryResponse('PARTIAL_SUMMARY_SENTINEL', 'length') },
    { name: 'provider-error', response: { ...summaryResponse(''), stopReason: 'error', errorMessage: 'synthetic provider error' } },
    { name: 'cancelled', response: summaryResponse('', 'aborted') },
  ];
  for (const invalid of invalidResponses) {
    const priorCheckpoint = { revision: 12, summary: 'CHECKPOINT_MUST_REMAIN_UNCHANGED' };
    const checkpoint = { current: structuredClone(priorCheckpoint) };
    const failureHarness = completionHarness([invalid.response]);
    const controller = new AbortController();
    if (invalid.name === 'cancelled') controller.abort();
    const failed = await compact(baseline, preparation, fixture.model, failureHarness, undefined, controller.signal);
    assert.equal(failed.ok, false, `${invalid.name} unexpectedly returned a candidate`);
    commitCandidate(checkpoint, failed);
    assert.deepEqual(checkpoint.current, priorCheckpoint, `${invalid.name} replaced prior checkpoint`);
    assert.equal(failureHarness.calls.length, 1, `${invalid.name} synthetic completion count changed`);
    assert.ok(failureHarness.usageCalls.length >= 1, `${invalid.name} returned response usage was not observed`);
    if (invalid.name === 'cancelled') assert.equal(failureHarness.calls[0].signalAborted, true, 'abort signal did not reach completeSimple');
    cases.push({ name: `${invalid.name}-rejects-without-checkpoint-replacement`, result: 'PASS', errorCode: failed.error.code });
    if (invalid.name === 'empty-summary') {
      assert.deepEqual(failureHarness.usageCalls[0], usage(), 'invalid completed response usage was not recorded by internalUsageSink');
    }
  }

  console.log(JSON.stringify({
    ok: true,
    mode: 'offline-compaction-spike',
    referenceHead: patchedBundle.manifest.referenceHead,
    node: process.version,
    baseline: {
      bundleSha256: baselineBundle.manifest.bundleSha256,
      sourceManifestSha256: baselineBundle.manifest.sourceHashManifest.sha256,
      promptSeam: baselineBundle.manifest.promptSeam,
    },
    patched: {
      bundleSha256: patchedBundle.manifest.bundleSha256,
      sourceManifestSha256: patchedBundle.manifest.sourceHashManifest.sha256,
      promptSeam: patchedBundle.manifest.promptSeam,
    },
    cases,
    count: cases.length,
  }, null, 2));
}

main().catch((error) => {
  console.error(error?.stack ?? error);
  process.exitCode = 1;
});
