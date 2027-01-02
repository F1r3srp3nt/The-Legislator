/**
 * Builds every client from the shared UI (src/client):
 *   web     → dist/web            (served by the Legislator server)
 *   desktop → dist/desktop        (Electron main, preload, renderer; packaged by electron-builder)
 *   desktop-qa → dist/desktop-qa  (same sources, debuggable, separate name and profile; tests only)
 *   mobile  → dist/mobile         (Capacitor webDir for the iOS and Android projects)
 * Usage: node scripts/build-clients.mjs [web|desktop|desktop-qa|mobile ...]   (default: all)
 */
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const targets = process.argv.slice(2).length ? process.argv.slice(2) : ['web', 'desktop', 'mobile'];
const common = { bundle: true, minify: false, sourcemap: false, logLevel: 'info', legalComments: 'none' };
const browser = { ...common, platform: 'browser', target: ['es2022', 'chrome120', 'safari16'] };
const copy = (from, to) => {
  mkdirSync(to.slice(0, to.lastIndexOf('/')), { recursive: true });
  copyFileSync(from, to);
};

if (targets.includes('web')) {
  await build({ ...browser, entryPoints: ['src/web/main.ts'], format: 'esm', outfile: 'dist/web/app.js' });
  copy('src/client/app.css', 'dist/web/app.css');
}
for (const target of ['desktop', 'desktop-qa'].filter((t) => targets.includes(t))) {
  const qa = target === 'desktop-qa';
  const out = `dist/${target}`;
  const node = { ...common, platform: 'node', target: 'node22', format: 'cjs', external: ['electron'], define: { __QA_BUILD__: String(qa) } };
  await build({ ...node, entryPoints: ['src/desktop/main.ts'], outfile: `${out}/main.cjs` });
  await build({ ...node, entryPoints: ['src/desktop/preload.ts'], outfile: `${out}/preload.cjs` });
  await build({ ...browser, entryPoints: ['src/desktop/renderer.ts'], format: 'iife', outfile: `${out}/renderer/app.js` });
  copy('src/desktop/index.html', `${out}/renderer/index.html`);
  copy('src/client/app.css', `${out}/renderer/app.css`);
  // The packaged app directory: self-contained bundles plus a minimal manifest (no node_modules).
  const root = JSON.parse(readFileSync('package.json', 'utf8'));
  const manifest = { name: qa ? 'the-legislator-qa' : 'the-legislator', productName: qa ? 'The Legislator QA' : 'The Legislator', version: root.version, description: root.description, author: root.author, license: root.license, main: 'main.cjs' };
  writeFileSync(`${out}/package.json`, JSON.stringify(manifest, null, 2) + '\n');
}
if (targets.includes('mobile')) {
  await build({ ...browser, entryPoints: ['src/mobile/main.ts'], format: 'iife', outfile: 'dist/mobile/app.js' });
  copy('src/mobile/index.html', 'dist/mobile/index.html');
  copy('src/client/app.css', 'dist/mobile/app.css');
}
