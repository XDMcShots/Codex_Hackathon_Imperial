import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { builtinModules, createRequire } from 'node:module';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const EXPECTED_REFERENCE_HEAD = '2e979cf70a9801755895fe834a52d820a9dd5ca5';
const EXPECTED_TYPEBOX_INTEGRITY =
  'sha512-u3nyf7ZciAv1GOijVpI0TDt9At5wmEi7lSHSlRrnjuThv1DcB7fgGBqqrz+fGZ54jAfTpOOX0JXwxSIg3pnxQA==';
const EXPECTED_TYPEBOX_VERSION = '1.4.3';
const EXPECTED_TYPESCRIPT_VERSION = '5.9.3';
const EXPECTED_BUILD_TYPESCRIPT_VERSION = '7.1.0-dev.20261028.1';
const EXPECTED_ESBUILD_VERSION = '0.28.1';
const WP01_BUILDER = 'scripts/evaluation/ecr001-wp01/runtime-bundle.mjs';
const COMPILER_SIDECARS = [
  {
    source: 'standalone-runtime-profile.d.mts',
    path: 'upstream/standalone-runtime-profile.d.mts',
    reason: 'TypeScript resolves the relative standalone-runtime-profile.mjs import through its declaration sidecar.',
  },
];
const TYPE_CLOSURE_ENTRIES = [
  'packages/agent-core/src/agent-loop.ts',
  'packages/agent-core/src/harness/compaction/compaction.ts',
  'packages/agent-core/src/harness/session/session.ts',
  'packages/agent-core/src/harness/messages.ts',
  'packages/llm-core/src/utils/event-stream.ts',
];
const ENTRY_EXPORTS = [
  ['runAgentLoop', 'packages/agent-core/src/agent-loop.ts'],
  ['prepareCompaction', 'packages/agent-core/src/harness/compaction/compaction.ts'],
  ['compact', 'packages/agent-core/src/harness/compaction/compaction.ts'],
  ['generateSummary', 'packages/agent-core/src/harness/compaction/compaction.ts'],
  ['buildSessionContext', 'packages/agent-core/src/harness/session/session.ts'],
  ['convertToLlm', 'packages/agent-core/src/harness/messages.ts'],
  ['createAssistantMessageEventStream', 'packages/llm-core/src/utils/event-stream.ts'],
  ['serializeConversation', 'packages/agent-core/src/harness/compaction/compaction.ts'],
];
const FACADE_LEAVES = {
  '@openclaw/ai/internal/runtime': {
    isContextOverflow: 'packages/ai/src/utils/overflow.ts',
  },
  '@openclaw/ai/internal/shared': {
    prepareSystemPrompt: 'packages/ai/src/utils/system-prompt-cache-boundary.ts',
  },
  '@openclaw/ai/transports': {
    createEmptyTransportUsage: 'packages/ai/src/transports/transport-stream-shared.ts',
    replaceCompactionReplayOwnerContent: 'packages/ai/src/transports/provider-compaction-replay.ts',
    resolveCompletionTokenReservation: 'packages/ai/src/transports/anthropic-transport-options.ts',
  },
  '@openclaw/ai/diagnostics': {
    isResponsesOutputLimitToolCallError: 'packages/ai/src/providers/openai-responses-terminal-usage.ts',
  },
};
const PROMPT_SEAM_PATCHES = [
  {
    label: 'compact optional final parameter',
    before: '  runtime?: AgentCoreCompletionRuntimeDeps,\n): Promise<Result<CompactionResult, CompactionError>> {',
    after: '  runtime?: AgentCoreCompletionRuntimeDeps,\n  summaryPrompts?: { history: CompactionSummaryPrompt; turnPrefix: CompactionSummaryPrompt },\n): Promise<Result<CompactionResult, CompactionError>> {',
  },
  {
    label: 'history prompt forwarding',
    before: '? await summarize(messagesToSummarize, previousSummary)',
    after: '? await summarize(messagesToSummarize, previousSummary, summaryPrompts?.history)',
  },
  {
    label: 'turn-prefix prompt forwarding',
    before: 'await summarize(turnPrefixMessages, undefined, {\n      kind: "turn-prefix",\n    });',
    after: 'await summarize(turnPrefixMessages, undefined, summaryPrompts?.turnPrefix ?? {\n      kind: "turn-prefix",\n    });',
  },
];

const scriptPath = fileURLToPath(import.meta.url);
const scriptDir = dirname(scriptPath);
const repoRoot = realpathSync(resolve(scriptDir, '../../..'));
const requireFromScript = createRequire(scriptPath);
let esbuild;
let ts;

function loadSnapshotParser() {
  ts = requireFromScript('typescript');
  assert.equal(ts.version, EXPECTED_TYPESCRIPT_VERSION, 'Unexpected snapshot AST parser version');
  return ts;
}

export function loadBuildTools(buildDepsRootArg) {
  const buildDepsRoot = realpathSync(resolve(buildDepsRootArg));
  const metadataDir = resolve(scriptDir, 'build-dependencies');
  const packagePath = resolve(metadataDir, 'package.json');
  const lockPath = resolve(metadataDir, 'package-lock.json');
  const packageBytes = readFileSync(packagePath);
  const lockBytes = readFileSync(lockPath);
  assert.deepEqual(readFileSync(resolve(buildDepsRoot, 'package.json')), packageBytes, 'Build deps package.json differs from pinned metadata');
  assert.deepEqual(readFileSync(resolve(buildDepsRoot, 'package-lock.json')), lockBytes, 'Build deps package-lock differs from pinned metadata');

  const packageManifest = JSON.parse(packageBytes.toString('utf8'));
  const lockManifest = JSON.parse(lockBytes.toString('utf8'));
  assert.equal(lockManifest.lockfileVersion, 3, 'Unexpected build deps lockfile version');
  assert.deepEqual(lockManifest.packages?.['']?.dependencies, packageManifest.dependencies, 'Build deps lock root does not match package metadata');
  assert.equal(packageManifest.dependencies?.typescript, EXPECTED_BUILD_TYPESCRIPT_VERSION);
  assert.equal(packageManifest.dependencies?.esbuild, EXPECTED_ESBUILD_VERSION);

  for (const [name, expectedVersion] of Object.entries(packageManifest.dependencies ?? {})) {
    const installedManifest = JSON.parse(readFileSync(resolve(buildDepsRoot, 'node_modules', ...name.split('/'), 'package.json'), 'utf8'));
    assert.equal(installedManifest.version, expectedVersion, `Build dependency version mismatch: ${name}`);
    assert.equal(lockManifest.packages?.[`node_modules/${name}`]?.version, expectedVersion, `Build lock version mismatch: ${name}`);
  }

  const requireFromBuildDeps = createRequire(resolve(buildDepsRoot, 'package.json'));
  esbuild = requireFromBuildDeps('esbuild');
  ts = requireFromBuildDeps('typescript');
  assert.equal(esbuild.version, EXPECTED_ESBUILD_VERSION, 'Unexpected esbuild version');
  assert.equal(ts.version, EXPECTED_BUILD_TYPESCRIPT_VERSION, 'Unexpected build compiler version');
  return {
    root: buildDepsRoot,
    compiler: ts,
    esbuild,
    packageJsonSha256: sha256(packageBytes),
    packageLockSha256: sha256(lockBytes),
    packageName: packageManifest.name,
    dependencies: packageManifest.dependencies,
  };
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function sha256File(path) {
  return sha256(readFileSync(path));
}

function sha512Integrity(path) {
  return `sha512-${createHash('sha512').update(readFileSync(path)).digest('base64')}`;
}

function jsonBytes(value) {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
}

function writeJson(path, value) {
  writeFileSync(path, jsonBytes(value));
}

function isInside(root, candidate) {
  const rel = relative(root, candidate);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

function toPosix(path) {
  return path.split(sep).join('/');
}

function git(root, args) {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', env: {} });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

function parseOptions(argv, allowed) {
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    assert.ok(allowed.has(key), `Unknown option: ${key}`);
    const value = argv[index + 1];
    assert.ok(value && !value.startsWith('--'), `Missing value for ${key}`);
    values[key] = value;
    index += 1;
  }
  return values;
}

function mkdirNewDirectory(path, label) {
  const absolute = resolve(path);
  assert.equal(existsSync(absolute), false, `${label} already exists; refusing to overwrite: ${absolute}`);
  mkdirSync(dirname(absolute), { recursive: true });
  mkdirSync(absolute);
  return realpathSync(absolute);
}

function walkFiles(root) {
  const absoluteRoot = realpathSync(root);
  const found = [];
  function visit(directory) {
    for (const item of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const absolute = join(directory, item.name);
      const info = lstatSync(absolute);
      assert.equal(info.isSymbolicLink(), false, `Symlink is not allowed in pinned input: ${absolute}`);
      if (info.isDirectory()) visit(absolute);
      else if (info.isFile()) found.push(toPosix(relative(absoluteRoot, absolute)));
      else assert.fail(`Unsupported file type in pinned input: ${absolute}`);
    }
  }
  visit(absoluteRoot);
  return found.toSorted();
}

function copyPinnedFile(sourceRoot, sourceRelative, destinationRoot, destinationRelative) {
  const source = realpathSync(resolve(sourceRoot, sourceRelative));
  assert.ok(isInside(sourceRoot, source), `Input escapes pinned root: ${sourceRelative}`);
  assert.equal(lstatSync(source).isSymbolicLink(), false, `Symlink source is not allowed: ${sourceRelative}`);
  const destination = resolve(destinationRoot, destinationRelative);
  assert.ok(isInside(destinationRoot, destination), `Snapshot path escapes root: ${destinationRelative}`);
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(source, destination);
  return destination;
}

function copyDirectory(sourceRoot, destinationRoot, destinationRelative) {
  const source = realpathSync(sourceRoot);
  const destination = resolve(destinationRoot, destinationRelative);
  mkdirSync(destination, { recursive: true });
  for (const relativePath of walkFiles(source)) {
    copyPinnedFile(source, relativePath, destinationRoot, `${destinationRelative}/${relativePath}`);
  }
}

function assertReference(referenceRoot) {
  assert.equal(git(referenceRoot, ['rev-parse', '--show-toplevel']), referenceRoot);
  assert.equal(git(referenceRoot, ['rev-parse', 'HEAD']), EXPECTED_REFERENCE_HEAD, 'Wrong pinned OpenClaw HEAD');
  const dirty = git(referenceRoot, [
    'status', '--porcelain=v1', '--untracked-files=normal', '--',
    'packages/', 'standalone-runtime-profile.mjs', 'pnpm-lock.yaml',
    'standalone-runtime-profile.d.mts',
    'tsdown.config.ts', 'tsdown.ai.config.ts', 'scripts/lib/workspace-package-entries.mts',
  ]);
  assert.equal(dirty, '', `Pinned source or mapping is dirty:\n${dirty}`);
}

export function resolveWorkspaceExport(root, specifier, mode) {
  const match = /^@openclaw\/([^/]+)(?:\/(.*))?$/.exec(specifier);
  assert.ok(match, `Malformed workspace import: ${specifier}`);
  const [, packageName, subpath = ''] = match;
  const upstreamRoot = existsSync(resolve(root, 'upstream', 'packages'))
    ? resolve(root, 'upstream')
    : root;
  const packageRoot = resolve(upstreamRoot, 'packages', packageName);
  const manifest = JSON.parse(readFileSync(resolve(packageRoot, 'package.json'), 'utf8'));
  const exportKey = subpath ? `./${subpath}` : '.';
  let item = manifest.exports?.[exportKey];
  if (item === undefined) {
    const pattern = Object.entries(manifest.exports ?? {}).find(([key]) => {
      const star = key.indexOf('*');
      return star >= 0 && exportKey.startsWith(key.slice(0, star)) && exportKey.endsWith(key.slice(star + 1));
    });
    if (pattern) {
      const [key, value] = pattern;
      const star = key.indexOf('*');
      const replacement = exportKey.slice(star, exportKey.length - (key.length - star - 1));
      item = typeof value === 'string'
        ? value.replaceAll('*', replacement)
        : Object.fromEntries(Object.entries(value).map(([condition, target]) => [
            condition,
            typeof target === 'string' ? target.replaceAll('*', replacement) : target,
          ]));
    }
  }
  const target = typeof item === 'string'
    ? item
    : mode === 'types'
      ? item?.types ?? item?.import ?? item?.default
      : item?.import ?? item?.default;
  assert.ok(typeof target === 'string' && target.startsWith('./dist/'), `Unsupported ${mode} workspace export ${specifier}`);
  let source = target.replace(/^\.\/dist\//, 'src/');
  if (mode === 'types') source = source.replace(/\.d\.(?:mts|cts|ts)$/i, '.ts');
  source = source.replace(/\.(?:mjs|cjs|js)$/i, '.ts');
  if (packageName === 'ai' && ['diagnostics', 'event-stream'].includes(subpath)) {
    source = `src/utils/${subpath}.ts`;
  }
  const path = realpathSync(resolve(packageRoot, source));
  assert.ok(isInside(root, path), `Workspace source escapes root: ${specifier}`);
  return path;
}

function resolveRelativeSource(root, parentPath, specifier) {
  let requested = resolve(dirname(parentPath), specifier);
  const candidates = [requested];
  if (/\.(?:mjs|cjs|js)$/i.test(requested)) {
    requested = requested.replace(/\.(?:mjs|cjs|js)$/i, '');
    candidates.push(`${requested}.ts`, `${requested}.tsx`, `${requested}.mts`, `${requested}.cts`);
  } else if (!/\.[^/]+$/.test(requested)) {
    candidates.push(`${requested}.ts`, `${requested}.tsx`, `${requested}.mts`, `${requested}.cts`);
  }
  candidates.push(join(requested, 'index.ts'), join(requested, 'index.mts'));
  const resolved = candidates.find((candidate) => {
    try {
      return lstatSync(candidate).isFile();
    } catch {
      return false;
    }
  });
  if (!resolved) return undefined;
  const real = realpathSync(resolved);
  assert.ok(isInside(root, real), `Relative source escapes reference root: ${specifier} from ${parentPath}`);
  return real;
}

export function sourceSpecifiers(tsModule, tsSource) {
  const found = new Set();
  function visit(node) {
    if ((tsModule.isImportDeclaration(node) || tsModule.isExportDeclaration(node)) &&
        node.moduleSpecifier && tsModule.isStringLiteral(node.moduleSpecifier)) {
      found.add(node.moduleSpecifier.text);
    }
    if (tsModule.isImportTypeNode(node) && tsModule.isLiteralTypeNode(node.argument) && tsModule.isStringLiteral(node.argument.literal)) {
      found.add(node.argument.literal.text);
    }
    if (tsModule.isCallExpression(node) && node.arguments.length === 1 && tsModule.isStringLiteral(node.arguments[0]) &&
        (node.expression.kind === tsModule.SyntaxKind.ImportKeyword || node.expression.getText(tsSource) === 'require')) {
      found.add(node.arguments[0].text);
    }
    if (tsModule.isImportEqualsDeclaration(node) && tsModule.isExternalModuleReference(node.moduleReference) &&
        node.moduleReference.expression && tsModule.isStringLiteral(node.moduleReference.expression)) {
      found.add(node.moduleReference.expression.text);
    }
    tsModule.forEachChild(node, visit);
  }
  visit(tsSource);
  return [...found].toSorted();
}

function collectTypeClosure(referenceRoot) {
  loadSnapshotParser();
  assert.equal(ts.version, EXPECTED_TYPESCRIPT_VERSION, 'Unexpected TypeScript import parser version');
  const seen = new Set();
  const external = new Set();
  const unresolved = new Set();
  function walk(path) {
    const absolute = realpathSync(resolve(referenceRoot, path));
    assert.ok(isInside(referenceRoot, absolute), `Type source escapes reference root: ${path}`);
    if (seen.has(absolute)) return;
    seen.add(absolute);
    const source = readFileSync(absolute, 'utf8');
    const scriptKind = /\.mjs$/i.test(absolute) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
    const parsed = ts.createSourceFile(absolute, source, ts.ScriptTarget.Latest, true, scriptKind);
    for (const specifier of sourceSpecifiers(ts, parsed)) {
      let target;
      if (specifier.startsWith('.') || specifier.startsWith('/')) {
        target = resolveRelativeSource(referenceRoot, absolute, specifier);
        if (!target) unresolved.add(`${toPosix(relative(referenceRoot, absolute))} -> ${specifier}`);
      } else if (specifier.startsWith('@openclaw/')) {
        try {
          target = resolveWorkspaceExport(referenceRoot, specifier, 'types');
        } catch (error) {
          unresolved.add(`${toPosix(relative(referenceRoot, absolute))} -> ${specifier} (${error.message})`);
        }
      } else {
        external.add(specifier);
      }
      if (target) walk(toPosix(relative(referenceRoot, target)));
    }
  }
  for (const entry of TYPE_CLOSURE_ENTRIES) walk(entry);
  const sourceFiles = [...seen].map((absolute) => toPosix(relative(referenceRoot, absolute))).toSorted();
  const records = sourceFiles.map((path) => ({ path, sha256: sha256File(resolve(referenceRoot, path)) }));
  return {
    algorithm: 'TypeScript AST import/export/import-type traversal; workspace exports resolve through types first',
    typescriptVersion: ts.version,
    entries: TYPE_CLOSURE_ENTRIES,
    sourceFiles: records,
    externalImports: [...external].toSorted(),
    unresolved: [...unresolved].toSorted(),
  };
}

function verifyTypeboxTree(typeboxPackageRoot, tarballPath, expectedIntegrity) {
  assert.equal(sha512Integrity(tarballPath), expectedIntegrity, 'TypeBox tarball differs from pinned lock integrity');
  const extractedRoot = mkdirNewDirectory(join(mkdtempSync(join(tmpdir(), 'ecr001-wp02-typebox-verify-')), 'fresh'), 'TypeBox extraction directory');
  const extracted = spawnSync('tar', [
    '-xzf', tarballPath, '-C', extractedRoot, '--no-same-owner', '--no-same-permissions',
  ], { encoding: 'utf8', env: {} });
  if (extracted.error) throw extracted.error;
  assert.equal(extracted.status, 0, `Could not inspect TypeBox tarball: ${extracted.stderr.trim()}`);
  const freshPackageRoot = resolve(extractedRoot, 'package');
  assert.ok(existsSync(freshPackageRoot), 'TypeBox tarball has no package/ directory');
  const packaged = walkFiles(typeboxPackageRoot);
  const fresh = walkFiles(freshPackageRoot);
  assert.deepEqual(packaged, fresh, 'TypeBox extracted file list differs from pinned tarball');
  for (const path of packaged) {
    assert.deepEqual(
      readFileSync(resolve(typeboxPackageRoot, path)),
      readFileSync(resolve(freshPackageRoot, path)),
      `TypeBox extracted file differs from pinned tarball: ${path}`,
    );
  }
  return { files: packaged.length, bytes: packaged.reduce((sum, path) => sum + lstatSync(resolve(typeboxPackageRoot, path)).size, 0) };
}

function verifyTypeboxLock(lockPath, packageRoot, tarballPath) {
  const packageManifest = JSON.parse(readFileSync(resolve(packageRoot, 'package.json'), 'utf8'));
  assert.equal(packageManifest.name, 'typebox');
  assert.equal(packageManifest.version, EXPECTED_TYPEBOX_VERSION);
  assert.equal(packageManifest.license, 'MIT');
  assert.deepEqual(packageManifest.dependencies ?? {}, {}, 'TypeBox package must have no runtime dependencies');
  const lockText = readFileSync(lockPath, 'utf8');
  const lockEntry = /^  typebox@1\.4\.3:\s*\n\s+resolution: \{integrity: ([^}]+)\}/m.exec(lockText);
  assert.ok(lockEntry, 'Pinned lock has no TypeBox 1.4.3 integrity');
  assert.equal(lockEntry[1], EXPECTED_TYPEBOX_INTEGRITY);
  assert.equal(sha512Integrity(tarballPath), lockEntry[1], 'TypeBox tarball does not match pinned lock integrity');
  return { version: packageManifest.version, integrity: lockEntry[1] };
}

function collectLicenses(referenceRoot, typeboxRoot, packageNames) {
  const files = [];
  const addFrom = (base, sourcePrefix, destinationPrefix) => {
    for (const name of readdirSync(base).toSorted()) {
      if (!/^(?:LICENSE|NOTICE|COPYING)(?:[._-].*)?$/i.test(name)) continue;
      const full = resolve(base, name);
      if (!lstatSync(full).isFile()) continue;
      files.push({
        sourcePath: toPosix(join(sourcePrefix, name)),
        snapshotPath: toPosix(join(destinationPrefix, name)),
        sourceRoot: base,
        sourceName: name,
      });
    }
  };
  addFrom(referenceRoot, '.', 'licenses/openclaw');
  for (const packageName of packageNames) {
    const base = resolve(referenceRoot, 'packages', packageName);
    if (existsSync(base)) addFrom(base, `packages/${packageName}`, `licenses/openclaw/packages/${packageName}`);
  }
  addFrom(typeboxRoot, 'typebox/package', 'licenses/typebox');
  return files.toSorted((a, b) => a.snapshotPath.localeCompare(b.snapshotPath));
}

function makeRecipe() {
  return {
    formatVersion: 1,
    upstreamHead: EXPECTED_REFERENCE_HEAD,
    entries: ENTRY_EXPORTS.map(([name, source]) => ({ name, source })),
    facades: FACADE_LEAVES,
    promptSeamPatches: PROMPT_SEAM_PATCHES,
    typeClosureEntries: TYPE_CLOSURE_ENTRIES,
    typebox: { version: EXPECTED_TYPEBOX_VERSION, integrity: EXPECTED_TYPEBOX_INTEGRITY },
    expectedEsbuildVersion: EXPECTED_ESBUILD_VERSION,
  };
}

function runtimeSourcePath(snapshotRoot, source) {
  if (source.startsWith('upstream/')) return resolve(snapshotRoot, source);
  if (source.startsWith('typebox/')) return resolve(snapshotRoot, 'typebox/package', source.slice('typebox/'.length));
  assert.fail(`Runtime source is outside snapshot namespaces: ${source}`);
}

function runWp01Inventory(referenceRoot, typeboxRoot, taskTemp) {
  const builder = resolve(repoRoot, WP01_BUILDER);
  const result = spawnSync(process.execPath, [
    builder,
    '--reference-root', referenceRoot,
    '--typebox-root', typeboxRoot,
    '--prompt-seam',
  ], { encoding: 'utf8', env: { TMPDIR: taskTemp }, maxBuffer: 10 * 1024 * 1024 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `WP01 pinned closure smoke failed:\n${result.stderr}`);
  const output = JSON.parse(result.stdout);
  assert.equal(output.ok, true);
  assert.equal(output.referenceHead, EXPECTED_REFERENCE_HEAD);
  assert.equal(output.esbuildVersion, EXPECTED_ESBUILD_VERSION);
  assert.equal(output.promptSeam?.exactMatches, 3);
  assert.equal(output.typebox?.typeboxVersion, EXPECTED_TYPEBOX_VERSION);
  assert.equal(output.typebox?.typeboxIntegrity, EXPECTED_TYPEBOX_INTEGRITY);
  const manifestPath = realpathSync(output.sourceHashManifest.path);
  assert.ok(isInside(taskTemp, manifestPath), 'WP01 source manifest escaped task temp directory');
  const bytes = readFileSync(manifestPath);
  assert.equal(sha256(bytes), output.sourceHashManifest.sha256, 'WP01 source manifest hash mismatch');
  const manifest = JSON.parse(bytes.toString('utf8'));
  return {
    runtimeBundleSha256: output.bundleSha256,
    esbuildVersion: output.esbuildVersion,
    runtimeSourceManifestSha256: output.sourceHashManifest.sha256,
    promptSeam: output.promptSeam,
    sourceManifest: manifest,
  };
}

function prepareSnapshot(referenceRootArg, typeboxRootArg, snapshotRootArg) {
  loadSnapshotParser();
  assert.equal(ts.version, EXPECTED_TYPESCRIPT_VERSION, 'Unexpected TypeScript import parser version');
  const referenceRoot = realpathSync(resolve(referenceRootArg));
  const typeboxRoot = realpathSync(resolve(typeboxRootArg));
  assertReference(referenceRoot);
  const typeboxTarball = realpathSync(resolve(typeboxRoot, '..', 'typebox-1.4.3.tgz'));
  const typebox = verifyTypeboxLock(resolve(referenceRoot, 'pnpm-lock.yaml'), typeboxRoot, typeboxTarball);
  const typeboxTree = verifyTypeboxTree(typeboxRoot, typeboxTarball, typebox.integrity);
  const taskTemp = realpathSync(mkdirNewDirectory(join(mkdtempSync(join(tmpdir(), 'ecr001-wp02-snapshot-')), 'task'), 'WP02 task temp'));
  const runtimeEvidence = runWp01Inventory(referenceRoot, typeboxRoot, taskTemp);
  const typeClosure = collectTypeClosure(referenceRoot);
  assert.deepEqual(typeClosure.unresolved, [], `Unresolved source/type imports: ${typeClosure.unresolved.join(', ')}`);

  const snapshotRoot = mkdirNewDirectory(snapshotRootArg, 'Snapshot output');
  mkdirSync(resolve(snapshotRoot, 'metadata'), { recursive: true });
  const recipe = makeRecipe();
  writeJson(resolve(snapshotRoot, 'metadata/recipe.json'), recipe);
  writeJson(resolve(snapshotRoot, 'metadata/type-closure.json'), typeClosure);
  const packageNames = new Set();
  const sourcePaths = new Set(typeClosure.sourceFiles.map((file) => file.path));
  for (const input of runtimeEvidence.sourceManifest.sources) {
    if (input.source.startsWith('upstream/')) sourcePaths.add(input.source.slice('upstream/'.length));
  }
  for (const source of sourcePaths) {
    const packageMatch = /^packages\/([^/]+)/.exec(source);
    if (packageMatch) packageNames.add(packageMatch[1]);
    copyPinnedFile(referenceRoot, source, snapshotRoot, `upstream/${source}`);
  }
  for (const packageName of packageNames) {
    const packageManifest = `packages/${packageName}/package.json`;
    if (existsSync(resolve(referenceRoot, packageManifest))) {
      copyPinnedFile(referenceRoot, packageManifest, snapshotRoot, `upstream/${packageManifest}`);
    }
  }
  for (const source of [
    'package.json',
    'pnpm-lock.yaml',
    'tsdown.config.ts',
    'tsdown.ai.config.ts',
    'scripts/lib/workspace-package-entries.mts',
    'standalone-runtime-profile.mjs',
  ]) {
    if (existsSync(resolve(referenceRoot, source))) copyPinnedFile(referenceRoot, source, snapshotRoot, `upstream/${source}`);
  }
  const compilerSidecars = COMPILER_SIDECARS.map((sidecar) => {
    const destination = copyPinnedFile(referenceRoot, sidecar.source, snapshotRoot, sidecar.path);
    return {
      path: sidecar.path,
      sha256: sha256File(destination),
      reason: sidecar.reason,
    };
  });
  copyDirectory(typeboxRoot, snapshotRoot, 'typebox/package');
  copyPinnedFile(dirname(typeboxTarball), basename(typeboxTarball), snapshotRoot, 'typebox/typebox-1.4.3.tgz');
  copyPinnedFile(repoRoot, toPosix(relative(repoRoot, scriptPath)), snapshotRoot, 'metadata/package-implementation.mjs');
  for (const license of collectLicenses(referenceRoot, typeboxRoot, packageNames)) {
    copyPinnedFile(license.sourceRoot, license.sourceName, snapshotRoot, license.snapshotPath);
  }

  const copiedFiles = walkFiles(snapshotRoot)
    .filter((path) => path !== 'metadata/snapshot-manifest.json')
    .map((path) => ({ path, sha256: sha256File(resolve(snapshotRoot, path)), bytes: lstatSync(resolve(snapshotRoot, path)).size }));
  const runtimeSourceFiles = runtimeEvidence.sourceManifest.sources.map((input) => ({
    path: input.source,
    sha256: input.sha256,
    bytesInOutput: input.bytesInOutput,
    retained: input.retained,
  })).toSorted((a, b) => a.path.localeCompare(b.path));
  const recipeBytes = readFileSync(resolve(snapshotRoot, 'metadata/recipe.json'));
  const typeClosureBytes = readFileSync(resolve(snapshotRoot, 'metadata/type-closure.json'));
  const licenseFiles = collectLicenses(referenceRoot, typeboxRoot, packageNames).map((license) => ({
    path: license.snapshotPath,
    sha256: sha256File(resolve(snapshotRoot, license.snapshotPath)),
  }));
  const snapshotManifest = {
    formatVersion: 1,
    upstreamHead: EXPECTED_REFERENCE_HEAD,
    typebox,
    typeboxTarball: {
      path: 'typebox/typebox-1.4.3.tgz',
      sha256: sha256File(resolve(snapshotRoot, 'typebox/typebox-1.4.3.tgz')),
      packageFiles: typeboxTree.files,
      packageBytes: typeboxTree.bytes,
    },
    tools: {
      node: process.version,
      snapshotAstParser: ts.version,
      esbuild: runtimeEvidence.esbuildVersion,
    },
    compilerSidecars,
    recipe: {
      path: 'metadata/recipe.json',
      sha256: sha256(recipeBytes),
      snapshotProducer: {
        path: 'metadata/package-implementation.mjs',
        sha256: sha256File(resolve(snapshotRoot, 'metadata/package-implementation.mjs')),
      },
    },
    runtimeEvidence: {
      bundleSha256: runtimeEvidence.runtimeBundleSha256,
      sourceManifestSha256: runtimeEvidence.runtimeSourceManifestSha256,
      promptSeam: runtimeEvidence.promptSeam,
      inputs: runtimeSourceFiles,
    },
    typeClosure: {
      path: 'metadata/type-closure.json',
      sha256: sha256(typeClosureBytes),
      sourceCount: typeClosure.sourceFiles.length,
      externalImportCount: typeClosure.externalImports.length,
      unresolvedCount: typeClosure.unresolved.length,
    },
    packageManifests: [...packageNames].toSorted().map((name) => ({
      package: name,
      path: `upstream/packages/${name}/package.json`,
      sha256: sha256File(resolve(snapshotRoot, 'upstream/packages', name, 'package.json')),
    })),
    licenses: licenseFiles,
    copiedFiles,
  };
  writeJson(resolve(snapshotRoot, 'metadata/snapshot-manifest.json'), snapshotManifest);
  return {
    snapshotRoot,
    snapshotManifest,
    summary: {
      runtimeFiles: runtimeSourceFiles.length,
      typeSourceFiles: typeClosure.sourceFiles.length,
      copiedFiles: copiedFiles.length,
      copiedBytes: copiedFiles.reduce((sum, file) => sum + file.bytes, 0),
      typeboxFiles: typeboxTree.files,
      typeboxBytes: typeboxTree.bytes,
    },
  };
}

function replaceExactlyOnce(source, before, after, label) {
  const first = source.indexOf(before);
  assert.notEqual(first, -1, `Prompt patch anchor missing: ${label}`);
  assert.equal(source.indexOf(before, first + before.length), -1, `Prompt patch anchor is not unique: ${label}`);
  return source.slice(0, first) + after + source.slice(first + before.length);
}

export function applyPromptPatches(original) {
  let patched = original;
  for (const patch of PROMPT_SEAM_PATCHES) {
    patched = replaceExactlyOnce(patched, patch.before, patch.after, patch.label);
  }
  return patched;
}

export function assertBuiltinImports(imports) {
  const builtins = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]));
  const nonBuiltinImports = imports.filter((name) => !builtins.has(name)).toSorted();
  assert.deepEqual(nonBuiltinImports, [], `Unexpected output external imports: ${nonBuiltinImports.join(', ')}`);
}

export function assertNoPathLeak(text, path, label) {
  assert.equal(typeof text, 'string', 'Bundle path check requires decoded text');
  assert.ok(path, 'Bundle path check requires a path');
  assert.equal(text.includes(path), false, `Bundle contains ${label} absolute path`);
}

function resolveTypebox(snapshotRoot, specifier) {
  const packageRoot = resolve(snapshotRoot, 'typebox/package');
  const manifest = JSON.parse(readFileSync(resolve(packageRoot, 'package.json'), 'utf8'));
  const subpath = specifier === 'typebox' ? '.' : `./${specifier.slice('typebox/'.length)}`;
  const item = manifest.exports?.[subpath];
  const target = typeof item === 'string' ? item : item?.import ?? item?.default;
  assert.ok(typeof target === 'string' && target.startsWith('./build/'), `Unsupported TypeBox export: ${specifier}`);
  const source = realpathSync(resolve(packageRoot, target));
  assert.ok(isInside(snapshotRoot, source), `TypeBox import escapes snapshot: ${specifier}`);
  return source;
}

function buildEntry() {
  return ENTRY_EXPORTS.map(([name, source]) =>
    `export { ${name} } from ${JSON.stringify(`./upstream/${source}`)};`,
  ).join('\n');
}

export function verifySnapshot(snapshotRoot) {
  const manifestPath = resolve(snapshotRoot, 'metadata/snapshot-manifest.json');
  const manifestBytes = readFileSync(manifestPath);
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  assert.equal(manifest.formatVersion, 1);
  assert.equal(manifest.upstreamHead, EXPECTED_REFERENCE_HEAD);
  assert.deepEqual(manifest.typebox, {
    version: EXPECTED_TYPEBOX_VERSION,
    integrity: EXPECTED_TYPEBOX_INTEGRITY,
  });
  assert.equal(sha256File(resolve(snapshotRoot, manifest.recipe.path)), manifest.recipe.sha256, 'Snapshot recipe hash mismatch');
  assert.deepEqual(JSON.parse(readFileSync(resolve(snapshotRoot, manifest.recipe.path), 'utf8')), makeRecipe(), 'Snapshot recipe differs from pinned build recipe');
  assert.equal(
    sha256File(resolve(snapshotRoot, manifest.recipe.snapshotProducer.path)),
    manifest.recipe.snapshotProducer.sha256,
    'Snapshot producer implementation hash mismatch',
  );
  assert.equal(sha256File(resolve(snapshotRoot, manifest.typeClosure.path)), manifest.typeClosure.sha256, 'Type-closure inventory hash mismatch');
  const typeClosure = JSON.parse(readFileSync(resolve(snapshotRoot, manifest.typeClosure.path), 'utf8'));
  assert.equal(typeClosure.sourceFiles.length, manifest.typeClosure.sourceCount);
  assert.equal(typeClosure.unresolved.length, 0, 'Type-closure inventory contains unresolved imports');
  const compilerSidecars = manifest.compilerSidecars ?? [];
  for (const sidecar of compilerSidecars) {
    assert.ok(sidecar.path.startsWith('upstream/'), `Compiler sidecar is outside upstream snapshot: ${sidecar.path}`);
    const copied = manifest.copiedFiles.find((file) => file.path === sidecar.path);
    assert.ok(copied, `Compiler sidecar is absent from snapshot file inventory: ${sidecar.path}`);
    assert.equal(copied.sha256, sidecar.sha256, `Compiler sidecar inventory hash mismatch: ${sidecar.path}`);
  }

  const actualFiles = walkFiles(snapshotRoot).filter((path) => path !== 'metadata/snapshot-manifest.json');
  const expectedFiles = manifest.copiedFiles.map((file) => file.path).toSorted();
  assert.deepEqual(actualFiles, expectedFiles, 'Snapshot contains missing or untracked files');
  for (const file of manifest.copiedFiles) {
    const absolute = resolve(snapshotRoot, file.path);
    assert.ok(isInside(snapshotRoot, absolute), `Snapshot inventory path escapes root: ${file.path}`);
    assert.equal(sha256File(absolute), file.sha256, `Snapshot file hash mismatch: ${file.path}`);
  }
  const runtimeSourceMap = new Map(manifest.runtimeEvidence.inputs.map((input) => [input.path, input]));
  for (const input of manifest.runtimeEvidence.inputs) {
    assert.equal(sha256File(runtimeSourcePath(snapshotRoot, input.path)), input.sha256, `Pinned runtime source changed: ${input.path}`);
  }
  const lockPath = resolve(snapshotRoot, 'upstream/pnpm-lock.yaml');
  const tarballPath = resolve(snapshotRoot, manifest.typeboxTarball.path);
  const typeboxRoot = resolve(snapshotRoot, 'typebox/package');
  const typebox = verifyTypeboxLock(lockPath, typeboxRoot, tarballPath);
  const tree = verifyTypeboxTree(typeboxRoot, tarballPath, typebox.integrity);
  assert.equal(tree.files, manifest.typeboxTarball.packageFiles);
  assert.equal(tree.bytes, manifest.typeboxTarball.packageBytes);
  return { manifest, manifestBytes, manifestSha256: sha256(manifestBytes), typeClosure, runtimeSourceMap };
}

function resolveWorkspaceExportInSnapshot(snapshotRoot, specifier) {
  const path = resolveWorkspaceExport(snapshotRoot, specifier, 'runtime');
  assert.ok(isInside(snapshotRoot, path), `Workspace import escapes snapshot: ${specifier}`);
  return path;
}

async function buildSnapshot(snapshotRootArg, outputRootArg, buildDepsRootArg) {
  const buildDeps = loadBuildTools(buildDepsRootArg);
  assert.equal(esbuild.version, EXPECTED_ESBUILD_VERSION, 'Unexpected esbuild version');
  const snapshotRoot = realpathSync(resolve(snapshotRootArg));
  const verified = verifySnapshot(snapshotRoot);
  const outputRoot = resolve(outputRootArg);
  assert.equal(existsSync(outputRoot), false, `Build output already exists; refusing to overwrite: ${outputRoot}`);
  const outfile = resolve(outputRoot, 'bundle.mjs');
  const entry = buildEntry();
  let patchedSource;
  let patchRecord;
  const facadeContents = new Map();
  const facadePaths = new Set();
  const result = await esbuild.build({
    stdin: { contents: entry, resolveDir: snapshotRoot, loader: 'ts' },
    absWorkingDir: snapshotRoot,
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    write: false,
    metafile: true,
    treeShaking: true,
    logLevel: 'silent',
    plugins: [{
      name: 'ecr001-portable-openclaw-core',
      setup(build) {
        build.onResolve({ filter: /^@openclaw\// }, (args) => {
          if (FACADE_LEAVES[args.path]) return { path: args.path, namespace: 'ecr-leaf' };
          return { path: resolveWorkspaceExportInSnapshot(snapshotRoot, args.path) };
        });
        build.onLoad({ filter: /.*/, namespace: 'ecr-leaf' }, (args) => {
          facadePaths.add(args.path);
          const contents = Object.entries(FACADE_LEAVES[args.path])
            .map(([name, source]) => `export { ${name} } from ${JSON.stringify(`./upstream/${source}`)};`)
            .join('\n');
          facadeContents.set(`ecr-leaf:${args.path}`, contents);
          return { contents, loader: 'ts', resolveDir: snapshotRoot };
        });
        build.onResolve({ filter: /^typebox(?:\/.*)?$/ }, (args) => ({ path: resolveTypebox(snapshotRoot, args.path) }));
        build.onLoad({ filter: /compaction\.ts$/ }, (args) => {
          const sourcePath = realpathSync(args.path);
          const expectedPath = realpathSync(resolve(snapshotRoot, 'upstream/packages/agent-core/src/harness/compaction/compaction.ts'));
          assert.equal(sourcePath, expectedPath, 'Prompt seam may only patch pinned snapshot compaction.ts');
          const original = readFileSync(sourcePath, 'utf8');
          const originalSha256 = sha256(original);
          const evidence = verified.manifest.runtimeEvidence.promptSeam;
          assert.equal(originalSha256, evidence.originalSha256, 'Compaction source differs from accepted WP01 original hash');
          patchedSource = applyPromptPatches(original);
          patchRecord = {
            source: 'upstream/packages/agent-core/src/harness/compaction/compaction.ts',
            originalSha256,
            patchedSha256: sha256(patchedSource),
            patchRecipeSha256: sha256(JSON.stringify(PROMPT_SEAM_PATCHES)),
            exactMatches: PROMPT_SEAM_PATCHES.length,
            replacements: PROMPT_SEAM_PATCHES,
          };
          return { contents: patchedSource, loader: 'ts', resolveDir: dirname(sourcePath) };
        });
        build.onResolve({ filter: /^[^./]|^node:/ }, (args) => {
          if (args.path.startsWith('@openclaw/') || args.path.startsWith('typebox')) return undefined;
          return { path: args.path, external: true, sideEffects: false };
        });
      },
    }],
  });
  assert.ok(patchedSource && patchRecord, 'Prompt patch hook was not applied');
  const output = Object.values(result.metafile.outputs).find((item) => item.entryPoint);
  assert.ok(output, 'esbuild produced no bundle output');
  const imports = output.imports.filter((item) => item.external).map((item) => item.path).toSorted();
  assertBuiltinImports(imports);
  const bundleFile = result.outputFiles.find((file) => file.path === outfile);
  assert.ok(bundleFile, 'esbuild did not return the in-memory bundle');
  const bundleText = Buffer.from(bundleFile.contents).toString('utf8');
  assertNoPathLeak(bundleText, snapshotRoot, 'snapshot');
  assert.ok(!bundleText.includes('Agent_Reference/openclaw'), 'Bundle contains an upstream reference path');

  const diskInputs = [];
  const virtualInputs = [];
  for (const [inputPath] of Object.entries(result.metafile.inputs)) {
    const bytesInOutput = output.inputs[inputPath]?.bytesInOutput ?? 0;
    if (inputPath === '<stdin>') {
      virtualInputs.push({
        name: 'stdin-entry',
        sha256: sha256(entry),
        bytesInOutput,
        retained: bytesInOutput > 0,
      });
      continue;
    }
    if (inputPath.startsWith('ecr-leaf:')) {
      const contents = facadeContents.get(inputPath);
      assert.ok(contents, `Missing virtual facade contents: ${inputPath}`);
      const specifier = inputPath.slice('ecr-leaf:'.length);
      virtualInputs.push({
        name: `facade:${specifier}`,
        sha256: sha256(contents),
        mapping: FACADE_LEAVES[specifier],
        bytesInOutput,
        retained: bytesInOutput > 0,
      });
      continue;
    }
    const absolute = realpathSync(isAbsolute(inputPath) ? inputPath : resolve(snapshotRoot, inputPath));
    assert.ok(isInside(snapshotRoot, absolute), `Build source escaped snapshot: ${inputPath}`);
    const source = toPosix(relative(snapshotRoot, absolute));
    diskInputs.push({
      path: source,
      sha256: sha256File(absolute),
      bytesInOutput,
      retained: bytesInOutput > 0,
    });
  }
  diskInputs.sort((a, b) => a.path.localeCompare(b.path));
  virtualInputs.sort((a, b) => a.name.localeCompare(b.name));
  assert.equal(diskInputs.length > 0, true, 'Build produced no disk source inputs');
  for (const input of diskInputs) {
    const inventory = verified.manifest.copiedFiles.find((file) => file.path === input.path);
    assert.ok(inventory, `Runtime input is missing from complete snapshot inventory: ${input.path}`);
    assert.equal(inventory.sha256, input.sha256, `Runtime input hash differs from snapshot inventory: ${input.path}`);
  }

  mkdirSync(dirname(outputRoot), { recursive: true });
  mkdirSync(outputRoot);
  writeFileSync(outfile, bundleFile.contents);
  const runtime = await import(pathToFileURL(outfile).href);
  for (const [name] of ENTRY_EXPORTS) assert.equal(typeof runtime[name], 'function', `Missing imported export ${name}`);
  const sourceGroups = {};
  for (const file of verified.manifest.copiedFiles) {
    const first = file.path.split('/')[0];
    const key = first === 'typebox' ? 'typebox' : first === 'upstream' ? 'upstream' : first;
    sourceGroups[key] = (sourceGroups[key] ?? 0) + 1;
  }
  const buildManifest = {
    formatVersion: 1,
    upstreamHead: EXPECTED_REFERENCE_HEAD,
    snapshotManifestSha256: verified.manifestSha256,
    snapshotProducer: verified.manifest.recipe.snapshotProducer,
    executingBuilder: {
      path: 'scripts/runtime/openclaw-core/package.mjs',
      sha256: sha256File(scriptPath),
    },
    typebox: verified.manifest.typebox,
    tools: {
      node: process.version,
      esbuild: esbuild.version,
      typescript: ts.version,
      snapshotAstParser: verified.typeClosure.typescriptVersion,
    },
    buildDependencies: {
      packageName: buildDeps.packageName,
      packageJsonSha256: buildDeps.packageJsonSha256,
      packageLockSha256: buildDeps.packageLockSha256,
      directDependencies: buildDeps.dependencies,
    },
    sourceBytes: verified.manifest.copiedFiles,
    compilerSidecars: verified.manifest.compilerSidecars ?? [],
    sourceGroups,
    typeClosure: {
      path: 'metadata/type-closure.json',
      sha256: verified.manifest.typeClosure.sha256,
      sourceCount: verified.manifest.typeClosure.sourceCount,
      externalImports: verified.typeClosure.externalImports,
      unresolved: verified.typeClosure.unresolved,
    },
    runtimeInputs: diskInputs,
    virtualInputs,
    facades: [...facadePaths].toSorted().map((specifier) => ({ specifier, mapping: FACADE_LEAVES[specifier] })),
    patch: patchRecord,
    requiredExports: ENTRY_EXPORTS.map(([name]) => name),
    externalImports: imports,
    output: {
      bundlePath: 'bundle.mjs',
      bundleBytes: bundleFile.contents.byteLength,
      bundleSha256: sha256(bundleFile.contents),
    },
  };
  const manifestBytes = jsonBytes(buildManifest);
  writeFileSync(resolve(outputRoot, 'manifest.json'), manifestBytes);
  assert.equal(manifestBytes.toString('utf8').includes(snapshotRoot), false, 'Manifest contains a snapshot absolute path');
  return {
    outputRoot,
    manifest: buildManifest,
    manifestSha256: sha256(manifestBytes),
  };
}

function usage() {
  return [
    'Usage:',
    '  node scripts/runtime/openclaw-core/package.mjs snapshot --reference-root <pinned-openclaw-root> --typebox-root <verified-typebox-package> --snapshot-root <new-output-directory>',
    '  node scripts/runtime/openclaw-core/package.mjs build --snapshot-root <portable-snapshot> --output-root <new-output-directory> --build-deps-root <pinned-build-dependencies>',
    '',
    'Build consumes only the portable snapshot and pinned local tools; it has no reference-root option.',
  ].join('\n');
}

function printCommandHelp(command) {
  if (command === 'snapshot') {
    return 'snapshot --reference-root <pinned-openclaw-root> --typebox-root <verified-typebox-package> --snapshot-root <new-output-directory>';
  }
  if (command === 'build') {
    return 'build --snapshot-root <portable-snapshot> --output-root <new-output-directory> --build-deps-root <pinned-build-dependencies>';
  }
  return usage();
}

async function main(argv) {
  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === '-h') {
    process.stdout.write(`${usage()}\n`);
    return;
  }
  assert.ok(command === 'snapshot' || command === 'build', `Unknown command: ${command}`);
  if (rest.includes('--help') || rest.includes('-h')) {
    process.stdout.write(`${printCommandHelp(command)}\n`);
    return;
  }
  if (command === 'snapshot') {
    const options = parseOptions(rest, new Set(['--reference-root', '--typebox-root', '--snapshot-root']));
    for (const key of ['--reference-root', '--typebox-root', '--snapshot-root']) assert.ok(options[key], `Required option missing: ${key}`);
    const result = prepareSnapshot(options['--reference-root'], options['--typebox-root'], options['--snapshot-root']);
    process.stdout.write(`${JSON.stringify({
      ok: true,
      mode: 'portable-source-snapshot',
      snapshotRoot: result.snapshotRoot,
      referenceHead: result.snapshotManifest.upstreamHead,
      runtimeSourceFiles: result.summary.runtimeFiles,
      typeSourceFiles: result.summary.typeSourceFiles,
      copiedFiles: result.summary.copiedFiles,
      copiedBytes: result.summary.copiedBytes,
      typeboxFiles: result.summary.typeboxFiles,
      typeboxIntegrity: result.snapshotManifest.typebox.integrity,
      manifestSha256: sha256File(resolve(result.snapshotRoot, 'metadata/snapshot-manifest.json')),
    }, null, 2)}\n`);
    return;
  }
  const options = parseOptions(rest, new Set(['--snapshot-root', '--output-root', '--build-deps-root']));
  assert.ok(options['--snapshot-root'], 'Required option missing: --snapshot-root');
  assert.ok(options['--output-root'], 'Required option missing: --output-root');
  assert.ok(options['--build-deps-root'], 'Required option missing: --build-deps-root');
  const result = await buildSnapshot(options['--snapshot-root'], options['--output-root'], options['--build-deps-root']);
  process.stdout.write(`${JSON.stringify({
    ok: true,
    mode: 'portable-snapshot-build',
    outputRoot: result.outputRoot,
    referenceHead: result.manifest.upstreamHead,
    bundleSha256: result.manifest.output.bundleSha256,
    manifestSha256: result.manifestSha256,
    bundleBytes: result.manifest.output.bundleBytes,
    sourceFiles: result.manifest.sourceBytes.length,
    runtimeInputs: result.manifest.runtimeInputs.length,
    retainedRuntimeInputs: result.manifest.runtimeInputs.filter((input) => input.retained).length,
    typeSourceFiles: result.manifest.typeClosure.sourceCount,
    externalImports: result.manifest.externalImports,
    requiredExports: result.manifest.requiredExports,
    patch: {
      originalSha256: result.manifest.patch.originalSha256,
      patchedSha256: result.manifest.patch.patchedSha256,
      patchRecipeSha256: result.manifest.patch.patchRecipeSha256,
      exactMatches: result.manifest.patch.exactMatches,
    },
  }, null, 2)}\n`);
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(scriptPath)) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error?.stack ?? error}\n`);
    process.exitCode = 1;
  });
}
