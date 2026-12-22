import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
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

const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);

if (process.platform !== 'win32' || process.arch !== 'x64') {
  throw new Error('EggDone 发布包当前只支持 Windows x64');
}

const packageMeta = JSON.parse(readFileSync('package.json', 'utf8'));
const nshMeta = JSON.parse(readFileSync('nsh/nsh.json', 'utf8'));
if (packageMeta.version !== nshMeta.version) {
  throw new Error(`package.json 与 nsh/nsh.json 版本不一致：${packageMeta.version} / ${nshMeta.version}`);
}

const version = packageMeta.version;
const releaseName = `EggDone-${version}-windows-x64`;
const output = resolve(process.env.EGGDONE_RELEASE_OUT_DIR || join('package', releaseName));
const archive = resolve(process.env.EGGDONE_RELEASE_ARCHIVE || join('package', `${releaseName}.zip`));
for (const path of [output, archive]) {
  if (existsSync(path)) throw new Error(`发布产物已存在，为避免覆盖不会继续：${path}`);
}

const work = mkdtempSync(join(tmpdir(), 'eggdone-release-'));
const desktopOutput = join(work, 'desktop');
const pnpm = 'pnpm';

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
  // Validate the whole repository before producing a release artifact.
  runPnpm(['release:check']);

  // Keep the desktop executable and the shared CLI executable in one bundle.
  mkdirSync(desktopOutput, { recursive: true });
  runPnpm(['nsh:exe'], { ...process.env, EGGDONE_NSH_OUT_DIR: desktopOutput });

  const desktop = join(desktopOutput, 'EggDone.exe');
  const cli = resolve('eggdone-core/target/release/eggdone-cli.exe');
  requireFile(desktop);
  requireFile(cli);

  mkdirSync(output, { recursive: true });
  copyFileSync(desktop, join(output, 'EggDone.exe'));
  copyFileSync(cli, join(output, 'eggdone-cli.exe'));
  copyFileSync('README.md', join(output, 'README.md'));
  copyFileSync('LICENSE', join(output, 'LICENSE'));
  copyFileSync('docs/NSH_CLI.md', join(output, 'NSH_CLI.md'));

  const files = ['EggDone.exe', 'eggdone-cli.exe', 'README.md', 'LICENSE', 'NSH_CLI.md'];
  const hashes = Object.fromEntries(files.map(file => [file, sha256(join(output, file))]));
  writeFileSync(
    join(output, 'SHA256SUMS.txt'),
    files.map(file => `${hashes[file]}  ${file}`).join('\n') + '\n',
  );
  writeFileSync(
    join(output, 'RELEASE-MANIFEST.json'),
    `${JSON.stringify({
      name: 'EggDone',
      version,
      platform: 'windows-x64',
      executables: {
        desktop: 'EggDone.exe',
        cli: 'eggdone-cli.exe',
        cliModes: ['command', 'mcp --stdio', 'http'],
      },
      files,
      sha256: hashes,
    }, null, 2)}\n`,
  );

  execFileSync('tar.exe', ['-a', '-c', '-f', archive, '-C', dirname(output), basename(output)], {
    cwd: root,
    stdio: 'inherit',
  });
  console.log(`Built ${output}`);
  console.log(`Built ${archive}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
