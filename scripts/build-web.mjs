import { build } from 'esbuild';
await build({ entryPoints: ['src/web/app.ts'], bundle: true, format: 'esm', target: 'es2022', outfile: 'dist/web/app.js', minify: false, sourcemap: false, logLevel: 'info' });
