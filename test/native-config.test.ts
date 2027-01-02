/** Security-relevant settings of the native projects that a build would not complain about. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './helpers.ts';

const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

test('iOS: only Debug builds may use plain HTTP to local hosts; the two Info.plist files differ in nothing else', () => {
  const release = read('ios/App/App/Info.plist');
  const debug = read('ios/App/App/Info-Debug.plist');
  assert.ok(!release.includes('NSAppTransportSecurity') && !release.includes('NSAllows'));
  assert.ok(debug.includes('NSAllowsLocalNetworking') && !debug.includes('NSAllowsArbitraryLoads'));
  assert.equal(debug.replace(/\t<key>NSAppTransportSecurity<\/key>\n\t<dict>[\s\S]*?\n\t<\/dict>\n/, ''), release);
  const project = read('ios/App/App.xcodeproj/project.pbxproj');
  const config = (name: string) => [...project.matchAll(new RegExp(`/\\* ${name} \\*/ = \\{\\n\\t\\t\\tisa = XCBuildConfiguration;([\\s\\S]*?)name = ${name};`, 'g'))].map((m) => m[1]).find((c) => c.includes('INFOPLIST_FILE'))!;
  assert.match(config('Release'), /INFOPLIST_FILE = App\/Info\.plist;/);
  assert.match(config('Debug'), /INFOPLIST_FILE = "App\/Info-Debug\.plist";/);
  assert.ok(!/DEVELOPMENT_TEAM/.test(project), 'no Apple team is committed');
});

test('Android: release builds allow no cleartext, no backup, and share only the cache folder', () => {
  assert.match(read('android/app/src/main/res/xml/network_security_config.xml'), /base-config cleartextTrafficPermitted="false"/);
  assert.ok(!/cleartextTrafficPermitted="true"/.test(read('android/app/src/main/res/xml/network_security_config.xml')));
  assert.match(read('android/app/src/main/AndroidManifest.xml'), /android:allowBackup="false"/);
  assert.ok(!/external-path|root-path/.test(read('android/app/src/main/res/xml/file_paths.xml')));
});

test('desktop: the default package is not debuggable; the QA package has its own identity', () => {
  const main = read('electron-builder.yml');
  const qa = read('electron-builder.qa.yml');
  assert.match(main, /enableNodeCliInspectArguments: false/);
  assert.match(main, /runAsNode: false/);
  assert.match(main, /publish: null/);
  assert.match(qa, /enableNodeCliInspectArguments: true/);
  for (const key of ['appId', 'productName']) {
    const value = (s: string) => s.match(new RegExp(`^${key}: (.+)$`, 'm'))![1];
    assert.notEqual(value(qa), value(main), key);
  }
});

test('desktop: local macOS builds are signed ad hoc, never with a certificate from the Keychain', () => {
  assert.match(read('electron-builder.yml'), /^  identity: "-"\n  sign: \.\/scripts\/sign-adhoc\.cjs$/m);
  assert.ok(!/^\s+(sign|identity):/m.test(read('electron-builder.qa.yml')), 'the QA build inherits it');
  assert.match(read('scripts/sign-adhoc.cjs'), /'--sign', '-', app/);
});

test('every platform uses the same app identifier', () => {
  const id = 'com.hakmicapitalgroup.legislator';
  assert.equal(JSON.parse(read('capacitor.config.json')).appId, id);
  assert.match(read('electron-builder.yml'), new RegExp(`^appId: ${id}$`, 'm'));
  assert.match(read('ios/App/Signing.xcconfig'), new RegExp(`^PRODUCT_BUNDLE_IDENTIFIER = ${id}$`, 'm'));
  const gradle = read('android/app/build.gradle');
  assert.ok(gradle.includes(`namespace = "${id}"`) && gradle.includes(`applicationId "${id}"`));
  assert.match(read('android/app/src/main/java/com/hakmicapitalgroup/legislator/MainActivity.java'), new RegExp(`^package ${id};`));
});

test('no WebView inspection override is committed for either phone platform', () => {
  assert.ok(!read('capacitor.config.json').includes('webContentsDebuggingEnabled'));
});
