#!/usr/bin/env node
/**
 * The Legislator ★ — local runner / CLI. Uses the same evaluation core as the server.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadRulePacks } from '../core/rules/registry.ts';
import { parseProfile } from '../core/schemas/profile.ts';
import { AssessmentScope, StorageTarget } from '../core/schemas/assessment.ts';
import { runAssessment } from '../runner/run.ts';
import { buildReport } from '../core/report/build.ts';
import { renderReportHtml } from '../core/report/html.ts';
import { newId, APP_VERSION } from '../core/util.ts';
import { familyTitle } from '../core/evaluate.ts';
import { cmdResearch, RESEARCH_HELP } from './research.ts';

export const DEFAULT_PACKS = resolve(import.meta.dirname, '../../rulepacks');

const HELP = `The Legislator ★ ${APP_VERSION} — a Hakmi Capital Group production

Usage:
  legislator assess --profile <profile.json> [--url <start-url>]... [--repo <path>]
                    [--storage <targets.json>] [--manual <results.json>] [--allow-private]
                    [--max-pages N] [--environment test|staging|production|development]
                    [--build-ref REF] [--commit SHA] [--out <dir>] [--packs <dir>]
  legislator rules validate [--packs <dir>]
  legislator rules list [--packs <dir>] [--jurisdiction <code>] [--family <F01..F10>]
  legislator serve                 Start API + dashboard (see README for env vars)
  legislator runner --server <https-url> [--allow-root <dir>]... [--allow-private]
                    [--label <name>] [--once] [--interval <seconds>]
                                   Standalone runner. Token from LEGISLATOR_RUNNER_TOKEN (never argv).
${RESEARCH_HELP}
  legislator help

Exit codes: 0 ok, 1 usage/validation error, 2 assessment completed with failed checks.
Results are technical observations and assessment categories; they are not legal advice or a compliance certificate.`;

function fail(msg: string): never {
  console.error(`error: ${msg}`);
  process.exit(1);
}

async function cmdAssess(argv: string[]) {
  const { values } = parseArgs({
    args: argv,
    options: {
      profile: { type: 'string' },
      url: { type: 'string', multiple: true },
      repo: { type: 'string' },
      storage: { type: 'string' },
      manual: { type: 'string' },
      'allow-private': { type: 'boolean', default: false },
      'max-pages': { type: 'string' },
      environment: { type: 'string', default: 'test' },
      'build-ref': { type: 'string', default: '' },
      commit: { type: 'string', default: '' },
      out: { type: 'string', default: 'out' },
      packs: { type: 'string', default: DEFAULT_PACKS },
      name: { type: 'string' },
    },
  });
  if (!values.profile) fail('--profile is required');
  const profile = parseProfile(JSON.parse(readFileSync(values.profile!, 'utf8')));
  const packs = loadRulePacks(values.packs!);
  if (packs.errors.length) fail(`rule packs invalid:\n${packs.errors.join('\n')}`);
  const storage = values.storage ? StorageTarget.array().parse(JSON.parse(readFileSync(values.storage, 'utf8'))) : [];
  const scope = AssessmentScope.parse({
    environment: values.environment,
    website: values.url?.length ? { startUrls: values.url } : undefined,
    repository: values.repo ? { path: values.repo } : undefined,
    storage,
    allowPrivateNetwork: values['allow-private'],
    budget: values['max-pages'] ? { maxPages: Number(values['max-pages']) } : undefined,
    build: { ref: values['build-ref'], commit: values.commit, artifact: '' },
  });
  const manual = values.manual ? JSON.parse(readFileSync(values.manual, 'utf8')) : [];
  const id = newId('asm');
  const startedAt = new Date().toISOString();
  const ac = new AbortController();
  process.on('SIGINT', () => {
    console.error('\ncancelling…');
    ac.abort();
  });
  const productName = values.name ?? (profile.operator.name || 'Local product');
  const { evaluation, scan } = await runAssessment(
    { assessmentId: id, productName, profile, scope, rules: packs.rules, manual },
    { allowPrivateTargets: values['allow-private']!, signal: ac.signal, onProgress: (p) => process.stderr.write(`  · ${p.phase}${p.detail ? ` ${p.detail}` : ''}\n`) },
  );
  const report = buildReport({
    organization: 'local',
    product: { id: 'local', name: productName },
    assessment: { id, status: ac.signal.aborted ? 'cancelled' : 'completed', environment: scope.environment, build: { ...scope.build, commit: scope.build.commit || scan.repository?.commit || '' }, startedAt, finishedAt: new Date().toISOString(), scope: scope as unknown as Record<string, unknown> },
    rules: packs.rules,
    evaluation,
    scan,
  });
  mkdirSync(values.out!, { recursive: true });
  const jsonPath = join(values.out!, `${id}.report.json`);
  const htmlPath = join(values.out!, `${id}.report.html`);
  writeFileSync(jsonPath, JSON.stringify(report, null, 2));
  writeFileSync(htmlPath, renderReportHtml(report));
  printSummary(report.coverage.byFamily, report.findings, report.questions.length);
  console.log(`\n${report.coverage.statement}\nReports: ${jsonPath}\n         ${htmlPath}`);
  process.exitCode = report.coverage.totals.failed > 0 ? 2 : 0;
}

export function printSummary(byFamily: Record<string, { passed: number; failed: number; inconclusive: number; not_tested: number; not_applicable: number }>, findings: Array<{ category: string; severity: string; title: string }>, questions: number) {
  console.log('\nFamily                                                       pass fail inc  n/t  n/a');
  for (const [k, c] of Object.entries(byFamily)) {
    console.log(`${familyTitle(k).padEnd(60).slice(0, 60)} ${String(c.passed).padStart(4)} ${String(c.failed).padStart(4)} ${String(c.inconclusive).padStart(4)} ${String(c.not_tested).padStart(4)} ${String(c.not_applicable).padStart(4)}`);
  }
  console.log(`\nFindings: ${findings.length}`);
  for (const f of findings) console.log(`  [${f.category}] (${f.severity}) ${f.title}`);
  if (questions) console.log(`\nOpen applicability questions: ${questions}`);
}

function cmdRules(argv: string[]) {
  const [sub, ...rest] = argv;
  const { values } = parseArgs({ args: rest, options: { packs: { type: 'string', default: DEFAULT_PACKS }, jurisdiction: { type: 'string' }, family: { type: 'string' } } });
  const res = loadRulePacks(values.packs!);
  if (sub === 'validate') {
    if (res.errors.length) {
      console.error(res.errors.join('\n'));
      process.exit(1);
    }
    console.log(`OK: ${res.packs.length} packs, ${res.rules.length} rules`);
    return;
  }
  if (sub === 'list') {
    const rows = res.rules.filter((r) => (!values.jurisdiction || r.rule.jurisdiction === values.jurisdiction) && (!values.family || r.rule.checkFamily.startsWith(values.family)));
    for (const r of rows) console.log(`${r.rule.id.padEnd(52)} v${r.rule.version} ${r.rule.status.padEnd(11)} ${r.rule.category.padEnd(22)} ${r.rule.jurisdiction}`);
    return;
  }
  fail('usage: legislator rules validate | list [--jurisdiction NO] [--family F01]');
}

async function cmdRunner(argv: string[]) {
  const { values } = parseArgs({
    args: argv,
    options: {
      server: { type: 'string' },
      'allow-root': { type: 'string', multiple: true, default: [] },
      'allow-private': { type: 'boolean', default: false },
      label: { type: 'string' },
      once: { type: 'boolean', default: false },
      interval: { type: 'string', default: '5' },
    },
  });
  const token = process.env.LEGISLATOR_RUNNER_TOKEN ?? '';
  if (!values.server) fail('--server is required');
  if (!token.startsWith('lgr_')) fail('set LEGISLATOR_RUNNER_TOKEN to a runner token (lgr_…) issued by POST /api/v1/runners');
  const { RemoteRunner } = await import('../runner/remote.ts');
  const runner = new RemoteRunner({ serverUrl: values.server!, token, allowedRoots: values['allow-root']!.map((r) => resolve(r)), allowPrivateTargets: values['allow-private']!, label: values.label, log: (m) => console.log(`[runner] ${m}`) });
  const me = await runner.heartbeat();
  console.log(`[runner] registered as ${me.name} (${me.id}); allowed roots: ${values['allow-root']!.length ? values['allow-root']!.join(', ') : 'none'}`);
  if (values.once) {
    const out = await runner.runOnce();
    console.log(`[runner] ${out ? `${out.jobId}: ${out.status}${out.error ? ` (${out.error})` : ''}` : 'no queued job'}`);
    return;
  }
  const ac = new AbortController();
  process.on('SIGINT', () => ac.abort());
  process.on('SIGTERM', () => ac.abort());
  await runner.loop(ac.signal, Number(values.interval) * 1000);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  switch (cmd) {
    case 'assess':
      return cmdAssess(rest);
    case 'rules':
      return cmdRules(rest);
    case 'research':
      return cmdResearch(rest, fail);
    case 'runner':
      return cmdRunner(rest);
    case 'serve':
      await import('../server/main.ts');
      return;
    case undefined:
    case 'help':
    case '--help':
      console.log(HELP);
      return;
    default:
      fail(`unknown command ${cmd}\n\n${HELP}`);
  }
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
