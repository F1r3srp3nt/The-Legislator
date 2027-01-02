/** Fail-closed configuration, development sign-in containment, session revocation and rule standing. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { loadConfig } from '../src/server/config.ts';
import { redactText } from '../src/core/redact.ts';
import { requirementStanding } from '../src/core/schemas/rule.ts';
import { Budget } from '../src/core/schemas/assessment.ts';
import { inspectRepository } from '../src/scanner/repository.ts';
import { startServer, waitForAssessment, rules, ROOT, SAMPLE_REPO } from './helpers.ts';
import { demoProfile } from '../fixtures/profiles.ts';

const dir = mkdtempSync(join(tmpdir(), 'legislator-config-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));
const cfg = (env: Record<string, string>) => loadConfig({ LEGISLATOR_DATA_DIR: dir, ...env });
/** Sends a request with a chosen Host header, which fetch does not allow. */
const withHost = (base: string, host: string, path: string, method = 'GET', body?: unknown) =>
  new Promise<{ status: number; body: any }>((done, fail) => {
    const u = new URL(base + path);
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname, method, headers: { host, 'content-type': 'application/json' } }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c)).on('end', () => done({ status: res.statusCode!, body: JSON.parse(text) }));
    });
    req.on('error', fail);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });

test('unknown environments, auth modes and numbers stop startup instead of selecting a permissive default', () => {
  for (const v of ['prod', 'Production', 'staging']) assert.throws(() => cfg({ LEGISLATOR_ENV: v }), /LEGISLATOR_ENV must be one of/);
  assert.throws(() => cfg({ LEGISLATOR_AUTH_MODE: 'none' }), /LEGISLATOR_AUTH_MODE must be one of/);
  assert.throws(() => cfg({ LEGISLATOR_EVIDENCE_RETENTION_DAYS: 'forever' }), /RETENTION_DAYS/);
  assert.throws(() => cfg({ LEGISLATOR_ENV: 'production' }), /refused when LEGISLATOR_ENV=production/);
  assert.throws(() => cfg({ LEGISLATOR_AUTH_MODE: 'oidc' }), /planned/);
});

test('defaults match the documentation; repository roots use the platform path separator', () => {
  const c = cfg({ LEGISLATOR_REPO_ROOTS: ['/a', '/b'].join(delimiter) });
  assert.equal(c.evidenceRetentionDays, 90);
  assert.equal(c.host, '127.0.0.1');
  assert.deepEqual(c.repoRoots, [resolve('/a'), resolve('/b')]);
});

test('development sign-in cannot listen beyond loopback, or answer to another name without a passcode', () => {
  for (const h of ['0.0.0.0', '192.168.1.10', '::']) assert.throws(() => cfg({ LEGISLATOR_HOST: h }), /only listens on loopback/);
  assert.throws(() => cfg({ LEGISLATOR_ALLOWED_HOSTS: 'mac.example' }), /LEGISLATOR_DEV_PASSCODE/);
  assert.throws(() => cfg({ LEGISLATOR_ALLOWED_HOSTS: 'mac.example', LEGISLATOR_DEV_PASSCODE: 'short' }), /LEGISLATOR_DEV_PASSCODE/);
  assert.deepEqual(cfg({ LEGISLATOR_ALLOWED_HOSTS: 'Mac.example', LEGISLATOR_DEV_PASSCODE: 'synthetic-passcode' }).allowedHosts, ['mac.example']);
});

test('DNS rebinding: a foreign Host header is refused before any route, including development sign-in', async () => {
  const s = await startServer();
  try {
    assert.equal((await withHost(s.base, 'attacker.example', '/dev/login', 'POST', { email: 'admin@hcg.local' })).status, 421);
    assert.equal((await withHost(s.base, '127.0.0.1.attacker.example:80', '/meta')).status, 421);
    for (const ok of ['localhost:1234', '127.0.0.1', '10.0.2.2:8787', '[::1]:8787']) assert.equal((await withHost(s.base, ok, '/health')).status, 200, ok);
  } finally {
    await s.close();
  }
});

test('development passcode: required when configured, throttled after repeated failures', async () => {
  const s = await startServer({ LEGISLATOR_ALLOWED_HOSTS: 'mac.example', LEGISLATOR_DEV_PASSCODE: 'synthetic-passcode' });
  try {
    assert.equal((await withHost(s.base, 'mac.example', '/meta')).body.developmentPasscodeRequired, true);
    const login = (passcode?: string) => s.call('', 'POST', '/dev/login', { email: 'viewer@hcg.local', passcode });
    assert.equal((await login()).status, 401);
    assert.equal((await login('synthetic-passcode')).status, 200);
    for (let i = 0; i < 5; i++) assert.equal((await login('wrong')).status, 401);
    assert.equal((await login('synthetic-passcode')).status, 429, 'guessing is throttled');
  } finally {
    await s.close();
  }
});

test('sign-out revokes only the presented session', async () => {
  const s = await startServer();
  try {
    const [one, two] = [await s.login('auditor@hcg.local'), await s.login('auditor@hcg.local')];
    assert.equal((await s.call(one, 'POST', '/auth/sign-out')).status, 200);
    assert.equal((await s.call(one, 'GET', '/me')).status, 401);
    assert.equal((await s.call(two, 'GET', '/me')).status, 200, 'the other device stays signed in');
  } finally {
    await s.close();
  }
});

test('a retention run requested by one organization does not touch another organization', async () => {
  const s = await startServer();
  try {
    const run = async (email: string) => {
      const t = await s.login(email);
      const p = (await s.call(t, 'POST', '/products', { name: 'P', profile: demoProfile() })).body;
      const a = (await s.call(t, 'POST', '/assessments', { productId: p.id, scope: { environment: 'test', repository: { path: SAMPLE_REPO } } })).body;
      await waitForAssessment(s, t, a.id);
      return t;
    };
    const admin = await run('admin@hcg.local');
    await run('owner@other.local');
    const db = s.app.service.db;
    db.exec("UPDATE evidence SET retention_until = '2000-01-01T00:00:00.000Z'");
    const live = () => (db.prepare('SELECT COUNT(DISTINCT org_id) AS n FROM evidence WHERE purged = 0').get() as { n: number }).n;
    assert.equal(live(), 2);
    assert.ok((await s.call(admin, 'POST', '/admin/retention/run')).body.purged > 0);
    assert.equal(live(), 1);
  } finally {
    await s.close();
  }
});

test('runner tokens and webhook secrets are redacted like session tokens', () => {
  for (const p of ['lgt_', 'lgr_', 'whsec_']) assert.ok(!redactText(`seen ${p}${'a1'.repeat(16)} here`).text.includes('a1a1'), p);
});

test('requirements carry their standing and source record; nothing researched so far is a verified requirement', async () => {
  const counts = rules().reduce<Record<string, number>>((a, r) => ((a[requirementStanding(r.rule)] = (a[requirementStanding(r.rule)] ?? 0) + 1), a), {});
  assert.equal(counts.verified_requirement ?? 0, 0);
  const verified = { status: 'active', provenance: { sourceVerification: { level: 'full_text' as const, provisionsChecked: [], verifiedBy: 'reviewer', verifiedAt: '2026-01-01', contentSha256: 'a'.repeat(64), fullTextUrl: 'https://example.org' } } };
  assert.equal(requirementStanding({ ...verified, category: 'legislation' }), 'verified_requirement');
  assert.equal(requirementStanding({ ...verified, category: 'regulator_guidance' }), 'informational_guidance');
  assert.equal(requirementStanding({ ...verified, category: 'legislation', status: 'repealed' }), 'not_in_force');

  const s = await startServer();
  try {
    const t = await s.login('admin@hcg.local');
    const p = (await s.call(t, 'POST', '/products', { name: 'P', profile: demoProfile() })).body;
    const a = (await s.call(t, 'POST', '/assessments', { productId: p.id, scope: { environment: 'test', build: { ref: 'r1' }, repository: { path: SAMPLE_REPO } } })).body;
    await waitForAssessment(s, t, a.id);
    const report = (await s.call(t, 'GET', `/assessments/${a.id}/report.json`)).body;
    assert.match(report.disclaimer, /not legal advice/);
    assert.ok(report.findings.length > 0);
    for (const q of report.findings.flatMap((f: any) => f.requirements)) {
      assert.ok(q.standing && q.sourceAuthority && q.sourceVersion && q.jurisdiction && q.applicability, q.ruleId);
      assert.notEqual(q.standing, 'verified_requirement');
    }
    const gate = (await s.call(t, 'GET', `/products/${p.id}/release-gate?ref=r1`)).body;
    assert.match(gate.authority, /not an approval/);
    assert.equal(gate.blockers.filter((b: any) => b.kind === 'legal').length, 0);
    const html = (await s.call(t, 'GET', `/assessments/${a.id}/report.html`)).body as string;
    assert.match(html, /Unverified source|Draft interpretation/);
  } finally {
    await s.close();
  }
});

test('a repository path outside the allowed roots gets the same answer whether or not it exists', () => {
  const inspect = (path: string) => inspectRepository({ path, budget: Budget.parse({}), allowedRoots: [join(ROOT, 'fixtures')] });
  const existing = inspect(join(ROOT, 'package.json')).errors;
  assert.deepEqual(existing, inspect(join(ROOT, 'no-such-folder')).errors);
  assert.match(existing[0], /outside the configured allowed roots/);
  assert.match(inspect(join(ROOT, 'fixtures', 'no-such-folder')).errors[0], /not readable/);
});
