/**
 * Runs the real server (src/server/main.ts) as its own process with a persistent data folder, so a
 * test can stop it, start it again and check that the data survived.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import { join } from 'node:path';
import { ROOT } from '../test/helpers.ts';

export interface ServerProcess {
  origin: string;
  /** Requests this process has answered are not recorded; use the API to observe effects. */
  call(token: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }>; // eslint-disable-line @typescript-eslint/no-explicit-any
  login(email: string): Promise<string>;
  stop(): Promise<void>;
}

export async function freePort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address() as net.AddressInfo;
  await new Promise((r) => s.close(r));
  return port;
}

export async function startServerProcess(dataDir: string, port: number, extraEnv: Record<string, string> = {}): Promise<ServerProcess> {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('LEGISLATOR_') && !k.startsWith('HCG_')));
  const child: ChildProcess = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'src/server/main.ts')], {
    cwd: ROOT,
    env: { ...inherited, LEGISLATOR_ENV: 'development', LEGISLATOR_AUTH_MODE: 'local-dev', LEGISLATOR_HOST: '127.0.0.1', LEGISLATOR_PORT: String(port), LEGISLATOR_DATA_DIR: dataDir, ...extraEnv },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr!.on('data', (c) => (stderr = (stderr + c).slice(-2000)));
  const exited = new Promise<void>((r) => child.once('exit', () => r()));
  const origin = `http://127.0.0.1:${port}`;
  const call: ServerProcess['call'] = async (token, method, path, body) => {
    const headers: Record<string, string> = body === undefined ? {} : { 'content-type': 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;
    const r = await fetch(`${origin}/api/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, body: /json/.test(r.headers.get('content-type') ?? '') ? JSON.parse(text) : text };
  };
  for (let i = 0; ; i++) {
    if (child.exitCode !== null) throw new Error(`server exited with ${child.exitCode}: ${stderr}`);
    if (await call('', 'GET', '/health').then((r) => r.status === 200, () => false)) break;
    if (i > 150) throw new Error(`server did not start: ${stderr}`);
    await new Promise((r) => setTimeout(r, 200));
  }
  return {
    origin,
    call,
    login: async (email) => (await call('', 'POST', '/dev/login', { email })).body.token,
    stop: async () => {
      child.kill('SIGTERM'); // on Windows this ends the process at once, which also tests crash recovery
      await exited;
    },
  };
}
