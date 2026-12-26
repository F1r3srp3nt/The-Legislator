/**
 * Layout, readability and accessibility of the shared UI at phone, tablet and desktop widths.
 * Runs the web dashboard in Chromium against a local server with synthetic data. This checks the
 * shared layout only: it is not a test on a phone, and WebKit on a real iPhone can differ.
 *
 *   npm run build:web && node e2e/responsive.e2e.ts
 *   CHROMIUM=<path> to choose a browser; otherwise the installed Google Chrome is used.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { startServer, fixtures, closeFixtures, waitForAssessment, ROOT, SAMPLE_REPO } from '../test/helpers.ts';
import { demoProfile } from '../fixtures/profiles.ts';

const WIDTHS = [320, 375, 430, 768, 1320];
const out = join(ROOT, 'out', 'e2e', 'responsive');
mkdirSync(out, { recursive: true });
const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

const s = await startServer({ LEGISLATOR_EMBEDDED_RUNNER: '1' });
const fx = await fixtures();
const admin = await s.login('admin@hcg.local');
for (const name of ['Beacon', 'Zephyr']) await s.call(admin, 'POST', '/products', { name });
const product = (await s.call(admin, 'POST', '/products', { name: 'Acme Notes', description: 'Synthetic product', profile: demoProfile() })).body;
const asm = (await s.call(admin, 'POST', '/assessments', { productId: product.id, scope: { environment: 'test', website: { startUrls: [fx.bad] }, repository: { path: SAMPLE_REPO }, allowPrivateNetwork: true } })).body;
await waitForAssessment(s, admin, asm.id);
const findings = (await s.call(admin, 'GET', `/findings?assessmentId=${asm.id}`)).body as Array<{ id: string; title: string; severity: string }>;
assert.ok(findings.length > 5);

const system = '/opt/pw-browsers/chromium';
const exe = process.env.CHROMIUM ?? (existsSync(system) ? system : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : { channel: 'chrome' });
const context = await browser.newContext({ bypassCSP: true }); // axe is injected by this test only
const signIn = await context.newPage();
const problems: string[] = [];

async function check(page: Page, name: string, width: number, runAxe: boolean) {
  const r = await page.evaluate((w) => {
    const issues: string[] = [];
    const doc = document.documentElement;
    if (doc.scrollWidth > w) issues.push(`page scrolls sideways (${doc.scrollWidth}px)`);
    const visible = (e: Element) => (e as HTMLElement).checkVisibility({ checkVisibilityCSS: true });
    for (const e of document.querySelectorAll('main *')) {
      if (!visible(e) || e.closest('pre, thead, .bar') || e.closest('table:not(.cards)')) continue;
      const b = e.getBoundingClientRect();
      if (b.width && b.right > w + 1) issues.push(`<${e.tagName.toLowerCase()} class="${e.className}"> ends at ${Math.round(b.right)}px: ${(e.textContent ?? '').slice(0, 40)}`);
    }
    for (const t of document.querySelectorAll('table.cards')) {
      if (t.getAttribute('role') !== 'table') issues.push('table role lost');
      const cols = t.querySelectorAll('thead th').length;
      for (const tr of t.querySelectorAll(':scope > tbody > tr')) if (tr.children.length !== cols) issues.push(`row has ${tr.children.length} cells for ${cols} headings`);
    }
    if (w <= 900) {
      for (const b of document.querySelectorAll('main button, main .btn, main input:not([type=checkbox]), main select')) {
        if (visible(b) && b.getBoundingClientRect().height < 36) issues.push(`small touch target: ${b.tagName} "${(b.textContent || b.id).slice(0, 30)}" ${Math.round(b.getBoundingClientRect().height)}px`);
      }
    }
    return [...new Set(issues)].slice(0, 6);
  }, width);
  if (runAxe) {
    await page.evaluate(axe);
    const v = await page.evaluate(async () => {
      const res = await (window as any).axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] }); // eslint-disable-line @typescript-eslint/no-explicit-any
      return res.violations.filter((x: any) => ['serious', 'critical'].includes(x.impact)).map((x: any) => `axe ${x.id}: ${x.nodes.length}× ${x.nodes[0].html.slice(0, 140)}`); // eslint-disable-line @typescript-eslint/no-explicit-any
    });
    r.push(...v);
  }
  for (const i of r) problems.push(`${name} @${width}: ${i}`);
}

const screens: Array<[string, string, string]> = [
  ['products', '#/products', 'Products & system inventory'],
  ['product', `#/products/${product.id}`, 'Acme Notes'],
  ['assess', `#/assess/${product.id}`, 'Assessment setup'],
  ['assessments', '#/assessments', 'Assessments & scan progress'],
  ['assessment', `#/assessments/${asm.id}`, 'Assessment asm_'],
  ['findings', '#/findings', 'Findings & evidence'],
  ['finding', `#/findings/${findings[0].id}`, findings[0].title],
  ['review', '#/review', 'Human review queue'],
  ['remediation', '#/remediation', 'Remediation & retesting'],
  ['runners', '#/runners', 'Runners'],
  ['coverage', '#/coverage', 'Standards & jurisdiction coverage'],
  ['changes', '#/changes', 'Regulatory changes'],
  ['audit', '#/audit', 'Audit history & exports'],
  ['gate', `#/gate/${product.id}`, 'Release gate'],
];

try {
  const origin = s.base.replace(/\/api\/v1$/, '');
  await signIn.setViewportSize({ width: 320, height: 720 });
  await signIn.goto(origin);
  await signIn.locator('button[data-email="admin@hcg.local"]').waitFor();
  await check(signIn, 'sign-in', 320, true);
  await signIn.screenshot({ path: join(out, 'sign-in-320.png'), fullPage: true });
  await signIn.close();

  await Promise.all(WIDTHS.map(async (width) => {
    const page = await context.newPage();
    await page.setViewportSize({ width, height: width < 900 ? 852 : 900 });
    await page.goto(origin);
    await page.locator('button[data-email="admin@hcg.local"]').click();
    await page.getByRole('link', { name: 'Acme Notes' }).waitFor();
    for (const [name, hash, title] of screens) {
      await page.evaluate((h) => void (location.hash = h), hash);
      await page.waitForFunction((t) => document.querySelector('main h1')?.textContent?.startsWith(t), title);
      await check(page, name, width, width === 375 || width === 1320);
      if (['products', 'findings', 'finding', 'assessment', 'audit', 'coverage'].includes(name)) await page.screenshot({ path: join(out, `${name}-${width}.png`) });
    }
    // Filtering, sorting and opening evidence work the same at every width.
    await page.evaluate(() => void (location.hash = '#/findings'));
    await page.locator('#findings-sort').waitFor();
    const links = page.locator('table.cards a[href^="#/findings/"]');
    assert.equal(await links.count(), findings.length);
    await page.locator('#findings-sort').selectOption('title');
    const titles = await links.allTextContents();
    assert.deepEqual(titles, [...titles].sort((a, b) => a.localeCompare(b)), `sorted by title @${width}`);
    const severity = findings[0].severity;
    await page.locator('#findings-severity').selectOption(severity);
    const expected = findings.filter((f) => f.severity === severity).length;
    assert.equal(await links.count(), expected, `filtered by severity @${width}`);
    await page.getByText(`${expected} of ${findings.length} findings`).waitFor();
    await links.first().click();
    await page.locator('.card code', { hasText: /^ev_/ }).first().waitFor();
    await page.goBack();
    await page.locator('#findings-severity').waitFor();
    assert.equal(await page.locator('#findings-severity').inputValue(), severity, 'the filter survives going back');
    await page.close();
  }));
  assert.deepEqual(problems, []);
  console.log(`[responsive] PASS: ${screens.length + 1} screens at ${WIDTHS.join(', ')} px; no sideways scrolling; no serious or critical axe findings`);
} finally {
  await browser.close();
  await s.close();
  await closeFixtures();
}
