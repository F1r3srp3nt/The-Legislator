/**
 * Desktop end-to-end test: launches the real Electron app (development build or a packaged
 * executable) against a local Legislator server and drives the vertical workflow:
 *
 *   sign in → list products → permit a repository folder → register this computer as a runner →
 *   request an assessment on the desktop runner → watch progress → inspect a finding and its
 *   (redacted) evidence → run a local repository scan from "This computer".
 *
 * The native folder dialog is stubbed in the main process (Playwright cannot click OS dialogs);
 * everything else is the real app. Screenshots go to out/e2e/desktop-<platform>/.
 *
 *   node e2e/desktop.e2e.ts                                   # dev build (npm run build:desktop first)
 *   LEGISLATOR_DESKTOP_EXECUTABLE=<path to packaged binary> node e2e/desktop.e2e.ts
 */
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, type Page } from 'playwright-core';
import { startServer, ROOT, SAMPLE_REPO } from '../test/helpers.ts';
import { demoProfile } from '../fixtures/profiles.ts';
import { FAKE_STRIPE_KEY } from '../fixtures/sites.ts';

const shots = join(ROOT, 'out', 'e2e', `desktop-${process.platform}`);
mkdirSync(shots, { recursive: true });
const work = mkdtempSync(join(tmpdir(), 'legislator-desktop-e2e-'));
const repo = join(work, 'acme-notes');
cpSync(SAMPLE_REPO, repo, { recursive: true });
// A synthetic credential (assembled at runtime): it must never reach the server's evidence or the UI.
writeFileSync(join(repo, 'deploy.env'), `STRIPE_SECRET_KEY=${FAKE_STRIPE_KEY}\n`);

const s = await startServer({ LEGISLATOR_EMBEDDED_RUNNER: '1' });
const origin = s.base.replace(/\/api\/v1$/, '');
const admin = await s.login('admin@hcg.local');
const product = (await s.call(admin, 'POST', '/products', { name: 'Acme Notes', description: 'Synthetic product used by the desktop E2E test', profile: demoProfile() })).body;

const exe = process.env.LEGISLATOR_DESKTOP_EXECUTABLE;
const args = exe ? [] : [join(ROOT, 'dist/desktop')];
// Chromium refuses to start as root with its OS sandbox; only relevant inside root CI containers.
if (process.getuid?.() === 0) args.push('--no-sandbox');
const app = await electron.launch({
  ...(exe ? { executablePath: exe } : {}),
  args,
  env: { ...process.env, LEGISLATOR_DESKTOP_USER_DATA: join(work, 'profile'), LEGISLATOR_DESKTOP_SERVER: origin, LEGISLATOR_DESKTOP_POLL_MS: '2500' },
  timeout: 60_000,
});
const step = (m: string) => console.log(`[desktop-e2e] ${m}`);
let n = 0;
const shot = async (page: Page, name: string) => {
  const file = join(shots, `${String(++n).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path: file });
  step(`screenshot ${file}`);
};

try {
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1320, height: 880 }).catch(() => undefined);
  const versions = await app.evaluate(({ app: a }) => ({ electron: process.versions.electron, platform: process.platform, arch: process.arch, packaged: a.isPackaged, name: a.getName() }));
  step(`launched ${JSON.stringify(versions)}`);
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [dir] })) as typeof dialog.showOpenDialog;
  }, repo);

  // Sign in (development identities; the banner must say so).
  await page.getByText('Development sign-in — not for production', { exact: false }).first().waitFor({ timeout: 30_000 });
  await shot(page, 'sign-in');
  await page.locator('button[data-email="admin@hcg.local"]').click();

  // 1. List products
  await page.getByRole('heading', { name: 'Products & system inventory' }).waitFor();
  await page.getByRole('link', { name: 'Acme Notes' }).waitFor();
  await shot(page, 'products');

  // Desktop: permit a folder and start this computer's runner.
  await page.getByRole('link', { name: 'This computer' }).click();
  await page.getByRole('button', { name: 'Add repository folder…' }).click();
  await page.locator('#roots').getByText(repo.split(/[\\/]/).pop()!, { exact: false }).waitFor();
  await page.getByRole('button', { name: /Register and start runner|Start runner/ }).click();
  await page.locator('#local-runner .pill', { hasText: /^running$/ }).waitFor({ timeout: 20_000 });
  await shot(page, 'this-computer');

  // 2. Request an assessment on the desktop runner
  await page.evaluate((id) => (location.hash = `#/assess/${id}`), product.id);
  await page.getByRole('heading', { name: /Assessment setup/ }).waitFor();
  const runnerOption = await page.locator('#runner option:checked').textContent();
  assert.match(runnerOption ?? '', /this computer/, 'the desktop runner is preselected');
  await page.getByRole('button', { name: 'Choose folder…' }).click();
  assert.equal(await page.locator('#repo').inputValue(), realpathSync(repo));
  await page.locator('#env').selectOption('development');
  await shot(page, 'request-assessment');
  await page.locator('#create-assessment').click();

  // 3. View progress
  await page.getByRole('heading', { name: /^Assessment asm_/ }).waitFor();
  const assessmentId = (await page.getByRole('heading', { name: /^Assessment asm_/ }).textContent())!.replace('Assessment ', '').trim();
  await page.locator('#progress').waitFor({ timeout: 10_000 }).then(() => shot(page, 'progress')).catch(() => step('job finished before the progress view was captured'));
  await page.locator('.pill', { hasText: /^completed$/ }).first().waitFor({ timeout: 90_000 });
  const performedBy = await page.locator('#runner-facts').textContent();
  assert.match(performedBy ?? '', /\(desktop\)/, 'assessment shows the desktop runner that performed it');
  assert.match(performedBy ?? '', /development/, 'assessment shows the environment');
  await shot(page, 'assessment-completed');
  const api = (await s.call(admin, 'GET', `/assessments/${assessmentId}`)).body;
  assert.equal(api.runner.kind, 'desktop');
  assert.equal(api.runner.platform, process.platform);

  // 4. Inspect a finding and its evidence
  const findingLink = page.locator('table a[href^="#/findings/"]').first();
  await findingLink.waitFor();
  await findingLink.click();
  await page.getByRole('heading', { name: 'Evidence' }).waitFor();
  await page.locator('.card code', { hasText: /^ev_/ }).first().waitFor();
  const body = await page.locator('body').textContent();
  assert.ok(!body!.includes(FAKE_STRIPE_KEY), 'secret values never reach the UI');
  await shot(page, 'finding');
  await page.getByRole('heading', { name: 'Evidence' }).scrollIntoViewIfNeeded();
  await shot(page, 'finding-evidence');
  const raw = JSON.stringify((await s.call(admin, 'GET', `/assessments/${assessmentId}/report.json`)).body);
  assert.ok(!raw.includes(FAKE_STRIPE_KEY), 'secret values never reach the server report');

  // Local repository scan from "This computer".
  await page.getByRole('link', { name: 'This computer' }).click();
  await page.locator('#local-scan select[name="product"]').selectOption(product.id);
  await page.locator('#local-scan button[type="submit"]').click();
  await page.getByRole('heading', { name: /^Assessment asm_/ }).waitFor();
  await page.locator('.pill', { hasText: /^completed$/ }).first().waitFor({ timeout: 90_000 });
  await shot(page, 'local-scan-completed');

  // Narrow window: the shared UI collapses its navigation.
  await page.setViewportSize({ width: 430, height: 880 }).catch(() => undefined);
  await page.getByRole('button', { name: 'Menu' }).waitFor();
  await shot(page, 'narrow-window');
  step('PASS: desktop vertical workflow and local repository scan');
} finally {
  await app.close().catch(() => undefined);
  await s.close();
  rmSync(work, { recursive: true, force: true });
}
