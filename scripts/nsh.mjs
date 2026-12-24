import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const tools = join(root, 'node_modules', '.eggdone-cargo');
const [action, ...args] = process.argv.slice(2);
const windows = process.platform === 'win32' && process.arch === 'x64';
const env = { ...process.env, CARGO_FORK_AUTO_UPDATE: '0' };

// Keep rustup's proxy and other projects' PATH untouched.
if (windows) {
  mkdirSync(tools, { recursive: true });
  const packages = [
    ['cargo.exe', 'huacnlee/cargo/releases/download/v0.103.0-2/cargo-0.103.0-2-x86_64-pc-windows-msvc.zip',
      '08a4ee20632364c124eba82358d3cc22d5ebe8c107050f40687987615e3f4fdf'],
    ['nsh/bin/nsh.exe', 'longbridge/nsh/releases/download/v0.11.0/nsh-windows-x86_64.zip',
      '3872f4cb9644823488c3324f5f98fb683cda577813d0f3163d3d110a228822f6'],
  ];
  for (const [binary, url, hash] of packages) {
    if (action === 'cargo' && binary !== 'cargo.exe') continue;
    if (existsSync(join(tools, binary))) continue;
    const dir = mkdtempSync(join(tmpdir(), 'eggdone-tools-'));
    try {
      const zip = join(dir, 'tool.zip');
      execFileSync('curl.exe', ['-fsSL', '--retry', '2', `https://github.com/${url}`, '-o', zip], { stdio: 'inherit' });
      if (createHash('sha256').update(readFileSync(zip)).digest('hex') !== hash) {
        throw new Error(`SHA256 mismatch for ${binary}`);
      }
      execFileSync('tar.exe', ['-xf', zip, '-C', tools]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  // Windows environments can contain Path instead of PATH.
  const key = Object.keys(env).find(name => name.toUpperCase() === 'PATH') ?? 'PATH';
  env[key] = [tools, join(tools, 'nsh', 'bin'), env[key]].join(delimiter);
  env.RUSTUP_TOOLCHAIN ??= '1.100.1';
}

const testDir = action === 'test' ? mkdtempSync(join(tmpdir(), 'eggdone-test-')) : undefined;
if (testDir) env.EGGDONE_NSH_TEST_DIR = testDir;
try {
  const command = action === 'cargo' ? 'cargo' : 'nsh';
  const params = action === 'cargo' ? args : [action, 'nsh', ...args];
  const result = spawnSync(command, params, { cwd: root, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  if (testDir) rmSync(testDir, { recursive: true, force: true });
}
