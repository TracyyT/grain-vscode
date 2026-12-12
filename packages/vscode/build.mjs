// Builds the two parts of the extension:
//   dist/extension.js     the extension (Node, CommonJS)
//   dist/grain-inject.js  the workbench script (browser, single file, unminified so it can be audited)
import { build } from 'vite';
import path from 'node:path';
import fs from 'node:fs';

const root = path.dirname(new URL(import.meta.url).pathname);
const dist = path.join(root, 'dist');
fs.rmSync(dist, { recursive: true, force: true });

await build({
  root,
  configFile: false,
  logLevel: 'warn',
  build: {
    outDir: dist,
    emptyOutDir: false,
    target: 'es2022',
    minify: false,
    sourcemap: false,
    lib: { entry: path.join(root, 'src/inject/main.ts'), formats: ['iife'], name: 'GrainInject', fileName: () => 'grain-inject.js' },
    rollupOptions: {
      output: {
        banner: '/*! Grain workbench script (MIT). Generated from packages/vscode/src/inject/main.ts and packages/engine. '
          + 'What it does is described at the start of the "inject/main.ts" section below. Rose surface after Paul Nylander (2006). */',
      },
    },
  },
});

await build({
  root,
  configFile: false,
  logLevel: 'warn',
  build: {
    outDir: dist,
    emptyOutDir: false,
    target: 'node20',
    minify: false,
    sourcemap: false,
    ssr: path.join(root, 'src/extension.ts'),
    rollupOptions: { external: ['vscode'], output: { format: 'cjs', entryFileNames: 'extension.js' } },
  },
  ssr: { noExternal: true, target: 'node' },
});

for (const f of ['LICENSE', 'ACKNOWLEDGMENTS.md']) fs.copyFileSync(path.join(root, '../..', f), path.join(root, f));
console.log(fs.readdirSync(dist).map((f) => `${f}  ${(fs.statSync(path.join(dist, f)).size / 1024).toFixed(1)} KiB`).join('\n'));
