import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Windows x64 required');
process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const run = (...args) => execFileSync(process.execPath, ['scripts/nsh.mjs', ...args], { stdio: 'inherit' });
const sdk = join(process.env['ProgramFiles(x86)'], 'Windows Kits/10/bin');
const rc = readdirSync(sdk).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
  .map(version => join(sdk, version, 'x64/rc.exe')).find(path => existsSync(path));
if (!rc) throw new Error('Windows SDK rc.exe required');

const out = resolve('.nsh/portable');
run('build', '--release', '--out', out);
const rust = resolve('nsh/.nsh/rust');
const app = join(rust, 'windows-app');
const examples = join(app, 'examples');
const config = JSON.parse(readFileSync('nsh/nsh.json', 'utf8'));
const icon = resolve('src-tauri/icons/icon.ico');
const resource = join(out, 'icon.res');
writeFileSync(join(out, 'icon.rc'), '1 ICON "icon.ico"\n');
copyFileSync(icon, join(out, 'icon.ico'));
execFileSync(rc, ['/nologo', '/fo', 'icon.res', 'icon.rc'], { cwd: out, stdio: 'inherit' });

// Reuse NSH's generated native module registration without changing its normal runner.
const runner = readFileSync(join(app, 'main.rs'), 'utf8');
const entry = 'nsh_windows_app::main()';
if (!runner.includes(entry)) throw new Error('Unexpected NSH Windows runner');
function assetFiles(dir) {
  return readdirSync(join(out, dir), { withFileTypes: true }).flatMap(file => {
    const name = join(dir, file.name);
    return file.isDirectory() ? assetFiles(name) : [name];
  });
}
const files = ['icon.ico', ...assetFiles('assets')];
const embedded = files.map(name => `(${JSON.stringify(name)}, include_bytes!(r#"${join(out, name)}"#))`);
mkdirSync(examples, { recursive: true });
writeFileSync(join(examples, 'eggdone.rs'), `${runner.replace(entry, 'portable()')}
const ID: &str = ${JSON.stringify(config.id)};
const NAME: &str = ${JSON.stringify(config.name)};
const SINGLE_INSTANCE: bool = ${config.singleInstance};
const FILES: &[(&str, &[u8])] = &[${embedded.join(',\n')}];
const CODE: &[u8] = include_bytes!(r#"${join(out, 'bundle.nshc')}"#);
const POLICY: &str = include_str!(r#"${join(out, 'capabilities.json')}"#);
include!(r#"${resolve('scripts/nsh-exe.rs')}"#);
`);
// Keep host tools dynamic and link the app and its native dependencies against the static CRT.
const target = 'x86_64-pc-windows-msvc';
process.env.RUSTFLAGS = `${process.env.RUSTFLAGS ?? ''} -Ctarget-feature=+crt-static`.trim();
run('cargo', 'rustc', '--manifest-path', join(app, 'Cargo.toml'), '--example', 'eggdone',
  '--no-default-features', '--features', 'js,svg,net,rich-editor', '--target', target, '--target-dir', join(rust, 'target'), '--release', '--', '-C', `link-arg=${resource}`);
const destination = process.env.EGGDONE_NSH_OUT_DIR || 'package/nsh';
mkdirSync(destination, { recursive: true });
const exe = join(destination, 'EggDone.exe');
const binary = readFileSync(join(rust, 'target', target, 'release/examples/eggdone.exe'));
for (const asset of ['bundle.nshc', 'capabilities.json']) {
  if (!binary.includes(readFileSync(join(out, asset)))) throw new Error(`Missing current ${asset} in Windows executable`);
}
writeFileSync(exe, binary);
console.log(`Built ${exe}`);
