/**
 * macOS signing step for electron-builder: always an ad-hoc signature, never a certificate.
 *
 * electron-builder's own `identity: "-"` first searches the Keychain for any certificate whose name
 * contains "-" and would sign with it. A local build must not use a person's real certificate by
 * accident, so this step ignores whatever was found and checks the result.
 */
const { execFileSync, spawnSync } = require('node:child_process');

exports.sign = async ({ app }) => {
  execFileSync('/usr/bin/codesign', ['--force', '--deep', '--timestamp=none', '--sign', '-', app], { stdio: 'inherit' });
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
  const info = spawnSync('/usr/bin/codesign', ['-dvv', app], { encoding: 'utf8' }).stderr;
  if (!/^Signature=adhoc$/m.test(info) || /^Authority=/m.test(info)) throw new Error(`expected an ad-hoc signature:\n${info}`);
};
