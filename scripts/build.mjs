// Bundles the renderer and the preload with esbuild.
import { build } from 'esbuild';

await Promise.all([
  build({
    entryPoints: ['src/app.js'],
    bundle: true,
    outfile: 'dist/app.js',
    platform: 'browser',
    format: 'iife',
    target: 'chrome120',
    logLevel: 'warning',
    sourcemap: 'linked',
  }),
  build({
    entryPoints: ['preload.js'],
    bundle: true,
    outfile: 'dist/preload.js',
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    target: 'node20',
    logLevel: 'warning',
  }),
]);
console.log('built dist/app.js and dist/preload.js');
