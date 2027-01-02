/**
 * Checks the hardened (default) desktop package. It cannot be driven by test tools, which is the point:
 *  - the Electron fuses are set as intended in the packaged binary,
 *  - --inspect opens no debugger port, and --remote-debugging-port stops the app at startup,
 *  - started normally, it opens, reaches its server and stays running.
 *
 *   LEGISLATOR_DESKTOP_EXECUTABLE=<packaged binary> node e2e/desktop-hardened.ts
 */
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { getCurrentFuseWire, FuseV1Options } from '@electron/fuses';
import { ROOT } from '../test/helpers.ts';
import { freePort } from './server-process.ts';

const exe = process.env.LEGISLATOR_DESKTOP_EXECUTABLE;
if (!exe) throw new Error('LEGISLATOR_DESKTOP_EXECUTABLE is required');
const log = (m: string) => console.log(`[desktop-hardened] ${m}`);

const FuseState = { DISABLE: 48, ENABLE: 49 }; // the wire stores ASCII '0' and '1'
const wire = await getCurrentFuseWire(exe);
const expected: Array<[keyof typeof FuseV1Options, number]> = [
  ['RunAsNode', FuseState.DISABLE],
  ['EnableNodeOptionsEnvironmentVariable', FuseState.DISABLE],
  ['EnableNodeCliInspectArguments', FuseState.DISABLE],
  ['OnlyLoadAppFromAsar', FuseState.ENABLE],
  ['EnableEmbeddedAsarIntegrityValidation', FuseState.ENABLE],
  ['EnableCookieEncryption', FuseState.ENABLE],
];
for (const [name, state] of expected) assert.equal(wire[FuseV1Options[name]], state, `fuse ${name}`);
log(`fuses ok: ${expected.map(([n, s]) => `${n}=${s === FuseState.ENABLE ? 'on' : 'off'}`).join(', ')}`);

const work = mkdtempSync(join(tmpdir(), 'legislator-hardened-'));
const seen: string[] = [];
const server = http.createServer((req, res) => {
  seen.push(req.url ?? '');
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(req.url === '/api/v1/meta' ? { authMode: 'none', permissions: {}, families: [] } : []));
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const listening = (port: number) =>
  new Promise<boolean>((r) => {
    const c = net.connect(port, '127.0.0.1', () => (c.destroy(), r(true)));
    c.on('error', () => r(false));
  });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Starts the app, watches `port` while it runs, and reports what happened. */
async function run(name: string, args: string[], port: number | null, capture = false) {
  seen.length = 0;
  const root = process.platform === 'linux' && process.getuid?.() === 0 ? ['--no-sandbox'] : [];
  const child = spawn(exe!, [...args, ...root], { stdio: 'ignore', env: { ...process.env, LEGISLATOR_DESKTOP_USER_DATA: join(work, name), LEGISLATOR_DESKTOP_SERVER: origin } });
  let exit: number | null | undefined;
  child.once('exit', (code) => (exit = code));
  let open = false;
  let loadedAt = 0;
  for (let i = 0; i < 120 && exit === undefined; i++) {
    if (port && (await listening(port))) open = true;
    if (!loadedAt && seen.includes('/api/v1/meta')) loadedAt = i;
    if (loadedAt && i > loadedAt + 12) break; // three more seconds after the UI reached the server
    await sleep(250);
  }
  if (capture && exit === undefined) screenCapture();
  const alive = exit === undefined;
  if (alive) {
    child.kill();
    for (let i = 0; i < 40 && exit === undefined; i++) await sleep(250);
    if (exit === undefined) child.kill('SIGKILL');
  }
  return { open, reachedServer: loadedAt > 0, alive, exit };
}
/** Whole-screen capture on CI machines only: on a person's computer it would show their other windows. Best effort. */
function screenCapture() {
  const dir = process.env.LEGISLATOR_E2E_OUT ?? join(ROOT, 'out', 'e2e', `desktop-${process.platform}`);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, '00-hardened-build.png');
  try {
    if (process.platform === 'darwin') execFileSync('screencapture', ['-x', file]);
    else if (process.platform === 'win32') execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object Drawing.Bitmap $b.Width,$b.Height; [Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location,[Drawing.Point]::Empty,$b.Size); $i.Save('${file}')`]);
    else execFileSync('import', ['-window', 'root', file]);
    log(`screenshot ${file}`);
  } catch (e) {
    log(`no screen capture on this machine (${(e as Error).message.split('\n')[0]})`);
  }
}

try {
  const plain = await run('plain', [], null, !!process.env.CI);
  assert.ok(plain.reachedServer, `the app opens and reaches its server (${JSON.stringify(plain)})`);
  assert.ok(plain.alive, 'the app keeps running');
  log('normal start ok: window loaded, server reached, still running');

  const p1 = await freePort();
  const inspect = await run('inspect', [`--inspect=127.0.0.1:${p1}`], p1);
  assert.equal(inspect.open, false, '--inspect opens no debugger port');
  log(`--inspect refused: ${JSON.stringify(inspect)}`);

  const p2 = await freePort();
  const remote = await run('remote', [`--remote-debugging-port=${p2}`], p2);
  assert.equal(remote.open, false, '--remote-debugging-port opens no port');
  assert.equal(remote.reachedServer, false, 'the app does not start with remote debugging');
  assert.equal(remote.alive, false, 'the app exits');
  log(`--remote-debugging-port refused: ${JSON.stringify(remote)}`);
  log('PASS: hardened desktop build');
} finally {
  server.close();
  server.closeAllConnections();
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
