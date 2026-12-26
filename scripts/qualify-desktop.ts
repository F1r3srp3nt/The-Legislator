/**
 * Local desktop qualification on the machine that runs it (macOS or Windows; Linux for development).
 *
 *   npm run qualify:desktop            build, automated ten-step run, hardened-build checks, record
 *   npm run qualify:desktop -- --hands-on   then open the hardened app for the checks a person must do
 *   npm run qualify:desktop -- --hands-on-only   reopen it later with the same data
 *
 * Safety: everything stays inside this checkout (dist/, out/) and a temporary folder. It installs
 * nothing, never writes to /Applications or Program Files, never changes quarantine attributes,
 * Gatekeeper or SmartScreen, uses its own app profile, and works on synthetic repositories only.
 * The app is built here, not downloaded, so it carries no quarantine mark to begin with.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { ROOT, SAMPLE_REPO } from '../test/helpers.ts';
import { demoProfile } from '../fixtures/profiles.ts';
import { signatureStatus } from '../e2e/powershell.ts';
import { freePort, startServerProcess } from '../e2e/server-process.ts';

const args = new Set(process.argv.slice(2));
const known = ['--hands-on', '--hands-on-only'];
for (const a of args) if (!known.includes(a)) throw new Error(`unknown option ${a}; use ${known.join(' or ')}`);
const mac = process.platform === 'darwin';
const win = process.platform === 'win32';
const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
const say = (m: string) => console.log(`\n=== ${m}`);
/** Output of a read-only command, or why it could not run. Never throws. */
const read = (cmd: string, a: string[]) => {
  const r = spawnSync(cmd, a, { encoding: 'utf8', cwd: ROOT });
  return r.error ? `not available (${(r.error as Error).message})` : `${r.stdout}${r.stderr}`.trim();
};
const node = (file: string, env: Record<string, string> = {}, extra: string[] = []) => execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, file), ...extra], { stdio: 'inherit', cwd: ROOT, env: { ...process.env, ...env } });

const packaged = (qa: boolean) => {
  const name = `The Legislator${qa ? ' QA' : ''}`;
  const base = join(ROOT, 'out', qa ? 'desktop-qa' : 'desktop');
  if (mac) return join(base, arch === 'arm64' ? 'mac-arm64' : 'mac', `${name}.app`, 'Contents', 'MacOS', name);
  if (win) return join(base, arch === 'arm64' ? 'win-arm64-unpacked' : 'win-unpacked', `${name}.exe`);
  return join(base, arch === 'arm64' ? 'linux-arm64-unpacked' : 'linux-unpacked', qa ? 'the-legislator-qa' : 'the-legislator');
};
const appBundle = (qa: boolean) => (mac ? packaged(qa).split('/Contents/')[0] : packaged(qa));

if (!args.has('--hands-on-only')) {
  if (mac && read('sysctl', ['-n', 'sysctl.proc_translated']) === '1') throw new Error('Node.js runs under Rosetta. Install the Apple silicon build of Node.js, so that the app is built and tested natively.');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const out = join(ROOT, 'out', 'qualification', stamp);
  mkdirSync(out, { recursive: true });

  say('Build (this computer only; no developer signature unless you set one up)');
  node('scripts/build-clients.mjs', {}, ['desktop', 'desktop-qa']);
  const platformFlag = mac ? '--mac' : win ? '--win' : '--linux';
  for (const config of ['electron-builder.yml', 'electron-builder.qa.yml']) node('node_modules/electron-builder/cli.js', { CSC_IDENTITY_AUTO_DISCOVERY: 'false' }, ['--config', config, platformFlag, 'dir', `--${arch}`, '--publish', 'never']);

  const results: Record<string, string> = {};
  const attempt = (name: string, fn: () => void) => {
    say(name);
    try {
      fn();
      results[name] = 'passed';
    } catch (e) {
      results[name] = `failed: ${(e as Error).message.split('\n')[0]}`;
    }
  };
  attempt('Automated ten-step workflow (QA build)', () => node('e2e/desktop.e2e.ts', { LEGISLATOR_DESKTOP_EXECUTABLE: packaged(true), LEGISLATOR_E2E_OUT: out }));
  attempt('Hardened build starts and refuses debuggers', () => node('e2e/desktop-hardened.ts', { LEGISLATOR_DESKTOP_EXECUTABLE: packaged(false), LEGISLATOR_E2E_OUT: out }));

  const app = appBundle(false);
  const facts: Record<string, string> = {
    operatingSystem: mac ? read('sw_vers', []) : win ? read('cmd', ['/c', 'ver']) : read('uname', ['-sr']),
    architecture: process.arch,
    machine: mac ? read('sysctl', ['-n', 'machdep.cpu.brand_string']) : '',
    node: process.version,
    commit: read('git', ['rev-parse', 'HEAD']),
    uncommittedChanges: read('git', ['status', '--porcelain']) || 'none',
  };
  if (mac) {
    facts.signature = read('codesign', ['-dv', app]).split('\n').filter((l) => /Identifier|Signature|TeamIdentifier|Authority/.test(l)).join('\n');
    facts.signatureVerifies = read('codesign', ['--verify', '--deep', '--strict', '--verbose=1', app]) || 'yes';
    facts.gatekeeperAssessment = read('spctl', ['--assess', '--type', 'execute', '--verbose=2', app]);
    facts.extendedAttributes = read('xattr', [app]) || 'none (no quarantine mark: built here, not downloaded)';
    // Asks only whether the item exists. The -w option, which would print the key, is never used.
    facts.keychainItem = spawnSync('security', ['find-generic-password', '-s', 'The Legislator QA Safe Storage']).status === 0 ? 'present: "The Legislator QA Safe Storage" (value not read)' : 'not found';
    facts.signingIdentities = `${(read('security', ['find-identity', '-v', '-p', 'codesigning']).match(/(\d+) valid identities found/) ?? [, 'unknown'])[1]} available on this Mac (names not recorded)`;
  }
  if (win) {
    try {
      facts.signature = signatureStatus(app);
    } catch (e) {
      facts.signature = `not available (${(e as Error).message.split('\n')[0]})`;
    }
  }

  const flow = existsSync(join(out, 'RESULT.json')) ? JSON.parse(readFileSync(join(out, 'RESULT.json'), 'utf8')) : null;
  const ok = Object.values(results).every((r) => r === 'passed');
  writeFileSync(join(out, 'QUALIFICATION.json'), JSON.stringify({ schemaVersion: 'legislator.local-qualification/v1', recordedAt: new Date().toISOString(), result: ok ? 'automated part passed' : 'failed', handsOn: 'not recorded', results, facts, workflow: flow }, null, 2) + '\n');
  writeFileSync(
    join(out, 'QUALIFICATION.md'),
    [
      `# Local desktop qualification, ${new Date().toISOString()}`,
      '',
      ...Object.entries(results).map(([k, v]) => `- ${k}: **${v}**`),
      '',
      '## Machine and build',
      '',
      ...Object.entries(facts).filter(([, v]) => v).map(([k, v]) => `- ${k}: ${v.includes('\n') ? `\n\n  \`\`\`text\n${v.split('\n').map((l) => `  ${l}`).join('\n')}\n  \`\`\`` : `\`${v}\``}`),
      '',
      '## Ten steps',
      '',
      ...(flow ? flow.steps.map((s: { step: number; name: string }) => `${s.step}. ${s.name}: passed`) : ['The workflow did not run.']),
      ...(flow?.error ? ['', `Stopped by: ${flow.error}`] : []),
      '',
      '## Hands-on checks (fill in)',
      '',
      ...CHECKLIST().map((c) => `- [ ] ${c}`),
      '',
      'Sign-in was local development authentication. HCG Identity was not used. Data was synthetic.',
      '',
    ].join('\n'),
  );
  say(ok ? 'Automated part PASSED' : 'FAILED');
  for (const [k, v] of Object.entries(results)) console.log(`${v === 'passed' ? 'ok  ' : 'FAIL'} ${k}${v === 'passed' ? '' : ` (${v})`}`);
  console.log(`Record and ${readdirSync(out).filter((f) => f.endsWith('.png')).length} screenshots: ${relative(ROOT, out)}`);
  if (!ok) process.exit(1);
}

if (args.has('--hands-on') || args.has('--hands-on-only')) await handsOn();

function CHECKLIST(): string[] {
  return [
    'The app window opens and names its credential store (macOS: Keychain; Windows: DPAPI).',
    'The yellow development sign-in banner is visible; sign in as admin@hcg.local.',
    '"This computer" → "Add repository folder…" opens the system folder dialog; choose hands-on/acme-notes.',
    'Register the runner, then run a scan on this computer; it completes.',
    'Open a finding, read its evidence and the standing of each requirement.',
    'Set it to "accepted" with a note; delete the named packages from hands-on/acme-notes/package.json; "Retest now"; it becomes verified fixed.',
    'Export the HTML report through the system save dialog and open it.',
    'Quit the app and stop this script; run it again with --hands-on-only; you are still signed in and the finding is still there.',
    mac ? 'If macOS asks for access to "The Legislator Safe Storage", it is this app reading its own Keychain item; note it here.' : 'Windows shows no elevation prompt.',
  ];
}

/** Starts a persistent local server and the hardened app, and waits until the person is finished. */
async function handsOn() {
  const exe = packaged(false);
  if (!existsSync(exe)) throw new Error('Run "npm run qualify:desktop" first: the app is not built yet.');
  const dir = join(ROOT, 'out', 'qualification', 'hands-on');
  const repo = join(dir, 'acme-notes');
  const portFile = join(dir, 'port');
  const first = !existsSync(portFile);
  if (first) {
    mkdirSync(dir, { recursive: true });
    cpSync(SAMPLE_REPO, repo, { recursive: true });
    writeFileSync(portFile, String(await freePort()));
  }
  // The same port each time: the app keeps its session per server address.
  const server = await startServerProcess(join(dir, 'server-data'), Number(readFileSync(portFile, 'utf8')));
  if (first) await server.call(await server.login('admin@hcg.local'), 'POST', '/products', { name: 'Acme Notes', description: 'Synthetic product for hands-on qualification', profile: demoProfile() });
  say('Hands-on checks');
  console.log(`Repository to choose: ${repo}\nServer: ${server.origin} (this computer only)\n`);
  CHECKLIST().forEach((c, i) => console.log(`${i + 1}. ${c}`));
  console.log('\nQuit the app when you are finished. Then fill in the newest QUALIFICATION.md.');
  const root = process.platform === 'linux' && process.getuid?.() === 0 ? ['--no-sandbox'] : [];
  const app = spawn(exe, root, { stdio: 'ignore', env: { ...process.env, LEGISLATOR_DESKTOP_USER_DATA: join(dir, 'profile'), LEGISLATOR_DESKTOP_SERVER: server.origin } });
  const stop = () => app.kill();
  process.on('SIGINT', stop);
  await new Promise((r) => app.once('exit', r));
  await server.stop();
}
