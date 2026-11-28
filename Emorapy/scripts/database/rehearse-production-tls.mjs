// Local-only ENV-001 transport rehearsal. Never reads Railway credentials.
// Retains labelled fixtures on success/failure for exact operator inspection.
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const image = 'ghcr.io/railwayapp-templates/postgres-ssl@sha256:e617e80d34d40def28ab197662197acc5cd6c1dc120db9cf38d835a2386c226c';
const run = `emorapy-env001-production-tls-${randomUUID().slice(0, 8)}`;
const volume = `${run}-data`;
const script = fileURLToPath(new URL('./production-tls.sh', import.meta.url));
const remoteScript = '/var/lib/postgresql/data/production-tls-rehearsal.sh';
const root = '/var/lib/postgresql/data/emorapy-production-tls';
const containers = [];
const signalMode = 'nested-group';
assert.equal(process.argv.length, 2, 'no arguments accepted');
const receipt = { run, image, volume, containers, signalMode, scriptSha256: createHash('sha256').update(readFileSync(script)).digest('hex'), passed: [] };
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 45000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const inside = (id, ...args) => docker('exec', id, ...args);
const pause = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const pass = (name) => { receipt.passed.push(name); console.log(`PASS ${name}`); };
const originalFiles = ['/var/lib/postgresql/data/certs/root.crt', '/var/lib/postgresql/data/certs/root.key', '/var/lib/postgresql/data/certs/server.crt', '/var/lib/postgresql/data/certs/server.key'];
const fingerprint = (id, file) => inside(id, 'openssl', 'x509', '-in', file, '-noout', '-fingerprint', '-sha256').split('=')[1].replaceAll(':', '').toLowerCase();
const sql = (id, text) => inside(id, 'psql', '-XAt', '-U', 'postgres', '-d', 'emorapy_test', '-v', 'ON_ERROR_STOP=1', '-c', text);

function start(name, command = ['/usr/local/bin/wrapper.sh', 'postgres', '-p', '5432', '-c', 'listen_addresses=*']) {
  const id = docker('run', '-d', '--platform', 'linux/amd64', '--name', name,
    '--label', `emorapy.task=${run}`, '--network', 'none', '--init',
    '--mount', `type=volume,source=${volume},target=/var/lib/postgresql`,
    '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-e', 'POSTGRES_DB=emorapy_test',
    '-e', 'PGDATA=/var/lib/postgresql/data/pgdata',
    '-e', 'RAILWAY_VOLUME_MOUNT_PATH=/var/lib/postgresql',
    '-e', 'RAILWAY_PROJECT_ID=c16febcf-8284-4d25-9dbb-db62cdd1fe37',
    '-e', 'RAILWAY_ENVIRONMENT_ID=31279dae-117a-4875-ac3a-579a5dfc65d6',
    '-e', 'RAILWAY_SERVICE_ID=790ffe6b-f3e7-47d6-8df2-8651cd6d0ea4',
    '-e', 'RAILWAY_PRIVATE_DOMAIN=emorapy-v2-production-postgres.railway.internal',
    '--entrypoint', '/sbin/docker-init', image,
    '-s', '-g', '--', '/bin/bash', ...command);
  containers.push({ name, id });
  return id;
}

async function ready(id) {
  for (let i = 0; i < 60; i++) {
    try { if (sql(id, 'select 1') === '1') return; } catch { /* bounded startup */ }
    const state = JSON.parse(docker('inspect', '--format', '{{json .State}}', id));
    assert.equal(state.Running, true, `container exited: ${state.ExitCode}`);
    await pause(500);
  }
  throw new Error('database readiness timed out');
}

function deny(fn, message) {
  assert.throws(fn, error => `${error.stderr || ''}`.includes(message));
}

function tls(id, host, ca = `${root}/root.crt`) {
  // hostaddr keeps the fixture offline while libpq verifies the requested host.
  return inside(id, 'psql', '-XAt', '-d',
    `host=${host} hostaddr=127.0.0.1 port=5432 user=postgres dbname=emorapy_test sslmode=verify-full sslrootcert=${ca} connect_timeout=3`,
    '-c', 'select ssl from pg_stat_ssl where pid=pg_backend_pid()');
}

function servedFingerprint(id) {
  const output = inside(id, 'openssl', 's_client', '-starttls', 'postgres', '-connect',
    '127.0.0.1:5432', '-CAfile', `${root}/root.crt`, '-verify_hostname',
    'emorapy-v2-production-postgres.railway.internal', '-verify_return_error', '-showcerts');
  const pem = output.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/);
  assert.ok(pem, 'peer certificate was not returned');
  return new X509Certificate(pem[0]).fingerprint256.replaceAll(':', '').toLowerCase();
}

async function reloadAndVerify(id) {
  assert.equal(sql(id, 'select pg_reload_conf()'), 't');
  const expected = fingerprint(id, `${root}/current/server.crt`);
  for (let i = 0; i < 20; i++) {
    if (servedFingerprint(id) === expected) return;
    await pause(100);
  }
  throw new Error('server did not adopt the selected certificate');
}

try {
  docker('volume', 'create', '--label', `emorapy.task=${run}`, volume);
  const first = start(`${run}-baseline`);
  console.log(JSON.stringify({ run, volume, initialContainer: first }));
  await ready(first);
  const manifest = JSON.parse(docker('inspect', first))[0];
  assert.equal(manifest.HostConfig.NetworkMode, 'none');
  assert.equal(manifest.Mounts.length, 1);
  assert.equal(manifest.Mounts[0].Name, volume);
  receipt.imageScripts = inside(first, 'sha256sum', '/usr/local/bin/wrapper.sh', '/docker-entrypoint-initdb.d/init-ssl.sh');
  receipt.postgres = inside(first, 'postgres', '--version');
  assert.ok(receipt.postgres.includes('18.6'), 'Production engine differs');
  assert.equal(inside(first, 'sha256sum', '/usr/local/bin/wrapper.sh').split(' ')[0], '7f986e8a8e04698dc001f701fe944f0f70277881f30ab4a61be3b50ceed9e665', 'Production wrapper differs');
  assert.equal(inside(first, 'sha256sum', '/docker-entrypoint-initdb.d/init-ssl.sh').split(' ')[0], '379f81bd36b59a2498c25f83823b56311cf01b5c08090397a397f3ab0558f9fa', 'Production TLS initializer differs');
  assert.equal(inside(first, 'sha256sum', '/usr/local/bin/docker-entrypoint.sh').split(' ')[0], '9c440299ae04a0a79d55b8bf03307036d890a40979d2fb698073c9050d4b20a5', 'Production entrypoint differs');
  pass('Production image, engine and three upstream operators match authenticated readback');
  const original = inside(first, 'sha256sum', ...originalFiles);
  const ca = fingerprint(first, originalFiles[0]);
  receipt.ca = ca;
  docker('cp', script, `${first}:${remoteScript}`);
  const call = (id, action, ...args) => inside(id, '/bin/bash', remoteScript, action, ca, ...args);
  call(first, 'ensure');
  const generation1 = inside(first, 'readlink', `${root}/current`);
  call(first, 'ensure');
  assert.equal(inside(first, 'readlink', `${root}/current`), generation1);
  assert.equal(inside(first, 'sha256sum', ...originalFiles), original);
  pass('issuance, idempotency and original certificate preservation');
  deny(() => inside(first, '/bin/bash', remoteScript, 'ensure', '0'.repeat(64)), 'CA identity changed');
  deny(() => inside(first, 'env', 'RAILWAY_SERVICE_ID=not-the-target', '/bin/bash', remoteScript, 'ensure', ca), 'wrong Railway target');
  deny(() => inside(first, 'env', 'RAILWAY_PROJECT_ID=not-the-project', '/bin/bash', remoteScript, 'ensure', ca), 'wrong Railway target');
  deny(() => inside(first, 'env', 'RAILWAY_ENVIRONMENT_ID=4fbf8308-fdf1-4f6f-ae46-72efa9e31f17', '/bin/bash', remoteScript, 'ensure', ca), 'wrong Railway target');
  deny(() => inside(first, 'env', 'RAILWAY_PRIVATE_DOMAIN=emorapy-v2-postgres.railway.internal', '/bin/bash', remoteScript, 'ensure', ca), 'wrong private hostname');
  deny(() => call(first, 'activate', '../certs'), 'generation validation failed');
  assert.equal(inside(first, 'readlink', `${root}/current`), generation1);
  pass('wrong identity and invalid recovery fail before activation');
  sql(first, "create table tls_rehearsal_marker(value text); insert into tls_rehearsal_marker values ('fictional-persistence-marker')");
  docker('stop', '--time', '10', first);
  receipt.baselineExit = JSON.parse(docker('inspect', '--format', '{{json .State}}', first)).ExitCode;
  assert.equal(receipt.baselineExit, 0, 'baseline did not shut down cleanly');
  const active = start(`${run}-tls`, [remoteScript, 'launch', ca]);
  await ready(active);
  assert.equal(tls(active, 'emorapy-v2-production-postgres.railway.internal'), 't');
  assert.equal(tls(active, 'localhost'), 't');
  deny(() => tls(active, 'sakura.proxy.rlwy.net'), 'does not match host name');
  deny(() => tls(active, 'emorapy-v2-staging-postgres.railway.internal'), 'does not match host name');
  deny(() => tls(active, 'wrong.proxy.rlwy.net'), 'does not match host name');
  deny(() => tls(active, 'emorapy-v2-production-postgres.railway.internal', '/etc/ssl/certs/ca-certificates.crt'), 'certificate verify failed');
  assert.equal(sql(active, 'select value from tls_rehearsal_marker'), 'fictional-persistence-marker');
  pass('real PostgreSQL TLS, hostname/trust negatives and replacement-container persistence');
  const beforeRenew = fingerprint(active, `${root}/current/server.crt`);
  call(active, 'renew');
  const generation2 = inside(active, 'readlink', `${root}/current`);
  assert.notEqual(generation2, generation1);
  assert.notEqual(fingerprint(active, `${root}/current/server.crt`), beforeRenew);
  assert.equal(fingerprint(active, `${root}/root.crt`), ca);
  await reloadAndVerify(active);
  assert.equal(tls(active, 'emorapy-v2-production-postgres.railway.internal'), 't');
  call(active, 'activate', generation1);
  await reloadAndVerify(active);
  assert.equal(tls(active, 'emorapy-v2-production-postgres.railway.internal'), 't');
  assert.equal(fingerprint(active, `${root}/current/server.crt`), beforeRenew);
  pass('stable-CA renewal and explicit previous-generation recovery');
  const partial = inside(active, 'mktemp', '-d', `${root}/generation.XXXXXXXXXX`);
  deny(() => call(active, 'activate', partial.split('/').at(-1)), 'generation validation failed');
  inside(active, 'chmod', '644', `${root}/${generation1}/server.key`);
  deny(() => call(active, 'check'), 'renewal or repair required');
  inside(active, 'chmod', '600', `${root}/${generation1}/server.key`);
  assert.equal(inside(active, 'readlink', `${root}/current`), generation1);
  pass('partial generation and unsafe key permissions are rejected');
  // Fault injection only into this run's generated fixture certificate store.
  const expired = inside(active, 'mktemp', '-d', `${root}/generation.XXXXXXXXXX`);
  inside(active, 'cp', `${root}/${generation1}/server.key`, `${expired}/server.key`);
  inside(active, 'chown', 'postgres:postgres', `${expired}/server.key`);
  inside(active, 'openssl', 'x509', '-req', '-in', `${root}/${generation1}/server.csr`,
    '-CA', `${root}/root.crt`, '-CAkey', `${root}/root.key`, '-set_serial', '123',
    '-days', '0', '-sha256', '-extfile', `${root}/${generation1}/extensions.cnf`, '-out', `${expired}/server.crt`);
  deny(() => call(active, 'activate', expired.split('/').at(-1)), 'generation validation failed');
  inside(active, 'ln', '-sfn', expired.split('/').at(-1), `${root}/current`);
  call(active, 'ensure');
  assert.notEqual(inside(active, 'readlink', `${root}/current`), expired.split('/').at(-1));
  await reloadAndVerify(active);
  assert.equal(tls(active, 'emorapy-v2-production-postgres.railway.internal'), 't');
  pass('expired leaf refused on recovery and replaced by automatic ensure');
  const beforeCaFailure = inside(active, 'readlink', `${root}/current`);
  inside(active, 'cp', `${root}/root.crt`, `${root}/rehearsal-original-ca.crt`);
  inside(active, 'openssl', 'req', '-new', '-x509', '-key', `${root}/root.key`,
    '-days', '1', '-subj', '/CN=fixture-expiring-ca', '-out', `${root}/root.crt`);
  const shortCa = fingerprint(active, `${root}/root.crt`);
  deny(() => inside(active, '/bin/bash', remoteScript, 'renew', shortCa), 'CA rotation required');
  assert.equal(inside(active, 'readlink', `${root}/current`), beforeCaFailure);
  inside(active, 'cp', `${root}/rehearsal-original-ca.crt`, `${root}/root.crt`);
  assert.equal(fingerprint(active, `${root}/root.crt`), ca);
  pass('near-expiry CA fails closed without replacing current generation');
  await Promise.all([1, 2].map(() => promisify(execFile)('docker',
    ['exec', active, '/bin/bash', remoteScript, 'renew', ca], { timeout: 45000 })));
  call(active, 'check');
  await reloadAndVerify(active);
  pass('concurrent renewals serialize and serve a matching key pair');
  call(active, 'activate', generation1);
  await reloadAndVerify(active);
  const restartAt = new Date().toISOString();
  docker('restart', '--time', '10', active);
  await ready(active);
  const restartResult = spawnSync('docker', ['logs', '--since', restartAt, active], { encoding: 'utf8', timeout: 5000 });
  assert.equal(restartResult.status, 0);
  const restartLogs = restartResult.stdout + restartResult.stderr;
  assert.ok(restartLogs.includes('database system is shut down'), 'restart lacks fresh clean shutdown proof');
  assert.ok(!/not properly shut down|database system was interrupted|automatic recovery in progress/.test(restartLogs), 'restart required crash recovery');
  assert.equal(tls(active, 'emorapy-v2-production-postgres.railway.internal'), 't');
  assert.equal(inside(active, 'readlink', `${root}/current`), generation1);
  assert.equal(sql(active, 'select value from tls_rehearsal_marker'), 'fictional-persistence-marker');
  assert.equal(inside(active, 'sha256sum', ...originalFiles), original);
  call(active, 'check');
  pass('container restart preserves data, original certificates and verified TLS');
  const stopAt = new Date().toISOString();
  docker('stop', '--signal', 'SIGTERM', '--time', '10', active);
  receipt.tlsExit = JSON.parse(docker('inspect', '--format', '{{json .State}}', active)).ExitCode;
  const logResult = spawnSync('docker', ['logs', '--since', stopAt, active], { encoding: 'utf8', timeout: 5000 });
  assert.equal(logResult.status, 0);
  const logs = logResult.stdout + logResult.stderr;
  receipt.cleanShutdown = logs.includes('database system is shut down');
  assert.equal(receipt.cleanShutdown, true, 'clean shutdown not observed');
  assert.equal(receipt.tlsExit, 0, 'database did not stop cleanly');
  pass('SIGINT restart and SIGTERM stop have fresh clean-shutdown proof');
  receipt.result = 'PASS';
} catch (error) {
  receipt.result = 'FAIL';
  receipt.error = error.message;
  receipt.detail = String(error.stderr || '').slice(0, 1600);
  process.exitCode = 1;
} finally {
  // Only exact containers created by this run may be stopped; nothing is deleted.
  receipt.stopErrors = [];
  for (const { id } of containers) {
    try {
      assert.equal(docker('inspect', '--format', '{{index .Config.Labels "emorapy.task"}}', id), run);
      if (docker('inspect', '--format', '{{.State.Running}}', id) === 'true') docker('stop', '--time', '10', id);
      assert.equal(docker('inspect', '--format', '{{.State.Running}}', id), 'false');
    } catch (error) {
      receipt.stopErrors.push({ id, error: error.message });
      receipt.result = 'FAIL';
      process.exitCode = 1;
    }
  }
  receipt.rehearsalSha256 = createHash('sha256').update(readFileSync(fileURLToPath(import.meta.url))).digest('hex');
  receipt.finishedAt = new Date().toISOString();
  receipt.cleanup = 'exact labelled containers stopped; containers and volume retained';
  console.log(JSON.stringify(receipt, null, 2));
}
