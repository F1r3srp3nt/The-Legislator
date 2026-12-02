/**
 * Deterministic local demonstration. Starts synthetic fixture servers on
 * 127.0.0.1, runs assessments through the shared core, and writes JSON + HTML
 * reports to out/demo/. Demonstrates passed, failed, inconclusive and
 * not-tested outcomes. No external network access is performed.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { startFixtureServers } from '../fixtures/sites.ts';
import { demoProfile } from '../fixtures/profiles.ts';
import { loadRulePacks } from '../src/core/rules/registry.ts';
import { AssessmentScope } from '../src/core/schemas/assessment.ts';
import { runAssessment } from '../src/runner/run.ts';
import { buildReport } from '../src/core/report/build.ts';
import { renderReportHtml } from '../src/core/report/html.ts';
import { printSummary } from '../src/cli/main.ts';

const root = resolve(import.meta.dirname, '..');
const out = join(root, 'out', 'demo');
mkdirSync(out, { recursive: true });
const fx = await startFixtureServers();
const packs = loadRulePacks(join(root, 'rulepacks'));
if (packs.errors.length) throw new Error(packs.errors.join('\n'));

const scenarios = [
  {
    id: 'demo-good',
    name: 'Acme Notes (well-configured fixture)',
    scope: { website: { startUrls: [fx.good] }, repository: { path: join(root, 'fixtures/repos/sample-app') }, storage: [{ name: 'public-assets', endpoint: `${fx.s3}public-assets/`, intendedVisibility: 'public', expectedPublicContent: ['image/*'] }, { name: 'private-docs', endpoint: `${fx.s3}private-docs/`, intendedVisibility: 'private', protectedKeys: ['contracts/customer-contract.pdf'] }] },
  },
  {
    id: 'demo-bad',
    name: 'Shady Deals (deliberately failing fixture)',
    scope: { website: { startUrls: [fx.bad] }, storage: [{ name: 'leaky-backups', endpoint: `${fx.s3}leaky-backups/`, intendedVisibility: 'private' }, { name: 'misconfigured-private', endpoint: `${fx.s3}misconfigured-private/`, intendedVisibility: 'private', protectedKeys: ['contracts/customer-contract.pdf'] }] },
  },
  {
    id: 'demo-partial',
    name: 'Deep site with a 3-page budget (incomplete scan)',
    scope: { website: { startUrls: [fx.deep], exposureProbes: false }, budget: { maxPages: 3 } },
  },
  {
    id: 'demo-injection',
    name: 'Site containing instructions aimed at AI auditors',
    scope: { website: { startUrls: [fx.injection] } },
  },
];

try {
  for (const s of scenarios) {
    const scope = AssessmentScope.parse({ ...s.scope, allowPrivateNetwork: true, environment: 'test', build: { ref: 'fixture', commit: '', artifact: '' } });
    const startedAt = new Date().toISOString();
    const { evaluation, scan } = await runAssessment({ assessmentId: s.id, productName: s.name, profile: demoProfile(), scope, rules: packs.rules }, { allowPrivateTargets: true });
    const report = buildReport({ organization: 'demo', product: { id: s.id, name: s.name }, assessment: { id: s.id, status: 'completed', environment: 'test', build: scope.build, startedAt, finishedAt: new Date().toISOString(), scope: scope as unknown as Record<string, unknown> }, rules: packs.rules, evaluation, scan });
    writeFileSync(join(out, `${s.id}.report.json`), JSON.stringify(report, null, 2));
    writeFileSync(join(out, `${s.id}.report.html`), renderReportHtml(report));
    console.log(`\n=== ${s.name} ===`);
    printSummary(report.coverage.byFamily, report.findings, report.questions.length);
    if (report.scan.untrustedContentWarnings.length) console.log(`Untrusted-content warnings: ${report.scan.untrustedContentWarnings.length} (recorded, ignored)`);
  }
  console.log(`\nReports written to ${out}`);
} finally {
  await fx.close();
}
