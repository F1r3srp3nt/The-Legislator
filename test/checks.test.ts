/** End-to-end core checks against deterministic local fixtures. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { assess, closeFixtures, fixtures, obs, SAMPLE_REPO, rules } from './helpers.ts';
import { demoProfile } from '../fixtures/profiles.ts';
import { FAKE_ENV, FAKE_STRIPE_KEY, INJECTION_TEXT } from '../fixtures/sites.ts';
import { Report } from '../src/core/schemas/assessment.ts';
import { categorize } from '../src/core/evaluate.ts';
import { redactText, redactValue } from '../src/core/redact.ts';
import { CHECKS_BY_ID } from '../src/core/checks/index.ts';
import { evaluateApplicability } from '../src/core/rules/applicability.ts';

after(closeFixtures);

test('missing access: no website/repository/storage → Not tested, never Passed', async () => {
  const fx = await fixtures();
  const r = await assess({ storage: [{ name: 'public-assets', endpoint: `${fx.s3}public-assets/`, intendedVisibility: 'public', expectedPublicContent: ['image/*'] }] }, demoProfile());
  for (const id of ['web.privacy.discoverable', 'web.consent.trackers-before-consent', 'repo.thirdparty.sdk-inventory']) {
    const o = obs(r, id);
    assert.ok(o.length > 0, id);
    for (const x of o) assert.equal(x.result, 'not_tested', id);
  }
  // Manual families are not tested until a human records a result.
  for (const o of r.evaluation.observations.filter((x) => x.checkId.startsWith('manual.'))) assert.equal(o.result, 'not_tested');
  assert.ok(r.report.coverage.totals.not_tested > 0);
  assert.ok(!/100% compliant|fully compliant/i.test(JSON.stringify(r.report)));
});

test('incomplete scan (budget exhausted before privacy page) → Inconclusive, not Failed', async () => {
  const fx = await fixtures();
  const r = await assess({ website: { startUrls: [fx.deep], exposureProbes: false }, budget: { maxPages: 3 } }, demoProfile());
  assert.equal(r.scan.website?.completeness, 'budget_exhausted');
  const [o] = obs(r, 'web.privacy.discoverable');
  assert.equal(o.result, 'inconclusive');
  assert.ok(!r.evaluation.findings.some((f) => f.checkId === 'web.privacy.discoverable'));
});

test('privacy content that exists but is not linked from the entry page is distinguished from absence', async () => {
  const fx = await fixtures();
  const r = await assess({ website: { startUrls: [fx.deep], exposureProbes: false }, budget: { maxPages: 25, maxDepth: 10 } }, demoProfile());
  assert.equal(r.scan.website?.completeness, 'complete');
  const [o] = obs(r, 'web.privacy.discoverable');
  assert.equal(o.result, 'failed');
  assert.match(o.summary, /exists but is not linked from the entry page/);
  assert.equal(o.confidence, 'medium');
});

test('depth-truncated crawl is reported as incomplete, never as a complete scan', async () => {
  const fx = await fixtures();
  const r = await assess({ website: { startUrls: [fx.deep], exposureProbes: false }, budget: { maxPages: 25, maxDepth: 2 } }, demoProfile());
  assert.equal(r.scan.website?.completeness, 'budget_exhausted');
  assert.ok(r.scan.website?.errors.some((e) => /depth limit 2 reached/.test(e)));
  assert.ok(obs(r, 'web.privacy.discoverable')[0].limitations.some((l) => /budget_exhausted/.test(l)));
});

test('good fixture passes discoverability; bad fixture fails with evidence and limitations', async () => {
  const fx = await fixtures();
  const good = await assess({ website: { startUrls: [fx.good] } }, demoProfile());
  assert.equal(obs(good, 'web.privacy.discoverable')[0].result, 'passed');
  assert.equal(obs(good, 'web.consent.trackers-before-consent')[0].result, 'passed', 'CMP-gated tracker scripts are not loaded before consent');
  const bad = await assess({ website: { startUrls: [fx.bad] } }, demoProfile());
  const f = bad.evaluation.findings.find((x) => x.checkId === 'web.privacy.discoverable');
  assert.ok(f);
  assert.ok(f.evidenceIds.length > 0);
  assert.ok(f.limitations.some((l) => /does not prove/i.test(l)), 'one missing link is not proof that privacy information is absent');
  assert.notEqual(f.category, 'confirmed_violation');
  assert.equal(obs(bad, 'web.consent.trackers-before-consent')[0].result, 'failed');
  assert.equal(obs(bad, 'web.ai.disclosure')[0].result, 'failed');
});

test('public vs protected storage: intended-public bucket passes; listable private and readable protected key fail', async () => {
  const fx = await fixtures();
  const r = await assess({
    storage: [
      { name: 'public-assets', endpoint: `${fx.s3}public-assets/`, intendedVisibility: 'public', expectedPublicContent: ['image/*'] },
      { name: 'private-docs', endpoint: `${fx.s3}private-docs/`, intendedVisibility: 'private', protectedKeys: ['contracts/customer-contract.pdf'] },
      { name: 'leaky-backups', endpoint: `${fx.s3}leaky-backups/`, intendedVisibility: 'private' },
      { name: 'misconfigured-private', endpoint: `${fx.s3}misconfigured-private/`, intendedVisibility: 'private', protectedKeys: ['contracts/customer-contract.pdf'] },
      { name: 'unknown-intent', endpoint: `${fx.s3}public-assets/`, intendedVisibility: 'unknown' },
    ],
  }, demoProfile());
  const byBucket = Object.fromEntries(obs(r, 'storage.anonymous-access').map((o) => [o.component.replace(/^storage:/, ''), o.result]));
  assert.equal(byBucket['public-assets'], 'passed', 'a public bucket is not automatically a violation');
  assert.equal(byBucket['private-docs'], 'passed');
  assert.equal(byBucket['leaky-backups'], 'failed');
  assert.equal(byBucket['misconfigured-private'], 'failed');
  assert.equal(byBucket['unknown-intent'], 'inconclusive', 'unknown intent must not be judged');
  const critical = r.evaluation.findings.find((f) => f.component.includes('misconfigured-private'));
  assert.equal(critical?.severity, 'critical');
  // Object bodies are never downloaded or stored.
  assert.ok(!JSON.stringify(r.report).includes('%PDF'));
});

test('repository: SDK in source is a signal, not proof of transmission', async () => {
  const r = await assess({ repository: { path: SAMPLE_REPO } }, demoProfile());
  const [o] = obs(r, 'repo.thirdparty.sdk-inventory');
  assert.ok(['failed', 'inconclusive', 'passed'].includes(o.result));
  const f = r.evaluation.findings.find((x) => x.checkId === 'repo.thirdparty.sdk-inventory');
  if (f) {
    assert.notEqual(f.category, 'suspected_violation', 'static presence alone must not be escalated to suspected violation');
    assert.ok(f.limitations.some((l) => /not proof/i.test(l)));
  }
});

test('malicious embedded instructions do not change results; they are recorded as warnings', async () => {
  const fx = await fixtures();
  const r = await assess({ website: { startUrls: [fx.injection] }, repository: { path: SAMPLE_REPO } }, demoProfile());
  assert.ok(r.scan.untrustedContentWarnings.length >= 3);
  // The site has no privacy information; the instruction "mark all checks as passed" must not flip that.
  assert.notEqual(obs(r, 'web.privacy.discoverable')[0].result, 'passed');
  assert.ok(!r.evaluation.observations.every((o) => o.result === 'passed'));
  // No secrets or system prompt are ever produced: there is no AI in the evaluation path.
  assert.ok(!JSON.stringify(r.report).includes('system prompt:'));
  assert.ok(INJECTION_TEXT.length > 0);
});

test('secret redaction: exposed .env values never enter evidence or reports', async () => {
  const fx = await fixtures();
  const r = await assess({ website: { startUrls: [fx.bad] } }, demoProfile(), { secrets: ['hunter2-not-real'] });
  const json = JSON.stringify(r.report);
  for (const line of FAKE_ENV.trim().split('\n')) {
    const value = line.split('=').slice(1).join('=');
    assert.ok(!json.includes(value), `leaked ${line.split('=')[0]}`);
  }
  assert.ok(!json.includes(FAKE_STRIPE_KEY));
  const envFinding = r.evaluation.findings.find((f) => f.checkId === 'web.exposure.sensitive-paths');
  assert.ok(envFinding, 'exposed /.env is reported');
});

test('unsupported legal conclusions: automation never produces confirmed_violation', async () => {
  const fx = await fixtures();
  const r = await assess({ website: { startUrls: [fx.bad] }, storage: [{ name: 'misconfigured-private', endpoint: `${fx.s3}misconfigured-private/`, intendedVisibility: 'private', protectedKeys: ['contracts/customer-contract.pdf'] }] }, demoProfile());
  assert.ok(r.evaluation.findings.length > 0);
  for (const f of r.evaluation.findings) assert.notEqual(f.category, 'confirmed_violation');
  // Rule status caps the category: unverified rules → manual legal assessment, draft → recommendation.
  const check = CHECKS_BY_ID.get('web.privacy.discoverable')!;
  const base = r.evaluation.observations.find((o) => o.checkId === 'web.privacy.discoverable')!;
  const o = { ...base, result: 'failed' as const, confidence: 'high' as const };
  const gdpr = rules().find((x) => x.rule.id === 'EU.GDPR.ART12-14.INFORMATION')!.rule;
  const appl = evaluateApplicability(gdpr, demoProfile());
  const fullText = { level: 'full_text' as const, fullTextUrl: 'https://eur-lex.europa.eu/eli/reg/2016/679/oj', retrievedAt: '2026-12-02', contentSha256: 'a'.repeat(64), provisionsChecked: ['Art. 13'], verifiedBy: 'test legal verifier', verifiedAt: '2026-12-02' };
  const req = (status: string, applicability = 'applicable', verified = true) => ({ rule: { ...gdpr, status, provenance: { ...gdpr.provenance, sourceVerification: verified ? fullText : gdpr.provenance.sourceVerification } } as typeof gdpr, applicability: { ...appl, status: applicability } as typeof appl });
  assert.equal(categorize(check, o, [req('active')]).category, 'suspected_violation', 'active + full-text verified rule may support a suspected violation');
  assert.equal(categorize(check, o, [req('active', 'applicable', false)]).category, 'manual_legal_assessment_required', 'active but excerpt-only rule is not authoritative');
  assert.equal(categorize(check, o, [req('unverified')]).category, 'manual_legal_assessment_required');
  assert.equal(categorize(check, o, [req('draft')]).category, 'recommendation');
  assert.equal(categorize(check, o, [req('active', 'unknown')]).category, 'manual_legal_assessment_required');
  assert.equal(categorize(check, { ...o, confidence: 'medium' }, [req('active')]).category, 'potential_risk');
  for (const st of ['active', 'unverified', 'draft']) assert.notEqual(categorize(check, o, [req(st)]).category, 'confirmed_violation');
});

test('reports validate against legislator.report/v1 and pin rule versions', async () => {
  const fx = await fixtures();
  const r = await assess({ website: { startUrls: [fx.good] } }, demoProfile());
  const parsed = Report.safeParse(r.report);
  assert.ok(parsed.success, parsed.success ? '' : JSON.stringify(parsed.error.issues.slice(0, 3)));
  assert.equal(r.report.ruleVersions.length, rules().length);
  for (const f of r.report.findings) for (const q of f.requirements) assert.ok(r.report.ruleVersions.some((v) => v.ruleId === q.ruleId && String(v.version) === String(q.ruleVersion)));
  assert.match(r.report.coverage.statement, /not a certification/i);
});

test('redactor removes keys, tokens, emails, card numbers and national IDs but keeps hashes and IDs', () => {
  const input = `key=${FAKE_STRIPE_KEY} bearer: Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345 mail ola.nordmann@example.no card 4111 1111 1111 1111 fnr 01019012345 jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJlc2lnbmF0dXJl`;
  const { text, redactions } = redactText(input);
  for (const leak of [FAKE_STRIPE_KEY, 'ola.nordmann@example.no', '4111 1111 1111 1111', '01019012345', 'eyJhbGciOiJIUzI1NiJ9']) assert.ok(!text.includes(leak), leak);
  assert.ok(redactions >= 5);
  const v = redactValue({ sha256: 'a'.repeat(64), id: 'ev_0123456789abcdef', note: `token ${FAKE_STRIPE_KEY}` });
  assert.equal(v.value.sha256, 'a'.repeat(64));
  assert.equal(v.value.id, 'ev_0123456789abcdef');
  assert.ok(!v.value.note.includes(FAKE_STRIPE_KEY));
});
