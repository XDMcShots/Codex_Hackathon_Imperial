import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  applyPromptPatches,
  loadBuildTools,
  resolveWorkspaceExport,
  verifySnapshot,
} from './package.mjs';

const scriptPath = fileURLToPath(import.meta.url);

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function sha256File(path) {
  return sha256(readFileSync(path));
}

function jsonBytes(value) {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
}

function writeJson(path, value) {
  writeFileSync(path, jsonBytes(value));
}

function toPosix(path) {
  return path.split(sep).join('/');
}

function isInside(root, candidate) {
  const rel = relative(root, candidate);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

function requireNewDirectory(path, label) {
  const absolute = resolve(path);
  assert.equal(existsSync(absolute), false, `${label} already exists; refusing to overwrite: ${absolute}`);
  mkdirSync(absolute, { recursive: true });
  return realpathSync(absolute);
}

function parseArgs(argv) {
  const options = {};
  const allowed = new Set([
    '--snapshot-root',
    '--build-root',
    '--build-deps-root',
    '--output-root',
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    assert.ok(allowed.has(key), `Unknown option: ${key}`);
    const value = argv[index + 1];
    assert.ok(value && !value.startsWith('--'), `Missing value for ${key}`);
    options[key] = value;
    index += 1;
  }
  for (const key of allowed) assert.ok(options[key], `Required option missing: ${key}`);
  return options;
}

function packageParts(specifier) {
  const parts = specifier.split('/');
  const length = specifier.startsWith('@') ? 2 : 1;
  assert.ok(parts.length >= length, `Malformed package import: ${specifier}`);
  const name = parts.slice(0, length).join('/');
  return { name, subpath: parts.slice(length).join('/') };
}

function typeboxTypePath(typeboxRoot, specifier) {
  const manifest = JSON.parse(readFileSync(resolve(typeboxRoot, 'package.json'), 'utf8'));
  const subpath = specifier === 'typebox' ? '.' : specifier.slice('typebox/'.length);
  const candidates = manifest.typesVersions?.['*']?.[subpath];
  const target = candidates?.[0] ?? (subpath === '.' ? manifest.types : undefined);
  assert.ok(typeof target === 'string' && target.endsWith('.d.mts'), `TypeBox has no pinned declaration mapping for ${specifier}`);
  assert.equal(candidates?.length ?? 1, 1, `TypeBox declaration mapping is ambiguous: ${specifier}`);
  const absolute = realpathSync(resolve(typeboxRoot, target));
  assert.ok(isInside(typeboxRoot, absolute), `TypeBox declaration escapes snapshot: ${specifier}`);
  return absolute;
}

function buildPaths({ typeClosure, recipe, workspaceRoot, buildDeps }) {
  const paths = {};
  const add = (specifier, target) => {
    const relativeTarget = toPosix(relative(workspaceRoot, target));
    const value = relativeTarget.startsWith('.') ? relativeTarget : `./${relativeTarget}`;
    assert.ok(value && !isAbsolute(value), `Path mapping must be relative: ${specifier}`);
    const previous = paths[specifier]?.[0];
    assert.ok(!previous || previous === value, `Conflicting path mapping for ${specifier}: ${previous} vs ${value}`);
    paths[specifier] = [value];
  };

  const facadeMap = recipe.facades;
  const workspaceImports = new Set();
  const packageRoot = resolve(workspaceRoot, 'upstream', 'packages');
  for (const packageName of readdirSync(packageRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .toSorted()) {
    const manifestPath = resolve(packageRoot, packageName, 'package.json');
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    for (const exportKey of Object.keys(manifest.exports ?? {})) {
      assert.ok(!exportKey.includes('*'), `Wildcard workspace export needs explicit mapping review: ${packageName}/${exportKey}`);
      const specifier = exportKey === '.'
        ? `@openclaw/${packageName}`
        : `@openclaw/${packageName}/${exportKey.slice(2)}`;
      workspaceImports.add(specifier);
    }
  }
  const externalImports = new Set(typeClosure.externalImports.filter((specifier) => !specifier.startsWith('node:')));

  const facadeDir = resolve(workspaceRoot, 'facades');
  mkdirSync(facadeDir, { recursive: true });
  const facadeRecords = [];
  for (const [index, specifier] of Object.keys(facadeMap).toSorted().entries()) {
    const exports = facadeMap[specifier];
    const facadePath = resolve(facadeDir, `facade-${index}.ts`);
    const contents = `${Object.entries(exports)
      .map(([name, source]) => `export { ${name} } from ${JSON.stringify(`../upstream/${source}`)};`)
      .join('\n')}\n`;
    writeFileSync(facadePath, contents);
    add(specifier, facadePath);
    facadeRecords.push({
      specifier,
      path: toPosix(relative(workspaceRoot, facadePath)),
      sha256: sha256(contents),
      mapping: exports,
    });
  }

  for (const specifier of [...workspaceImports].toSorted()) {
    if (Object.hasOwn(facadeMap, specifier)) continue;
    try {
      add(specifier, resolveWorkspaceExport(workspaceRoot, specifier, 'types'));
    } catch (error) {
      if (error?.code === 'ENOENT') continue;
      throw error;
    }
  }

  const typeboxRoot = resolve(workspaceRoot, 'typebox', 'package');
  const typeboxManifest = JSON.parse(readFileSync(resolve(typeboxRoot, 'package.json'), 'utf8'));
  const typeboxKeys = new Set(['typebox']);
  for (const key of Object.keys(typeboxManifest.typesVersions?.['*'] ?? {})) {
    typeboxKeys.add(key === '.' ? 'typebox' : `typebox/${key}`);
  }
  for (const specifier of [...typeboxKeys].toSorted()) {
    add(specifier, typeboxTypePath(typeboxRoot, specifier));
  }

  for (const specifier of [...externalImports].toSorted()) {
    if (specifier.startsWith('typebox')) {
      assert.ok(paths[specifier], `TypeBox import has no declaration mapping: ${specifier}`);
      continue;
    }
    const { name, subpath } = packageParts(specifier);
    assert.ok(Object.hasOwn(buildDeps.dependencies, name), `External import is not pinned in build dependencies: ${specifier}`);
    let target = resolve(buildDeps.root, 'node_modules', ...name.split('/'), ...(subpath ? subpath.split('/') : []));
    if (/\.m?js$/i.test(target)) {
      const extension = target.endsWith('.mjs') ? '.d.mts' : '.d.ts';
      const declarationTarget = target.replace(/\.m?js$/i, extension);
      if (existsSync(declarationTarget)) target = declarationTarget;
    }
    add(specifier, target);
  }

  return { paths, facadeRecords, workspaceImports: [...workspaceImports].toSorted(), externalImports: [...externalImports].toSorted() };
}

function makeCompilerOptions(workspaceRoot, buildDeps, paths) {
  return {
    allowImportingTsExtensions: true,
    allowSyntheticDefaultImports: true,
    declaration: false,
    esModuleInterop: true,
    experimentalDecorators: true,
    forceConsistentCasingInFileNames: true,
    isolatedModules: true,
    lib: ['DOM', 'DOM.Iterable', 'ES2023'],
    module: 'ESNext',
    moduleResolution: 'Bundler',
    noImplicitOverride: true,
    noImplicitReturns: true,
    noUncheckedIndexedAccess: true,
    noEmit: true,
    noEmitOnError: true,
    noUncheckedSideEffectImports: true,
    resolveJsonModule: true,
    skipLibCheck: true,
    strict: true,
    target: 'es2023',
    types: ['node'],
    typeRoots: [toPosix(relative(workspaceRoot, resolve(buildDeps.root, 'node_modules', '@types')))],
    useDefineForClassFields: false,
    verbatimModuleSyntax: true,
    paths,
  };
}

function makeEntryAndAbi(workspaceRoot, recipe) {
  const sources = new Map(recipe.entries.map((entry) => [entry.name, entry.source]));
  const requiredExports = [
    'runAgentLoop',
    'prepareCompaction',
    'compact',
    'generateSummary',
    'buildSessionContext',
    'convertToLlm',
    'createAssistantMessageEventStream',
    'serializeConversation',
  ];
  const entryContents = `${requiredExports.map((name) => {
    const source = sources.get(name);
    assert.ok(source, `Snapshot recipe is missing required export: ${name}`);
    return `export { ${name} } from ${JSON.stringify(`./upstream/${source}`)};`;
  }).join('\n')}\n`;
  writeFileSync(resolve(workspaceRoot, 'entry.ts'), entryContents);
  const names = requiredExports.join(', ');
  const positiveContents = [
    `import { ${names} } from './entry.ts';`,
    'export type CoreAbi = Pick<typeof import("./entry.ts"), ' + requiredExports.map((name) => JSON.stringify(name)).join(' | ') + '>;',
    'export const coreAbi: CoreAbi = { runAgentLoop, prepareCompaction, compact, generateSummary, buildSessionContext, convertToLlm, createAssistantMessageEventStream, serializeConversation };',
    'const syntheticModel: Parameters<typeof runAgentLoop>[2]["model"] = { id: "ecr001-typecheck-model", name: "Synthetic Model", api: "openai-completions", provider: "openai", baseUrl: "https://synthetic.invalid", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, maxTokens: 128 };',
    'const config: Parameters<typeof runAgentLoop>[2] = { model: syntheticModel, convertToLlm };',
    'const context: Parameters<typeof runAgentLoop>[1] = { systemPrompt: "typecheck only", messages: [] };',
    'const emit: Parameters<typeof runAgentLoop>[3] = async () => {};',
    'const userMessage: Extract<Parameters<typeof convertToLlm>[0][number], { role: "user" }> = { role: "user", content: "你好，請整理這段內容。", timestamp: 1794146400004 };',
    'Object.assign(userMessage, { __openclaw: { senderId: "ecr001-synthetic-speaker", senderName: "小明", senderUsername: "xiaoming" } });',
    'const assistantMessage: Extract<Parameters<typeof convertToLlm>[0][number], { role: "assistant" }> = { role: "assistant", content: [{ type: "text", text: "我會保留重點與來源。" }], api: "openai-completions", provider: "openai", model: "ecr001-typecheck-model", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: 1794146400005 };',
    'const agentTranscript: Parameters<typeof convertToLlm>[0] = [userMessage, assistantMessage];',
    'const llmConversation: Parameters<typeof serializeConversation>[0] = convertToLlm(agentTranscript);',
    'const serializedConversation: ReturnType<typeof serializeConversation> = serializeConversation(llmConversation);',
    'void runAgentLoop([], context, config, emit);',
    'void serializedConversation;',
  ].join('\n') + '\n';
  writeFileSync(resolve(workspaceRoot, 'abi-positive.ts'), positiveContents);
  const negativeContents = [
    `import { runAgentLoop, convertToLlm } from './entry.ts';`,
    'const syntheticModel: Parameters<typeof runAgentLoop>[2]["model"] = { id: "ecr001-typecheck-model", name: "Synthetic Model", api: "openai-completions", provider: "openai", baseUrl: "https://synthetic.invalid", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, maxTokens: 128 };',
    'const config: Parameters<typeof runAgentLoop>[2] = { model: syntheticModel, convertToLlm };',
    'const context: Parameters<typeof runAgentLoop>[1] = { systemPrompt: "typecheck only", messages: [] };',
    'const emit: Parameters<typeof runAgentLoop>[3] = async () => {};',
    'void runAgentLoop([], context, config, emit, "not-an-abort-signal");',
  ].join('\n') + '\n';
  writeFileSync(resolve(workspaceRoot, 'abi-negative.ts'), negativeContents);
  return { requiredExports, entrySha256: sha256(entryContents), positiveAbiSha256: sha256(positiveContents), negativeAbiSha256: sha256(negativeContents) };
}

function runTsc(nodePath, compilerPath, configPath, cwd, label, outputPath) {
  const result = spawnSync(nodePath, [compilerPath, '--pretty', 'false', '--project', configPath], {
    cwd,
    encoding: 'utf8',
    env: {},
    maxBuffer: 20 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  const combined = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  writeFileSync(outputPath, combined);
  return { status: result.status, output: combined, label };
}

function textOfMessage(message) {
  if (typeof message?.content === 'string') return message.content;
  if (!Array.isArray(message?.content)) return '';
  return message.content.map((block) => typeof block?.text === 'string' ? block.text : '').join('\n');
}

async function runRuntimeAbiRoundtrip(bundlePath, requiredExports) {
  const runtime = await import(pathToFileURL(resolve(bundlePath)).href);
  for (const name of requiredExports) assert.equal(typeof runtime[name], 'function', `Compiled ABI is missing ${name}`);

  const priorMarker = 'WP02_TYPES_PRIOR_ASSISTANT_SENTINEL';
  const triggerMarker = 'WP02_TYPES_CURRENT_TRIGGER_SENTINEL';
  const modelId = 'ecr001-typecheck-synthetic-model';
  const priorAssistant = {
    role: 'assistant',
    content: [{ type: 'text', text: priorMarker }],
    api: 'openai-completions',
    provider: 'openai',
    model: modelId,
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: 'stop',
    timestamp: 1794146400001,
  };
  const trigger = {
    role: 'user',
    content: triggerMarker,
    timestamp: 1794146400002,
    __openclaw: { senderId: 'synthetic-owner-1', senderName: 'Synthetic Owner', senderUsername: 'synthetic_owner' },
  };
  const finalAssistant = {
    role: 'assistant',
    content: [{ type: 'text', text: 'WP02_TYPES_FINAL_RESPONSE_SENTINEL' }],
    api: 'openai-completions',
    provider: 'openai',
    model: modelId,
    usage: { input: 2, output: 3, cacheRead: 0, cacheWrite: 0, totalTokens: 5, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: 'stop',
    timestamp: 1794146400003,
  };
  const stats = { providerCallbacks: 0, requests: [], events: 0 };
  const runtimeDeps = {
    streamSimple: (_model, context) => {
      stats.providerCallbacks += 1;
      stats.requests.push(structuredClone(context.messages));
      const stream = runtime.createAssistantMessageEventStream();
      queueMicrotask(() => {
        stream.push({ type: 'done', reason: 'stop', message: structuredClone(finalAssistant) });
        stream.end();
      });
      return stream;
    },
  };
  const config = {
    model: {
      id: modelId,
      name: 'ECR001 Synthetic Model',
      api: 'openai-completions',
      provider: 'openai',
      baseUrl: 'https://synthetic.invalid',
      reasoning: false,
      input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 8192,
      maxTokens: 128,
    },
    convertToLlm: runtime.convertToLlm,
  };
  const context = {
    systemPrompt: 'Synthetic ABI roundtrip; no external model I/O.',
    messages: [priorAssistant, trigger],
    tools: [],
  };
  const events = [];
  const result = await runtime.runAgentLoop(
    [],
    context,
    config,
    async (event) => {
      stats.events += 1;
      events.push(event);
    },
    undefined,
    undefined,
    runtimeDeps,
  );
  assert.equal(stats.providerCallbacks, 1, 'Core loop should issue exactly one provider callback');
  assert.equal(stats.requests.length, 1);
  const requestMessages = stats.requests[0];
  assert.equal(requestMessages.filter((message) => textOfMessage(message).includes(priorMarker)).length, 1, 'Prior assistant must appear exactly once in provider context');
  assert.equal(requestMessages.filter((message) => textOfMessage(message).includes(triggerMarker)).length, 1, 'Current trigger must appear exactly once in provider context');
  assert.equal(result.filter((message) => textOfMessage(message).includes('WP02_TYPES_FINAL_RESPONSE_SENTINEL')).length, 1, 'Synthetic final response must return through the real core loop');
  assert.ok(stats.events > 0, 'Core loop should publish lifecycle events');

  const serializerUser = {
    role: 'user',
    content: '你好，請整理這段內容。',
    timestamp: 1794146400004,
  };
  Object.assign(serializerUser, {
    __openclaw: {
      senderId: 'ecr001-synthetic-speaker',
      senderName: '小明',
      senderUsername: 'xiaoming',
    },
  });
  const serializerAssistant = {
    role: 'assistant',
    content: [{ type: 'text', text: '我會保留重點與來源。' }],
    api: 'openai-completions',
    provider: 'openai',
    model: modelId,
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: 'stop',
    timestamp: 1794146400005,
  };
  const serialized = runtime.serializeConversation(
    runtime.convertToLlm([serializerUser, serializerAssistant]),
  );
  assert.equal(
    serialized,
    '[User sender={"id":"ecr001-synthetic-speaker","name":"小明","username":"xiaoming"}]: 你好，請整理這段內容。\n\n[Assistant]: 我會保留重點與來源。',
    'The pinned serializer must preserve the full text-only user, speaker, and assistant projection.',
  );
  return {
    providerCallbacks: stats.providerCallbacks,
    externalProviderCalls: 0,
    requestMessages: requestMessages.length,
    priorAssistantOccurrences: requestMessages.filter((message) => textOfMessage(message).includes(priorMarker)).length,
    currentTriggerOccurrences: requestMessages.filter((message) => textOfMessage(message).includes(triggerMarker)).length,
    finalResponses: result.filter((message) => textOfMessage(message).includes('WP02_TYPES_FINAL_RESPONSE_SENTINEL')).length,
    emittedEvents: stats.events,
    serializerCalls: 1,
    serializedMessages: 2,
    serializedSpeakerOccurrences: serialized.includes('sender={"id":"ecr001-synthetic-speaker","name":"小明","username":"xiaoming"}') ? 1 : 0,
    runtime: 'C0 pinned OpenClaw core; only streamSimple provider I/O injected',
  };
}

function usage() {
  return [
    'Usage:',
    '  node scripts/runtime/openclaw-core/typecheck.mjs --snapshot-root <C0-source-snapshot> --build-root <C0-core-build> --build-deps-root <pinned-build-dependencies> --output-root <new-output-directory>',
  ].join('\n');
}

async function main(argv) {
  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(`${usage()}\n`);
    return;
  }
  const options = parseArgs(argv);
  const buildDeps = loadBuildTools(options['--build-deps-root']);
  const snapshotRoot = realpathSync(resolve(options['--snapshot-root']));
  const buildRoot = realpathSync(resolve(options['--build-root']));
  const outputRoot = requireNewDirectory(options['--output-root'], 'WP06 C0 output');
  const verified = verifySnapshot(snapshotRoot);
  const buildManifestPath = resolve(buildRoot, 'manifest.json');
  const buildManifestBytes = readFileSync(buildManifestPath);
  const buildManifest = JSON.parse(buildManifestBytes.toString('utf8'));
  const recipe = JSON.parse(readFileSync(resolve(snapshotRoot, 'metadata/recipe.json'), 'utf8'));
  const bundlePath = resolve(buildRoot, buildManifest.output.bundlePath);
  const bundleBytes = readFileSync(bundlePath);
  assert.equal(sha256(bundleBytes), buildManifest.output.bundleSha256, '1a bundle hash differs from build manifest');
  assert.equal(buildManifest.snapshotManifestSha256, verified.manifestSha256, '1a build uses a different snapshot manifest');
  assert.deepEqual(buildManifest.requiredExports, recipe.entries.map((entry) => entry.name));
  assert.equal(buildManifest.patch.exactMatches, recipe.promptSeamPatches.length);
  assert.deepEqual(buildManifest.patch.replacements, recipe.promptSeamPatches);
  assert.equal(buildManifest.patch.patchRecipeSha256, sha256(JSON.stringify(buildManifest.patch.replacements)));

  const snapshotCopy = resolve(outputRoot, 'snapshot');
  cpSync(snapshotRoot, snapshotCopy, { recursive: true, errorOnExist: true, force: false });
  const workspaceRoot = resolve(outputRoot, 'workspace');
  mkdirSync(workspaceRoot);
  cpSync(resolve(snapshotCopy, 'upstream'), resolve(workspaceRoot, 'upstream'), { recursive: true, errorOnExist: true, force: false });
  cpSync(resolve(snapshotCopy, 'typebox', 'package'), resolve(workspaceRoot, 'typebox', 'package'), { recursive: true, errorOnExist: true, force: false });

  const copiedByPath = new Map(verified.manifest.copiedFiles.map((file) => [file.path, file]));
  const upstreamCopies = verified.manifest.copiedFiles.filter((file) => file.path.startsWith('upstream/'));
  for (const file of upstreamCopies) {
    const copiedPath = resolve(outputRoot, 'workspace', file.path);
    assert.equal(sha256File(copiedPath), file.sha256, `Materialized upstream source differs from snapshot: ${file.path}`);
  }
  const typeboxCopies = verified.manifest.copiedFiles.filter((file) => file.path.startsWith('typebox/package/'));
  for (const file of typeboxCopies) {
    const copiedPath = resolve(outputRoot, 'workspace', file.path);
    assert.equal(sha256File(copiedPath), file.sha256, `Materialized TypeBox file differs from snapshot: ${file.path}`);
  }

  const patchPath = resolve(workspaceRoot, buildManifest.patch.source);
  const originalPatchSource = readFileSync(patchPath, 'utf8');
  assert.equal(sha256(originalPatchSource), buildManifest.patch.originalSha256, 'Materialized patch source does not match 1a original hash');
  const patchedSource = applyPromptPatches(originalPatchSource);
  assert.equal(sha256(patchedSource), buildManifest.patch.patchedSha256, 'Materialized prompt patch differs from 1a build manifest');
  writeFileSync(patchPath, patchedSource);

  const typeClosure = JSON.parse(readFileSync(resolve(snapshotCopy, 'metadata/type-closure.json'), 'utf8'));
  const compilerSidecars = verified.manifest.compilerSidecars ?? [];
  assert.ok(
    compilerSidecars.some((sidecar) => sidecar.path === 'upstream/standalone-runtime-profile.d.mts'),
    'Supplemented snapshot is missing the compiler declaration sidecar',
  );
  const mapping = buildPaths({
    typeClosure,
    recipe,
    workspaceRoot,
    buildDeps,
  });
  const abi = makeEntryAndAbi(workspaceRoot, recipe);
  const compilerOptions = makeCompilerOptions(workspaceRoot, buildDeps, mapping.paths);
  const positiveConfig = { compilerOptions, files: ['entry.ts', 'abi-positive.ts'] };
  const negativeConfig = { compilerOptions, files: ['entry.ts', 'abi-positive.ts', 'abi-negative.ts'] };
  const positiveConfigPath = resolve(workspaceRoot, 'tsconfig.positive.json');
  const negativeConfigPath = resolve(workspaceRoot, 'tsconfig.negative.json');
  writeJson(positiveConfigPath, positiveConfig);
  writeJson(negativeConfigPath, negativeConfig);
  const compilerPath = resolve(buildDeps.root, 'node_modules/typescript/bin/tsc');
  const positive = runTsc(process.execPath, compilerPath, positiveConfigPath, workspaceRoot, 'positive', resolve(outputRoot, 'typecheck-positive.log'));
  assert.equal(positive.status, 0, `Patched upstream source typecheck failed:\n${positive.output}`);
  const negative = runTsc(process.execPath, compilerPath, negativeConfigPath, workspaceRoot, 'negative', resolve(outputRoot, 'typecheck-negative.log'));
  assert.notEqual(negative.status, 0, 'Deliberately invalid runAgentLoop call unexpectedly typechecked');
  const negativeDiagnostics = negative.output.match(/error TS\d+:/g) ?? [];
  assert.equal(negativeDiagnostics.length, 1, `Negative fixture must produce exactly one compiler error:\n${negative.output}`);
  assert.match(negative.output, /abi-negative\.ts\(\d+,\d+\): error TS2345: Argument of type 'string' is not assignable to parameter of type 'AbortSignal'/);

  const listFiles = spawnSync(process.execPath, [compilerPath, '--pretty', 'false', '--listFilesOnly', '--project', positiveConfigPath], {
    cwd: workspaceRoot,
    encoding: 'utf8',
    env: {},
    maxBuffer: 20 * 1024 * 1024,
  });
  if (listFiles.error) throw listFiles.error;
  assert.equal(listFiles.status, 0, `Could not inventory TypeScript program files:\n${listFiles.stderr}`);
  const programFiles = listFiles.stdout.trim().split(/\r?\n/).filter(Boolean);
  const normalizedFiles = programFiles.map((raw) => {
    const absolute = realpathSync(raw);
    if (isInside(workspaceRoot, absolute)) return { root: 'workspace', path: toPosix(relative(workspaceRoot, absolute)) };
    if (isInside(buildDeps.root, absolute)) return { root: 'build-dependencies', path: toPosix(relative(buildDeps.root, absolute)) };
    assert.fail(`TypeScript loaded a file outside the isolated workspace/deps roots: ${raw}`);
  }).toSorted((a, b) => `${a.root}/${a.path}`.localeCompare(`${b.root}/${b.path}`));
  const upstreamProgramFiles = normalizedFiles.filter((file) => file.root === 'workspace' && file.path.startsWith('upstream/'));
  for (const file of upstreamProgramFiles) {
    const snapshotPath = file.path;
    const input = copiedByPath.get(snapshotPath);
    assert.ok(input, `Compiler source is absent from snapshot inventory: ${snapshotPath}`);
    const actualHash = sha256File(resolve(workspaceRoot, snapshotPath));
    const expectedHash = snapshotPath === buildManifest.patch.source ? buildManifest.patch.patchedSha256 : input.sha256;
    assert.equal(actualHash, expectedHash, `Compiler source does not match snapshot/patch evidence: ${snapshotPath}`);
  }
  writeJson(resolve(outputRoot, 'typecheck-program-files.json'), normalizedFiles);

  const sourceFiles = typeClosure.sourceFiles.map((file) => {
    const relativePath = `upstream/${file.path}`;
    const input = copiedByPath.get(relativePath);
    assert.ok(input, `Type closure source is absent from snapshot inventory: ${relativePath}`);
    return {
      path: relativePath,
      snapshotSha256: input.sha256,
      typecheckSha256: sha256File(resolve(workspaceRoot, relativePath)),
      patched: relativePath === buildManifest.patch.source,
    };
  });
  writeJson(resolve(outputRoot, 'materialized-source-manifest.json'), {
    formatVersion: 1,
    snapshotManifestSha256: verified.manifestSha256,
    buildManifestSha256: sha256(buildManifestBytes),
    patch: buildManifest.patch,
    sourceFiles,
    compilerSidecars,
    copiedUpstreamFiles: upstreamCopies.length,
  });

  const runtimeAbi = await runRuntimeAbiRoundtrip(bundlePath, abi.requiredExports);
  writeJson(resolve(outputRoot, 'runtime-abi-result.json'), runtimeAbi);
  const resultManifest = {
    formatVersion: 1,
    compiler: buildDeps.compiler.version,
    buildDependencies: {
      packageJsonSha256: buildDeps.packageJsonSha256,
      packageLockSha256: buildDeps.packageLockSha256,
    },
    snapshotManifestSha256: verified.manifestSha256,
    buildManifestSha256: sha256(buildManifestBytes),
    bundleSha256: buildManifest.output.bundleSha256,
    snapshotAstParser: typeClosure.typescriptVersion,
    compilerSidecars,
    compilerProgramFileCount: normalizedFiles.length,
    upstreamCompilerSourceFileCount: upstreamProgramFiles.length,
    pathMappingCount: Object.keys(mapping.paths).length,
    positiveTypecheck: 'PASS',
    negativeTypecheck: {
      result: 'PASS',
      expectedDiagnostic: 'TS2345 at abi-negative.ts: runAgentLoop signal must be AbortSignal or undefined',
    },
    runtimeAbi,
    thirdPartyDeclarations: 'skipLibCheck=true; declaration bodies not individually checked',
  };
  writeJson(resolve(outputRoot, 'typecheck-result.json'), resultManifest);

  process.stdout.write(`${JSON.stringify({
    ok: true,
    mode: 'patched-source-typecheck-positive',
    outputRoot,
    compiler: buildDeps.compiler.version,
    esbuild: buildDeps.esbuild.version,
    buildDependencies: {
      packageJsonSha256: buildDeps.packageJsonSha256,
      packageLockSha256: buildDeps.packageLockSha256,
      directDependencyCount: Object.keys(buildDeps.dependencies).length,
    },
    snapshotAstParser: typeClosure.typescriptVersion,
    snapshotManifestSha256: verified.manifestSha256,
    buildManifestSha256: sha256(buildManifestBytes),
    bundleSha256: buildManifest.output.bundleSha256,
    upstreamCopiedFiles: upstreamCopies.length,
    typeClosureSourceFiles: sourceFiles.length,
    compilerProgramFileCount: normalizedFiles.length,
    upstreamCompilerSourceFileCount: upstreamProgramFiles.length,
    pathMappingCount: Object.keys(mapping.paths).length,
    facadeCount: mapping.facadeRecords.length,
    requiredExports: abi.requiredExports,
    patchedCompactionSha256: sha256File(patchPath),
    positiveTypecheck: 'PASS',
    negativeTypecheck: { result: 'PASS', diagnostic: 'TS2345: string is not assignable to AbortSignal' },
    runtimeAbiRoundtrip: runtimeAbi,
    thirdPartyDeclarations: 'skipLibCheck=true; declaration bodies not individually checked',
  }, null, 2)}\n`);
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(scriptPath)) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error?.stack ?? error}\n`);
    process.exitCode = 1;
  });
}
