/**
 * Android end-to-end test (CI: emulator via reactivecircus/android-emulator-runner).
 * Installs the debug APK, launches the app, attaches to its WebView over adb (Playwright's Android
 * support, CDP) and runs the shared mobile workflow. Screenshots are native `screencap` captures.
 *
 *   APK=android/app/build/outputs/apk/debug/app-debug.apk node e2e/android.e2e.ts
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { _android as android } from 'playwright-core';
import { startMobileEnv, mobileWorkflow } from './mobile-flow.ts';

const PKG = 'com.hakmicapital.legislator';
const apk = process.env.APK ?? 'android/app/build/outputs/apk/debug/app-debug.apk';
const adb = (...args: string[]) => execFileSync('adb', args, { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 });

const env = await startMobileEnv();
const port = new URL(env.server.base).port;
try {
  adb('install', '-r', apk);
  // The emulator reaches the host as 10.0.2.2 (cleartext permitted in debug builds only).
  const serverUrl = `http://10.0.2.2:${port}`;
  adb('shell', 'am', 'force-stop', PKG);
  adb('shell', 'am', 'start', '-W', '-n', `${PKG}/.MainActivity`);
  const [device] = await android.devices({ omitDriverInstall: true });
  if (!device) throw new Error('no Android device');
  console.log(`[android-e2e] device ${device.model()} serial ${device.serial()}`);
  const webview = await device.webView({ pkg: PKG }, { timeout: 60_000 });
  const page = await webview.page();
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
