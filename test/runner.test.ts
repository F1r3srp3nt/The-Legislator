/**
 * Independently deployable runners: registration, token separation, job claiming,
 * runner-side policy, cross-org isolation, cancellation, execution records, CORS.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { startServer, waitForAssessment, fixtures, closeFixtures, ROOT, SAMPLE_REPO, type TestServer } from './helpers.ts';
import { demoProfile } from '../fixtures/profiles.ts';
import { RemoteRunner } from '../src/runner/remote.ts';
import { Report } from '../src/core/schemas/assessment.ts';

let s: TestServer;
let admin = '', auditor = '', viewer = '', other = '';
let productId = '';
let slow: http.Server;
let slowUrl = '';
const serverOrigin = () => s.base.replace(/\/api\/v1$/, '');

before(async () => {
  s = await startServer({ LEGISLATOR_CORS_ORIGINS: 'capacitor://localhost,https://localhost' });
  [admin, auditor, viewer, other] = await Promise.all(['admin@hcg.local', 'auditor@hcg.local', 'viewer@hcg.local', 'owner@other.local'].map((e) => s.login(e)));
  productId = (await s.call(admin, 'POST', '/products', { name: 'Runner target', profile: demoProfile() })).body.id;
  // An endless, slow site so a remote scan is still running when it is cancelled.
  slow = http.createServer((req, res) => {
    const n = Number((req.url ?? '/').replace(/\D/g, '') || 0);
    setTimeout(() => res.writeHead(200, { 'content-type': 'text/html' }).end(`<!DOCTYPE html><html><body><a href="/p${n + 1}">next</a></body></html>`), 500);
  });
  await new Promise<void>((r) => slow.listen(0, '127.0.0.1', r));
  slowUrl = `http://127.0.0.1:${(slow.address() as AddressInfo).port}/`;
});
after(async () => {
  await s.close();
  await closeFixtures();
  await new Promise<void>((r) => slow.close(() => r()));
});

const register = async (token: string, body: Record<string, unknown>) => s.call(token, 'POST', '/runners', body);

test('runner registration: role-gated, token shown once, never listed', async () => {
  assert.equal((await register(viewer, { name: 'Viewer laptop', kind: 'desktop' })).status, 403);
  assert.equal((await register(auditor, { name: 'x', kind: 'embedded' })).status, 400, 'embedded runners cannot be registered');
  const r = await register(auditor, { name: 'Auditor MacBook', kind: 'desktop', label: 'auditor-mac', capabilities: { website: true, repository: true, storage: true, privateTargets: true } });
  assert.equal(r.status, 201);
  assert.match(r.body.token, /^lgr_/);
  const list = await s.call(viewer, 'GET', '/runners');
  assert.ok(!JSON.stringify(list.body).includes(r.body.token));
  assert.ok(list.body.some((x: any) => x.id === 'embedded' && x.kind === 'embedded'));
  assert.ok(list.body.some((x: any) => x.id === r.body.runner.id));
});

test('runner tokens and user tokens are not interchangeable', async () => {
  const r = (await register(admin, { name: 'CI runner', kind: 'standalone' })).body;
  assert.equal((await s.call(r.token, 'GET', '/products')).status, 401, 'runner token cannot use the user API');
  assert.equal((await s.call(admin, 'POST', '/runner/claim', {})).status, 401, 'user token cannot use the runner protocol');
  assert.equal((await s.call('', 'POST', '/runner/claim', {})).status, 401);
});

test('capabilities are enforced when targeting a runner; server repo roots do not apply to remote runners', async () => {
  const webOnly = (await register(admin, { name: 'Web-only runner', kind: 'standalone', capabilities: { website: true, repository: false, storage: true, privateTargets: false } })).body;
  const r = await s.call(auditor, 'POST', '/assessments', { productId, runnerId: webOnly.runner.id, scope: { repository: { path: SAMPLE_REPO } } });
  assert.equal(r.status, 400);
  assert.match(r.body.error.message, /does not support repository/);
  const priv = await s.call(auditor, 'POST', '/assessments', { productId, runnerId: webOnly.runner.id, scope: { website: { startUrls: ['http://127.0.0.1/'] }, allowPrivateNetwork: true } });
  assert.equal(priv.status, 403);
  // Unknown or other-org runner ids are not found.
  assert.equal((await s.call(auditor, 'POST', '/assessments', { productId, runnerId: 'rnr_nope', scope: { website: { startUrls: ['https://example.com/'] } } })).status, 404);
});

test('desktop runner end to end: claim, local repository inspection, submit; runner recorded on assessment and report', async () => {
  const fx = await fixtures();
  const reg = (await register(auditor, { name: 'Auditor workstation', kind: 'desktop', label: 'ws-01', capabilities: { website: true, repository: true, storage: true, privateTargets: true } })).body;
  const created = await s.call(auditor, 'POST', '/assessments', { productId, runnerId: reg.runner.id, scope: { repository: { path: SAMPLE_REPO }, website: { startUrls: [fx.good] }, allowPrivateNetwork: true, build: { ref: 'desktop-local', commit: '', artifact: '' } } });
  assert.equal(created.status, 201);
  const queued = (await s.call(auditor, 'GET', `/assessments/${created.body.id}`)).body;
  assert.equal(queued.status, 'queued');
  assert.equal(queued.progress.phase, 'waiting_for_runner');
  assert.equal(queued.runner, null);
  const runner = new RemoteRunner({ serverUrl: serverOrigin(), token: reg.token, allowedRoots: [join(ROOT, 'fixtures')], allowPrivateTargets: true, kind: 'desktop', label: 'ws-01' });
  await runner.heartbeat();
  const out = await runner.runOnce();
  assert.equal(out?.status, 'completed');
  assert.equal(out?.serverStatus, 'completed');
  const done = (await s.call(auditor, 'GET', `/assessments/${created.body.id}`)).body;
  assert.equal(done.status, 'completed');
  assert.equal(done.runner.id, reg.runner.id);
  assert.equal(done.runner.kind, 'desktop');
  assert.equal(done.runner.name, 'Auditor workstation');
  assert.equal(done.runner.platform, process.platform);
  assert.equal(done.scan.repository.completeness, 'complete');
  assert.ok(done.coverage.totals.passed + done.coverage.totals.failed > 0);
  const report = (await s.call(viewer, 'GET', `/assessments/${created.body.id}/report.json`)).body;
  assert.ok(Report.safeParse(report).success);
  assert.equal(report.assessment.runner.name, 'Auditor workstation');
  assert.equal(report.assessment.environment, 'test');
  const html = String((await s.call(viewer, 'GET', `/assessments/${created.body.id}/report.html`)).body);
  assert.match(html, /Auditor workstation/);
  assert.equal((await runner.runOnce()), null, 'no further jobs');
  const reg2 = (await s.call(auditor, 'GET', '/runners')).body.find((x: any) => x.id === reg.runner.id);
  assert.equal(reg2.online, true);
});

test("runner-side policy: a job cannot make a runner read outside its own allowed roots", async () => {
  const reg = (await register(admin, { name: 'Restricted runner', kind: 'standalone', capabilities: { website: true, repository: true, storage: true, privateTargets: false } })).body;
  const created = (await s.call(admin, 'POST', '/assessments', { productId, runnerId: reg.runner.id, scope: { repository: { path: SAMPLE_REPO } } })).body;
  const runner = new RemoteRunner({ serverUrl: serverOrigin(), token: reg.token, allowedRoots: [join(ROOT, 'docs')], allowPrivateTargets: false });
  const out = await runner.runOnce();
  assert.equal(out?.status, 'completed');
  const done = (await s.call(admin, 'GET', `/assessments/${created.id}`)).body;
  assert.equal(done.scan.repository.completeness, 'failed');
  assert.match(done.scan.repository.errors[0], /outside the configured allowed roots/);
  const obs = (await s.call(admin, 'GET', `/assessments/${created.id}/observations`)).body.filter((o: any) => o.checkId.startsWith('repo.'));
  for (const o of obs) assert.notEqual(o.result, 'passed');
});

test('cross-organization isolation: another tenant\'s runner can neither claim nor submit this org\'s jobs', async () => {
  const mine = (await register(admin, { name: 'Org A runner', kind: 'standalone' })).body;
  const theirs = (await register(other, { name: 'Org B runner', kind: 'standalone' })).body;
  const fx = await fixtures();
  const created = (await s.call(admin, 'POST', '/assessments', { productId, runnerId: mine.runner.id, scope: { website: { startUrls: [fx.good] }, allowPrivateNetwork: false } })).body;
  // Org B cannot target org A's runner or see the assessment.
  assert.equal((await s.call(other, 'POST', '/assessments', { productId, runnerId: mine.runner.id, scope: { website: { startUrls: ['https://example.com/'] } } })).status, 404);
  assert.equal((await s.call(other, 'GET', `/assessments/${created.id}`)).status, 404);
  assert.equal((await s.call(theirs.token, 'POST', '/runner/claim', {})).body.job, null);
  const forged = await s.call(theirs.token, 'POST', `/runner/jobs/${created.id}/result`, { schemaVersion: 'legislator.runner-result/v1', jobId: created.id, status: 'completed', runner: { name: 'x', kind: 'standalone', platform: 'linux', arch: 'x64', version: '0', label: '' }, inputs: {}, scan: {} });
  assert.equal(forged.status, 404);
  await s.call(admin, 'POST', `/assessments/${created.id}/cancel`);
  assert.equal((await s.call(admin, 'GET', `/assessments/${created.id}`)).body.status, 'cancelled', 'queued remote job cancels immediately');
});

test('cancelling a running remote job stops the runner at its next progress report', async () => {
  const reg = (await register(admin, { name: 'Cancellable runner', kind: 'standalone', capabilities: { website: true, repository: false, storage: true, privateTargets: true } })).body;
  const created = (await s.call(admin, 'POST', '/assessments', { productId, runnerId: reg.runner.id, scope: { website: { startUrls: [slowUrl], respectRobots: false, exposureProbes: false }, allowPrivateNetwork: true, budget: { maxPages: 200, maxDepth: 10 } } })).body;
  assert.ok(created.id, JSON.stringify(created));
  assert.ok(created.id, JSON.stringify(created));
  const runner = new RemoteRunner({ serverUrl: serverOrigin(), token: reg.token, allowedRoots: [], allowPrivateTargets: true });
  const pending = runner.runOnce();
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal((await s.call(admin, 'GET', `/assessments/${created.id}`)).body.status, 'running');
  await s.call(admin, 'POST', `/assessments/${created.id}/cancel`);
  const out = await pending;
  assert.equal(out?.status, 'cancelled');
  const done = (await s.call(admin, 'GET', `/assessments/${created.id}`)).body;
  assert.equal(done.status, 'cancelled');
  assert.equal(done.scan.website.completeness, 'cancelled');
});

test('runner revocation invalidates its token and cancels its queued jobs', async () => {
  const reg = (await register(admin, { name: 'Lost laptop', kind: 'desktop' })).body;
  const created = (await s.call(admin, 'POST', '/assessments', { productId, runnerId: reg.runner.id, scope: { website: { startUrls: ['https://example.com/'] } } })).body;
  assert.equal((await s.call(auditor, 'DELETE', `/runners/${reg.runner.id}`)).status, 200);
  assert.equal((await s.call(reg.token, 'POST', '/runner/claim', {})).status, 401);
  assert.equal((await s.call(admin, 'GET', `/assessments/${created.id}`)).body.status, 'cancelled');
  assert.ok((await s.call(admin, 'GET', '/audit-log')).body.entries.some((e: any) => e.action === 'runner.revoke'));
});

test('embedded runner executions are recorded with runner identity and environment', async () => {
  const fx = await fixtures();
  const a = (await s.call(admin, 'POST', '/assessments', { productId, scope: { website: { startUrls: [fx.good] }, allowPrivateNetwork: true, environment: 'staging' } })).body;
  const done = await waitForAssessment(s, admin, a.id);
  assert.equal(done.runner.kind, 'embedded');
  assert.equal(done.runner.label, 'server');
  assert.equal(done.environment, 'staging');
});

test('CORS: only explicitly allowed origins (native WebViews) receive CORS headers', async () => {
  const ok = await fetch(`${s.base}/meta`, { headers: { origin: 'capacitor://localhost' } });
  assert.equal(ok.headers.get('access-control-allow-origin'), 'capacitor://localhost');
  const bad = await fetch(`${s.base}/meta`, { headers: { origin: 'https://evil.example' } });
  assert.equal(bad.headers.get('access-control-allow-origin'), null);
  assert.equal((await fetch(`${s.base}/products`, { method: 'OPTIONS', headers: { origin: 'https://localhost' } })).status, 204);
  assert.equal((await fetch(`${s.base}/products`, { method: 'OPTIONS', headers: { origin: 'https://evil.example' } })).status, 403);
  // CORS never substitutes for authorization.
  assert.equal((await fetch(`${s.base}/products`, { headers: { origin: 'https://localhost' } })).status, 401);
});

test('runner-only deployment: with the embedded runner disabled, assessments must target a registered runner', async () => {
  const s2 = await startServer({ LEGISLATOR_EMBEDDED_RUNNER: '0' });
  try {
    const t = await s2.login('admin@hcg.local');
    const p = (await s2.call(t, 'POST', '/products', { name: 'P' })).body;
    const r = await s2.call(t, 'POST', '/assessments', { productId: p.id, scope: { website: { startUrls: ['https://example.com/'] } } });
    assert.equal(r.status, 409);
    assert.ok(!(await s2.call(t, 'GET', '/runners')).body.some((x: any) => x.id === 'embedded'));
  } finally {
    await s2.close();
  }
});
