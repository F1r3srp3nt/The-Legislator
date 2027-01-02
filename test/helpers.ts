import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import { loadRulePacks, type LoadedRule } from '../src/core/rules/registry.ts';
import { AssessmentScope, type Observation } from '../src/core/schemas/assessment.ts';
import type { ProductProfile } from '../src/core/schemas/profile.ts';
import { runAssessment } from '../src/runner/run.ts';
import { buildReport } from '../src/core/report/build.ts';
import { startFixtureServers, type FixtureServers } from '../fixtures/sites.ts';
import { loadConfig } from '../src/server/config.ts';
import { createApp, seedDevelopment, type App } from '../src/server/app.ts';

export const ROOT = resolve(import.meta.dirname, '..');
export const PACKS_DIR = join(ROOT, 'rulepacks');
export const SAMPLE_REPO = join(ROOT, 'fixtures/repos/sample-app');

let rulesCache: LoadedRule[] | null = null;
export function rules(): LoadedRule[] {
  if (!rulesCache) {
    const r = loadRulePacks(PACKS_DIR);
    if (r.errors.length) throw new Error(r.errors.join('\n'));
    rulesCache = r.rules;
  }
  return rulesCache;
}

let fx: Promise<FixtureServers> | null = null;
export function fixtures(): Promise<FixtureServers> {
  fx ??= startFixtureServers();
  return fx;
}
export async function closeFixtures() {
  if (fx) await (await fx).close();
  fx = null;
}

export async function assess(scopeInput: Record<string, unknown>, profile: ProductProfile, opts: { allowPrivateTargets?: boolean; secrets?: string[]; rules?: LoadedRule[] } = {}) {
  const scope = AssessmentScope.parse({ allowPrivateNetwork: true, environment: 'test', ...scopeInput });
  const ruleSet = opts.rules ?? rules();
  const res = await runAssessment({ assessmentId: 'asm_test', productName: 'Test', profile, scope, rules: ruleSet, secrets: opts.secrets }, { allowPrivateTargets: opts.allowPrivateTargets ?? true });
  const report = buildReport({ organization: 'test', product: { id: 'p', name: 'Test' }, assessment: { id: 'asm_test', status: 'completed', environment: 'test', build: scope.build, startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), scope: scope as unknown as Record<string, unknown> }, rules: ruleSet, evaluation: res.evaluation, scan: res.scan });
  return { ...res, report };
}

export const obs = (r: { evaluation: { observations: Observation[] } }, checkId: string): Observation[] => r.evaluation.observations.filter((o) => o.checkId === checkId);

// ------------------------------------------------------------------ server harness
export interface TestServer {
  app: App;
  base: string;
  dir: string;
  login(email: string): Promise<string>;
  call(token: string, method: string, path: string, body?: unknown, org?: string): Promise<{ status: number; body: any }>;
  close(): Promise<void>;
}

export async function startServer(env: Record<string, string> = {}): Promise<TestServer> {
  const dir = mkdtempSync(join(tmpdir(), 'legislator-test-'));
  const config = loadConfig({ LEGISLATOR_ENV: 'test', LEGISLATOR_DATA_DIR: dir, LEGISLATOR_ALLOW_PRIVATE_TARGETS: '1', LEGISLATOR_REPO_ROOTS: join(ROOT, 'fixtures'), LEGISLATOR_RULEPACKS: PACKS_DIR, ...env });
  const app = createApp(config);
  seedDevelopment(app.service);
  app.service.syncRulePacks(PACKS_DIR, 'test');
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/api/v1`;
  const call = async (token: string, method: string, path: string, body?: unknown, org?: string) => {
    const headers: Record<string, string> = {};
    if (token) headers.authorization = `Bearer ${token}`;
    if (org) headers['x-legislator-org'] = org;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const r = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      /* html */
    }
    return { status: r.status, body: parsed as any };
  };
  return {
    app,
    base,
    dir,
    call,
    login: async (email) => (await call('', 'POST', '/dev/login', { email })).body.token,
    close: async () => {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export async function waitForAssessment(s: TestServer, token: string, id: string) {
  await s.app.jobs.idle();
  return (await s.call(token, 'GET', `/assessments/${id}`)).body;
}
