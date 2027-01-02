/** Rule registry integrity and jurisdiction/applicability correctness. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { rules, PACKS_DIR } from './helpers.ts';
import { evaluateApplicability, questionsFor } from '../src/core/rules/applicability.ts';
import { Rule, isAuthoritative } from '../src/core/schemas/rule.ts';
import { parseProfile } from '../src/core/schemas/profile.ts';
import { demoProfile, norwayOnlyProfile, unknownProfile } from '../fixtures/profiles.ts';

const byId = (id: string) => {
  const r = rules().find((x) => x.rule.id === id);
  assert.ok(r, `rule ${id} exists`);
  return r.rule;
};

test('all rule packs validate and every rule carries provenance, sources and history', () => {
  const all = rules();
  assert.ok(all.length >= 60);
  const ids = new Set<string>();
  for (const { rule } of all) {
    assert.ok(!ids.has(rule.id), `duplicate ${rule.id}`);
    ids.add(rule.id);
    assert.ok(rule.source.url.startsWith('https://') || rule.source.url.startsWith('urn:hcg:'), `${rule.id} source url`);
    assert.ok(rule.revisionHistory.some((h) => h.version === rule.version), `${rule.id} history`);
    if (rule.status === 'active') assert.equal(rule.provenance.sourcesVerified, true, `${rule.id} active rules need verified sources`);
  }
});

test('excerpt-only research never yields an active (authoritative) rule', () => {
  for (const { rule } of rules()) {
    if (rule.provenance.sourceVerification.level !== 'full_text') assert.notEqual(rule.status, 'active', `${rule.id} must stay draft/unverified until full-text verification`);
    assert.equal(isAuthoritative(rule), rule.status === 'active');
  }
  const sample = structuredClone(byId('EU.GDPR.ART32.SECURITY-OF-STORAGE'));
  assert.equal(sample.provenance.sourceVerification.level, 'search_excerpt');
  assert.match(sample.statusNote ?? '', /search excerpt only/);
  sample.status = 'active';
  const r1 = Rule.safeParse(sample);
  assert.equal(r1.success, false, 'schema refuses activation without full-text verification');
  sample.provenance.sourceVerification = { level: 'full_text', fullTextUrl: 'https://eur-lex.europa.eu/eli/reg/2016/679/oj', retrievedAt: '2026-12-02', contentSha256: 'b'.repeat(64), provisionsChecked: ['Art. 32'], verifiedBy: 'Named legal verifier', verifiedAt: '2026-12-02' };
  assert.equal(Rule.safeParse(sample).success, true, 'full-text verification with a named verifier permits activation');
  delete (sample.provenance.sourceVerification as { verifiedBy?: string }).verifiedBy;
  assert.equal(Rule.safeParse(sample).success, false, 'a named human verifier is mandatory');
});

test('unverified consequences never carry an amount; schema rejects one that does', () => {
  for (const { rule } of rules()) for (const c of rule.consequences) if (c.verification === 'unverified') assert.equal(c.maximum?.amount ?? null, null, rule.id);
  const sample = structuredClone(byId('NO.MFL.8-6.REVIEW-VERIFICATION-INFO'));
  const unverified = sample.consequences.find((c) => c.verification === 'unverified');
  assert.ok(unverified);
  unverified.maximum = { amount: 5_000_000, currency: 'USD', unit: 'per violation' };
  assert.equal(Rule.safeParse(sample).success, false);
});

test('founder video lead amounts are never inserted as penalties', () => {
  const leads = JSON.parse(readFileSync(join(PACKS_DIR, '..', 'research', 'leads.json'), 'utf8'));
  const video = leads.leads.find((l: { id: string }) => l.id === 'LEAD-FOUNDER-VIDEO');
  assert.equal(video.status, 'unverified');
  const packs = readdirSync(PACKS_DIR).map((d) => readFileSync(join(PACKS_DIR, d, 'pack.json'), 'utf8')).join('\n');
  assert.ok(!/founder|video/i.test(packs), 'rule packs must not cite the unverified video');
});

test('licensed standards are stored as references only, never as verbatim text', () => {
  const licensed = ['STD.ISO.IEC-27001-2022', 'STD.ISO.IEC-42001-2023', 'STD.PCI.DSS-4.0.1', 'STD.ETSI.EN-301-549'];
  for (const id of licensed) assert.notEqual(byId(id).source.licensing.textStorage, 'public_domain_or_official', id);
  for (const { rule } of rules().filter((r) => r.packId === 'standards')) {
    assert.equal(rule.status, 'draft', `${rule.id} standards are not wired as legal obligations`);
    assert.ok(JSON.stringify(rule).length < 6000, `${rule.id} must not embed standard text`);
  }
});

test('Norway-only product: EU AI Act and US rules are not applicable; EEA-pending AI rule stays draft', () => {
  const p = norwayOnlyProfile();
  assert.equal(evaluateApplicability(byId('NO.POPPL.INFORMATION'), p).status, 'applicable');
  // EU regulation not incorporated in the EEA must not be applied to a Norway-only operator.
  assert.equal(evaluateApplicability(byId('EU.AI-ACT.ART50.TRANSPARENCY'), p).status, 'not_applicable');
  assert.equal(evaluateApplicability(byId('US-CA.CCPA.1798.130.PRIVACY-POLICY'), p).status, 'not_applicable');
  assert.equal(evaluateApplicability(byId('US-NY.GBL-ART47.1701.CRISIS-PROTOCOL'), p).status, 'not_applicable');
  const eea = evaluateApplicability(byId('NO.AI-ACT.ART50.EEA-PENDING'), p);
  assert.ok(eea.caveats.some((c) => c.includes('draft')), 'pending EEA incorporation is informational only');
});

test('EU market served from Norway: GDPR via EU market plus Norwegian implementation', () => {
  const p = demoProfile();
  assert.equal(evaluateApplicability(byId('EU.GDPR.ART12-14.INFORMATION'), p).status, 'applicable');
  assert.equal(evaluateApplicability(byId('NO.POPPL.INFORMATION'), p).status, 'applicable');
});

test('"US" nationwide market covers state rules; a single state does not imply others', () => {
  const nationwide = parseProfile({ markets: { served: ['US'], completeness: 'complete' }, personalData: { processes: 'yes' }, audiences: { consumers: 'yes' }, ai: { usesAI: 'yes', chatbot: 'yes', companionChatbot: 'yes' } });
  assert.equal(evaluateApplicability(byId('US-CA.CALOPPA.22575.POSTING'), nationwide).status, 'applicable');
  const caOnly = parseProfile({ markets: { served: ['US-CA'], completeness: 'complete' }, personalData: { processes: 'yes' }, ai: { usesAI: 'yes', chatbot: 'yes', companionChatbot: 'yes' } });
  assert.equal(evaluateApplicability(byId('US-NY.GBL-ART47.1701.CRISIS-PROTOCOL'), caOnly).status, 'not_applicable');
});

test('unknown facts stay unknown and generate questions instead of being treated as not applicable', () => {
  const p = unknownProfile();
  const results = rules().map((r) => evaluateApplicability(r.rule, p));
  const gdpr = results.find((r) => r.ruleId === 'EU.GDPR.ART12-14.INFORMATION')!;
  assert.equal(gdpr.status, 'unknown');
  const qs = questionsFor(results);
  const facts = qs.map((q) => q.fact);
  assert.ok(facts.includes('markets.served'));
  assert.ok(facts.includes('personalData.processes'));
  // Partial market list: absence of a market is not proof it is not served.
  const partial = parseProfile({ markets: { served: ['NO'], completeness: 'partial' }, personalData: { processes: 'yes' } });
  assert.equal(evaluateApplicability(byId('US-CA.CCPA.1798.130.PRIVACY-POLICY'), partial).status, 'unknown');
});

test('superseded and draft rule statuses: vacated FTC click-to-cancel rule is never applied', () => {
  const p = parseProfile({ markets: { served: ['US'], completeness: 'complete' }, commerce: { subscriptions: 'yes' }, audiences: { consumers: 'yes' } });
  assert.equal(evaluateApplicability(byId('US.FTC.16CFR425-2024.CLICK-TO-CANCEL'), p).status, 'not_applicable');
});
