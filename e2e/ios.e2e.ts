/**
 * iOS end-to-end test (CI: macOS runner, iOS Simulator). Requires a running Appium 3 server with the
 * XCUITest driver and `webdriverio` (installed by the CI job, not a project dependency).
 * Installs the simulator build, attaches to the app's WKWebView (inspectable in Debug builds) and
 * runs the shared mobile workflow. Screenshots are native `simctl io screenshot` captures.
 *
 *   APP=ios/build/Build/Products/Debug-iphonesimulator/App.app UDID=<simulator> node e2e/ios.e2e.ts
 */
import { execFileSync } from 'node:child_process';
import { startMobileEnv, mobileWorkflow } from './mobile-flow.ts';

const app = process.env.APP ?? 'ios/build/Build/Products/Debug-iphonesimulator/App.app';
const udid = process.env.UDID;
if (!udid) throw new Error('UDID (booted simulator) is required');
const { remote } = (await import('webdriverio' as string)) as { remote: (o: unknown) => Promise<any> }; // eslint-disable-line @typescript-eslint/no-explicit-any

const env = await startMobileEnv();
const port = new URL(env.server.base).port;
// The simulator shares the Mac's network; "localhost" is covered by NSAllowsLocalNetworking.
const serverUrl = `http://localhost:${port}`;
const driver = await remote({
  hostname: '127.0.0.1',
  port: 4723,
  logLevel: 'warn',
  connectionRetryTimeout: 600_000,
  capabilities: {
    platformName: 'iOS',
    'appium:automationName': 'XCUITest',
    'appium:udid': udid,
    'appium:app': app,
    'appium:bundleId': 'com.hakmicapital.legislator',
    'appium:noReset': false,
    'appium:newCommandTimeout': 600,
    'appium:wdaLaunchTimeout': 600_000,
    'appium:webviewConnectTimeout': 120_000,
    'appium:simulatorStartupTimeout': 600_000,
  },
});
try {
  let ctx: string | undefined;
  for (let i = 0; i < 90 && !ctx; i++) {
    const contexts = ((await driver.getContexts()) as Array<string | { id: string }>).map((c) => (typeof c === 'string' ? c : c.id));
    if (i % 10 === 0) console.log(`[ios-e2e] contexts: ${contexts.join(', ')}`);
    ctx = contexts.find((c) => c.startsWith('WEBVIEW'));
    if (!ctx) await new Promise((r) => setTimeout(r, 2000));
  }
  if (!ctx) throw new Error('app WebView not inspectable (is this a Debug build?)');
  await driver.switchContext(ctx);
  console.log(`[ios-e2e] attached to ${ctx}`);
  await mobileWorkflow(
    {
      exec: (fn, arg) => driver.execute(fn, arg),
      screenshot: async (file) => void execFileSync('xcrun', ['simctl', 'io', udid, 'screenshot', file]),
    },
    { platform: 'ios', serverUrl, env },
  );
} finally {
  await driver.deleteSession().catch(() => undefined);
  await env.close();
}
