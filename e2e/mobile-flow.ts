/**
 * Mobile vertical workflow shared by the Android and iOS end-to-end tests. Each platform supplies a
 * Driver that executes functions inside the app's WebView (Chrome DevTools Protocol on Android,
 * Appium/Web Inspector on iOS) and takes native screenshots of the whole device screen.
 *
 * The UI is driven through the WebView DOM, not by synthesized touch events. The app itself is the
 * real installed native app (Capacitor shell, native HTTP, Keychain/Keystore storage).
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { startServer, fixtures, closeFixtures, ROOT, type TestServer } from '../test/helpers.ts';
import { demoProfile } from '../fixtures/profiles.ts';

export interface Driver {
  /** Runs a function in the WebView with one JSON-serializable argument. */
  exec<T, A = undefined>(fn: (arg: A) => T, arg?: A): Promise<T>;
  /** Native screenshot of the device screen (PNG) written to `file`. */
  screenshot(file: string): Promise<void>;
}

export interface MobileEnv {
  server: TestServer;
  siteUrl: string;
  productId: string;
  close(): Promise<void>;
}

/** Starts a local Legislator server (embedded server runner) and a synthetic fixture site. */
export async function startMobileEnv(extraEnv: Record<string, string> = {}): Promise<MobileEnv> {
  const server = await startServer({ LEGISLATOR_EMBEDDED_RUNNER: '1', LEGISLATOR_RUNNER_LABEL: 'ci-host', ...extraEnv });
  const fx = await fixtures();
  const admin = await server.login('admin@hcg.local');
  const product = (await server.call(admin, 'POST', '/products', { name: 'Acme Notes', description: 'Synthetic product used by the mobile E2E test', profile: demoProfile() })).body;
  return { server, siteUrl: fx.bad, productId: product.id, close: async () => (await server.close(), await closeFixtures()) };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function mobileWorkflow(d: Driver, opts: { platform: 'android' | 'ios'; serverUrl: string; env: MobileEnv; log?: (m: string) => void }) {
  const log = opts.log ?? ((m: string) => console.log(`[${opts.platform}-e2e] ${m}`));
  const dir = join(ROOT, 'out', 'e2e', opts.platform);
  mkdirSync(dir, { recursive: true });
  let n = 0;
  const shot = async (name: string) => {
    const file = join(dir, `${String(++n).padStart(2, '0')}-${name}.png`);
    // A native screen capture can return the previous frame if it runs before the WebView has
    // painted the latest DOM change: wait for two animation frames and a short settle first.
    await d.exec(() => new Promise<boolean>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))).catch(() => undefined);
    await sleep(600);
    await d.screenshot(file);
    log(`screenshot ${file}`);
  };
  const waitFor = async <A>(what: string, fn: (a: A) => boolean, arg: A, timeout = 60_000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (await d.exec(fn, arg).catch(() => false)) return;
      await sleep(400);
    }
    const text = await d.exec(() => document.body?.innerText.slice(0, 600) ?? '').catch(() => '');
    throw new Error(`timed out waiting for ${what}; page text: ${text}`);
  };
  const hasSel = (sel: string) => !!document.querySelector(sel);
  const hasText = ([sel, re]: [string, string]) => [...document.querySelectorAll(sel)].some((e) => new RegExp(re).test(e.textContent ?? ''));
  const click = (sel: string) => d.exec((s: string) => ((document.querySelector(s) as HTMLElement).click(), true), sel);
  const fill = (sel: string, value: string) =>
    d.exec(
      ([s, v]: [string, string]) => {
        const el = document.querySelector(s) as HTMLInputElement;
        el.value = v;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      },
      [sel, value] as [string, string],
    );

  // Connect to the server and sign in (development identities, clearly labelled).
  await waitFor('server field', hasSel, '#srv');
  await fill('#srv', opts.serverUrl);
  await shot('connect');
  await d.exec(() => ((document.querySelector('#srv') as HTMLInputElement).form!.requestSubmit(), true));
  await waitFor('development sign-in', hasSel, 'button[data-email="auditor@hcg.local"]');
  assert.ok(await d.exec(hasText, ['.devbanner', 'not for production'] as [string, string]), 'development sign-in is labelled');
  await shot('sign-in');
  await click('button[data-email="auditor@hcg.local"]');

  // 1. List products
  await waitFor('product list', hasText, ['a', '^Acme Notes$'] as [string, string]);
  await shot('products');

  // 2. Request an assessment (runs on the server runner, not on the phone)
  await d.exec((id: string) => ((location.hash = `#/products/${id}`), true), opts.env.productId);
  await waitFor('product page', hasText, ['a.btn', 'New assessment'] as [string, string]);
  await d.exec((id: string) => ((location.hash = `#/assess/${id}`), true), opts.env.productId);
  await waitFor('assessment setup', hasSel, '#create-assessment');
  assert.ok(await d.exec(hasText, ['.notice', 'not on this phone'] as [string, string]), 'mobile explains that scans run on runners');
  await fill('#urls', opts.env.siteUrl);
  await d.exec(() => {
    const box = document.querySelector('input[name="allowPrivate"]') as HTMLInputElement | null;
    if (box) box.checked = true; // local fixture site; permitted by this test deployment only
    (document.querySelector('#env') as HTMLSelectElement).value = 'test';
    return true;
  });
  await shot('request-assessment');
  await click('#create-assessment');

  // 3. View progress
  await waitFor('assessment page', hasText, ['h1', '^Assessment asm_'] as [string, string]);
  if (await d.exec(hasSel, '#progress')) await shot('progress');
  await waitFor('completed assessment', hasText, ['.pill', '^completed$'] as [string, string], 180_000);
  assert.ok(await d.exec(hasText, ['#runner-facts', 'Server runner \\(embedded\\)'] as [string, string]), 'assessment shows the runner that performed it');
  await d.exec(() => (window.scrollTo(0, 0), true));
  await shot('assessment-completed');

  // 4. Inspect a finding and its evidence
  await d.exec(() => ((document.querySelector('a[href^="#/findings/"]') as HTMLElement).scrollIntoView(), true));
  await shot('findings');
  await click('a[href^="#/findings/"]');
  await waitFor('finding evidence', hasText, ['.card code', '^ev_'] as [string, string]);
  await shot('finding');
  await d.exec(() => {
    const h = [...document.querySelectorAll('h2')].find((e) => e.textContent === 'Evidence');
    h?.scrollIntoView();
    return true;
  });
  await sleep(300);
  await shot('evidence');

  // Role enforcement: an auditor sees triage but not the legal-review form (the API enforces it too).
  assert.ok(await d.exec(hasText, ['h2', '^Triage$'] as [string, string]), 'auditor can triage');
  assert.ok(!(await d.exec(hasText, ['h2', '^Record legal review$'] as [string, string])), 'auditor cannot record legal reviews');
  log('PASS: mobile vertical workflow');
}
