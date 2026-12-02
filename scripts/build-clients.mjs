/**
 * Builds every client from the shared UI (src/client):
 *   web     → dist/web            (served by the Legislator server)
 *   desktop → dist/desktop        (Electron main, preload, renderer; packaged by electron-builder)
 *   mobile  → dist/mobile         (Capacitor webDir for the iOS and Android projects)
 * Usage: node scripts/build-clients.mjs [web|desktop|mobile ...]   (default: all)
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
if (targets.includes('desktop')) {
  const node = { ...common, platform: 'node', target: 'node22', format: 'cjs', external: ['electron'] };
  await build({ ...node, entryPoints: ['src/desktop/main.ts'], outfile: 'dist/desktop/main.cjs' });
  await build({ ...node, entryPoints: ['src/desktop/preload.ts'], outfile: 'dist/desktop/preload.cjs' });
  await build({ ...browser, entryPoints: ['src/desktop/renderer.ts'], format: 'iife', outfile: 'dist/desktop/renderer/app.js' });
  copy('src/desktop/index.html', 'dist/desktop/renderer/index.html');
  copy('src/client/app.css', 'dist/desktop/renderer/app.css');
  // The packaged app directory: self-contained bundles plus a minimal manifest (no node_modules).
  const root = JSON.parse(readFileSync('package.json', 'utf8'));
  const manifest = { name: 'the-legislator', productName: 'The Legislator', version: root.version, description: root.description, author: root.author, license: root.license, main: 'main.cjs' };
  writeFileSync('dist/desktop/package.json', JSON.stringify(manifest, null, 2) + '\n');
}
if (targets.includes('mobile')) {
  await build({ ...browser, entryPoints: ['src/mobile/main.ts'], format: 'iife', outfile: 'dist/mobile/app.js' });
  copy('src/mobile/index.html', 'dist/mobile/index.html');
  copy('src/client/app.css', 'dist/mobile/app.css');
}
