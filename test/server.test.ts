/**
 * API-level tests: organization isolation, RBAC, legal-review gating, secret
 * handling, rule-change workflow, audit chain, release gate and retesting.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHmac } from 'node:crypto';
import { cpSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { startServer, waitForAssessment, fixtures, closeFixtures, PACKS_DIR, type TestServer } from './helpers.ts';
import { demoProfile } from '../fixtures/profiles.ts';
import { FAKE_ENV, FAKE_STRIPE_KEY } from '../fixtures/sites.ts';
import { Report } from '../src/core/schemas/assessment.ts';

let s: TestServer;
let packsCopy: string;
let admin = '', auditor = '', legal = '', viewer = '', other = '';
let productId = '';
let badAssessment: any;

// A site whose exposure can be toggled, for retest/regression tests.
let exposed = true;
let mutable: http.Server;
let mutableUrl = '';

before(async () => {
  packsCopy = mkdtempSync(join(tmpdir(), 'legislator-packs-'));
  cpSync(PACKS_DIR, packsCopy, { recursive: true });
  s = await startServer({ LEGISLATOR_RULEPACKS: packsCopy });
  [admin, auditor, legal, viewer, other] = await Promise.all(['admin@hcg.local', 'auditor@hcg.local', 'legal@hcg.local', 'viewer@hcg.local', 'owner@other.local'].map((e) => s.login(e)));
  mutable = http.createServer((req, res) => {
    if (req.url === '/.env' && exposed) return void res.writeHead(200, { 'content-type': 'text/plain' }).end(FAKE_ENV);
    if (req.url === '/') return void res.writeHead(200, { 'content-type': 'text/html' }).end('<!DOCTYPE html><html><body><p>Hi</p><footer><a href="/privacy">Privacy policy</a></footer></body></html>');
    res.writeHead(404, { 'content-type': 'text/html' }).end('<!DOCTYPE html><html><body>nope</body></html>');
  });
  await new Promise<void>((r) => mutable.listen(0, '127.0.0.1', r));
  mutableUrl = `http://127.0.0.1:${(mutable.address() as AddressInfo).port}/`;
});
after(async () => {
  await s.close();
  await closeFixtures();
  await new Promise<void>((r) => mutable.close(() => r()));
  rmSync(packsCopy, { recursive: true, force: true });
});

test('product lifecycle and assessment run against the deliberately failing fixture', async () => {
  const fx = await fixtures();
  const p = await s.call(admin, 'POST', '/products', { name: 'Shady Deals', profile: demoProfile() });
  assert.equal(p.status, 201);
  productId = p.body.id;
  const a = await s.call(auditor, 'POST', '/assessments', { productId, scope: { website: { startUrls: [fx.bad] }, storage: [{ name: 'misconfigured-private', endpoint: `${fx.s3}misconfigured-private/`, intendedVisibility: 'private', protectedKeys: ['contracts/customer-contract.pdf'] }], allowPrivateNetwork: true, build: { ref: 'v1.0.0', commit: 'abc1234def', artifact: '' } } });
  assert.equal(a.status, 201);
  badAssessment = await waitForAssessment(s, auditor, a.body.id);
  assert.equal(badAssessment.status, 'completed');
  assert.ok(badAssessment.coverage.totals.failed > 0);
  assert.ok(badAssessment.coverage.totals.not_tested > 0, 'manual families remain not tested');
  const report = await s.call(viewer, 'GET', `/assessments/${a.body.id}/report.json`);
  assert.equal(report.status, 200);
  assert.ok(Report.safeParse(report.body).success);
  const html = await s.call(viewer, 'GET', `/assessments/${a.body.id}/report.html`);
  assert.match(String(html.body), /not a certification/i);
});

test('organization isolation: another tenant cannot see or act on resources (404, not 403)', async () => {
  const id = badAssessment.id;
  const findings = (await s.call(admin, 'GET', `/findings?assessmentId=${id}`)).body;
  for (const [m, path] of [['GET', `/products/${productId}`], ['GET', `/assessments/${id}`], ['GET', `/assessments/${id}/report.json`], ['GET', `/findings/${findings[0].id}`], ['POST', `/assessments/${id}/run`]] as const) {
    const r = await s.call(other, m, path);
    assert.equal(r.status, 404, `${m} ${path}`);
  }
  assert.deepEqual((await s.call(other, 'GET', '/products')).body, []);
  // Spoofing the org header does not grant membership.
  const me = (await s.call(admin, 'GET', '/me')).body;
  const r = await s.call(other, 'GET', '/products', undefined, me.organizations[0].orgId);
  assert.ok([403, 404].includes(r.status));
  // Unauthenticated access is refused.
  assert.equal((await s.call('', 'GET', '/products')).status, 401);
});

test('RBAC: viewers cannot run assessments; auditors cannot record legal reviews', async () => {
  assert.equal((await s.call(viewer, 'POST', '/assessments', { productId, scope: { website: { startUrls: ['https://example.com/'] } } })).status, 403);
  const [f] = (await s.call(admin, 'GET', `/findings?assessmentId=${badAssessment.id}`)).body;
  const review = { determination: 'confirmed_violation', basis: 'Reviewed evidence against Art. 32 GDPR; exposure confirmed.', reference: 'MEMO-1' };
  assert.equal((await s.call(auditor, 'POST', `/findings/${f.id}/legal-review`, review)).status, 403);
  assert.equal((await s.call(admin, 'POST', `/findings/${f.id}/legal-review`, review)).status, 403, 'even admins need the legal reviewer role');
});

test('unsupported legal conclusions: category cannot be patched; confirmed violation only via recorded legal review', async () => {
  const findings = (await s.call(admin, 'GET', `/findings?assessmentId=${badAssessment.id}`)).body;
  assert.ok(findings.every((f: any) => f.category !== 'confirmed_violation'));
  const f = findings.find((x: any) => x.checkId === 'storage.anonymous-access') ?? findings[0];
  const patch = await s.call(admin, 'PATCH', `/findings/${f.id}`, { category: 'confirmed_violation' });
  assert.equal(patch.status, 400);
  assert.match(patch.body.error.message, /legal review/);
  assert.equal((await s.call(admin, 'PATCH', `/findings/${f.id}`, { reviewState: 'verified_fixed' })).status, 400, 'verified_fixed is set by retests only');
  assert.equal((await s.call(legal, 'POST', `/findings/${f.id}/legal-review`, { determination: 'confirmed_violation', basis: 'short', reference: 'x' })).status, 400, 'a basis and reference are required');
  const ok = await s.call(legal, 'POST', `/findings/${f.id}/legal-review`, { determination: 'confirmed_violation', basis: 'Protected customer contract readable anonymously; reviewed against Art. 32 GDPR.', reference: 'LEGAL-MEMO-2026-001' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.finding.category, 'confirmed_violation');
  assert.equal(ok.body.legalReviews.length, 1);
  assert.ok(ok.body.events.some((e: any) => e.action === 'legal_review'));
  // Re-evaluation preserves the legal outcome.
  const [task] = (await s.call(admin, 'GET', `/review-tasks?assessmentId=${badAssessment.id}&status=open`)).body;
  await s.call(auditor, 'POST', `/review-tasks/${task.id}/complete`, { result: 'inconclusive', summary: 'Needs a second reviewer' });
  assert.equal((await s.call(admin, 'GET', `/findings/${f.id}`)).body.finding.category, 'confirmed_violation');
});

test('human review results flow into observations as human-attested', async () => {
  const tasks = (await s.call(admin, 'GET', `/review-tasks?assessmentId=${badAssessment.id}&status=open`)).body;
  const t = tasks.find((x: any) => x.task.checkId === 'manual.cancellation.journey');
  assert.ok(t, 'cancellation journey task exists');
  const r = await s.call(auditor, 'POST', `/review-tasks/${t.id}/complete`, { result: 'failed', summary: 'Synthetic account: cancellation required a phone call', answers: {}, evidenceNote: 'screenshots/cancel-01.png' });
  assert.equal(r.status, 200);
  const o = (await s.call(admin, 'GET', `/assessments/${badAssessment.id}/observations`)).body.find((x: any) => x.checkId === 'manual.cancellation.journey');
  assert.equal(o.result, 'failed');
  assert.equal(o.method, 'human_attested');
  const f = (await s.call(admin, 'GET', `/findings?assessmentId=${badAssessment.id}`)).body.find((x: any) => x.checkId === 'manual.cancellation.journey');
  assert.ok(f);
  assert.notEqual(f.category, 'confirmed_violation');
});

test('secrets are encrypted at rest, never listed, and redacted from evidence and reports', async () => {
  const fx = await fixtures();
  // Precondition: this phrase reaches evidence excerpts when it is not a stored secret.
  const SECRET = 'powered by GPT';
  const pre = JSON.stringify((await s.call(admin, 'GET', `/assessments/${badAssessment.id}/report.json`)).body);
  assert.ok(pre.includes(SECRET), 'precondition: phrase present before it is registered as a secret');
  const put = await s.call(admin, 'POST', '/secrets', { name: 'probe-token', value: SECRET, scope: 'test' });
  assert.equal(put.status, 201);
  const list = await s.call(admin, 'GET', '/secrets');
  assert.ok(!JSON.stringify(list.body).includes(SECRET));
  assert.equal((await s.call(auditor, 'GET', '/secrets')).status, 403);
  const raw = readFileSync(s.app.config.dbPath);
  assert.ok(!raw.includes(SECRET), 'secret values are not stored in plaintext');
  const a = await s.call(auditor, 'POST', '/assessments', { productId, scope: { website: { startUrls: [fx.bad] }, allowPrivateNetwork: true } });
  await waitForAssessment(s, auditor, a.body.id);
  const report = JSON.stringify((await s.call(admin, 'GET', `/assessments/${a.body.id}/report.json`)).body);
  assert.ok(!report.includes(SECRET), 'stored secret value redacted from scanned content');
  for (const v of [FAKE_STRIPE_KEY, 'hunter2-not-real', 'fixture-jwt-secret-value']) assert.ok(!report.includes(v), v);
  const ev = (await s.call(admin, 'GET', `/findings?assessmentId=${a.body.id}`)).body.flatMap((f: any) => f.evidenceIds);
  for (const id of ev) assert.ok(!JSON.stringify((await s.call(admin, 'GET', `/evidence/${id}`)).body).includes(FAKE_STRIPE_KEY));
  assert.ok(!raw.toString('latin1').includes(FAKE_STRIPE_KEY));
});

test('evidence purge leaves a tombstone and is audited', async () => {
  const [f] = (await s.call(admin, 'GET', `/findings?assessmentId=${badAssessment.id}`)).body;
  const id = f.evidenceIds[0];
  assert.equal((await s.call(viewer, 'DELETE', `/evidence/${id}`, { reason: 'x' })).status, 403);
  assert.equal((await s.call(admin, 'DELETE', `/evidence/${id}`, { reason: 'data subject request' })).status, 200);
  const e = (await s.call(admin, 'GET', `/evidence/${id}`)).body;
  assert.equal(e.purged, true);
  assert.deepEqual(Object.keys(e.data).sort(), ['purged', 'reason']);
});

test('release gate: attaches to an exact build; exceptions need owner, reason, scope, expiry', async () => {
  const none = (await s.call(admin, 'GET', `/products/${productId}/release-gate?ref=v9.9.9`)).body;
  assert.equal(none.decision, 'no_assessment');
  const g = (await s.call(admin, 'GET', `/products/${productId}/release-gate?commit=abc1234def`)).body;
  assert.equal(g.decision, 'blocked');
  assert.ok(g.blockers.length > 0);
  // No rule is full-text verified, so the only legal block is the finding confirmed by a recorded legal review.
  for (const b of g.blockers.filter((x: any) => x.kind === 'legal')) assert.equal(b.category, 'confirmed_violation');
  assert.ok(g.blockers.some((x: any) => x.kind === 'technical' && /not a legal verdict/.test(x.basis)), 'critical technical failures block as technical, not legal');
  assert.ok(!g.blockers.some((x: any) => x.kind === 'legal' && x.category === 'suspected_violation'), 'excerpt-only rules never produce mandatory legal blocks');
  assert.equal((await s.call(admin, 'POST', `/products/${productId}/gate-exceptions`, { scope: { checkId: 'web.exposure.sensitive-paths' }, owner: 'cto', reason: 'short', expiresAt: '2099-01-01T00:00:00Z' })).status, 400);
  assert.equal((await s.call(admin, 'POST', `/products/${productId}/gate-exceptions`, { scope: {}, owner: 'cto', reason: 'Accepted for internal beta only', expiresAt: '2099-01-01T00:00:00Z' })).status, 400);
  assert.equal((await s.call(admin, 'POST', `/products/${productId}/gate-exceptions`, { scope: { checkId: 'x' }, owner: 'cto', reason: 'Accepted for internal beta only', expiresAt: '2020-01-01T00:00:00Z' })).status, 400, 'expiry must be in the future');
  for (const b of g.blockers) {
    const fd = (await s.call(admin, 'GET', `/findings/${b.id}`)).body.finding;
    const r = await s.call(admin, 'POST', `/products/${productId}/gate-exceptions`, { scope: { fingerprint: fd.fingerprint }, owner: 'cto@hcg.local', reason: 'Internal beta behind VPN; fix tracked in HCG-123', expiresAt: '2099-01-01T00:00:00Z' });
    assert.equal(r.status, 201);
  }
  const after2 = (await s.call(admin, 'GET', `/products/${productId}/release-gate?commit=abc1234def`)).body;
  assert.equal(after2.decision, 'pass');
  assert.equal(after2.excepted.length, g.blockers.length);
  assert.match(after2.reason, /not a compliance certification/);
});

test('retesting: a fixed issue becomes verified_fixed; reappearance is flagged as regressed', async () => {
  const p = (await s.call(admin, 'POST', '/products', { name: 'Toggle', profile: demoProfile() })).body;
  const scope = { website: { startUrls: [mutableUrl], respectRobots: false }, allowPrivateNetwork: true };
  exposed = true;
  const a1 = (await s.call(admin, 'POST', '/assessments', { productId: p.id, scope })).body;
  await waitForAssessment(s, admin, a1.id);
  const f1 = (await s.call(admin, 'GET', `/findings?assessmentId=${a1.id}`)).body.find((f: any) => f.checkId === 'web.exposure.sensitive-paths');
  assert.ok(f1, 'exposed .env detected');
  await s.call(admin, 'PATCH', `/findings/${f1.id}`, { reviewState: 'remediation_in_progress' });
  exposed = false;
  const rt = (await s.call(admin, 'POST', `/findings/${f1.id}/retest`)).body;
  await waitForAssessment(s, admin, rt.retestAssessmentId);
  assert.equal((await s.call(admin, 'GET', `/findings/${f1.id}`)).body.finding.reviewState, 'verified_fixed');
  exposed = true;
  const a3 = (await s.call(admin, 'POST', '/assessments', { productId: p.id, scope })).body;
  await waitForAssessment(s, admin, a3.id);
  const f3 = (await s.call(admin, 'GET', `/findings?assessmentId=${a3.id}`)).body.find((f: any) => f.checkId === 'web.exposure.sensitive-paths');
  assert.equal(f3.reviewState, 'regressed');
});

test('cancellation: a cancelled scan is recorded as cancelled with incomplete coverage', async () => {
  const fx = await fixtures();
  const a = (await s.call(admin, 'POST', '/assessments', { productId, scope: { website: { startUrls: [fx.deep] }, allowPrivateNetwork: true } })).body;
  await s.call(admin, 'POST', `/assessments/${a.id}/cancel`);
  const done = await waitForAssessment(s, admin, a.id);
  assert.ok(['cancelled', 'completed'].includes(done.status));
  if (done.status === 'cancelled') assert.notEqual(done.scan?.website?.completeness, 'complete');
});

test('scope enforcement: private targets and repository paths outside configured roots are refused', async () => {
  const r = await s.call(admin, 'POST', '/assessments', { productId, scope: { repository: { path: '/etc' } } });
  assert.equal(r.status, 201);
  const done = await waitForAssessment(s, admin, r.body.id);
  assert.equal(done.scan.repository.completeness, 'failed');
  assert.match(done.scan.repository.errors[0], /outside the configured allowed roots/);
  const repoObs = (await s.call(admin, 'GET', `/assessments/${r.body.id}/observations`)).body.filter((o: any) => o.checkId.startsWith('repo.'));
  assert.ok(repoObs.length > 0);
  for (const o of repoObs) assert.notEqual(o.result, 'passed', 'refused access never yields Passed');
  const s2 = await startServer({ LEGISLATOR_ALLOW_PRIVATE_TARGETS: '0' });
  try {
    const t = await s2.login('admin@hcg.local');
    const p = (await s2.call(t, 'POST', '/products', { name: 'P' })).body;
    assert.equal((await s2.call(t, 'POST', '/assessments', { productId: p.id, scope: { website: { startUrls: ['http://127.0.0.1/'] }, allowPrivateNetwork: true } })).status, 403);
  } finally {
    await s2.close();
  }
});

test('regulatory change workflow: diff + impact before activation; approval marks pinned assessments for reassessment', async () => {
  const packFile = join(packsCopy, 'eu-eea', 'pack.json');
  const pack = JSON.parse(readFileSync(packFile, 'utf8'));
  const rule = pack.rules.find((r: any) => r.id === 'EU.GDPR.ART32.SECURITY-OF-STORAGE');
  // 1. Content change without a version bump is flagged and cannot be approved.
  rule.summary += ' (clarified)';
  writeFileSync(packFile, JSON.stringify(pack, null, 2));
  const sync1 = await s.call(admin, 'POST', '/rule-changes/sync');
  assert.equal(sync1.status, 200);
  const p1 = (await s.call(admin, 'GET', '/rule-changes')).body.find((p: any) => p.id === sync1.body.proposalId);
  assert.ok(p1.changes[0].warnings.some((w: string) => /version did not increase/.test(w)));
  assert.equal((await s.call(admin, 'POST', `/rule-changes/${p1.id}/approve`, { note: 'x' })).status, 409);
  await s.call(admin, 'POST', `/rule-changes/${p1.id}/reject`, { note: 'needs version bump' });
  // 2. Proper version bump → proposal with field diff and impact; nothing active changes yet.
  rule.version += 1;
  rule.revisionHistory.push({ version: rule.version, date: '2026-12-02', change: 'Clarified summary', author: 'test' });
  writeFileSync(packFile, JSON.stringify(pack, null, 2));
  assert.equal((await s.call(auditor, 'POST', '/rule-changes/sync')).status, 403, 'registry changes require the registry maintainer role');
  const sync2 = (await s.call(admin, 'POST', '/rule-changes/sync')).body;
  const p2 = (await s.call(admin, 'GET', '/rule-changes')).body.find((p: any) => p.id === sync2.proposalId);
  const ch = p2.changes.find((c: any) => c.ruleId === rule.id);
  assert.ok(ch.fields.some((f: any) => f.path === 'summary'));
  assert.ok(p2.impact.rules[rule.id].assessments >= 1, 'impact counts pinned assessments');
  const activeBefore = (await s.call(admin, 'GET', '/rules')).body.find((r: any) => r.rule.id === rule.id);
  assert.equal(activeBefore.rule.version, rule.version - 1, 'proposal does not activate on its own');
  // 3. Approval supersedes the old version and flags pinned assessments; their reports stay pinned.
  const before = (await s.call(admin, 'GET', `/assessments/${badAssessment.id}/report.json`)).body;
  assert.equal((await s.call(auditor, 'POST', `/rule-changes/${p2.id}/approve`, {})).status, 403);
  const ap = await s.call(admin, 'POST', `/rule-changes/${p2.id}/approve`, { note: 'reviewed' });
  assert.equal(ap.status, 200);
  assert.ok(ap.body.reassessmentEligible >= 1);
  const a = (await s.call(admin, 'GET', `/assessments/${badAssessment.id}`)).body;
  assert.equal(a.reassessmentEligible, true);
  assert.match(a.reassessmentReason, /EU\.GDPR\.ART32/);
  const after2 = (await s.call(admin, 'GET', `/assessments/${badAssessment.id}/report.json`)).body;
  const pin = (r: any) => r.ruleVersions.find((v: any) => v.ruleId === rule.id).version;
  assert.equal(pin(after2), pin(before), 'existing report remains pinned to the old version');
  const hist = (await s.call(admin, 'GET', `/rules/${encodeURIComponent(rule.id)}/history`)).body;
  assert.ok(hist.some((h: any) => h.state === 'superseded') && hist.some((h: any) => h.state === 'active'));
});

test('webhooks: versioned, HMAC-signed envelopes delivered through the SSRF guard', async () => {
  const fx = await fixtures();
  const received: Array<{ headers: http.IncomingHttpHeaders; body: string }> = [];
  const sink = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      received.push({ headers: req.headers, body: b });
      res.writeHead(204).end();
    });
  });
  await new Promise<void>((r) => sink.listen(0, '127.0.0.1', r));
  try {
    const url = `http://127.0.0.1:${(sink.address() as AddressInfo).port}/hook`;
    assert.equal((await s.call(admin, 'POST', '/webhooks', { url, events: ['bogus.event'] })).status, 400);
    assert.equal((await s.call(admin, 'POST', '/webhooks', { url: 'file:///etc/passwd', events: ['assessment.completed'] })).status, 400);
    const w = await s.call(admin, 'POST', '/webhooks', { url, events: ['assessment.completed'] });
    assert.equal(w.status, 201);
    const a = (await s.call(admin, 'POST', '/assessments', { productId, scope: { website: { startUrls: [fx.good] }, allowPrivateNetwork: true } })).body;
    await waitForAssessment(s, admin, a.id);
    assert.equal(received.length, 1);
    const env = JSON.parse(received[0].body);
    assert.equal(env.schemaVersion, 'legislator.event/v1');
    assert.equal(env.type, 'assessment.completed');
    assert.equal(env.data.assessmentId, a.id);
    const expected = 'sha256=' + createHmac('sha256', w.body.signingSecret).update(received[0].body).digest('hex');
    assert.equal(received[0].headers['x-legislator-signature'], expected);
    const listed = JSON.stringify((await s.call(admin, 'GET', '/webhooks')).body);
    assert.ok(!listed.includes(w.body.signingSecret), 'signing secret is shown once only');
    assert.ok(listed.includes('delivered'));
  } finally {
    await new Promise<void>((r) => sink.close(() => r()));
  }
});

test('audit log is hash-chained and verifies; tampering is detected', async () => {
  const log = (await s.call(admin, 'GET', '/audit-log')).body;
  assert.equal(log.verification.ok, true);
  assert.ok(log.entries.some((e: any) => e.action === 'finding.legal_review'));
  assert.ok(!JSON.stringify(log).includes('powered by GPT'), 'secret values never logged');
  assert.equal((await s.call(viewer, 'GET', '/audit-log')).status, 403);
  const me = (await s.call(admin, 'GET', '/me')).body;
  const db = (s.app.service as any).db;
  db.prepare("UPDATE audit_log SET action = 'tampered' WHERE rowid = (SELECT MIN(rowid) FROM audit_log WHERE org_id = ?)").run(me.organizations[0].orgId);
  assert.equal((await s.call(admin, 'GET', '/audit-log')).body.verification.ok, false);
});
