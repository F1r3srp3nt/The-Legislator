/**
 * Verifies that a Release build of the iOS app does NOT expose its WKWebView to Web Inspector.
 * Runs the Release simulator build under Appium and lists contexts for a fixed period: only
 * NATIVE_APP may appear. This runtime check only discriminates when the same harness finds a WEBVIEW
 * context in the Debug test build (e2e/ios.e2e.ts records its mode in out/e2e/ios/MODE.txt). The
 * deterministic checks are in the CI workflow: the Release bundle's capacitor.config.json does not
 * enable inspection, and the Release configuration does not define DEBUG.
 *
 *   APP=ios/build-release-sim/Build/Products/Release-iphonesimulator/App.app UDID=<sim> node e2e/ios-release-inspection.ts
 */
const app = process.env.APP;
const udid = process.env.UDID;
if (!app || !udid) throw new Error('APP and UDID are required');
const { remote } = (await import('webdriverio' as string)) as { remote: (o: unknown) => Promise<any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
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
    'appium:bundleId': 'com.hakmicapitalgroup.legislator',
    'appium:noReset': false,
    'appium:newCommandTimeout': 300,
    'appium:wdaLaunchTimeout': 600_000,
    'appium:simulatorStartupTimeout': 600_000,
    'appium:webviewConnectTimeout': 5_000,
    ...(process.env.SIM_VERSION ? { 'appium:platformVersion': process.env.SIM_VERSION } : {}),
  },
});
try {
  // The UI must actually be up (native accessibility tree shows the app's text) before absence of a
  // WebView context means anything.
  const title = await driver.$('-ios predicate string:label CONTAINS "The Legislator"');
  await title.waitForExist({ timeout: 60_000 });
  const seen = new Set<string>();
  const end = Date.now() + 45_000;
  while (Date.now() < end) {
    for (const c of (await driver.getContexts()) as Array<string | { id: string }>) seen.add(typeof c === 'string' ? c : c.id);
    await new Promise((r) => setTimeout(r, 3000));
  }
  console.log(`[ios-release] contexts seen over 45s: ${[...seen].join(', ')}`);
  if ([...seen].some((c) => c.startsWith('WEBVIEW'))) throw new Error('Release build exposes an inspectable WebView');
  console.log('[ios-release] PASS: Release build WebView is not inspectable');
} finally {
  await driver.deleteSession().catch(() => undefined);
}
