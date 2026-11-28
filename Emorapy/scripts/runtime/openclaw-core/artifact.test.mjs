import assert from 'node:assert/strict';
import test from 'node:test';
import { createDeterministicTarGz, parseDeterministicTarGz } from './artifact.mjs';

test('source archive is deterministic and preserves sorted file bytes', () => {
  const files = [
    { path: 'upstream/zeta.ts', bytes: Buffer.from('zeta\n') },
    { path: 'metadata/recipe.json', bytes: Buffer.from('{"formatVersion":1}\n') },
    { path: 'upstream/alpha.ts', bytes: Buffer.from('alpha\n') },
  ];
  const first = createDeterministicTarGz(files);
  const second = createDeterministicTarGz([...files].reverse());
  assert.deepEqual(first, second);
  const parsed = parseDeterministicTarGz(first);
  assert.deepEqual(parsed.map((file) => [file.path, file.bytes.toString('utf8')]), [
    ['metadata/recipe.json', '{"formatVersion":1}\n'],
    ['upstream/alpha.ts', 'alpha\n'],
    ['upstream/zeta.ts', 'zeta\n'],
  ]);
});

test('source archive rejects absolute and parent traversal paths', () => {
  assert.throws(() => createDeterministicTarGz([{ path: '/absolute.ts', bytes: Buffer.from('x') }]), /unsafe archive path/);
  assert.throws(() => createDeterministicTarGz([{ path: 'upstream/../escape.ts', bytes: Buffer.from('x') }]), /unsafe archive path/);
});
