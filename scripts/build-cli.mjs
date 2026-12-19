import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { basename, resolve } from 'node:path';

// Cargo can redirect artifacts via config, environment or a target triple.
const output = execFileSync('cargo', [
  'build', '--release', '--locked', '--manifest-path', 'eggdone-core/Cargo.toml',
  '--bin', 'eggdone-cli', '--message-format=json-render-diagnostics', ...process.argv.slice(2),
], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const artifact = output.trim().split('\n').map(line => JSON.parse(line)).find(
  msg => msg.reason === 'compiler-artifact' && msg.target.name === 'eggdone-cli' && msg.executable,
);
if (!artifact) throw new Error('Cargo did not report the eggdone-cli executable');

// Keep existing MCP server configurations working when target-dir changes.
const dir = resolve('eggdone-core/target/release');
const dest = resolve(dir, basename(artifact.executable));
if (resolve(artifact.executable) !== dest) {
  mkdirSync(dir, { recursive: true });
  copyFileSync(artifact.executable, dest);
}
console.log(dest);
