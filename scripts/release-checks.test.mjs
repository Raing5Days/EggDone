import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import {
  appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readReleaseBase, validateReleaseVersion, verifyUpdate } from './release-checks.mjs';

const base = { id: 'test.eggdone', version: '1.0.12', build: 9 };
const version = '1.0.13';
const candidate = { ...base, version, packageVersion: version, build: 10 };

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'eggdone test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('compare numeric components and require both version and build to advance', () => {
  validateReleaseVersion(candidate, base);
  validateReleaseVersion(candidate, { ...base, version: '1.0.9' });
  for (const build of [0, 9, 10.5, '10', 2 ** 53]) {
    assert.throws(() => validateReleaseVersion({ ...candidate, build }, base), /正安全整数/);
  }
  for (const version of ['1.0.12', '0.9.99', '1.0.13-rc', '1.01.0']) {
    assert.throws(() => validateReleaseVersion({ ...candidate, version, packageVersion: version }, base), /版本/);
  }
  assert.throws(() => validateReleaseVersion({ ...candidate, packageVersion: '1.0.14' }, base), /不一致/);
  for (const prev of [null, {}, { ...base, build: -1 }, { ...base, id: 'other' }]) {
    assert.throws(() => validateReleaseVersion(candidate, prev), /基线无效/);
  }
});

test('exported source needs an explicit, readable baseline', t => {
  const dir = temp(t);
  const file = join(dir, 'base.json');
  assert.throws(() => readReleaseBase(dir, ''), /EGGDONE_RELEASE_BASE/);
  writeFileSync(file, '{');
  assert.throws(() => readReleaseBase(dir, file), /无法读取发布基线/);
  writeFileSync(file, '\uFEFF' + JSON.stringify(base));
  assert.deepEqual(readReleaseBase(dir, file), base);
});

const zip = 'EggDone-1.0.13-windows-x86_64.zip';
const entry = {
  url: `https://github.com/Raing5Days/EggDone/releases/download/nsh-1.0.13/${zip}`,
  size: 3, sha256: createHash('sha256').update('zip').digest('hex'),
};
const manifest = { id: base.id, version, platforms: { 'windows-x86_64': entry } };

function fixture(dir) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const x = publicKey.export({ format: 'jwk' }).x;
  const updater = { publicKey: Buffer.from(x, 'base64url').toString('base64') };
  function issue(value = manifest, prefix = 'nsh-updater-manifest\0') {
    const json = JSON.stringify(value, null, 2) + '\n';
    const sig = sign(null, Buffer.from(prefix + json), privateKey);
    writeFileSync(join(dir, 'latest.json'), json);
    writeFileSync(join(dir, 'latest.json.sig'), sig.toString('base64') + '\r\n');
  }
  writeFileSync(join(dir, zip), 'zip');
  issue();
  return { nsh: { ...candidate, updater }, issue };
}

test('NSH frame and exact bytes are required even for equivalent JSON', t => {
  const dir = temp(t);
  const { nsh, issue } = fixture(dir);
  const verify = () => verifyUpdate(nsh, dir);
  verify();
  const other = fixture(temp(t));
  assert.throws(() => verifyUpdate(other.nsh, dir), /签名验证失败/);
  appendFileSync(join(dir, 'latest.json'), ' ');
  assert.throws(verify, /签名验证失败/);
  issue(manifest, '');
  assert.throws(verify, /签名验证失败/);
  appendFileSync(join(dir, 'latest.json.sig'), '!');
  assert.throws(verify, /Base64/);
});

test('reject inconsistent signed metadata and same-length archive corruption', t => {
  const dir = temp(t);
  const { nsh, issue } = fixture(dir);
  const verify = () => verifyUpdate(nsh, dir);
  for (const [change, reason] of [
    [{ id: 'other' }, /应用 ID/], [{ version: '1.0.14' }, /版本/], [{ platforms: {} }, /windows-x86_64/],
    [{ platforms: { 'windows-x86_64': { ...entry, url: entry.url + '?other' } } }, /URL/],
  ]) {
    issue({ ...manifest, ...change });
    assert.throws(verify, reason);
  }
  issue();
  writeFileSync(join(dir, zip), 'shortened');
  assert.throws(verify, /大小/);
  writeFileSync(join(dir, zip), 'zap');
  assert.throws(verify, /SHA-256/);
});

function exported(t) {
  const dir = temp(t);
  const { nsh } = fixture(dir);
  for (const name of ['scripts', 'nsh']) mkdirSync(join(dir, name));
  for (const name of ['release-package.mjs', 'release-checks.mjs']) {
    copyFileSync(new URL(name, import.meta.url), join(dir, 'scripts', name));
  }
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ version }));
  writeFileSync(join(dir, 'nsh/nsh.json'), JSON.stringify(nsh));
  function run(...args) {
    const env = {
      SystemRoot: process.env.SystemRoot, PATH: dir, TEMP: dir, TMP: dir, TMPDIR: dir,
      EGGDONE_RELEASE_BASE: join(dir, 'base.json'), EGGDONE_UPDATE_KEY: join(dir, 'fixture.key'),
    };
    return spawnSync(process.execPath, args, { cwd: dir, env, encoding: 'utf8', timeout: 10000 });
  }
  return { dir, run };
}

test('--verify works without Git, baseline, signing key or build tools', t => {
  const { dir, run } = exported(t);
  const verify = () => run('scripts/release-package.mjs', '--verify', '.');
  const valid = verify();
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /验证通过/);
  appendFileSync(join(dir, zip), 'x');
  const invalid = verify();
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /大小/);
  assert.doesNotMatch(invalid.stdout, /验证通过|打包完成/);
});

const windowsX64 = process.platform === 'win32' && process.arch === 'x64';

test('packaging rejects stale builds before compilation and retains only staging files on bad signatures',
  { skip: !windowsX64 }, t => {
    const { dir, run } = exported(t);
    for (const file of ['node_modules/.eggdone-cargo/nsh/bin/nsh.exe', 'eggdone-core/target/release/eggdone-cli.exe']) {
      mkdirSync(join(dir, file, '..'), { recursive: true });
      writeFileSync(join(dir, file), 'fixture');
    }
    writeFileSync(join(dir, 'fixture.key'), 'fixture');
    // Only the child process sees fake external tools. The real packaging and verification code runs.
    writeFileSync(join(dir, 'tools.cjs'), `
      const { copyFileSync, mkdirSync, writeFileSync } = require('node:fs');
      const { join } = require('node:path');
      require('node:child_process').execFileSync = (cmd, args) => {
        if (args.includes('pnpm.cmd release:check')) return console.log('build-called');
        const out = args.at(-1);
        if (args[0] === 'scripts/nsh.mjs') {
          mkdirSync(join(out, 'EggDone'));
          writeFileSync(join(out, 'EggDone.zip'), 'fixture');
          writeFileSync(join(out, 'EggDone.iss'), 'DisableDirPage=auto');
          copyFileSync('${zip}', join(out, '${zip}'));
          return;
        }
        if (args[0] === '/Q') return writeFileSync(join(args[1].slice(2), 'EggDone-setup.exe'), 'fixture');
        if (args[0] === 'update-manifest') {
          copyFileSync('latest.json', join(out, 'latest.json'));
          writeFileSync(join(out, 'latest.json.sig'), Buffer.alloc(64).toString('base64'));
          return;
        }
        throw new Error('unexpected external command: ' + cmd);
      };
      require('node:module').syncBuiltinESMExports();
    `);
    const pack = () => run('--require', './tools.cjs', 'scripts/release-package.mjs');
    const path = join(dir, 'base.json');
    writeFileSync(path, JSON.stringify({ ...base, build: candidate.build }));
    const stale = pack();
    assert.equal(stale.status, 1, stale.stderr);
    assert.match(stale.stderr, /build 必须/);
    assert.doesNotMatch(stale.stdout, /build-called/);
    assert.equal(readdirSync(dir).some(name => name.startsWith('eggdone-release-')), false);

    writeFileSync(path, JSON.stringify(base));
    const failed = pack();
    assert.equal(failed.status, 1, failed.stderr);
    assert.match(failed.stderr, /签名验证失败/);
    assert.equal(failed.stdout.match(/build-called/g)?.length, 1);
    assert.doesNotMatch(failed.stdout, /Built |打包完成/);
    assert.equal(existsSync(join(dir, 'package')), false);
    const command = failed.stderr.match(/--verify "([^"]+)" "([^"]+)"/);
    assert.ok(command, failed.stderr);
    const [, manifestDir, archive] = command;
    assert.ok(existsSync(join(manifestDir, 'latest.json.sig')));
    copyFileSync(join(dir, 'latest.json.sig'), join(manifestDir, 'latest.json.sig'));
    const verified = run('--require', './tools.cjs', 'scripts/release-package.mjs', '--verify', manifestDir, archive);
    assert.equal(verified.status, 0, verified.stderr);
    assert.match(verified.stdout, /验证通过/);
    assert.doesNotMatch(verified.stdout, /build-called|打包完成/);
  });
