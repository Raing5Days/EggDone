import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const platform = 'windows-x86_64';

export function releaseBaseUrl(version) {
  return `https://github.com/Raing5Days/EggDone/releases/download/nsh-${version}`;
}

export function updateArchiveName(version) {
  return `EggDone-${version}-${platform}.zip`;
}

export function readReleaseBase(root, file = process.env.EGGDONE_RELEASE_BASE) {
  try {
    // An exported tree may be nested inside an unrelated checkout.
    if (!existsSync(join(root, '.git'))) {
      if (!file) throw new Error('导出目录缺少 EGGDONE_RELEASE_BASE');
      return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    }
    const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
    const tag = git('tag', '--list', 'nsh-*', '--sort=-version:refname')
      .split(/\r?\n/).find(name => stable.test(name.slice(4)));
    if (!tag) throw new Error('没有找到 nsh-X.Y.Z 稳定标签');
    const meta = JSON.parse(git('show', `refs/tags/${tag}:nsh/nsh.json`));
    if (`nsh-${meta?.version}` !== tag) throw new Error(`${tag} 与标签内版本 ${meta?.version} 不一致`);
    return meta;
  } catch (error) {
    throw new Error(`无法读取发布基线：${error.message}。请同步稳定标签；无 Git 时用 EGGDONE_RELEASE_BASE 指定上一稳定标签的 nsh/nsh.json。`);
  }
}

function versionParts(value) {
  if (typeof value !== 'string' || !stable.test(value)) return null;
  const parts = value.split('.').map(Number);
  return parts.every(Number.isSafeInteger) ? parts : null;
}

export function validateReleaseVersion(candidate, previous) {
  const { packageVersion, version, build, id } = candidate;
  const current = versionParts(version);
  const base = versionParts(previous?.version);
  function fail(reason) {
    throw new Error(`${reason}。基线 ${previous?.version} (build ${previous?.build})，候选 package.json ${packageVersion}、nsh/nsh.json ${version} (build ${build})。请核对基线、同步两个版本并递增 build。`);
  }
  if (!base || !Number.isSafeInteger(previous.build) || previous.build <= 0 || !id || previous.id !== id) {
    fail('发布基线无效或应用 ID 不匹配');
  }
  if (packageVersion !== version) fail('两个版本不一致');
  if (!current) fail('候选版本必须是 X.Y.Z');
  const i = current.findIndex((part, index) => part !== base[index]);
  if (i < 0 || current[i] < base[i]) fail('版本必须高于上一稳定版');
  if (!Number.isSafeInteger(build) || build <= previous.build) fail('build 必须是高于上一稳定版的正安全整数');
}

function decodeBase64(text, length, field) {
  const value = typeof text === 'string' ? text.trim() : '';
  const raw = Buffer.from(value, 'base64');
  if (raw.length !== length || raw.toString('base64') !== value) throw new Error(`${field} 的 Base64 格式或长度错误`);
  return raw;
}

export function verifyUpdate(nsh, manifestDir, archive = join(manifestDir, updateArchiveName(nsh.version))) {
  if (!versionParts(nsh.version) || !nsh.id) throw new Error('nsh/nsh.json 的版本或应用 ID 无效');
  const rawKey = decodeBase64(nsh.updater?.publicKey, 32, '更新公钥');
  const key = createPublicKey({
    format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: rawKey.toString('base64url') },
  });
  const raw = readFileSync(join(manifestDir, 'latest.json'));
  const signature = decodeBase64(readFileSync(join(manifestDir, 'latest.json.sig'), 'utf8'), 64, '清单签名');
  // nsh-updater 0.11.0 signs the domain, a NUL and the exact bytes, including whitespace.
  const message = Buffer.concat([Buffer.from('nsh-updater-manifest\0'), raw]);
  if (!verify(null, message, key, signature)) throw new Error('latest.json 签名验证失败，请核对公钥和清单原始字节');

  const manifest = JSON.parse(raw.toString('utf8'));
  if (manifest?.id !== nsh.id) throw new Error('更新清单应用 ID 不匹配');
  if (manifest.version !== nsh.version) throw new Error(`更新清单版本不匹配，期望 ${nsh.version}`);
  const entry = manifest.platforms?.[platform];
  if (!entry) throw new Error(`更新清单缺少 ${platform}`);
  const expectedUrl = `${releaseBaseUrl(nsh.version)}/${updateArchiveName(nsh.version)}`;
  if (entry.url !== expectedUrl) throw new Error(`更新归档 URL 不匹配，期望 ${expectedUrl}`);
  const bytes = readFileSync(archive);
  if (entry.size !== bytes.length || !bytes.length) throw new Error(`更新归档大小不匹配：清单 ${entry.size}，文件 ${bytes.length}`);
  const hash = createHash('sha256').update(bytes).digest('hex');
  if (typeof entry.sha256 !== 'string' || entry.sha256.toLowerCase() !== hash) throw new Error('更新归档 SHA-256 不匹配');
}
