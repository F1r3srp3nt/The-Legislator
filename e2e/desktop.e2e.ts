/**
 * Desktop end-to-end test: launches the real Electron app (QA build, development or packaged)
 * against a real local Legislator server process and drives the qualification workflow:
 *
 *    1 launch                         6 review the (redacted) evidence
 *    2 development sign-in            7 acknowledge a finding, with owner and note
 *    3 permit a local repository      8 fix the cause and reassess; the finding becomes verified fixed
 *    4 inspect it on this computer    9 export the JSON and HTML reports
 *    5 findings from versioned rules 10 restart app and server; everything is still there
 *
 * The OS folder and save dialogs are answered in the main process (Playwright cannot click them);
 * everything else is the real app. A person must still try those dialogs by hand.
 * Data is synthetic. Screenshots and RESULT.json go to out/e2e/desktop-<platform>/ or
 * LEGISLATOR_E2E_OUT.
 *
 *   node e2e/desktop.e2e.ts                                   # dev build (npm run build:desktop:qa first)
 *   LEGISLATOR_DESKTOP_EXECUTABLE=<path to packaged QA binary> node e2e/desktop.e2e.ts
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { ROOT, SAMPLE_REPO } from '../test/helpers.ts';
import { demoProfile } from '../fixtures/profiles.ts';
import { FAKE_STRIPE_KEY } from '../fixtures/sites.ts';
import { Report } from '../src/core/schemas/assessment.ts';
import { freePort, startServerProcess } from './server-process.ts';

const shots = process.env.LEGISLATOR_E2E_OUT ?? join(ROOT, 'out', 'e2e', `desktop-${process.platform}`);
mkdirSync(shots, { recursive: true });
const work = mkdtempSync(join(tmpdir(), 'legislator-desktop-e2e-'));
const repo = join(work, 'acme-notes');
cpSync(SAMPLE_REPO, repo, { recursive: true });
// A synthetic credential (assembled at runtime): it must never reach the server's evidence or the UI.
writeFileSync(join(repo, 'deploy.env'), `STRIPE_SECRET_KEY=${FAKE_STRIPE_KEY}\n`);

const started = Date.now();
const passed: Array<{ step: number; name: string; atMs: number; detail?: unknown }> = [];
const log = (m: string) => console.log(`[desktop-e2e] ${m}`);
const done = (step: number, name: string, detail?: unknown) => {
  passed.push({ step, name, atMs: Date.now() - started, detail });
  log(`step ${step} ok: ${name}${detail ? ` ${JSON.stringify(detail)}` : ''}`);
};
let n = 0;
const shot = async (page: Page, name: string) => {
  const file = join(shots, `${String(++n).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path: file });
  log(`screenshot ${file}`);
};

const dataDir = join(work, 'server-data');
const port = await freePort();
let s = await startServerProcess(dataDir, port);
let admin = await s.login('admin@hcg.local');
const product = (await s.call(admin, 'POST', '/products', { name: 'Acme Notes', description: 'Synthetic product used by the desktop E2E test', profile: demoProfile() })).body;

const exe = process.env.LEGISLATOR_DESKTOP_EXECUTABLE;
async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const args = exe ? [] : [join(ROOT, 'dist/desktop-qa')];
  // Chromium refuses to start as root with its OS sandbox; only relevant inside root CI containers.
  if (process.getuid?.() === 0) args.push('--no-sandbox');
  const app = await electron.launch({
    ...(exe ? { executablePath: exe } : {}),
    args,
    env: { ...process.env, LEGISLATOR_DESKTOP_USER_DATA: join(work, 'profile'), LEGISLATOR_DESKTOP_SERVER: s.origin, LEGISLATOR_DESKTOP_POLL_MS: '2500' } as Record<string, string>,
    timeout: 60_000,
  });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1320, height: 880 }).catch(() => undefined);
  await app.evaluate(({ dialog }, d) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [d.repo] })) as typeof dialog.showOpenDialog;
    dialog.showSaveDialog = (async (_w: unknown, o: { defaultPath: string }) => ({ canceled: false, filePath: `${d.work}${d.sep}${o.defaultPath.split(/[\\/]/).pop()}` })) as unknown as typeof dialog.showSaveDialog;
  }, { repo, work, sep: process.platform === 'win32' ? '\\' : '/' });
  return { app, page };
}
const go = (page: Page, hash: string) => page.evaluate((h) => void (location.hash = h), hash);
const completed = (page: Page) => page.locator('.pill', { hasText: /^completed$/ }).first().waitFor({ timeout: 90_000 });
const heading = async (page: Page) => (await page.getByRole('heading', { name: /^Assessment asm_/ }).textContent())!.replace('Assessment ', '').trim();

let { app, page } = await launch().catch(async (e) => (await s.stop(), Promise.reject(e)));
let failure: unknown;
try {
  const versions = await app.evaluate(({ app: a }) => ({ electron: process.versions.electron, platform: process.platform, arch: process.arch, packaged: a.isPackaged, name: a.getName() }));
  done(1, 'launch', versions);

  // The banner must say that this is development sign-in.
  await page.getByText('Development sign-in — not for production', { exact: false }).first().waitFor({ timeout: 30_000 });
  await shot(page, 'sign-in');
  await page.locator('button[data-email="admin@hcg.local"]').click();
  await page.getByRole('heading', { name: 'Products & system inventory' }).waitFor();
  await page.getByRole('link', { name: 'Acme Notes' }).waitFor();
  await shot(page, 'products');
  done(2, 'development sign-in');

  await page.getByRole('link', { name: 'This computer' }).click();
  await page.getByRole('button', { name: 'Add repository folder…' }).click();
  await page.locator('#roots').getByText('acme-notes', { exact: false }).waitFor();
  await page.getByRole('button', { name: /Register and start runner|Start runner/ }).click();
  await page.locator('#local-runner .pill', { hasText: /^running$/ }).waitFor({ timeout: 20_000 });
  const credentialStore = (await page.locator('.who').textContent())!.replace(/^.*credentials: /, '').replace(/Development sign-in$/, '');
  await shot(page, 'this-computer');
  done(3, 'local repository permitted', { credentialStore });

  await go(page, `#/assess/${product.id}`);
  await page.getByRole('heading', { name: /Assessment setup/ }).waitFor();
  assert.match((await page.locator('#runner option:checked').textContent()) ?? '', /this computer/, 'the desktop runner is preselected');
  await page.getByRole('button', { name: 'Choose folder…' }).click();
  assert.equal(await page.locator('#repo').inputValue(), realpathSync(repo));
  await page.locator('#env').selectOption('development');
  await shot(page, 'request-assessment');
  await page.locator('#create-assessment').click();
  await page.getByRole('heading', { name: /^Assessment asm_/ }).waitFor();
  const firstId = await heading(page);
  await page.locator('#progress').waitFor({ timeout: 10_000 }).then(() => shot(page, 'progress')).catch(() => log('job finished before the progress view was captured'));
  await completed(page);
  assert.match((await page.locator('#runner-facts').textContent()) ?? '', /\(desktop\)/, 'assessment shows the desktop runner that performed it');
  await shot(page, 'assessment-completed');
  const first = (await s.call(admin, 'GET', `/assessments/${firstId}`)).body;
  assert.equal(first.runner.kind, 'desktop');
  assert.equal(first.runner.platform, process.platform);
  done(4, 'inspection ran on this computer', { assessment: firstId, runner: `${first.runner.kind} ${first.runner.platform}/${first.runner.arch}` });

  const findings = (await s.call(admin, 'GET', `/findings?assessmentId=${firstId}`)).body;
  const target = findings.find((f: { checkId: string }) => f.checkId === 'repo.thirdparty.sdk-inventory');
  assert.ok(target, 'the undeclared-SDK finding was produced');
  const report1 = (await s.call(admin, 'GET', `/assessments/${firstId}/report.json`)).body;
  for (const q of target.requirements) assert.ok(report1.ruleVersions.some((v: { ruleId: string; version: number; contentHash: string }) => v.ruleId === q.ruleId && v.version === q.ruleVersion && v.contentHash), `${q.ruleId} is pinned`);
  done(5, 'findings from versioned rules', { findings: findings.length, pinnedRules: report1.ruleVersions.length, example: target.requirements.map((q: { ruleId: string; ruleVersion: number }) => `${q.ruleId} v${q.ruleVersion}`) });

  const row = page.locator(`table a[href="#/findings/${target.id}"]`);
  await row.waitFor();
  await row.click();
  await page.getByRole('heading', { name: 'Evidence', exact: true }).waitFor();
  await page.locator('.card code', { hasText: /^ev_/ }).first().waitFor();
  assert.ok(!(await page.locator('body').textContent())!.includes(FAKE_STRIPE_KEY), 'secret values never reach the UI');
  assert.ok(!JSON.stringify(report1).includes(FAKE_STRIPE_KEY), 'secret values never reach the server report');
  await page.getByText(/Unverified source|Draft interpretation/).first().waitFor();
  await shot(page, 'finding');
  await page.getByRole('heading', { name: 'Evidence', exact: true }).scrollIntoViewIfNeeded();
  await shot(page, 'finding-evidence');
  done(6, 'evidence reviewed; planted secret absent', { evidence: target.evidenceIds.length });

  await page.locator('#own').fill('founder-qualification');
  await page.locator('#rs').selectOption('accepted');
  await page.locator('#note').fill('Acknowledged: undeclared SDKs will be removed.');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.locator('.pill', { hasText: /^accepted$/ }).waitFor();
  await page.getByRole('heading', { name: 'Triage' }).scrollIntoViewIfNeeded();
  await shot(page, 'acknowledged');
  done(7, 'finding acknowledged', { finding: target.id, state: 'accepted' });

  // Fix the cause in the disposable repository, then reassess with the same scope.
  const manifest = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
  for (const d of ['@sentry/react', 'mixpanel-browser', 'openai']) delete manifest.dependencies[d];
  writeFileSync(join(repo, 'package.json'), JSON.stringify(manifest, null, 2));
  await page.getByRole('button', { name: 'Retest now' }).click();
  await page.waitForFunction((id) => location.hash.startsWith('#/assessments/') && !location.hash.endsWith(id), firstId);
  await page.getByRole('heading', { name: /^Assessment asm_/ }).waitFor();
  await completed(page);
  const secondId = await heading(page);
  assert.notEqual(secondId, firstId);
  await shot(page, 'reassessed');
  const after = (await s.call(admin, 'GET', `/findings/${target.id}`)).body;
  assert.equal(after.finding.reviewState, 'verified_fixed', 'the fixed finding is confirmed by the reassessment');
  assert.equal((await s.call(admin, 'GET', `/assessments/${firstId}/report.json`)).body.assessment.id, firstId, 'the first report is preserved');
  done(8, 'reassessed after the fix', { assessment: secondId, finding: after.finding.reviewState });

  const exported: Record<string, string> = {};
  for (const ext of ['json', 'html']) {
    await page.getByRole('button', { name: `Export ${ext.toUpperCase()}` }).click();
    await page.getByText(`Report saved: ${secondId}.report.${ext}`).waitFor();
    const text = readFileSync(join(work, `${secondId}.report.${ext}`), 'utf8');
    assert.ok(!text.includes(FAKE_STRIPE_KEY));
    if (ext === 'json') assert.equal(Report.parse(JSON.parse(text)).assessment.id, secondId);
    else assert.match(text, /not legal advice/);
    writeFileSync(join(shots, `report.${ext}`), text);
    exported[ext] = createHash('sha256').update(text).digest('hex');
  }
  await shot(page, 'exported');
  done(9, 'reports exported', { sha256: exported });

  await app.close();
  await s.stop();
  s = await startServerProcess(dataDir, port);
  ({ app, page } = await launch());
  await page.getByText('The Legislator ★').first().waitFor();
  const keystore = !/memory only/.test(credentialStore);
  if (keystore) {
    await page.locator('.who').waitFor({ timeout: 30_000 });
  } else {
    // Without an OS keystore the token is never written to disk, so sign-in is needed again.
    await page.locator('button[data-email="admin@hcg.local"]').click();
    await page.locator('.who').waitFor({ timeout: 30_000 });
  }
  await go(page, `#/findings/${target.id}`);
  await page.locator('.pill', { hasText: /^verified_fixed$/ }).waitFor();
  await page.getByText('Acknowledged: undeclared SDKs will be removed.', { exact: false }).first().waitFor();
  await shot(page, 'after-restart');
  await page.getByRole('link', { name: 'This computer' }).click();
  await page.locator('#roots').getByText('acme-notes', { exact: false }).waitFor();
  admin = await s.login('admin@hcg.local');
  const audit = (await s.call(admin, 'GET', '/audit-log')).body;
  assert.equal(audit.verification.ok, true, 'the audit chain verifies after the restart');
  done(10, 'state persisted across restart', { signedInWithoutPrompt: keystore, auditEntries: audit.verification.entries });

  // Beyond the ten steps: a scan started from "This computer", and the narrow layout.
  if (await page.locator('#enable-runner').isVisible()) await page.locator('#enable-runner').click();
  await page.locator('#local-runner .pill', { hasText: /^running$/ }).waitFor({ timeout: 20_000 });
  await page.locator('#local-scan select[name="product"]').selectOption(product.id);
  await page.locator('#local-scan button[type="submit"]').click();
  await page.getByRole('heading', { name: /^Assessment asm_/ }).waitFor();
  await completed(page);
  await shot(page, 'local-scan-completed');
  await page.setViewportSize({ width: 430, height: 880 }).catch(() => undefined);
  await go(page, '#/findings');
  await page.getByRole('heading', { name: 'Findings & evidence' }).waitFor();
  await page.getByRole('button', { name: 'Menu' }).waitFor();
  await shot(page, 'narrow-window');
  log('PASS: all ten qualification steps');
} catch (e) {
  failure = e;
  await shot(page, 'FAILED').catch(() => undefined);
  throw e;
} finally {
  writeFileSync(join(shots, 'RESULT.json'), JSON.stringify({ schemaVersion: 'legislator.desktop-qualification/v1', result: failure ? 'failed' : 'passed', error: failure ? String((failure as Error).message).slice(0, 500) : undefined, automated: true, authentication: 'local development (seeded identities); HCG Identity not used', data: 'synthetic', platform: `${process.platform}/${process.arch}`, packaged: !!exe, steps: passed }, null, 2) + '\n');
  await app.close().catch(() => undefined);
  await s.stop().catch(() => undefined);
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
