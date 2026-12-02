/**
 * iOS vertical workflow driven through the native accessibility tree (XCUITest), with real taps and
 * typing — the way VoiceOver and a user's finger reach the app's WKWebView content.
 *
 * Used when Web Inspector does not expose the app's WebView to Appium (observed on the iOS 26
 * simulator image in CI: the app connects to webinspectord but reports an empty page list). This flow
 * never needs WebView inspection, so it works the same on Debug and Release builds.
 *
 * Same steps and assertions as the shared DOM flow in mobile-flow.ts.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { ROOT } from '../test/helpers.ts';
import type { MobileEnv } from './mobile-flow.ts';

// webdriverio is installed by the CI job only (not a project dependency); keep the type loose.
type Browser = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

export async function iosNativeWorkflow(driver: Browser, opts: { serverUrl: string; env: MobileEnv; screenshot: (file: string) => Promise<void> }) {
  const log = (m: string) => console.log(`[ios-e2e native] ${m}`);
  const dir = join(ROOT, 'out', 'e2e', 'ios');
  mkdirSync(dir, { recursive: true });
  let n = 0;
  const shot = async (name: string) => {
    const file = join(dir, `${String(++n).padStart(2, '0')}-${name}.png`);
    await opts.screenshot(file);
    log(`screenshot ${file}`);
  };
  const source = async (): Promise<string> => (await driver.getPageSource().catch(() => '')) as string;
  const waitSource = async (what: string, test: (src: string) => boolean, timeout = 60_000): Promise<string> => {
    const end = Date.now() + timeout;
    let src = '';
    while (Date.now() < end) {
      src = await source();
      if (test(src)) return src;
      await sleep(1000);
    }
    const labels = [...src.matchAll(/label="([^"]{1,80})"/g)].map((m) => m[1]).slice(0, 60);
    throw new Error(`timed out waiting for ${what}; visible labels: ${labels.join(' | ')}`);
  };
  const el = (predicate: string) => driver.$(`-ios predicate string:${predicate}`);
  /** Closes the keyboard with the form accessory bar's Done button (WKWebView inputs), if shown. */
  const hideKeyboard = async () => {
    const done = await el('type == "XCUIElementTypeButton" AND (label == "Done" OR name == "Done")');
    if (await done.isDisplayed().catch(() => false)) await done.click().catch(() => undefined);
  };
  /** Taps an element, scrolling the WebView until it is on screen. */
  const tap = async (predicate: string, what: string, timeout = 60_000) => {
    const e = await el(predicate);
    await e.waitForExist({ timeout, timeoutMsg: `${what} not found` });
    for (let i = 0; i < 10; i++) {
      if (await e.isDisplayed().catch(() => false)) {
        await e.click();
        log(`tapped ${what}`);
        return;
      }
      await driver.execute('mobile: scrollToElement', { elementId: e.elementId }).catch(() => driver.execute('mobile: swipe', { direction: 'up' }));
      await sleep(300);
    }
    await e.click();
    log(`tapped ${what}`);
  };
  const type = async (predicate: string, what: string, value: string) => {
    const e = await el(predicate);
    await e.waitForExist({ timeout: 60_000, timeoutMsg: `${what} not found` });
    await e.click();
    await e.clearValue().catch(() => undefined);
    await e.addValue(value);
    log(`typed into ${what}`);
  };

  // Connect to the server and sign in (development identities, clearly labelled).
  await type('type == "XCUIElementTypeTextField"', 'server field', opts.serverUrl);
  await hideKeyboard();
  await shot('connect');
  await tap('type == "XCUIElementTypeButton" AND label == "Connect"', 'Connect');
  const signIn = await waitSource('development sign-in', (s) => s.includes('Sign in as auditor@hcg.local'));
  assert.match(signIn, /not for production/, 'development sign-in is labelled');
  await shot('sign-in');
  await tap('label == "Sign in as auditor@hcg.local"', 'Sign in as auditor');

  // 1. List products
  await waitSource('product list', (s) => s.includes('label="Acme Notes"'));
  await shot('products');
  await tap('type == "XCUIElementTypeLink" AND label == "Acme Notes"', 'product Acme Notes');

  // 2. Request an assessment (runs on the server runner, not on the phone)
  await waitSource('product page', (s) => s.includes('label="New assessment"'));
  await tap('type == "XCUIElementTypeLink" AND label == "New assessment"', 'New assessment');
  const setup = await waitSource('assessment setup', (s) => s.includes('label="Request assessment"'));
  assert.match(setup, /not on this phone/, 'mobile explains that scans run on runners');
  await type('type == "XCUIElementTypeTextView" AND label BEGINSWITH "Website start URLs"', 'start URLs', opts.env.siteUrl).catch(async () => {
    await type('type == "XCUIElementTypeTextView"', 'start URLs (first text area)', opts.env.siteUrl);
  });
  await hideKeyboard();
  const privateBox = await el('label CONTAINS "Allow private-network targets"');
  if (await privateBox.isExisting()) {
    // Local fixture site; permitted by this test deployment only.
    await tap('label CONTAINS "Allow private-network targets"', 'allow private-network targets');
    log(`private-network checkbox value: ${await privateBox.getAttribute('value')}`);
  }
  await shot('request-assessment');
  await tap('type == "XCUIElementTypeButton" AND label == "Request assessment"', 'Request assessment');

  // 3. View progress
  const started = await waitSource('assessment page', (s) => /label="Assessment asm_[A-Za-z0-9_-]+"/.test(s));
  const assessmentId = started.match(/label="Assessment (asm_[A-Za-z0-9_-]+)"/)![1];
  log(`assessment ${assessmentId}`);
  await shot('progress');
  const done = await waitSource('completed assessment', (s) => s.includes('label="completed"'), 180_000);
  assert.ok(done.includes('Server runner (embedded)'), 'assessment shows the runner that performed it');
  await shot('assessment-completed');

  // 4. Inspect a finding and its evidence (the finding shown first in the app's table).
  const token = await opts.env.server.login('auditor@hcg.local');
  const findings = (await opts.env.server.call(token, 'GET', `/findings?assessmentId=${assessmentId}`)).body as Array<{ title: string }>;
  assert.ok(findings.length > 0, 'the assessment produced findings');
  await tap(`type == "XCUIElementTypeLink" AND label == "${q(findings[0].title)}"`, `finding "${findings[0].title}"`);
  const finding = await waitSource('finding evidence', (s) => s.includes('label="Evidence"') && /label="ev_/.test(s));
  await shot('finding');
  await driver.execute('mobile: scrollToElement', { elementId: (await el('label == "Evidence"')).elementId }).catch(() => driver.execute('mobile: swipe', { direction: 'up' }));
  await sleep(300);
  await shot('evidence');

  // Role enforcement: an auditor sees triage but not the legal-review form (the API enforces it too).
  assert.ok(finding.includes('label="Triage"'), 'auditor can triage');
  assert.ok(!(await source()).includes('Record legal review'), 'auditor cannot record legal reviews');
  log('PASS: mobile vertical workflow (native accessibility)');
}
