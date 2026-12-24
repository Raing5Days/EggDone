import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  readReleaseBase, releaseBaseUrl, updateArchiveName, validateReleaseVersion, verifyUpdate,
} from './release-checks.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const packageMeta = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const nshMeta = JSON.parse(readFileSync(join(root, 'nsh/nsh.json'), 'utf8'));
const version = packageMeta.version;

// Resolve verification paths from the caller, without Git, build tools or the signing key.
if (process.argv.length > 2) {
  const [mode, dir, zip, ...extra] = process.argv.slice(2);
  if (mode !== '--verify' || !dir || extra.length) {
    throw new Error('用法：node scripts/release-package.mjs --verify <清单目录> [更新归档路径]');
  }
  if (version !== nshMeta.version) throw new Error('package.json 与 nsh/nsh.json 版本不一致');
  verifyUpdate(nshMeta, dir, zip);
  console.log(`EggDone ${version} 更新清单签名、应用 ID、版本、URL、大小和 SHA-256 验证通过。`);
  process.exit(0);
}

if (process.platform !== 'win32' || process.arch !== 'x64') {
  throw new Error('EggDone 发布包当前只支持 Windows x64');
}

process.chdir(root);
validateReleaseVersion({ ...nshMeta, packageVersion: version }, readReleaseBase(root));
const releaseName = `EggDone-${version}-windows-x64`;
const defaultPackageDir = resolve('package');
const output = resolve(process.env.EGGDONE_RELEASE_OUT_DIR || join(defaultPackageDir, releaseName));
const archive = resolve(process.env.EGGDONE_RELEASE_ARCHIVE || join(defaultPackageDir, `${releaseName}.zip`));
const cliName = `EggDone-CLI-${version}-windows-x64`;
const cliOutput = resolve(process.env.EGGDONE_RELEASE_CLI_OUT_DIR || join(defaultPackageDir, cliName));
const cliArchive = resolve(process.env.EGGDONE_RELEASE_CLI_ARCHIVE || join(defaultPackageDir, `${cliName}.zip`));
const desktopArchive = resolve(process.env.EGGDONE_RELEASE_DESKTOP_ARCHIVE || join(defaultPackageDir, updateArchiveName(version)));
const installer = resolve(process.env.EGGDONE_RELEASE_INSTALLER || join(defaultPackageDir, `EggDone-${version}-windows-x64-setup.exe`));
const key = resolve(process.env.EGGDONE_UPDATE_KEY || join(process.env.LOCALAPPDATA ?? tmpdir(), 'EggDone', 'release-keys', 'update.secret'));
const ns = join(root, 'node_modules', '.eggdone-cargo', 'nsh', 'bin', 'nsh.exe');
// Git Bash can put GNU tar first on PATH, which interprets drive letters as remote hosts.
const tar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
const isccCandidates = [
  ...((process.env.PATH ?? '').split(';').filter(Boolean).map(dir => join(dir, 'ISCC.exe'))),
  join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Inno Setup 6', 'ISCC.exe'),
  join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Inno Setup 6', 'ISCC.exe'),
  join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Inno Setup 6', 'ISCC.exe'),
];
const iscc = isccCandidates.find(path => existsSync(path));
const updateManifestOutput = join(dirname(desktopArchive), 'latest.json');
const updateSignatureOutput = join(dirname(desktopArchive), 'latest.json.sig');
const paths = [output, archive, cliOutput, cliArchive, desktopArchive, installer, updateManifestOutput, updateSignatureOutput];
for (const path of paths) {
  if (existsSync(path)) throw new Error(`发布产物已存在，为避免覆盖不会继续：${path}`);
}
if (!existsSync(key)) throw new Error(`找不到 NSH updater 私钥：${key}。私钥应保存在仓库外，并可用 EGGDONE_UPDATE_KEY 指定。`);
if (!existsSync(ns)) throw new Error(`找不到 NSH 工具：${ns}`);

const work = mkdtempSync(join(tmpdir(), 'eggdone-release-'));
const officialOutput = join(work, 'official');
const manifestOutput = join(work, 'manifest');
const pnpm = 'pnpm';
let retainWork = false;

function runPnpm(args, env = process.env) {
  // Windows package managers are .cmd shims and need cmd.exe to launch from Node.
  const command = process.platform === 'win32' ? 'cmd.exe' : pnpm;
  const commandArgs = process.platform === 'win32'
    ? ['/d', '/s', '/c', `pnpm.cmd ${args.join(' ')}`]
    : args;
  execFileSync(command, commandArgs, {
    cwd: root,
    env,
    stdio: 'inherit',
  });
}

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex').toUpperCase();
}

function requireFile(path) {
  if (!existsSync(path)) throw new Error(`缺少构建产物：${path}`);
}

try {
  runPnpm(['release:check']);
  mkdirSync(officialOutput, { recursive: true });
  mkdirSync(manifestOutput, { recursive: true });
  execFileSync(process.execPath, ['scripts/nsh.mjs', 'package', '--target', 'windows', '--out', officialOutput], {
    cwd: root,
    stdio: 'inherit',
  });

  const officialDir = join(officialOutput, 'EggDone');
  const officialZip = join(officialOutput, 'EggDone.zip');
  const installerScript = join(officialOutput, 'EggDone.iss');
  const officialInstaller = join(officialOutput, 'EggDone-setup.exe');
  const updateArchive = join(officialOutput, updateArchiveName(version));
  const cli = resolve('eggdone-core/target/release/eggdone-cli.exe');
  for (const path of [officialDir, officialZip, installerScript, updateArchive, cli]) requireFile(path);

  // Always show the directory page. Inno Setup keeps the previous install path as its default,
  // while still allowing users to choose another directory during a manual install or upgrade.
  const generatedInstallerScript = readFileSync(installerScript, 'utf8');
  if (!generatedInstallerScript.includes('DisableDirPage=auto')) {
    throw new Error('NSH installer script changed unexpectedly and no longer contains DisableDirPage=auto');
  }
  writeFileSync(installerScript, generatedInstallerScript.replace('DisableDirPage=auto', 'DisableDirPage=no'));
  if (iscc) {
    execFileSync(iscc, ['/Q', `/O${officialOutput}`, installerScript], { cwd: root, stdio: 'inherit' });
    requireFile(officialInstaller);
  } else {
    console.warn('未找到 Inno Setup 6，跳过安装器 EXE。其余桌面、更新器和 CLI 发行物会继续生成。');
  }

  const notes = process.env.EGGDONE_RELEASE_NOTES
    ? resolve(process.env.EGGDONE_RELEASE_NOTES)
    : join(manifestOutput, 'release-notes.md');
  if (!process.env.EGGDONE_RELEASE_NOTES) {
    writeFileSync(notes, `EggDone ${version} 新增设置页手动检查更新，并提供可选择安装目录的 Windows 安装器。\n`);
  }
  requireFile(notes);
  execFileSync(ns, ['update-manifest', updateArchive, '--entry', 'nsh', '--key', key,
    '--base-url', releaseBaseUrl(version),
    '--notes', notes,
    '--out', manifestOutput], { cwd: root, stdio: 'inherit' });
  const updateManifest = join(manifestOutput, 'latest.json');
  const updateSignature = join(manifestOutput, 'latest.json.sig');
  try {
    requireFile(updateManifest);
    requireFile(updateSignature);
    verifyUpdate(nshMeta, manifestOutput, updateArchive);
  } catch (error) {
    retainWork = true;
    console.error(`未交付发布包，临时文件保留在 ${work}。复验命令：`);
    console.error(`node scripts/release-package.mjs --verify "${manifestOutput}" "${updateArchive}"`);
    throw error;
  }

  if (iscc) {
    mkdirSync(dirname(installer), { recursive: true });
    copyFileSync(officialInstaller, installer);
  }

  mkdirSync(output, { recursive: true });
  cpSync(officialDir, output, { recursive: true });
  mkdirSync(dirname(desktopArchive), { recursive: true });
  copyFileSync(updateArchive, desktopArchive);
  copyFileSync(updateManifest, updateManifestOutput);
  copyFileSync(updateSignature, updateSignatureOutput);
  copyFileSync(updateManifest, join(output, 'latest.json'));
  copyFileSync(updateSignature, join(output, 'latest.json.sig'));

  mkdirSync(cliOutput, { recursive: true });
  copyFileSync(cli, join(cliOutput, 'eggdone-cli.exe'));
  copyFileSync('README.md', join(cliOutput, 'README.md'));
  copyFileSync('LICENSE', join(cliOutput, 'LICENSE'));
  copyFileSync('docs/NSH_CLI.md', join(cliOutput, 'NSH_CLI.md'));
  const cliFiles = ['eggdone-cli.exe', 'README.md', 'LICENSE', 'NSH_CLI.md'];
  const cliHashes = Object.fromEntries(cliFiles.map(file => [file, sha256(join(cliOutput, file))]));
  writeFileSync(join(cliOutput, 'SHA256SUMS.txt'), cliFiles.map(file => `${cliHashes[file]}  ${file}`).join('\n') + '\n');
  writeFileSync(join(cliOutput, 'RELEASE-MANIFEST.json'), `${JSON.stringify({
    name: 'EggDone CLI', version, platform: 'windows-x64',
    executables: { cli: 'eggdone-cli.exe', cliModes: ['command', 'mcp --stdio', 'http'] },
    files: cliFiles, sha256: cliHashes,
  }, null, 2)}\n`);

  execFileSync(tar, ['-a', '-c', '-f', archive, '-C', dirname(output), basename(output)], { cwd: root, stdio: 'inherit' });
  execFileSync(tar, ['-a', '-c', '-f', cliArchive, '-C', dirname(cliOutput), basename(cliOutput)], { cwd: root, stdio: 'inherit' });
  console.log(`Built ${output}`);
  console.log(`Built ${archive}`);
  if (existsSync(installer)) console.log(`Built ${installer}`);
  console.log(`Built ${desktopArchive}`);
  console.log(`Built ${cliOutput}`);
  console.log(`Built ${cliArchive}`);
  console.log(`Built ${updateManifestOutput}`);
  console.log(`Built ${updateSignatureOutput}`);
  console.log(`本地打包完成。请将清单、签名和所有发行物上传到 nsh-${version} 的草稿 Release，核对附件后发布并设为 Latest。`);
  console.log('发布后请确认 https://github.com/Raing5Days/EggDone/releases/latest/download/latest.json 可访问。');
} finally {
  if (!retainWork) rmSync(work, { recursive: true, force: true });
}
