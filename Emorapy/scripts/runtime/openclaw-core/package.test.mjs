import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyPromptPatches, assertBuiltinImports, assertNoPathLeak } from './package.mjs';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const cliPath = join(scriptDir, 'package.mjs');
const typecheckCliPath = join(scriptDir, 'typecheck.mjs');

function run(args) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    encoding: 'utf8',
    env: {},
  });
}

function runTypecheck(args) {
  return spawnSync(process.execPath, [typecheckCliPath, ...args], {
    encoding: 'utf8',
    env: {},
  });
}

test('CLI documents snapshot and snapshot-only build commands', () => {
  const result = run(['--help']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /snapshot --reference-root .*--typebox-root .*--snapshot-root/);
  assert.match(result.stdout, /build --snapshot-root .*--output-root/);
});

test('build interface has no reference-root input', () => {
  const result = run(['build', '--help']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /--snapshot-root/);
  assert.match(result.stdout, /--output-root/);
  assert.match(result.stdout, /--build-deps-root/);
  assert.doesNotMatch(result.stdout, /--reference-root/);
});

test('typecheck interface pins the accepted snapshot and build dependency root', () => {
  const result = runTypecheck(['--help']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /--snapshot-root/);
  assert.match(result.stdout, /--build-root/);
  assert.match(result.stdout, /--build-deps-root/);
  assert.match(result.stdout, /--output-root/);
  assert.doesNotMatch(result.stdout, /--reference-root/);
});

test('snapshot interface makes pinned inputs explicit', () => {
  const result = run(['snapshot', '--help']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /--reference-root/);
  assert.match(result.stdout, /--typebox-root/);
  assert.match(result.stdout, /--snapshot-root/);
});

test('unknown commands fail closed', () => {
  const result = run(['not-a-command']);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Unknown command/);
});

test('decoded bundle text rejects a real absolute snapshot path string', () => {
  const snapshotPath = '/private/tmp/ecr001-snapshot-case';
  const bundleBytes = new TextEncoder().encode(`// ${snapshotPath}/upstream/packages/agent-core/src/agent-loop.ts`);
  const bundleText = Buffer.from(bundleBytes).toString('utf8');
  assert.throws(() => assertNoPathLeak(bundleText, snapshotPath, 'snapshot'), /snapshot absolute path/);
});

test('prompt patch rejects a nonunique source anchor', () => {
  const anchor = '  runtime?: AgentCoreCompletionRuntimeDeps,\n): Promise<Result<CompactionResult, CompactionError>> {';
  assert.throws(() => applyPromptPatches(`${anchor}\n${anchor}`), /not unique/);
});

test('bundle external check rejects non-Node imports', () => {
  assert.throws(() => assertBuiltinImports(['node:crypto', 'external-sdk']), /Unexpected output external imports/);
});
