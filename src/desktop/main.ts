/**
 * The Legislator ★ desktop app (macOS, Windows; Linux builds for development) — Electron main process.
 *
 * Security model:
 * - The renderer is sandboxed (contextIsolation, sandbox, no Node) and never sees a credential.
 *   All API calls go through this process, which attaches the session token.
 * - Session and runner tokens are encrypted with Electron safeStorage (macOS Keychain, Windows
 *   DPAPI, Linux Secret Service). If no OS keystore is available, tokens are kept in memory only.
 * - The local runner reads only folders the user picked in a native dialog; the server cannot
 *   widen that list. Scan inputs are redacted before upload (and again on the server).
 * - Navigation, new windows, webviews and permission requests are refused.
 * - The default build refuses to start under a debugger or with web security switched off, and has
 *   no developer tools. Automated tests use a separate QA build (own name, app ID and profile).
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, session, shell, type IpcMainInvokeEvent } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RemoteRunner, type JobOutcome } from '../runner/remote.ts';
import { assertApiPath, normalizeServerUrl, type ApiResponse, type LocalRunnerStatus } from '../client/platform.ts';

/** Set by scripts/build-clients.mjs: true only in the separately named, debuggable QA build. */
declare const __QA_BUILD__: boolean;

// Chromium switches are not covered by the Electron fuses. Any of these would let another local process
// read the session or drive the app, so the default build stops before it opens a window.
const REFUSED_SWITCHES = ['remote-debugging-port', 'remote-debugging-pipe', 'remote-debugging-address', 'remote-allow-origins', 'inspect', 'inspect-brk', 'inspect-port', 'disable-web-security', 'load-extension', 'js-flags', ...(process.platform === 'linux' ? [] : ['no-sandbox'])];
const refused = __QA_BUILD__ ? [] : REFUSED_SWITCHES.filter((s) => app.commandLine.hasSwitch(s));
if (refused.length) {
  console.error(`The Legislator does not start with: ${refused.map((s) => `--${s}`).join(', ')}`);
  process.exit(78);
}

// Test isolation: a separate profile directory (never used for real credentials in CI).
if (process.env.LEGISLATOR_DESKTOP_USER_DATA) app.setPath('userData', process.env.LEGISLATOR_DESKTOP_USER_DATA);

interface Stored {
  serverUrl: string;
  org: string;
  roots: string[];
  sessionToken?: string; // base64 safeStorage ciphertext
  runner?: { serverUrl: string; org: string; id: string; name: string; token: string; enabled: boolean };
}

const RENDERER = path.join(__dirname, 'renderer', 'index.html');
/** True only for the bundled page. Compares paths, not URLs: Node writes "~" as "%7E" and Chromium does not. */
function isRenderer(url: string | undefined): boolean {
  try {
    return path.normalize(fileURLToPath(url!.split(/[?#]/)[0])) === path.normalize(RENDERER);
  } catch {
    return false;
  }
}
let win: BrowserWindow | null = null;
let store: Stored = { serverUrl: '', org: '', roots: [] };
const memory = { sessionToken: '', runnerToken: '' };
const runtime: { runner: RemoteRunner | null; abort: AbortController | null; current: LocalRunnerStatus['currentJob']; last: LocalRunnerStatus['lastResult']; error: string | null } = { runner: null, abort: null, current: null, last: null, error: null };

// ------------------------------------------------------------ protected storage
const storeFile = () => path.join(app.getPath('userData'), 'legislator-desktop.json');
function keystore(): { available: boolean; description: string } {
  if (!safeStorage.isEncryptionAvailable()) return { available: false, description: 'memory only (no OS keystore available)' };
  if (process.platform === 'darwin') return { available: true, description: 'macOS Keychain (Electron safeStorage)' };
  if (process.platform === 'win32') return { available: true, description: 'Windows DPAPI (Electron safeStorage)' };
  const backend = safeStorage.getSelectedStorageBackend?.() ?? 'unknown';
  if (backend === 'basic_text' || backend === 'unknown') return { available: false, description: `memory only (no Secret Service keyring; backend ${backend})` };
  return { available: true, description: `Secret Service keyring (${backend})` };
}
const seal = (v: string) => (keystore().available && v ? safeStorage.encryptString(v).toString('base64') : undefined);
const unseal = (v?: string) => {
  if (!v || !keystore().available) return '';
  try {
    return safeStorage.decryptString(Buffer.from(v, 'base64'));
  } catch {
    return '';
  }
};
function load() {
  try {
    store = { serverUrl: '', org: '', roots: [], ...JSON.parse(fs.readFileSync(storeFile(), 'utf8')) };
  } catch {
    /* first run */
  }
  if (!store.serverUrl && process.env.LEGISLATOR_DESKTOP_SERVER) store.serverUrl = normalizeServerUrl(process.env.LEGISLATOR_DESKTOP_SERVER);
  memory.sessionToken = unseal(store.sessionToken);
  memory.runnerToken = unseal(store.runner?.token);
}
function save() {
  const out: Stored = { ...store, sessionToken: seal(memory.sessionToken), runner: store.runner ? { ...store.runner, token: seal(memory.runnerToken) ?? '' } : undefined };
  fs.mkdirSync(path.dirname(storeFile()), { recursive: true });
  fs.writeFileSync(storeFile(), JSON.stringify(out, null, 2), { mode: 0o600 });
}

// ------------------------------------------------------------ API transport (token stays here)
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
async function call(method: string, apiPath: string, body: unknown, authenticated: boolean): Promise<ApiResponse> {
  if (!METHODS.has(method)) throw new Error('method not allowed');
  assertApiPath(apiPath);
  if (!apiPath.startsWith('/api/v1/')) throw new Error('only /api/v1 paths are allowed');
  if (!store.serverUrl) throw new Error('No server configured');
  const headers: Record<string, string> = {};
  if (authenticated && memory.sessionToken) headers.authorization = `Bearer ${memory.sessionToken}`;
  if (authenticated && store.org) headers['x-legislator-org'] = store.org;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(`${store.serverUrl}${apiPath}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'error' });
  const text = await r.text();
  let data: unknown = text;
  if ((r.headers.get('content-type') ?? '').includes('json') && text) {
    try {
      data = JSON.parse(text);
    } catch {
      /* keep text */
    }
  }
  return { status: r.status, data };
}

// ------------------------------------------------------------ local runner
function runnerStatus(): LocalRunnerStatus {
  const reg = store.runner && store.runner.serverUrl === store.serverUrl && store.runner.org === store.org ? store.runner : null;
  return {
    runnerId: reg?.id ?? null,
    runnerName: reg?.name ?? null,
    running: !!runtime.abort,
    currentJob: runtime.current,
    lastResult: runtime.last,
    allowedRoots: [...store.roots],
    credentialStore: keystore().description,
    error: runtime.error,
  };
}
function stopRunner() {
  runtime.abort?.abort();
  runtime.abort = null;
  runtime.runner = null;
  runtime.current = null;
}
function startRunner() {
  stopRunner();
  if (!store.runner || !memory.runnerToken) throw new Error('This computer is not registered as a runner');
  const runner = new RemoteRunner({ serverUrl: store.serverUrl, token: memory.runnerToken, allowedRoots: [...store.roots], allowPrivateTargets: false, kind: 'desktop', label: os.hostname().slice(0, 60), log: (m) => console.log(`[runner] ${m}`) });
  const ac = new AbortController();
  runtime.runner = runner;
  runtime.abort = ac;
  runtime.error = null;
  void runner.loop(
    ac.signal,
    Number(process.env.LEGISLATOR_DESKTOP_POLL_MS ?? 3000),
    (p) => (runtime.current = { jobId: p.jobId, phase: p.phase, detail: p.detail }),
    (o: JobOutcome) => {
      runtime.current = null;
      runtime.last = { jobId: o.jobId, status: o.serverStatus ?? o.status, error: o.error };
    },
    (err) => (runtime.error = err),
  );
}
async function enableRunner(): Promise<LocalRunnerStatus> {
  const st = runnerStatus();
  if (!st.runnerId || !memory.runnerToken) {
    const host = os.hostname().slice(0, 40) || 'desktop';
    const r = await call('POST', '/api/v1/runners', { name: `${host} (desktop)`, kind: 'desktop', label: host, capabilities: { website: true, repository: true, storage: true, privateTargets: false } }, true);
    if (r.status !== 201) throw new Error((r.data as { error?: { message?: string } })?.error?.message ?? `Runner registration failed (HTTP ${r.status})`);
    const d = r.data as { runner: { id: string; name: string }; token: string };
    memory.runnerToken = d.token;
    store.runner = { serverUrl: store.serverUrl, org: store.org, id: d.runner.id, name: d.runner.name, token: '', enabled: true };
  }
  store.runner!.enabled = true;
  save();
  startRunner();
  await runtime.runner!.heartbeat().catch((e) => (runtime.error = (e as Error).message));
  return runnerStatus();
}

// ------------------------------------------------------------ IPC (validated sender)
function handle(channel: string, fn: (...args: any[]) => unknown) { // eslint-disable-line @typescript-eslint/no-explicit-any
  ipcMain.handle(channel, async (e: IpcMainInvokeEvent, ...args: unknown[]) => {
    if (!win || e.sender !== win.webContents || !isRenderer(e.senderFrame?.url)) throw new Error('unauthorized IPC sender');
    return fn(...args);
  });
}
function registerIpc() {
  handle('api:request', (m: string, p: string, b: unknown) => call(String(m).toUpperCase(), String(p), b, true));
  handle('api:public', (m: string, p: string, b: unknown) => call(String(m).toUpperCase(), String(p), b, false));
  handle('server:get', () => store.serverUrl);
  handle('server:set', (url: string) => {
    const next = normalizeServerUrl(String(url));
    if (next !== store.serverUrl) {
      stopRunner();
      memory.sessionToken = '';
      store.org = '';
    }
    store.serverUrl = next;
    save();
  });
  handle('auth:dev', async (email: string, passcode?: string) => {
    const r = await call('POST', '/api/v1/dev/login', { email: String(email), passcode: passcode === undefined ? undefined : String(passcode) }, false);
    if (r.status !== 200) throw new Error((r.data as { error?: { message?: string } })?.error?.message ?? `HTTP ${r.status}`);
    memory.sessionToken = String((r.data as { token: string }).token);
    save();
  });
  handle('auth:signedIn', () => !!memory.sessionToken);
  handle('auth:signOut', () => {
    stopRunner();
    memory.sessionToken = '';
    store.org = '';
    save();
  });
  handle('org:set', (org: string) => {
    if (!/^[A-Za-z0-9_-]{0,64}$/.test(String(org))) throw new Error('invalid organization id');
    if (store.org !== org) stopRunner();
    store.org = String(org);
    save();
    if (store.runner?.enabled && runnerStatus().runnerId && memory.runnerToken && !runtime.abort) startRunner();
  });
  handle('org:get', () => store.org);
  handle('report:save', async (filename: string, mime: string, content: string) => {
    const safe = String(filename).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120);
    const ext = mime === 'application/json' ? 'json' : 'html';
    const r = await dialog.showSaveDialog(win!, { defaultPath: path.join(app.getPath('documents'), safe), filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
    if (r.canceled || !r.filePath) return 'cancelled';
    fs.writeFileSync(r.filePath, String(content), { mode: 0o600 });
    return 'saved';
  });
  handle('desktop:pick', async () => {
    const r = await dialog.showOpenDialog(win!, { title: 'Choose a repository folder the local runner may inspect', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    const dir = fs.realpathSync(r.filePaths[0]);
    if (dir === path.parse(dir).root || dir === os.homedir()) throw new Error('Choose a specific repository folder, not a drive root or your whole home folder');
    if (!store.roots.includes(dir)) store.roots.push(dir);
    save();
    if (runtime.abort) startRunner();
    return dir;
  });
  handle('desktop:removeRoot', (dir: string) => {
    store.roots = store.roots.filter((r) => r !== dir);
    save();
    if (runtime.abort) startRunner();
  });
  handle('desktop:status', () => runnerStatus());
  handle('desktop:enable', () => enableRunner());
  handle('desktop:disable', () => {
    stopRunner();
    if (store.runner) store.runner.enabled = false;
    save();
    return runnerStatus();
  });
  handle('desktop:cancel', () => runtime.runner?.cancelCurrent());
  handle('desktop:info', () => ({ platformName: `${{ darwin: 'macOS', win32: 'Windows', linux: 'Linux' }[process.platform as string] ?? process.platform} ${process.getSystemVersion()} (${process.arch})${__QA_BUILD__ ? ' · QA build, debuggable — not for real data' : ''}`, credentialStore: keystore().description }));
}

// ------------------------------------------------------------ windows and hardening
function createWindow() {
  win = new BrowserWindow({
    width: 1320,
    height: 900,
    minWidth: 420,
    backgroundColor: '#121417',
    title: `The Legislator ★${__QA_BUILD__ ? ' — QA build' : ''}`,
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: false, devTools: __QA_BUILD__ },
  });
  win.once('ready-to-show', () => win?.show());
  void win.loadFile(RENDERER);
  win.on('closed', () => (win = null));
}

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});
app.on('web-contents-created', (_e, contents) => {
  contents.on('will-navigate', (e) => e.preventDefault());
  contents.on('will-attach-webview', (e) => e.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
});
app.whenReady().then(() => {
  // The default Electron menu offers Reload and Developer Tools; keep only what the app needs.
  if (!__QA_BUILD__) {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : [{ label: 'File', submenu: [{ role: 'quit' as const }] }]),
        { role: 'editMenu' },
        { label: 'View', submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
        { role: 'windowMenu' },
      ]),
    );
  }
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  // Chromium otherwise downloads spelling dictionaries from Google, even with spellcheck: false. Only an
  // empty language list prevents it; setSpellCheckerEnabled(false) does not. No effect on macOS, which
  // uses the system spell checker.
  session.defaultSession.setSpellCheckerLanguages([]);
  load();
  registerIpc();
  createWindow();
  if (store.runner?.enabled && runnerStatus().runnerId && memory.runnerToken && memory.sessionToken) {
    try {
      startRunner();
    } catch (e) {
      runtime.error = (e as Error).message;
    }
  }
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});
app.on('window-all-closed', () => {
  stopRunner();
  if (process.platform !== 'darwin') app.quit();
});
