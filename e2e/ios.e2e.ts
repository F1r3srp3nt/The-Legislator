/**
 * iOS end-to-end test (CI: macOS runner, iOS Simulator). Requires a running Appium 3 server with the
 * XCUITest driver and `webdriverio` (installed by the CI job, not a project dependency).
 *
 * Two ways to drive the installed app, chosen by IOS_E2E_MODE (default auto):
 *  - webview: attach to the app's WKWebView through Web Inspector (inspectable only in the Debug test
 *    build) and run the shared DOM flow from mobile-flow.ts;
 *  - native: drive the same workflow through the native accessibility tree with real taps
 *    (ios-native-flow.ts). auto tries webview for a bounded time, then falls back to native.
 * The mode actually used is printed and written to out/e2e/ios/MODE.txt. Screenshots are native
 * `simctl io screenshot` captures.
 *
 *   APP=ios/build/Build/Products/Debug-iphonesimulator/App.app UDID=<simulator> node e2e/ios.e2e.ts
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startMobileEnv, mobileWorkflow } from './mobile-flow.ts';
import { iosNativeWorkflow } from './ios-native-flow.ts';
import { ROOT } from '../test/helpers.ts';

const app = process.env.APP ?? 'ios/build/Build/Products/Debug-iphonesimulator/App.app';
const udid = process.env.UDID;
if (!udid) throw new Error('UDID (booted simulator) is required');
const mode = process.env.IOS_E2E_MODE ?? 'auto';
if (!['auto', 'webview', 'native'].includes(mode)) throw new Error(`IOS_E2E_MODE must be auto, webview or native (got ${mode})`);
const { remote } = (await import('webdriverio' as string)) as { remote: (o: unknown) => Promise<any> }; // eslint-disable-line @typescript-eslint/no-explicit-any

const env = await startMobileEnv();
const port = new URL(env.server.base).port;
// The simulator shares the Mac's network; "localhost" is covered by NSAllowsLocalNetworking.
const serverUrl = `http://localhost:${port}`;
const driver = await remote({
  hostname: '127.0.0.1',
  port: 4723,
  logLevel: 'warn',
  connectionRetryTimeout: 1_200_000, // the first session builds WebDriverAgent
  capabilities: {
    platformName: 'iOS',
    'appium:automationName': 'XCUITest',
    'appium:udid': udid,
    'appium:app': app,
    'appium:bundleId': 'com.hakmicapitalgroup.legislator',
    'appium:noReset': false,
    'appium:newCommandTimeout': 600,
    'appium:wdaLaunchTimeout': 600_000,
    'appium:webviewConnectTimeout': 30_000,
    'appium:simulatorStartupTimeout': 600_000,
    ...(process.env.SIM_VERSION ? { 'appium:platformVersion': process.env.SIM_VERSION } : {}),
  },
});
const screenshot = async (file: string) => void execFileSync('xcrun', ['simctl', 'io', udid, 'screenshot', file]);
const recordMode = (m: string) => {
  const dir = join(ROOT, 'out', 'e2e', 'ios');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'MODE.txt'), `${m}\n`);
  console.log(`[ios-e2e] mode: ${m}`);
};
try {
  // The app's UI must be up before anything else: its text is in the native accessibility tree.
  await (await driver.$('-ios predicate string:label CONTAINS "The Legislator"')).waitForExist({ timeout: 120_000 });
  let ctx: string | undefined;
  if (mode !== 'native') {
    const deadline = Date.now() + (mode === 'webview' ? 15 : 3) * 60_000; // auto: three minutes
    for (let i = 0; Date.now() < deadline && !ctx; i++) {
      const contexts = ((await driver.getContexts()) as Array<string | { id: string }>).map((c) => (typeof c === 'string' ? c : c.id));
      if (i % 10 === 0) console.log(`[ios-e2e] contexts: ${contexts.join(', ')}`);
      ctx = contexts.find((c) => c.startsWith('WEBVIEW'));
      if (!ctx) await new Promise((r) => setTimeout(r, 2000));
    }
    if (!ctx && mode === 'webview') throw new Error('app WebView not inspectable through Web Inspector');
  }
  if (ctx) {
    await driver.switchContext(ctx);
    recordMode(`webview (Web Inspector, ${ctx}) — shared DOM flow`);
    await mobileWorkflow({ exec: (fn, arg) => driver.execute(fn, arg), screenshot }, { platform: 'ios', serverUrl, env });
  } else {
    if (mode === 'auto') console.log('[ios-e2e] no WEBVIEW context from Web Inspector; using the native accessibility flow');
    recordMode('native accessibility (XCUITest taps and typing) — no Web Inspector');
    await iosNativeWorkflow(driver, { serverUrl, env, screenshot });
  }
} finally {
  await driver.deleteSession().catch(() => undefined);
  await env.close();
}
