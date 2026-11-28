import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { builtinModules, createRequire } from 'node:module';
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const EXPECTED_REFERENCE_HEAD = '2e979cf70a9801755895fe834a52d820a9dd5ca5';
const EXPECTED_TYPEBOX_INTEGRITY =
  'sha512-u3nyf7ZciAv1GOijVpI0TDt9At5wmEi7lSHSlRrnjuThv1DcB7fgGBqqrz+fGZ54jAfTpOOX0JXwxSIg3pnxQA==';
const PRIOR_SPIKE_HASHES = new Map([
  ['scripts/evaluation/ecr001-wp01/spike.mjs', '224d825d59fa0ceab8de7a85fe265651cdf8ca4c1b5d4f47daf11d60941b4ca7'],
  ['scripts/evaluation/ecr001-wp01/fixtures.mjs', '96a18dd0cdde049991723af9c0e9247e4240f03ebae7c04b1cfb8c9de03d8dbc'],
]);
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
const repoRoot = realpathSync(resolve(dirname(scriptPath), '../../..'));

function parseArgs(argv) {
  const args = {};
  let promptSeam = false;
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (key === '--prompt-seam') {
      assert.equal(promptSeam, false, '--prompt-seam may be passed only once');
      promptSeam = true;
      continue;
    }
    if (key !== '--reference-root' && key !== '--typebox-root') {
      throw new Error(`Unknown argument: ${key}`);
    }
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) {
      throw new Error(`Missing value for ${key}`);
    }
    args[key] = value;
    index += 1;
  }
  if (!args['--reference-root'] || !args['--typebox-root']) {
    throw new Error(
      'Usage: node runtime-bundle.mjs --reference-root <pinned-openclaw-root> --typebox-root <typebox-package-root>',
    );
  }
  return {
    referenceRoot: realpathSync(resolve(args['--reference-root'])),
    typeboxRoot: realpathSync(resolve(args['--typebox-root'])),
    promptSeam,
  };
}

function git(referenceRoot, gitArgs) {
  const result = spawnSync('git', ['-C', referenceRoot, ...gitArgs], {
    encoding: 'utf8',
    env: {},
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `git ${gitArgs.join(' ')} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function isInside(root, candidate) {
  const path = relative(root, candidate);
  return path === '' || (!path.startsWith(`..${sep}`) && path !== '..' && !isAbsolute(path));
}

function assertInputs(referenceRoot, typeboxRoot) {
  assert.equal(git(referenceRoot, ['rev-parse', '--show-toplevel']), referenceRoot);
  assert.equal(git(referenceRoot, ['rev-parse', 'HEAD']), EXPECTED_REFERENCE_HEAD);
  const dirty = git(referenceRoot, [
    'status', '--porcelain=v1', '--untracked-files=normal', '--',
    'packages/', 'standalone-runtime-profile.mjs',
    'pnpm-lock.yaml', 'tsdown.config.ts', 'tsdown.ai.config.ts',
    'scripts/lib/workspace-package-entries.mts',
  ]);
  assert.equal(dirty, '', `Pinned source or mapping is dirty:\n${dirty}`);

  for (const [relativePath, expectedHash] of PRIOR_SPIKE_HASHES) {
    assert.equal(
      sha256(readFileSync(resolve(repoRoot, relativePath))),
      expectedHash,
      `WP01.1 source changed: ${relativePath}`,
    );
  }

  const typebox = JSON.parse(readFileSync(resolve(typeboxRoot, 'package.json'), 'utf8'));
  assert.equal(typebox.name, 'typebox');
  assert.equal(typebox.version, '1.4.3');
  assert.equal(typebox.license, 'MIT');
  assert.deepEqual(typebox.dependencies ?? {}, {}, 'TypeBox package must have no runtime dependencies');
  const lockText = readFileSync(resolve(referenceRoot, 'pnpm-lock.yaml'), 'utf8');
  const lockEntry = /^  typebox@1\.4\.3:\s*\n\s+resolution: \{integrity: ([^}]+)\}/m.exec(lockText);
  assert.ok(lockEntry, 'Pinned upstream lock has no TypeBox 1.4.3 integrity');
  assert.equal(lockEntry[1], EXPECTED_TYPEBOX_INTEGRITY);
  const tarballPath = resolve(typeboxRoot, '..', 'typebox-1.4.3.tgz');
  const tarballIntegrity = `sha512-${createHash('sha512').update(readFileSync(tarballPath)).digest('base64')}`;
  assert.equal(tarballIntegrity, lockEntry[1], 'TypeBox tarball does not match upstream lock integrity');
  return { typeboxVersion: typebox.version, typeboxIntegrity: tarballIntegrity };
}

function resolveTypebox(typeboxRoot, specifier) {
  const subpath = specifier === 'typebox' ? '.' : `./${specifier.slice('typebox/'.length)}`;
  const manifest = JSON.parse(readFileSync(resolve(typeboxRoot, 'package.json'), 'utf8'));
  const item = manifest.exports?.[subpath];
  const target = typeof item === 'string' ? item : item?.import ?? item?.default;
  assert.ok(typeof target === 'string' && target.startsWith('./build/'), `Unsupported TypeBox export: ${specifier}`);
  const source = realpathSync(resolve(typeboxRoot, target));
  assert.ok(isInside(typeboxRoot, source), `TypeBox export escapes package root: ${specifier}`);
  return source;
}

function resolveWorkspaceExport(referenceRoot, specifier) {
  const match = /^@openclaw\/([^/]+)(?:\/(.*))?$/.exec(specifier);
  assert.ok(match, `Malformed workspace import: ${specifier}`);
  const [, packageName, subpath = ''] = match;
  const packageRoot = resolve(referenceRoot, 'packages', packageName);
  const manifest = JSON.parse(readFileSync(resolve(packageRoot, 'package.json'), 'utf8'));
  const item = manifest.exports?.[subpath ? `./${subpath}` : '.'];
  const target = typeof item === 'string' ? item : item?.import ?? item?.default;
  assert.ok(typeof target === 'string' && target.startsWith('./dist/'), `Missing source export: ${specifier}`);
  let source = target.replace('./dist/', 'src/').replace(/\.(m?js)$/, '.ts');
  if (packageName === 'ai' && ['diagnostics', 'event-stream'].includes(subpath)) {
    source = `src/utils/${subpath}.ts`;
  }
  const path = realpathSync(resolve(packageRoot, source));
  assert.ok(isInside(referenceRoot, path), `Workspace export escapes reference root: ${specifier}`);
  return path;
}

function replaceExactlyOnce(source, before, after, label) {
  const first = source.indexOf(before);
  assert.notEqual(first, -1, `Prompt seam source anchor not found: ${label}`);
  assert.equal(source.indexOf(before, first + before.length), -1, `Prompt seam source anchor is ambiguous: ${label}`);
  return source.slice(0, first) + after + source.slice(first + before.length);
}

const requireFromRunner = createRequire(scriptPath);
const requireFromTsx = createRequire(requireFromRunner.resolve('tsx'));
const esbuild = requireFromTsx('esbuild');

async function main() {
  const { referenceRoot, typeboxRoot, promptSeam } = parseArgs(process.argv.slice(2));
  const integrity = assertInputs(referenceRoot, typeboxRoot);
  const entry = [
    ['runAgentLoop', 'packages/agent-core/src/agent-loop.ts'],
    ['prepareCompaction', 'packages/agent-core/src/harness/compaction/compaction.ts'],
    ['compact', 'packages/agent-core/src/harness/compaction/compaction.ts'],
    ['generateSummary', 'packages/agent-core/src/harness/compaction/compaction.ts'],
    ['buildSessionContext', 'packages/agent-core/src/harness/session/session.ts'],
    ['convertToLlm', 'packages/agent-core/src/harness/messages.ts'],
    ['createAssistantMessageEventStream', 'packages/llm-core/src/utils/event-stream.ts'],
  ].map(([name, source]) => `export { ${name} } from ${JSON.stringify(resolve(referenceRoot, source))};`).join('\n');

  const tempRoot = mkdtempSync(join(tmpdir(), 'ecr001-wp01-runtime-smoke-'));
  const outfile = join(tempRoot, 'runtime-bundle.mjs');
  const facadePaths = new Set();
  const facadeContents = new Map();
  let compactionPatchRecord;
  const result = await esbuild.build({
    stdin: { contents: entry, resolveDir: referenceRoot, loader: 'ts' },
    absWorkingDir: referenceRoot,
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
      name: 'ecr-pinned-source-smoke',
      setup(build) {
        build.onResolve({ filter: /^@openclaw\// }, (args) => {
          if (FACADE_LEAVES[args.path]) return { path: args.path, namespace: 'ecr-leaf' };
          return { path: resolveWorkspaceExport(referenceRoot, args.path) };
        });
        build.onLoad({ filter: /.*/, namespace: 'ecr-leaf' }, (args) => {
          facadePaths.add(args.path);
          const exports = Object.entries(FACADE_LEAVES[args.path])
            .map(([name, source]) => `export { ${name} } from ${JSON.stringify(`./${source}`)};`)
            .join('\n');
          facadeContents.set(`ecr-leaf:${args.path}`, exports);
          return { contents: exports, loader: 'ts', resolveDir: referenceRoot };
        });
        if (promptSeam) {
          build.onLoad({ filter: /compaction\.ts$/ }, (args) => {
            const sourcePath = realpathSync(args.path);
            const expectedPath = realpathSync(resolve(
              referenceRoot,
              'packages/agent-core/src/harness/compaction/compaction.ts',
            ));
            assert.equal(sourcePath, expectedPath, 'Prompt seam may only patch pinned compaction.ts');
            const original = readFileSync(sourcePath, 'utf8');
            let patched = original;
            for (const replacement of PROMPT_SEAM_PATCHES) {
              patched = replaceExactlyOnce(
                patched,
                replacement.before,
                replacement.after,
                replacement.label,
              );
            }
            compactionPatchRecord = {
              source: 'upstream/packages/agent-core/src/harness/compaction/compaction.ts',
              originalSha256: sha256(original),
              patchedSha256: sha256(patched),
              patchRecipeSha256: sha256(JSON.stringify(PROMPT_SEAM_PATCHES)),
              exactMatches: 3,
            };
            return { contents: patched, loader: 'ts', resolveDir: dirname(sourcePath) };
          });
        }
        build.onResolve({ filter: /^typebox(?:\/.*)?$/ }, (args) => ({
          path: resolveTypebox(typeboxRoot, args.path),
        }));
        build.onResolve({ filter: /^[^./]|^node:/ }, (args) => {
          if (args.path.startsWith('@openclaw/') || args.path.startsWith('typebox')) return undefined;
          return { path: args.path, external: true, sideEffects: false };
        });
      },
    }],
  });

  const output = Object.values(result.metafile.outputs).find((item) => item.entryPoint);
  assert.ok(output, 'esbuild produced no entry output');
  const imports = output.imports.filter((item) => item.external).map((item) => item.path).toSorted();
  const builtins = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]));
  const nonBuiltinImports = imports.filter((name) => !builtins.has(name));
  assert.deepEqual(nonBuiltinImports, [], `Unexpected output external imports: ${nonBuiltinImports.join(', ')}`);

  const bundleFile = result.outputFiles.find((file) => file.path === outfile);
  assert.ok(bundleFile, 'esbuild did not return the requested in-memory bundle');
  writeFileSync(outfile, bundleFile.contents);
  const runtime = await import(pathToFileURL(outfile).href);
  const requiredExports = [
    'runAgentLoop', 'prepareCompaction', 'compact', 'generateSummary',
    'buildSessionContext', 'convertToLlm', 'createAssistantMessageEventStream',
  ];
  for (const name of requiredExports) assert.equal(typeof runtime[name], 'function', `Missing runtime export ${name}`);

  const inputRecords = [];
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
      assert.ok(contents, `No source hash recorded for virtual facade ${inputPath}`);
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
    const absolute = realpathSync(isAbsolute(inputPath) ? inputPath : resolve(referenceRoot, inputPath));
    const source = isInside(referenceRoot, absolute)
      ? `upstream/${relative(referenceRoot, absolute).split(sep).join('/')}`
      : isInside(typeboxRoot, absolute)
        ? `typebox/${relative(typeboxRoot, absolute).split(sep).join('/')}`
        : undefined;
    assert.ok(source, `Build input escaped pinned source and TypeBox roots: ${inputPath}`);
    inputRecords.push({
      source,
      sha256: sha256(readFileSync(absolute)),
      bytesInOutput,
      retained: bytesInOutput > 0,
    });
  }
  inputRecords.sort((left, right) => left.source.localeCompare(right.source));
  virtualInputs.sort((left, right) => left.name.localeCompare(right.name));
  const inputManifest = {
    sources: inputRecords,
    virtualInputs,
    ...(compactionPatchRecord ? { patches: [compactionPatchRecord] } : {}),
  };
  const inputManifestBytes = Buffer.from(JSON.stringify(inputManifest, null, 2));
  const inputManifestPath = join(tempRoot, 'source-hash-manifest.json');
  writeFileSync(inputManifestPath, inputManifestBytes);
  const sourceGroups = {};
  for (const input of inputRecords) {
    const parts = input.source.split('/');
    const group = parts[0] === 'typebox'
      ? 'typebox'
      : parts[1] === 'packages'
        ? `upstream:packages/${parts[2]}`
        : 'upstream:root';
    const aggregate = sourceGroups[group] ??= { scanned: 0, retained: 0, bytesInOutput: 0 };
    aggregate.scanned += 1;
    aggregate.retained += Number(input.retained);
    aggregate.bytesInOutput += input.bytesInOutput;
  }

  console.log(JSON.stringify({
    ok: true,
    mode: 'import-smoke',
    referenceHead: EXPECTED_REFERENCE_HEAD,
    esbuildVersion: esbuild.version,
    typebox: integrity,
    requiredExports,
    facadesUsed: [...facadePaths].toSorted(),
    scanned: Object.keys(result.metafile.inputs).length,
    retained: Object.values(output.inputs).filter((input) => input.bytesInOutput > 0).length,
    sourceGroups,
    imports,
    bundleBytes: bundleFile.contents.byteLength,
    bundleSha256: sha256(bundleFile.contents),
    sourceHashManifest: {
      path: inputManifestPath,
      sha256: sha256(inputManifestBytes),
      diskInputs: inputRecords.length,
      virtualInputs: virtualInputs.length,
    },
    promptSeam: promptSeam ? compactionPatchRecord : null,
  }, null, 2));
}

main().catch((error) => {
  console.error(error?.stack ?? error);
  process.exitCode = 1;
});
