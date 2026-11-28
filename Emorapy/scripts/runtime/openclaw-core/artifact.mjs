import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';

const UPSTREAM_HEAD = '2e979cf70a9801755895fe834a52d820a9dd5ca5';
const EXPECTED_EXPORTS = [
  'runAgentLoop',
  'prepareCompaction',
  'compact',
  'generateSummary',
  'buildSessionContext',
  'convertToLlm',
  'createAssistantMessageEventStream',
  'serializeConversation',
];
const CANDIDATE_SNAPSHOT = 'output/ecr001-wp06-c0/source-snapshot';
const CANDIDATE_BUILD = 'output/ecr001-wp06-c0/core-build';
const CANDIDATE_TYPECHECK = 'output/ecr001-wp06-c0/typecheck-r2/typecheck-result.json';
const DESTINATION = 'src/server/ai/conversation-runtime/upstream-v2';
const scriptPath = fileURLToPath(import.meta.url);
const scriptDir = dirname(scriptPath);
const repoRoot = realpathSync(resolve(scriptDir, '../../..'));
const packageCliPath = resolve(scriptDir, 'package.mjs');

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
  writeFileSync(path, jsonBytes(value), { flag: 'wx' });
}

function posixPath(path) {
  return path.split(sep).join('/');
}

function isInside(root, candidate) {
  const rel = relative(root, candidate);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

function assertSafeArchivePath(path) {
  assert.equal(typeof path, 'string', 'unsafe archive path: path must be a string');
  assert.ok(path.length > 0, 'unsafe archive path: empty path');
  assert.ok(!path.startsWith('/') && !path.includes('\\'), `unsafe archive path: ${path}`);
  assert.ok(!/^[A-Za-z]:/.test(path), `unsafe archive path: ${path}`);
  const parts = path.split('/');
  assert.ok(parts.every((part) => part.length > 0 && part !== '.' && part !== '..'), `unsafe archive path: ${path}`);
  return path;
}

function splitTarPath(path) {
  const encoded = Buffer.from(path, 'utf8');
  if (encoded.length <= 100) return { name: path, prefix: '' };
  const separators = [];
  for (let index = 0; index < path.length; index += 1) if (path[index] === '/') separators.push(index);
  for (const index of separators.toReversed()) {
    const prefix = path.slice(0, index);
    const name = path.slice(index + 1);
    if (Buffer.byteLength(name, 'utf8') <= 100 && Buffer.byteLength(prefix, 'utf8') <= 155) return { name, prefix };
  }
  assert.fail(`Archive path exceeds USTAR name and prefix limits: ${path}`);
}

function putString(header, offset, length, value) {
  const bytes = Buffer.from(value, 'utf8');
  assert.ok(bytes.length <= length, `USTAR field too long: ${value}`);
  bytes.copy(header, offset);
}

function putOctal(header, offset, length, value) {
  assert.ok(Number.isSafeInteger(value) && value >= 0, 'USTAR numeric fields must be safe non-negative integers');
  const text = value.toString(8).padStart(length - 1, '0');
  assert.ok(text.length < length, 'USTAR numeric field overflow');
  header.write(text, offset, length - 1, 'ascii');
  header[offset + length - 1] = 0;
}

function makeTarHeader(path, size) {
  const { name, prefix } = splitTarPath(path);
  const header = Buffer.alloc(512);
  putString(header, 0, 100, name);
  putOctal(header, 100, 8, 0o644);
  putOctal(header, 108, 8, 0);
  putOctal(header, 116, 8, 0);
  putOctal(header, 124, 12, size);
  putOctal(header, 136, 12, 0);
  header.fill(0x20, 148, 156);
  header[156] = 0x30;
  putString(header, 257, 6, 'ustar\0');
  putString(header, 263, 2, '00');
  putString(header, 345, 155, prefix);
  const checksum = header.reduce((total, byte) => total + byte, 0);
  const checksumText = checksum.toString(8).padStart(6, '0');
  assert.ok(checksumText.length <= 6, 'USTAR checksum overflow');
  header.write(checksumText, 148, 6, 'ascii');
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

export function createDeterministicTarGz(files) {
  assert.ok(Array.isArray(files), 'Archive files must be an array');
  const sorted = files.map((file) => {
    assertSafeArchivePath(file.path);
    assert.ok(Buffer.isBuffer(file.bytes) || file.bytes instanceof Uint8Array, `Archive bytes must be a Buffer or Uint8Array: ${file.path}`);
    return { path: file.path, bytes: Buffer.from(file.bytes) };
  }).sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  for (let index = 1; index < sorted.length; index += 1) {
    assert.notEqual(sorted[index - 1].path, sorted[index].path, `Duplicate archive path: ${sorted[index].path}`);
  }
  const chunks = [];
  for (const file of sorted) {
    chunks.push(makeTarHeader(file.path, file.bytes.length));
    chunks.push(file.bytes);
    const remainder = file.bytes.length % 512;
    if (remainder > 0) chunks.push(Buffer.alloc(512 - remainder));
  }
  chunks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(chunks), { level: 9, mtime: 0 });
}

function readString(buffer, offset, length) {
  const field = buffer.subarray(offset, offset + length);
  const terminator = field.indexOf(0);
  return field.subarray(0, terminator < 0 ? field.length : terminator).toString('utf8');
}

function readOctal(buffer, offset, length, field) {
  const text = buffer.subarray(offset, offset + length).toString('ascii').replace(/\0.*$/, '').trim();
  assert.ok(text === '' || /^[0-7]+$/.test(text), `Invalid USTAR ${field}`);
  const value = text === '' ? 0 : Number.parseInt(text, 8);
  assert.ok(Number.isSafeInteger(value), `Invalid USTAR ${field}`);
  return value;
}

function isZeroBlock(buffer, offset) {
  for (let index = offset; index < offset + 512; index += 1) if (buffer[index] !== 0) return false;
  return true;
}

export function parseDeterministicTarGz(archiveBytes) {
  assert.ok(Buffer.isBuffer(archiveBytes) || archiveBytes instanceof Uint8Array, 'Archive must be bytes');
  const archive = Buffer.from(archiveBytes);
  assert.ok(archive.length >= 20 && archive[4] === 0 && archive[5] === 0 && archive[6] === 0 && archive[7] === 0, 'Archive gzip timestamp must be deterministic zero');
  const tar = gunzipSync(archive);
  assert.equal(tar.length % 512, 0, 'USTAR archive length must be block aligned');
  const files = [];
  const seen = new Set();
  let offset = 0;
  while (offset + 512 <= tar.length) {
    if (isZeroBlock(tar, offset)) {
      assert.ok(offset + 1024 === tar.length && isZeroBlock(tar, offset + 512), 'USTAR archive must end with exactly two zero blocks');
      return files;
    }
    const header = tar.subarray(offset, offset + 512);
    const storedChecksum = readOctal(header, 148, 8, 'checksum');
    const checksumHeader = Buffer.from(header);
    checksumHeader.fill(0x20, 148, 156);
    assert.equal(checksumHeader.reduce((total, byte) => total + byte, 0), storedChecksum, 'USTAR header checksum mismatch');
    assert.equal(readString(header, 257, 6), 'ustar', 'Archive must use USTAR format');
    assert.equal(readString(header, 263, 2), '00', 'Archive must use USTAR version 00');
    assert.equal(readOctal(header, 100, 8, 'mode'), 0o644, 'Archive file mode must be deterministic');
    assert.equal(readOctal(header, 108, 8, 'uid'), 0, 'Archive uid must be deterministic');
    assert.equal(readOctal(header, 116, 8, 'gid'), 0, 'Archive gid must be deterministic');
    assert.equal(readOctal(header, 136, 12, 'mtime'), 0, 'Archive mtime must be deterministic');
    assert.equal(header[156], 0x30, 'Only regular files are allowed in source archive');
    const name = readString(header, 0, 100);
    const prefix = readString(header, 345, 155);
    const path = assertSafeArchivePath(prefix ? `${prefix}/${name}` : name);
    assert.ok(!seen.has(path), `Duplicate archive path: ${path}`);
    seen.add(path);
    const size = readOctal(header, 124, 12, 'size');
    const start = offset + 512;
    const end = start + size;
    assert.ok(end <= tar.length, `USTAR file payload exceeds archive: ${path}`);
    const paddedEnd = start + Math.ceil(size / 512) * 512;
    assert.ok(paddedEnd <= tar.length, `USTAR padded payload exceeds archive: ${path}`);
    for (let index = end; index < paddedEnd; index += 1) assert.equal(tar[index], 0, `Nonzero USTAR padding: ${path}`);
    files.push({ path, bytes: Buffer.from(tar.subarray(start, end)) });
    offset = paddedEnd;
  }
  assert.fail('USTAR archive has no end markers');
}

function walkFiles(root) {
  const files = [];
  const visit = (directory, relativeDirectory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).toSorted((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0)) {
      const absolute = join(directory, entry.name);
      const rel = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
      assertSafeArchivePath(rel);
      const stat = lstatSync(absolute);
      assert.ok(stat.isFile() || stat.isDirectory(), `Snapshot contains unsupported filesystem entry: ${rel}`);
      assert.ok(!stat.isSymbolicLink(), `Snapshot contains a symlink: ${rel}`);
      if (stat.isDirectory()) visit(absolute, rel);
      else files.push({ path: rel, bytes: readFileSync(absolute) });
    }
  };
  visit(root, '');
  return files;
}

function inventory(files) {
  return files.map((file) => ({ path: file.path, sha256: sha256(file.bytes), bytes: file.bytes.length }))
    .sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
}

function assertInventory(files, expected, label) {
  assert.deepEqual(inventory(files), expected, `${label} file inventory mismatch`);
}

function extractArchive(files, destination) {
  assert.equal(existsSync(destination), false, `Extraction destination already exists: ${destination}`);
  mkdirSync(destination, { recursive: true });
  for (const file of files) {
    const output = resolve(destination, ...file.path.split('/'));
    assert.ok(isInside(destination, output), `Archive path escaped extraction root: ${file.path}`);
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, file.bytes, { flag: 'wx', mode: 0o644 });
  }
}

function resolveNewVerificationRoot(argument) {
  assert.ok(argument, 'Required option missing: --verification-root');
  const root = resolve(repoRoot, argument);
  const parent = dirname(root);
  assert.ok(isInside(repoRoot, root), 'Verification root must be inside the selected worktree');
  assert.ok(isInside(repoRoot, realpathSync(parent)), 'Verification root parent must remain inside the selected worktree');
  assert.ok(relative(repoRoot, root).startsWith(`output${sep}ecr001-wp06-c0${sep}`), 'Verification root must be under output/ecr001-wp06-c0');
  assert.equal(existsSync(root), false, `Verification root already exists; refusing to overwrite: ${root}`);
  return root;
}

function resolveBuildDepsRoot(argument) {
  assert.ok(argument, 'Required option missing: --build-deps-root');
  const root = realpathSync(resolve(argument));
  const buildDepsManifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
  assert.equal(buildDepsManifest.name, 'ecr001-wp02-isolated-build-deps', 'Unexpected isolated build dependency package');
  return root;
}

function readTypecheckReceipt(path, snapshotManifestSha256, buildManifestSha256, buildManifest) {
  const bytes = readFileSync(path);
  const receipt = JSON.parse(bytes.toString('utf8'));
  assert.equal(receipt.formatVersion, 1);
  assert.equal(receipt.snapshotManifestSha256, snapshotManifestSha256, 'Typecheck receipt snapshot hash mismatch');
  assert.equal(receipt.buildManifestSha256, buildManifestSha256, 'Typecheck receipt build manifest hash mismatch');
  assert.equal(receipt.bundleSha256, buildManifest.output.bundleSha256, 'Typecheck receipt bundle hash mismatch');
  assert.equal(receipt.compiler, buildManifest.tools.typescript, 'Typecheck receipt compiler mismatch');
  assert.equal(receipt.snapshotAstParser, buildManifest.tools.snapshotAstParser, 'Typecheck receipt snapshot parser mismatch');
  assert.equal(receipt.buildDependencies.packageJsonSha256, buildManifest.buildDependencies.packageJsonSha256);
  assert.equal(receipt.buildDependencies.packageLockSha256, buildManifest.buildDependencies.packageLockSha256);
  assert.equal(receipt.positiveTypecheck, 'PASS', 'Accepted strict typecheck receipt is not PASS');
  assert.equal(receipt.negativeTypecheck?.result, 'PASS', 'Accepted negative typecheck receipt is not PASS');
  assert.deepEqual(receipt.compilerSidecars, buildManifest.compilerSidecars, 'Typecheck/compiler sidecar inventory mismatch');
  assert.deepEqual(receipt.runtimeAbi, {
    providerCallbacks: 1,
    externalProviderCalls: 0,
    requestMessages: 2,
    priorAssistantOccurrences: 1,
    currentTriggerOccurrences: 1,
    finalResponses: 1,
    emittedEvents: 6,
    serializerCalls: 1,
    serializedMessages: 2,
    serializedSpeakerOccurrences: 1,
    runtime: receipt.runtimeAbi.runtime,
  }, 'Accepted runtime ABI receipt does not match the reviewed bounded smoke');
  assert.match(receipt.runtimeAbi.runtime, /^C0 pinned OpenClaw core;/);
  return { bytes, receipt };
}

async function importRequiredExports(bundlePath) {
  const runtime = await import(pathToFileURL(bundlePath).href);
  for (const name of EXPECTED_EXPORTS) assert.equal(typeof runtime[name], 'function', `Missing runtime export: ${name}`);
}

function runBuild(snapshotRoot, outputRoot, buildDepsRoot) {
  assert.equal(existsSync(outputRoot), false, `Build output already exists; refusing to overwrite: ${outputRoot}`);
  const result = spawnSync(process.execPath, [
    packageCliPath,
    'build',
    '--snapshot-root', snapshotRoot,
    '--output-root', outputRoot,
    '--build-deps-root', buildDepsRoot,
  ], { encoding: 'utf8', env: {} });
  assert.equal(result.status, 0, `Pinned source rebuild failed:\n${result.stderr || result.stdout}`);
  return JSON.parse(result.stdout);
}

async function loadPackageHelpers() {
  return import(pathToFileURL(packageCliPath).href);
}

function assertTargetAbsent() {
  const target = resolve(repoRoot, DESTINATION);
  assert.equal(existsSync(target), false, `Artifact destination already exists; refusing to overwrite: ${DESTINATION}`);
  assert.ok(isInside(repoRoot, realpathSync(dirname(target))), 'Artifact destination parent must remain inside the selected worktree');
  return target;
}

function candidatePaths() {
  return {
    snapshotRoot: resolve(repoRoot, CANDIDATE_SNAPSHOT),
    buildRoot: resolve(repoRoot, CANDIDATE_BUILD),
    typecheckPath: resolve(repoRoot, CANDIDATE_TYPECHECK),
  };
}

async function verifyCandidates(buildDepsRoot) {
  const { verifySnapshot, assertBuiltinImports } = await loadPackageHelpers();
  const candidate = candidatePaths();
  const snapshotRoot = realpathSync(candidate.snapshotRoot);
  const buildRoot = realpathSync(candidate.buildRoot);
  assert.ok(isInside(resolve(repoRoot, 'output/ecr001-wp06-c0'), snapshotRoot), 'Candidate snapshot is outside WP06 C0 output');
  assert.ok(isInside(resolve(repoRoot, 'output/ecr001-wp06-c0'), buildRoot), 'Candidate build is outside WP06 C0 output');
  const verifiedSnapshot = verifySnapshot(snapshotRoot);
  const snapshotManifestSha256 = verifiedSnapshot.manifestSha256;
  assert.equal(verifiedSnapshot.manifest.upstreamHead, UPSTREAM_HEAD);
  const buildManifestBytes = readFileSync(resolve(buildRoot, 'manifest.json'));
  const buildManifest = JSON.parse(buildManifestBytes.toString('utf8'));
  const buildManifestSha256 = sha256(buildManifestBytes);
  assert.equal(buildManifest.snapshotManifestSha256, snapshotManifestSha256);
  assert.equal(buildManifest.upstreamHead, UPSTREAM_HEAD);
  assert.deepEqual(buildManifest.requiredExports, EXPECTED_EXPORTS);
  assertBuiltinImports(buildManifest.externalImports);
  const bundleBytes = readFileSync(resolve(buildRoot, buildManifest.output.bundlePath));
  assert.equal(bundleBytes.length, buildManifest.output.bundleBytes);
  assert.equal(sha256(bundleBytes), buildManifest.output.bundleSha256);
  assert.equal(buildManifest.executingBuilder.path, 'scripts/runtime/openclaw-core/package.mjs');
  assert.equal(sha256File(packageCliPath), buildManifest.executingBuilder.sha256, 'Current package builder differs from accepted build provenance');
  assert.equal(buildManifest.tools.typescript, '7.1.0-dev.20261028.1');
  assert.equal(buildManifest.tools.snapshotAstParser, '5.9.3');
  assert.equal(buildManifest.buildDependencies.packageJsonSha256, sha256File(resolve(scriptDir, 'build-dependencies/package.json')));
  assert.equal(buildManifest.buildDependencies.packageLockSha256, sha256File(resolve(scriptDir, 'build-dependencies/package-lock.json')));
  const receipt = readTypecheckReceipt(candidate.typecheckPath, snapshotManifestSha256, buildManifestSha256, buildManifest);
  const depsManifest = JSON.parse(readFileSync(resolve(buildDepsRoot, 'package.json'), 'utf8'));
  const depsLock = readFileSync(resolve(buildDepsRoot, 'package-lock.json'));
  assert.equal(sha256(readFileSync(resolve(buildDepsRoot, 'package.json'))), buildManifest.buildDependencies.packageJsonSha256);
  assert.equal(sha256(depsLock), buildManifest.buildDependencies.packageLockSha256);
  assert.equal(depsManifest.name, buildManifest.buildDependencies.packageName);
  return {
    ...candidate,
    snapshotRoot,
    buildRoot,
    verifiedSnapshot,
    snapshotManifestSha256,
    buildManifestBytes,
    buildManifest,
    buildManifestSha256,
    bundleBytes,
    typecheckBytes: receipt.bytes,
    typecheckReceipt: receipt.receipt,
  };
}

function makeSourceInventory(snapshotFiles, snapshotManifestSha256) {
  return {
    formatVersion: 1,
    upstreamHead: UPSTREAM_HEAD,
    snapshotManifestSha256,
    files: inventory(snapshotFiles),
  };
}

function assertBuildResult(result, buildManifest) {
  assert.equal(result.ok, true);
  assert.equal(result.mode, 'portable-snapshot-build');
  assert.equal(result.referenceHead, UPSTREAM_HEAD);
  assert.equal(result.bundleSha256, buildManifest.output.bundleSha256);
  assert.deepEqual(result.requiredExports, EXPECTED_EXPORTS);
}

async function verifyUnpackedRebuild({ archiveBytes, expectedInventory, snapshotManifestSha256, buildDepsRoot, verificationRoot, expectedBundleBytes, expectedBuildManifestBytes }) {
  const archiveFiles = parseDeterministicTarGz(archiveBytes);
  assertInventory(archiveFiles, expectedInventory, 'Archived snapshot');
  const extractRoot = resolve(verificationRoot, 'unpacked-snapshot');
  extractArchive(archiveFiles, extractRoot);
  const { verifySnapshot } = await loadPackageHelpers();
  const unpackedSnapshot = verifySnapshot(extractRoot);
  assert.equal(unpackedSnapshot.manifestSha256, snapshotManifestSha256, 'Unpacked snapshot manifest hash mismatch');
  const rebuildRoot = resolve(verificationRoot, 'rebuilt');
  const buildResult = runBuild(extractRoot, rebuildRoot, buildDepsRoot);
  const rebuiltBytes = readFileSync(resolve(rebuildRoot, 'bundle.mjs'));
  assert.deepEqual(rebuiltBytes, expectedBundleBytes, 'Rebuilt bundle is not byte-identical to accepted bundle');
  assertBuildResult(buildResult, JSON.parse(expectedBuildManifestBytes.toString('utf8')));
  const rebuiltManifestBytes = readFileSync(resolve(rebuildRoot, 'manifest.json'));
  if (expectedBuildManifestBytes) {
    assert.deepEqual(rebuiltManifestBytes, expectedBuildManifestBytes, 'Rebuilt manifest differs from accepted candidate manifest');
  }
  await importRequiredExports(resolve(rebuildRoot, 'bundle.mjs'));
  return { extractRoot, rebuildRoot, buildResult, bundleSha256: sha256(rebuiltBytes) };
}

function licenseSourceFiles(snapshotRoot) {
  return [
    { source: 'licenses/openclaw/LICENSE', target: 'LICENSES/openclaw-LICENSE.txt', label: 'OpenClaw' },
    { source: 'licenses/openclaw/packages/ai/LICENSE', target: 'LICENSES/openclaw-ai-LICENSE.txt', label: 'OpenClaw AI package' },
    { source: 'licenses/typebox/license', target: 'LICENSES/typebox-LICENSE.txt', label: 'TypeBox' },
  ].map((record) => ({ ...record, bytes: readFileSync(resolve(snapshotRoot, record.source)) }));
}

function materializePackage(stageRoot, candidate, sourceArchiveBytes, sourceInventoryBytes, licenseFiles, verification) {
  mkdirSync(stageRoot);
  mkdirSync(resolve(stageRoot, 'LICENSES'));
  writeFileSync(resolve(stageRoot, 'openclaw-core.mjs'), candidate.bundleBytes, { flag: 'wx' });
  writeFileSync(resolve(stageRoot, 'openclaw-core-source.tar.gz'), sourceArchiveBytes, { flag: 'wx' });
  writeFileSync(resolve(stageRoot, 'source-inventory.json'), sourceInventoryBytes, { flag: 'wx' });
  writeFileSync(resolve(stageRoot, 'build-manifest.json'), candidate.buildManifestBytes, { flag: 'wx' });
  writeFileSync(resolve(stageRoot, 'typecheck-receipt.json'), candidate.typecheckBytes, { flag: 'wx' });
  for (const license of licenseFiles) writeFileSync(resolve(stageRoot, license.target), license.bytes, { flag: 'wx' });
  const files = inventory(walkFiles(stageRoot));
  const licenseRecords = licenseFiles.map((license) => ({
    file: license.target,
    source: license.source,
    sha256: sha256(license.bytes),
    bytes: license.bytes.length,
    attribution: license.label,
  }));
  const provenance = {
    formatVersion: 1,
    artifact: 'ECR-001 accepted OpenClaw core runtime bundle and portable source snapshot',
    createdAt: new Date().toISOString(),
    destination: DESTINATION,
    upstream: {
      repository: 'OpenClaw',
      head: UPSTREAM_HEAD,
      typebox: candidate.verifiedSnapshot.manifest.typebox,
    },
    snapshot: {
      manifestPath: 'metadata/snapshot-manifest.json',
      manifestSha256: candidate.snapshotManifestSha256,
      producer: candidate.verifiedSnapshot.manifest.recipe.snapshotProducer,
      recipe: candidate.verifiedSnapshot.manifest.recipe,
      snapshotAstParser: candidate.verifiedSnapshot.typeClosure.typescriptVersion,
      compilerSidecars: candidate.verifiedSnapshot.manifest.compilerSidecars ?? [],
      copiedFileCount: candidate.verifiedSnapshot.manifest.copiedFiles.length,
      archive: {
        file: 'openclaw-core-source.tar.gz',
        sha256: sha256(sourceArchiveBytes),
        bytes: sourceArchiveBytes.length,
        deterministicFormat: 'USTAR with sorted UTF-8 relative paths, uid/gid=0, mode=0644, mtime=0; gzip mtime=0',
      },
      inventory: {
        file: 'source-inventory.json',
        sha256: sha256(sourceInventoryBytes),
        fileCount: JSON.parse(sourceInventoryBytes.toString('utf8')).files.length,
      },
    },
    build: {
      bundle: {
        file: 'openclaw-core.mjs',
        sha256: sha256(candidate.bundleBytes),
        bytes: candidate.bundleBytes.length,
      },
      manifest: {
        file: 'build-manifest.json',
        sha256: candidate.buildManifestSha256,
      },
      executingBuilder: candidate.buildManifest.executingBuilder,
      tools: candidate.buildManifest.tools,
      buildDependencies: candidate.buildManifest.buildDependencies,
      patch: candidate.buildManifest.patch,
      requiredExports: candidate.buildManifest.requiredExports,
      externalImports: candidate.buildManifest.externalImports,
    },
    typecheck: {
      receipt: 'typecheck-receipt.json',
      sha256: sha256(candidate.typecheckBytes),
      compiler: candidate.typecheckReceipt.compiler,
      buildDependencies: candidate.typecheckReceipt.buildDependencies,
      positive: candidate.typecheckReceipt.positiveTypecheck,
      negative: candidate.typecheckReceipt.negativeTypecheck,
      runtimeAbi: candidate.typecheckReceipt.runtimeAbi,
      thirdPartyDeclarations: candidate.typecheckReceipt.thirdPartyDeclarations,
    },
    licenses: licenseRecords,
    verification: {
      method: 'fresh archive extraction, pinned local rebuild, byte equality, and eight-export import',
      rebuiltBundleSha256: verification.bundleSha256,
      rebuiltBundleBytes: candidate.bundleBytes.length,
      exportsImported: EXPECTED_EXPORTS,
      externalProviderCalls: candidate.typecheckReceipt.runtimeAbi.externalProviderCalls,
    },
    artifactFiles: files,
    packager: {
      path: 'scripts/runtime/openclaw-core/artifact.mjs',
      sha256: sha256File(scriptPath),
    },
  };
  writeJson(resolve(stageRoot, 'provenance.json'), provenance);
  return provenance;
}

async function promote(options) {
  const target = assertTargetAbsent();
  const buildDepsRoot = resolveBuildDepsRoot(options['--build-deps-root']);
  const verificationRoot = resolveNewVerificationRoot(options['--verification-root']);
  const candidate = await verifyCandidates(buildDepsRoot);
  const snapshotFiles = walkFiles(candidate.snapshotRoot);
  const sourceInventory = makeSourceInventory(snapshotFiles, candidate.snapshotManifestSha256);
  const sourceInventoryBytes = jsonBytes(sourceInventory);
  const sourceArchiveBytes = createDeterministicTarGz(snapshotFiles);
  const archiveFiles = parseDeterministicTarGz(sourceArchiveBytes);
  assertInventory(archiveFiles, sourceInventory.files, 'New deterministic source archive');
  const licenseFiles = licenseSourceFiles(candidate.snapshotRoot);

  mkdirSync(verificationRoot, { recursive: true });
  const verification = await verifyUnpackedRebuild({
    archiveBytes: sourceArchiveBytes,
    expectedInventory: sourceInventory.files,
    snapshotManifestSha256: candidate.snapshotManifestSha256,
    buildDepsRoot,
    verificationRoot,
    expectedBundleBytes: candidate.bundleBytes,
    expectedBuildManifestBytes: candidate.buildManifestBytes,
  });
  const stageRoot = resolve(verificationRoot, 'staged-package');
  materializePackage(stageRoot, candidate, sourceArchiveBytes, sourceInventoryBytes, licenseFiles, verification);
  await verifyStagedPackage(stageRoot, buildDepsRoot, resolve(verificationRoot, 'stage-check'));
  assert.equal(existsSync(target), false, `Artifact destination appeared during verification; refusing to overwrite: ${DESTINATION}`);
  renameSync(stageRoot, target);
  const provenance = JSON.parse(readFileSync(resolve(target, 'provenance.json'), 'utf8'));
  process.stdout.write(`${JSON.stringify({
    ok: true,
    mode: 'promoted-openclaw-runtime-artifact',
    destination: DESTINATION,
    upstreamHead: UPSTREAM_HEAD,
    sourceFiles: sourceInventory.files.length,
    sourceArchiveSha256: provenance.snapshot.archive.sha256,
    sourceArchiveBytes: provenance.snapshot.archive.bytes,
    snapshotManifestSha256: candidate.snapshotManifestSha256,
    bundleSha256: provenance.build.bundle.sha256,
    bundleBytes: provenance.build.bundle.bytes,
    buildManifestSha256: candidate.buildManifestSha256,
    typecheckReceiptSha256: provenance.typecheck.sha256,
    exportsImported: EXPECTED_EXPORTS,
    verificationRoot: posixPath(relative(repoRoot, verificationRoot)),
  }, null, 2)}\n`);
}

async function verifyStagedPackage(artifactRoot, buildDepsRoot, verificationRoot) {
  assert.equal(existsSync(verificationRoot), false, `Verification root already exists: ${verificationRoot}`);
  const provenancePath = resolve(artifactRoot, 'provenance.json');
  const provenanceBytes = readFileSync(provenancePath);
  const provenance = JSON.parse(provenanceBytes.toString('utf8'));
  assert.equal(provenance.formatVersion, 1);
  assert.equal(provenance.destination, DESTINATION);
  assert.equal(provenance.upstream.head, UPSTREAM_HEAD);
  assert.deepEqual(provenance.build.requiredExports, EXPECTED_EXPORTS);
  assert.equal(provenance.verification.exportsImported.length, EXPECTED_EXPORTS.length);
  const actualFiles = inventory(walkFiles(artifactRoot));
  const expectedFiles = [...provenance.artifactFiles, { path: 'provenance.json', sha256: sha256(provenanceBytes), bytes: provenanceBytes.length }]
    .sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  assert.deepEqual(actualFiles, expectedFiles, 'Promoted artifact file inventory mismatch');
  for (const file of provenance.artifactFiles) {
    const actual = readFileSync(resolve(artifactRoot, ...file.path.split('/')));
    assert.equal(actual.length, file.bytes, `Promoted artifact file size mismatch: ${file.path}`);
    assert.equal(sha256(actual), file.sha256, `Promoted artifact file hash mismatch: ${file.path}`);
  }
  const sourceInventoryBytes = readFileSync(resolve(artifactRoot, 'source-inventory.json'));
  assert.equal(sha256(sourceInventoryBytes), provenance.snapshot.inventory.sha256);
  const sourceInventory = JSON.parse(sourceInventoryBytes.toString('utf8'));
  assert.equal(sourceInventory.snapshotManifestSha256, provenance.snapshot.manifestSha256);
  assert.equal(sourceInventory.files.length, provenance.snapshot.inventory.fileCount);
  const archiveBytes = readFileSync(resolve(artifactRoot, 'openclaw-core-source.tar.gz'));
  assert.equal(sha256(archiveBytes), provenance.snapshot.archive.sha256);
  const bundleBytes = readFileSync(resolve(artifactRoot, 'openclaw-core.mjs'));
  assert.equal(bundleBytes.length, provenance.build.bundle.bytes);
  assert.equal(sha256(bundleBytes), provenance.build.bundle.sha256);
  const buildManifestBytes = readFileSync(resolve(artifactRoot, 'build-manifest.json'));
  assert.equal(sha256(buildManifestBytes), provenance.build.manifest.sha256);
  const buildManifest = JSON.parse(buildManifestBytes.toString('utf8'));
  assert.equal(buildManifest.output.bundleSha256, provenance.build.bundle.sha256);
  assert.equal(buildManifest.snapshotManifestSha256, provenance.snapshot.manifestSha256);
  assert.deepEqual(buildManifest.requiredExports, EXPECTED_EXPORTS);
  const receiptBytes = readFileSync(resolve(artifactRoot, 'typecheck-receipt.json'));
  assert.equal(sha256(receiptBytes), provenance.typecheck.sha256);
  const receipt = JSON.parse(receiptBytes.toString('utf8'));
  assert.equal(receipt.buildManifestSha256, provenance.build.manifest.sha256);
  assert.equal(receipt.snapshotManifestSha256, provenance.snapshot.manifestSha256);
  assert.equal(receipt.bundleSha256, provenance.build.bundle.sha256);
  for (const license of provenance.licenses) {
    const bytes = readFileSync(resolve(artifactRoot, ...license.file.split('/')));
    assert.equal(sha256(bytes), license.sha256, `License notice hash mismatch: ${license.file}`);
  }
  const archiveFiles = parseDeterministicTarGz(archiveBytes);
  assertInventory(archiveFiles, sourceInventory.files, 'Promoted source archive');
  mkdirSync(verificationRoot, { recursive: true });
  const extractRoot = resolve(verificationRoot, 'unpacked-snapshot');
  extractArchive(archiveFiles, extractRoot);
  const { verifySnapshot, assertBuiltinImports } = await loadPackageHelpers();
  const verifiedSnapshot = verifySnapshot(extractRoot);
  assert.equal(verifiedSnapshot.manifestSha256, provenance.snapshot.manifestSha256);
  assertBuiltinImports(buildManifest.externalImports);
  const rebuildRoot = resolve(verificationRoot, 'rebuilt');
  const result = runBuild(extractRoot, rebuildRoot, buildDepsRoot);
  assert.equal(result.bundleSha256, provenance.build.bundle.sha256);
  const rebuiltBytes = readFileSync(resolve(rebuildRoot, 'bundle.mjs'));
  assert.deepEqual(rebuiltBytes, bundleBytes, 'Promoted bundle differs from fresh archive rebuild');
  await importRequiredExports(resolve(rebuildRoot, 'bundle.mjs'));
  const importPath = resolve(verificationRoot, 'promoted-bundle.mjs');
  writeFileSync(importPath, bundleBytes, { flag: 'wx' });
  await importRequiredExports(importPath);
  return { provenance, archiveFiles: archiveFiles.length, bundleSha256: sha256(rebuiltBytes) };
}

async function verifyPromoted(options) {
  const target = resolve(repoRoot, DESTINATION);
  assert.ok(existsSync(target), `Promoted artifact directory is missing: ${DESTINATION}`);
  assert.equal(realpathSync(target), target, 'Promoted artifact destination must not be a symlink');
  const buildDepsRoot = resolveBuildDepsRoot(options['--build-deps-root']);
  const verificationRoot = resolveNewVerificationRoot(options['--verification-root']);
  const result = await verifyStagedPackage(target, buildDepsRoot, verificationRoot);
  process.stdout.write(`${JSON.stringify({
    ok: true,
    mode: 'verified-openclaw-runtime-artifact',
    destination: DESTINATION,
    upstreamHead: UPSTREAM_HEAD,
    sourceArchiveFiles: result.archiveFiles,
    sourceArchiveSha256: result.provenance.snapshot.archive.sha256,
    bundleSha256: result.bundleSha256,
    exportsImported: EXPECTED_EXPORTS,
    verificationRoot: posixPath(relative(repoRoot, verificationRoot)),
  }, null, 2)}\n`);
}

function parseOptions(argv, allowed) {
  const values = {};
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    assert.ok(allowed.has(key), `Unknown option: ${key}`);
    const value = argv[index + 1];
    assert.ok(value && !value.startsWith('--'), `Missing value for ${key}`);
    assert.ok(!Object.hasOwn(values, key), `Duplicate option: ${key}`);
    values[key] = value;
  }
  return values;
}

function usage() {
  return [
    'Usage:',
    '  node scripts/runtime/openclaw-core/artifact.mjs promote --build-deps-root <pinned-build-dependencies> --verification-root <new-output-directory>',
    '  node scripts/runtime/openclaw-core/artifact.mjs verify --build-deps-root <pinned-build-dependencies> --verification-root <new-output-directory>',
    '',
    `Promote consumes accepted WP06 C0 candidates and writes only ${DESTINATION}/ when absent.`,
  ].join('\n');
}

async function main(argv) {
  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === '-h') {
    process.stdout.write(`${usage()}\n`);
    return;
  }
  assert.ok(command === 'promote' || command === 'verify', `Unknown command: ${command}`);
  if (rest.includes('--help') || rest.includes('-h')) {
    process.stdout.write(`${usage()}\n`);
    return;
  }
  const options = parseOptions(rest, new Set(['--build-deps-root', '--verification-root']));
  assert.ok(options['--build-deps-root'], 'Required option missing: --build-deps-root');
  assert.ok(options['--verification-root'], 'Required option missing: --verification-root');
  if (command === 'promote') await promote(options);
  else await verifyPromoted(options);
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(scriptPath)) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error?.stack ?? error}\n`);
    process.exitCode = 1;
  });
}
