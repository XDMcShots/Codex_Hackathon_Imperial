import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { builtinModules } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cloneFixture, createFixtures } from './fixtures.mjs';

const EXPECTED_REFERENCE_HEAD = '2e979cf70a9801755895fe834a52d820a9dd5ca5';
const PACKAGE_EXPORTS = new Map([
  ['@openclaw/llm-core', new Set(['types'])],
  [
    '@openclaw/normalization-core',
    new Set(['number-coercion', 'record-coerce', 'string-coerce', 'string-normalization']),
  ],
]);
const ALLOWED_SOURCE_PREFIXES = [
  'packages/agent-core/src/',
  'packages/ai/src/',
  'packages/llm-core/src/',
  'packages/normalization-core/src/',
];
const moduleFiles = new Map();

function fail(message) {
  throw new Error(message);
}

function parseArgs(argv) {
  let referenceRoot;
  let childProjection = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--reference-root') {
      referenceRoot = argv[index + 1];
      index += 1;
      continue;
    }
    if (arg === '--child-projection') {
      childProjection = true;
      continue;
    }
    fail(`Unknown argument: ${arg}`);
  }
  if (!referenceRoot || referenceRoot.startsWith('-')) {
    fail('Usage: node spike.mjs --reference-root <read-only-reference-worktree>');
  }
  return { referenceRoot, childProjection };
}

function git(referenceRoot, args) {
  const result = spawnSync('git', ['-C', referenceRoot, ...args], {
    encoding: 'utf8',
    env: {},
  });
  if (result.error) {
    fail(`git ${args.join(' ')} failed to start: ${result.error.message}`);
  }
  if (result.status !== 0) {
    fail(`git ${args.join(' ')} failed (${result.status}): ${result.stderr.trim()}`);
  }
  return result.stdout.trim();
}

function isInside(root, candidate) {
  const rel = relative(root, candidate);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

function assertReferenceBaseline(referenceRoot) {
  const root = realpathSync(resolve(referenceRoot));
  const gitRoot = realpathSync(git(root, ['rev-parse', '--show-toplevel']));
  assert.equal(gitRoot, root, 'reference-root must be the actual Git root');
  assert.equal(git(root, ['rev-parse', 'HEAD']), EXPECTED_REFERENCE_HEAD, 'wrong upstream pin');
  const dirty = git(root, [
    'status',
    '--porcelain=v1',
    '--untracked-files=normal',
    '--',
    'packages/agent-core/src',
    'packages/agent-core/package.json',
    'packages/ai/src',
    'packages/ai/package.json',
    'packages/llm-core/src',
    'packages/llm-core/package.json',
    'packages/normalization-core/src',
    'packages/normalization-core/package.json',
  ]);
  assert.equal(dirty, '', `relevant pinned source is dirty:\n${dirty}`);
  return root;
}

function packageExportToSource(referenceRoot, specifier, parentURL) {
  const match = /^(@openclaw\/[^/]+)(?:\/(.+))?$/.exec(specifier);
  if (!match) {
    fail(`Blocked non-workspace package import ${JSON.stringify(specifier)} from ${parentURL}`);
  }
  const [, packageName, subpath] = match;
  const allowedSubpaths = PACKAGE_EXPORTS.get(packageName);
  if (!allowedSubpaths || !subpath || !allowedSubpaths.has(subpath)) {
    fail(`Blocked unapproved workspace export ${JSON.stringify(specifier)} from ${parentURL}`);
  }
  const packageFolder = packageName.slice('@openclaw/'.length);
  const packageRoot = resolve(referenceRoot, 'packages', packageFolder);
  const manifest = JSON.parse(readFileSync(resolve(packageRoot, 'package.json'), 'utf8'));
  const exportEntry = manifest.exports?.[`./${subpath}`];
  const exportedFile = typeof exportEntry === 'string'
    ? exportEntry
    : exportEntry?.import ?? exportEntry?.default;
  if (typeof exportedFile !== 'string' || !exportedFile.startsWith('./dist/')) {
    fail(`No supported source mapping for ${specifier} in pinned package exports`);
  }
  const sourceRelative = exportedFile
    .replace(/^\.\/dist\//, './src/')
    .replace(/\.mjs$/, '.ts');
  if (!sourceRelative.endsWith('.ts')) {
    fail(`Unsupported workspace export target for ${specifier}: ${exportedFile}`);
  }
  const sourceFile = realpathSync(resolve(packageRoot, sourceRelative));
  if (!isInside(referenceRoot, sourceFile)) {
    fail(`Workspace export escapes reference root: ${specifier}`);
  }
  return pathToFileURL(sourceFile).href;
}

function resolveReferenceModule(referenceRoot, specifier, context, nextResolve) {
  if (specifier.startsWith('node:') || builtinModules.includes(specifier)) {
    return nextResolve(specifier, context);
  }
  if (specifier.startsWith('file:')) {
    const target = realpathSync(fileURLToPath(specifier));
    if (!isInside(referenceRoot, target)) {
      fail(`Blocked file URL outside reference root: ${target}`);
    }
    const relativePath = relative(referenceRoot, target).split(sep).join('/');
    if (!ALLOWED_SOURCE_PREFIXES.some((prefix) => relativePath.startsWith(prefix))) {
      fail(`File URL is outside the bounded core closure: ${relativePath}`);
    }
    return { url: pathToFileURL(target).href, shortCircuit: true };
  }
  if (specifier.startsWith('@openclaw/')) {
    return { url: packageExportToSource(referenceRoot, specifier, context.parentURL), shortCircuit: true };
  }
  if (specifier.startsWith('.') || specifier.startsWith('/')) {
    if (!context.parentURL?.startsWith('file:')) {
      fail(`Relative import has no file parent: ${specifier}`);
    }
    const parentPath = fileURLToPath(context.parentURL);
    let target = resolve(dirname(parentPath), specifier);
    if (specifier.endsWith('.js') && !statSyncSafe(target)) {
      const typescriptTarget = `${target.slice(0, -'.js'.length)}.ts`;
      if (statSyncSafe(typescriptTarget)) {
        target = typescriptTarget;
      }
    }
    target = realpathSync(target);
    if (!isInside(referenceRoot, target)) {
      fail(`Relative import escapes reference root: ${specifier} from ${context.parentURL}`);
    }
    const relativePath = relative(referenceRoot, target).split(sep).join('/');
    if (!ALLOWED_SOURCE_PREFIXES.some((prefix) => relativePath.startsWith(prefix))) {
      fail(`Relative import is outside the bounded core closure: ${relativePath}`);
    }
    return { url: pathToFileURL(target).href, shortCircuit: true };
  }
  fail(`Blocked external import ${JSON.stringify(specifier)} from ${context.parentURL}`);
}

function statSyncSafe(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function installReferenceHooks(referenceRoot) {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      return resolveReferenceModule(referenceRoot, specifier, context, nextResolve);
    },
    load(url, context, nextLoad) {
      if (!url.startsWith('file:')) {
        return nextLoad(url, context);
      }
      const filename = realpathSync(fileURLToPath(url));
      if (!isInside(referenceRoot, filename)) {
        fail(`Blocked module load outside reference root: ${filename}`);
      }
      if (extname(filename) !== '.ts') {
        return nextLoad(url, context);
      }
      const source = readFileSync(filename, 'utf8');
      const relativePath = relative(referenceRoot, filename).split(sep).join('/');
      moduleFiles.set(relativePath, createHash('sha256').update(source).digest('hex'));
      return {
        format: 'module',
        source: stripTypeScriptTypes(source, { mode: 'strip' }),
        shortCircuit: true,
      };
    },
  });
}

function admitCheckpoint(checkpoint, current, entries) {
  if (checkpoint.scopeId !== current.scopeId) {
    return { accepted: false, reason: 'scope_mismatch' };
  }
  if (checkpoint.epoch !== current.epoch) {
    return { accepted: false, reason: 'epoch_mismatch' };
  }
  if (checkpoint.eligibilityRevision !== current.eligibilityRevision) {
    return { accepted: false, reason: 'eligibility_revision_mismatch' };
  }

  const triggers = entries.filter((entry) => entry.id === current.triggerId);
  if (triggers.length !== 1 || triggers[0].type !== 'message' || triggers[0].message.role !== 'user') {
    return { accepted: false, reason: 'current_trigger_missing_or_ambiguous' };
  }
  const trigger = triggers[0];
  if (trigger.seq > current.readThroughSeq) {
    return { accepted: false, reason: 'current_trigger_after_read_watermark' };
  }
  if (checkpoint.throughSeq >= trigger.seq) {
    return { accepted: false, reason: 'checkpoint_covers_current_trigger' };
  }

  const firstKept = entries.find((entry) => entry.id === checkpoint.firstKeptEntryId);
  if (
    !checkpoint.firstKeptEntryId ||
    firstKept?.type !== 'message' ||
    firstKept.seq <= checkpoint.throughSeq ||
    firstKept.seq > trigger.seq
  ) {
    return { accepted: false, reason: 'invalid_retained_boundary' };
  }
  return {
    accepted: true,
    checkpointId: checkpoint.id,
    triggerSeq: trigger.seq,
    firstKeptSeq: firstKept.seq,
    readThroughSeq: current.readThroughSeq,
  };
}

async function runCasDemonstration(baseRevision) {
  let checkpointRevision = baseRevision;
  const readRevision = () => checkpointRevision;
  const commitCandidate = (candidate) => {
    if (candidate.baseRevision !== checkpointRevision) {
      return false;
    }
    checkpointRevision += 1;
    return true;
  };

  const candidateA = { id: 'candidate-a', baseRevision: readRevision() };
  const candidateB = { id: 'candidate-b', baseRevision: readRevision() };
  assert.equal(candidateA.baseRevision, baseRevision);
  assert.equal(candidateB.baseRevision, baseRevision);

  const outcomes = await Promise.all([
    Promise.resolve().then(() => commitCandidate(candidateA)),
    Promise.resolve().then(() => commitCandidate(candidateB)),
  ]);
  assert.equal(outcomes.filter(Boolean).length, 1);
  assert.equal(checkpointRevision, baseRevision + 1);
  return {
    observedBaseRevision: baseRevision,
    acceptedCandidate: outcomes[0] ? candidateA.id : candidateB.id,
    rejectedCandidate: outcomes[0] ? candidateB.id : candidateA.id,
    finalRevision: checkpointRevision,
  };
}

async function main() {
  const { referenceRoot: requestedReferenceRoot, childProjection } = parseArgs(process.argv.slice(2));
  const referenceRoot = assertReferenceBaseline(requestedReferenceRoot);
  installReferenceHooks(referenceRoot);
  const sessionModule = await import(
    pathToFileURL(resolve(referenceRoot, 'packages/agent-core/src/harness/session/session.ts')).href
  );
  assert.equal(typeof sessionModule.buildSessionContext, 'function');

  if (childProjection) {
    const entries = JSON.parse(readFileSync(0, 'utf8'));
    console.log(JSON.stringify({ projection: sessionModule.buildSessionContext(entries) }, null, 2));
    return;
  }

  const fixtures = createFixtures();
  const uncompressedBefore = cloneFixture(fixtures.uncompressed);
  const uncompressed = sessionModule.buildSessionContext(fixtures.uncompressed);
  assert.deepEqual(uncompressed.messages, fixtures.uncompressed.map((entry) => entry.message));
  assert.deepEqual(
    uncompressed.messages.map((message) => message.role),
    ['user', 'assistant', 'user'],
  );
  assert.equal(uncompressed.messages[0].content, 'Give me two approaches.');
  assert.equal(uncompressed.messages[2].content, 'Use the second approach.');
  assert.deepEqual(uncompressed.model, { provider: 'openai', modelId: 'synthetic-model' });
  assert.deepEqual(fixtures.uncompressed, uncompressedBefore, 'projection must not mutate entries');

  const compactedBefore = cloneFixture(fixtures.compacted);
  const compacted = sessionModule.buildSessionContext(fixtures.compacted);
  assert.deepEqual(
    compacted.messages.map((message) => message.role),
    ['compactionSummary', 'assistant', 'toolResult', 'user', 'user'],
  );
  assert.equal(compacted.messages[0].summary, 'SUMMARY_SENTINEL: old fictional history summary.');
  assert.equal(compacted.messages[1].content[0].type, 'toolCall');
  assert.equal(compacted.messages[1].content[0].id, 'synthetic-search-call-1');
  assert.equal(compacted.messages[2].toolCallId, 'synthetic-search-call-1');
  assert.equal(compacted.messages[1].role, 'assistant');
  assert.equal(compacted.messages[1].stopReason, 'toolUse');
  assert.equal(compacted.messages[2].role, 'toolResult');
  assert.equal(compacted.messages[3].content, 'Current shared trigger.');
  assert.equal(compacted.messages[4].content, 'Later human entry within the read watermark.');
  assert.equal(compacted.messages[3].__openclaw.senderId, 'participant-b');
  assert.equal(compacted.messages[4].__openclaw.senderId, 'participant-a');
  assert.equal(
    compacted.messages.filter(
      (message) => message.role === 'user' && message.content === 'Current shared trigger.',
    ).length,
    1,
  );
  assert.equal(
    compacted.messages.some((message) => JSON.stringify(message).includes('DISPLAY_ONLY_SENTINEL')),
    false,
  );
  assert.equal(
    compacted.messages.some((message) => JSON.stringify(message).includes('Old fictional assistant response.')),
    false,
  );
  assert.deepEqual(fixtures.compacted, compactedBefore, 'projection must not mutate entries');

  const restart = spawnSync(
    process.execPath,
    [fileURLToPath(import.meta.url), '--reference-root', referenceRoot, '--child-projection'],
    {
      input: JSON.stringify(fixtures.compacted),
      encoding: 'utf8',
      env: {},
      timeout: 30_000,
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  assert.equal(restart.error, undefined, `restart child failed to start: ${restart.error?.message}`);
  assert.equal(restart.status, 0, `restart child exited ${restart.status}: ${restart.stderr.trim()}`);
  const restarted = JSON.parse(restart.stdout);
  assert.deepEqual(restarted.projection, compacted, 'serialized fixture must rebuild identical projection');

  const personalBefore = cloneFixture(fixtures.personalScope);
  const personalFirst = sessionModule.buildSessionContext(fixtures.personalScope);
  const sharedProjection = sessionModule.buildSessionContext(fixtures.sharedScope);
  const personalAfter = sessionModule.buildSessionContext(fixtures.personalScope);
  assert.deepEqual(personalAfter, personalFirst, 'scope interleave must not leak module state');
  assert.deepEqual(fixtures.personalScope, personalBefore, 'scope projection must not mutate entries');
  assert.equal(personalFirst.messages[0].__openclaw.senderId, 'participant-a');
  assert.deepEqual(
    sharedProjection.messages.map((message) => message.__openclaw.senderId),
    ['participant-a', 'participant-b', 'participant-b'],
  );
  assert.equal(
    personalFirst.messages.some((message) => JSON.stringify(message).includes('Shared statement')),
    false,
  );
  assert.equal(
    sharedProjection.messages.some((message) => JSON.stringify(message).includes('Personal-only')),
    false,
  );

  const { checkpoint, currentScope, withdrawnCheckpoint } = fixtures.appBoundary;
  const admitted = admitCheckpoint(checkpoint, currentScope, fixtures.compacted);
  assert.deepEqual(admitted, {
    accepted: true,
    checkpointId: 'shared-checkpoint-7',
    triggerSeq: 10,
    firstKeptSeq: 6,
    readThroughSeq: 11,
  });
  const triggerStartsRetainedTail = admitCheckpoint(
    { ...checkpoint, throughSeq: 9, firstKeptEntryId: 'shared-trigger-b' },
    currentScope,
    fixtures.compacted,
  );
  assert.deepEqual(triggerStartsRetainedTail, {
    accepted: true,
    checkpointId: 'shared-checkpoint-7',
    triggerSeq: 10,
    firstKeptSeq: 10,
    readThroughSeq: 11,
  });

  const rejected = [
    [
      'missing firstKeptEntryId',
      { ...checkpoint, firstKeptEntryId: undefined },
      currentScope,
      fixtures.compacted,
      'invalid_retained_boundary',
    ],
    [
      'unknown firstKeptEntryId',
      { ...checkpoint, firstKeptEntryId: 'absent-entry' },
      currentScope,
      fixtures.compacted,
      'invalid_retained_boundary',
    ],
    [
      'firstKeptEntryId after trigger',
      { ...checkpoint, firstKeptEntryId: 'shared-after-trigger-a' },
      currentScope,
      fixtures.compacted,
      'invalid_retained_boundary',
    ],
    [
      'checkpoint covers trigger',
      { ...checkpoint, throughSeq: 10 },
      currentScope,
      fixtures.compacted,
      'checkpoint_covers_current_trigger',
    ],
    [
      'scope changed',
      checkpoint,
      { ...currentScope, scopeId: 'another-thread' },
      fixtures.compacted,
      'scope_mismatch',
    ],
    [
      'epoch changed',
      checkpoint,
      { ...currentScope, epoch: 5 },
      fixtures.compacted,
      'epoch_mismatch',
    ],
    [
      'eligibility revision changed',
      checkpoint,
      { ...currentScope, eligibilityRevision: 'eligible-sources-v4' },
      fixtures.compacted,
      'eligibility_revision_mismatch',
    ],
  ];
  for (const [label, candidate, current, entries, reason] of rejected) {
    assert.deepEqual(admitCheckpoint(candidate, current, entries), { accepted: false, reason }, label);
  }

  const withdrawnScope = {
    ...currentScope,
    epoch: currentScope.epoch + 1,
    eligibilityRevision: 'eligible-sources-v4',
    readThroughSeq: 8,
    triggerId: 'post-withdrawal-trigger-8',
  };
  assert.deepEqual(
    admitCheckpoint(withdrawnCheckpoint, currentScope, fixtures.compacted),
    {
      accepted: true,
      checkpointId: 'shared-checkpoint-7',
      triggerSeq: 10,
      firstKeptSeq: 6,
      readThroughSeq: 11,
    },
    'checkpoint must be admitted before withdrawal changes eligibility',
  );
  assert.deepEqual(
    admitCheckpoint(withdrawnCheckpoint, withdrawnScope, fixtures.postWithdrawalRaw),
    { accepted: false, reason: 'epoch_mismatch' },
    'withdrawal epoch must invalidate the old checkpoint',
  );
  const postWithdrawal = sessionModule.buildSessionContext(fixtures.postWithdrawalRaw);
  assert.deepEqual(
    postWithdrawal.messages,
    fixtures.postWithdrawalRaw.map((entry) => entry.message),
    'rebuild must use remaining eligible raw source',
  );
  assert.equal(
    postWithdrawal.messages.some((message) => JSON.stringify(message).includes('WITHDRAWN_CHECKPOINT_SENTINEL')),
    false,
  );
  assert.equal(
    postWithdrawal.messages.some((message) => JSON.stringify(message).includes('SUMMARY_SENTINEL')),
    false,
  );
  const cas = await runCasDemonstration(checkpoint.revision);

  console.log(JSON.stringify({
    ok: true,
    referenceHead: EXPECTED_REFERENCE_HEAD,
    projections: { uncompressed, compacted, personal: personalFirst, shared: sharedProjection, postWithdrawal },
    restart: {
      projectionDeepEqual: true,
      serializedInputBytes: Buffer.byteLength(JSON.stringify(fixtures.compacted)),
    },
    appBoundary: {
      admitted,
      triggerStartsRetainedTail,
      rejected: rejected.map(([label]) => label),
      cas,
    },
    loadedSources: [...moduleFiles.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([path, sha256]) => ({ path, sha256 })),
  }, null, 2));
}

await main();
