// Builds the four parts of the extension:
//   dist/extension.js     the extension (Node, CommonJS)
//   dist/grain-inject.js  the workbench script (browser, single file, unminified so it can be audited)
//   dist/panel.js         the settings panel (webview)
//   dist/uninstall.js     restores VS Code's files when the extension is uninstalled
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

// dist/panel.js: the settings panel's script (webview, single file)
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
    lib: { entry: path.join(root, 'src/panel/webview.ts'), formats: ['iife'], name: 'GrainPanel', fileName: () => 'panel.js' },
  },
});

// dist/uninstall.js: run by VS Code when the extension is uninstalled ("vscode:uninstall")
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
    ssr: path.join(root, 'src/uninstall.ts'),
    rollupOptions: { output: { format: 'cjs', entryFileNames: 'uninstall.js' } },
  },
  ssr: { noExternal: true, target: 'node' },
});

// the root README, CHANGELOG, LICENSE and ACKNOWLEDGMENTS also go into the extension package
for (const f of ['README.md', 'CHANGELOG.md', 'LICENSE', 'ACKNOWLEDGMENTS.md']) fs.copyFileSync(path.join(root, '../..', f), path.join(root, f));
console.log(fs.readdirSync(dist).map((f) => `${f}  ${(fs.statSync(path.join(dist, f)).size / 1024).toFixed(1)} KiB`).join('\n'));
