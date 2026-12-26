/**
 * Windows only: installs the NSIS package silently for the current user into a new folder, checks the
 * installed app, and uninstalls it. The installer is unsigned and stays a development artifact.
 * It refuses to run when The Legislator is already installed, so it never replaces a real copy.
 *
 *   node e2e/windows-installer.ts "out\desktop\The Legislator Setup 0.1.0.exe"
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ROOT } from '../test/helpers.ts';

if (process.platform !== 'win32') throw new Error('Windows only');
const setup = resolve(process.argv[2] ?? '');
assert.ok(existsSync(setup), `installer not found: ${setup}`);
const log = (m: string) => console.log(`[windows-installer] ${m}`);
const ps = (command: string) => execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8' }).trim();
/** The app's entry under "Installed apps", or ''. A new Windows account has no per-user key yet. */
const entry = () => ps("'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall' | Where-Object { Test-Path $_ } | Get-ChildItem | Get-ItemProperty | Where-Object { $_.DisplayName -like 'The Legislator*' -and $_.DisplayName -notlike '*QA*' } | ForEach-Object { $_.PSPath }");
assert.equal(entry(), '', 'The Legislator is already installed; not touching it');

const quoted = (p: string) => `'${p.replace(/'/g, "''")}'`;
const signature = ps(`(Get-AuthenticodeSignature ${quoted(setup)}).Status`);
log(`installer signature: ${signature}`);
const parent = mkdtempSync(join(tmpdir(), 'legislator-install-'));
const target = join(parent, 'app');
try {
  // /S = silent, /D = folder (last argument, unquoted by NSIS rules; this path has no spaces).
  ps(`$p = Start-Process -FilePath ${quoted(setup)} -ArgumentList '/S','/D=${target}' -Wait -PassThru; if ($p.ExitCode -ne 0) { throw "exit $($p.ExitCode)" }`);
  const exe = join(target, 'The Legislator.exe');
  assert.ok(existsSync(exe), 'installed for the current user, without administrator rights');
  assert.match(entry(), /HKEY_CURRENT_USER/, 'registered per user, not for the whole machine');
  log(`installed: ${target}`);
  execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'e2e', 'desktop-hardened.ts')], { stdio: 'inherit', env: { ...process.env, LEGISLATOR_DESKTOP_EXECUTABLE: exe } });
  execFileSync(join(target, 'Uninstall The Legislator.exe'), ['/S']);
  for (let i = 0; i < 120 && (existsSync(exe) || entry()); i++) await new Promise((r) => setTimeout(r, 500));
  assert.ok(!existsSync(exe), 'the uninstaller removes the app');
  assert.equal(entry(), '', 'the uninstaller removes its registration');
  log('PASS: install, launch and uninstall');
} finally {
  rmSync(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
}
