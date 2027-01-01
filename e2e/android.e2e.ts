/**
 * Android end-to-end test (CI: emulator via reactivecircus/android-emulator-runner).
 * Installs the debug APK, launches the app, attaches to its WebView over adb (Playwright's Android
 * support, CDP) and runs the shared mobile workflow. Screenshots are native `screencap` captures.
 *
 *   APK=android/app/build/outputs/apk/debug/app-debug.apk node e2e/android.e2e.ts
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { _android as android } from 'playwright-core';
import { startMobileEnv, mobileWorkflow } from './mobile-flow.ts';
import { ROOT } from '../test/helpers.ts';

const PKG = 'com.hakmicapitalgroup.legislator';
const apk = process.env.APK ?? 'android/app/build/outputs/apk/debug/app-debug.apk';
const adb = (...args: string[]) => execFileSync('adb', args, { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const diag = join(ROOT, 'out', 'e2e', 'android-diagnostics');

const env = await startMobileEnv();
const port = new URL(env.server.base).port;
try {
  adb('install', '-r', apk);
  // The emulator reaches the host as 10.0.2.2 (cleartext permitted in debug builds only).
  const serverUrl = `http://10.0.2.2:${port}`;
  const [device] = await android.devices({ omitDriverInstall: true });
  if (!device) throw new Error('no Android device');
  console.log(`[android-e2e] device ${device.model()} serial ${device.serial()}`);
  // Launch and attach to the app's WebView. On a cold emulator the first attach can land on a page
  // that never renders; relaunch and re-attach (at most five attempts) before giving up. Each attempt
  // attaches to the WebView of the *current* app process (matched by pid), never a stale one, and
  // a failed attempt leaves a screenshot, the page HTML and the app's log lines for diagnosis.
  let page;
  for (let attempt = 1; attempt <= 5 && !page; attempt++) {
    adb('shell', 'am', 'force-stop', PKG);
    adb('logcat', '-c');
    adb('shell', 'am', 'start', '-W', '-n', `${PKG}/.MainActivity`);
    const pid = Number(adb('shell', 'pidof', PKG).toString().trim().split(/\s+/)[0]);
    let webview;
    for (const end = Date.now() + 60_000; !webview && Date.now() < end; ) {
      webview = device.webViews().find((w) => w.pkg() === PKG && w.pid() === pid);
      if (!webview) await sleep(500);
    }
    if (!webview) {
      console.log(`[android-e2e] attempt ${attempt}: no WebView socket for pid ${pid}`);
      continue;
    }
    const p = await webview.page();
    await p.waitForLoadState('load', { timeout: 30_000 }).catch(() => undefined);
    const ready = await p.waitForSelector('#srv, #app h1, .login', { timeout: 45_000 }).then(() => true, () => false);
    // Just after boot Android can recreate the activity once, which replaces its WebView. Continue only
    // with a page that is still alive after that.
    await sleep(ready ? 5_000 : 0);
    const stable = ready && (await Promise.race([p.evaluate(() => !!document.querySelector('#srv, #app h1, .login')).catch(() => false), sleep(5_000).then(() => false)]));
    console.log(`[android-e2e] attempt ${attempt}: pid ${pid} webview ${p.url()} ready=${ready} stable=${stable}`);
    if (stable) {
      page = p;
    } else {
      mkdirSync(diag, { recursive: true });
      writeFileSync(join(diag, `attempt-${attempt}.png`), adb('exec-out', 'screencap', '-p'));
      writeFileSync(join(diag, `attempt-${attempt}.html`), await p.content().catch((e) => `content() failed: ${e}`));
      writeFileSync(join(diag, `attempt-${attempt}-logcat.txt`), adb('logcat', '-d', '-v', 'time', '--pid', String(pid)));
      console.log(`[android-e2e] attempt ${attempt}: diagnostics written to ${diag}`);
    }
  }
  if (!page) throw new Error('the app WebView never rendered the UI');
  await mobileWorkflow(
    {
      exec: (fn, arg) => page.evaluate(fn, arg as never),
      screenshot: async (file) => writeFileSync(file, adb('exec-out', 'screencap', '-p')),
    },
    { platform: 'android', serverUrl, env },
  );
  await device.close();
} finally {
  await env.close();
}
