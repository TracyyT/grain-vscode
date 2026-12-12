// Read-only DOM discovery on the (unpatched or patched) sandbox: which layers paint opaque backgrounds?
import { launch, close, sleep } from './sandbox.mjs';

const { app, page } = await launch({ files: ['sample.ts'] });
try {
  await page.waitForSelector('.part.editor .monaco-editor .view-lines', { timeout: 30_000 });
  await sleep(1500);
  const info = await page.evaluate(() => {
    const desc = (el) => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')}`;
    const chain = [];
    for (let el = document.querySelector('.part.editor .monaco-editor .view-lines'); el; el = el.parentElement) {
      const cs = getComputedStyle(el);
      chain.push({ el: desc(el).slice(0, 110), bg: cs.backgroundColor, pos: cs.position, z: cs.zIndex });
    }
    // Any other opaque layers inside the editor part?
    const opaque = new Set();
    for (const el of document.querySelectorAll('.part.editor *')) {
      const bg = getComputedStyle(el).backgroundColor;
      if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') opaque.add(`${desc(el).slice(0, 90)} => ${bg}`);
    }
    const wb = document.querySelector('.monaco-workbench');
    const v = (n) => getComputedStyle(wb).getPropertyValue(n).trim();
    const tokenRules = [];
    for (const sheet of document.styleSheets) {
      let rules; try { rules = sheet.cssRules; } catch { continue; }
      for (const r of rules) if (r.selectorText && /\.mtk\d+\b/.test(r.selectorText) && r.style?.color) tokenRules.push(`${r.selectorText} ${r.style.color}`);
    }
    return {
      chain, opaque: [...opaque],
      vars: ['--vscode-editor-background', '--vscode-editor-foreground', '--vscode-editorLineNumber-foreground',
        '--vscode-editorLineNumber-activeForeground', '--vscode-editor-selectionBackground'].map((n) => `${n}: ${v(n)}`),
      themeClasses: wb.className,
      tokenRules,
      notifications: [...document.querySelectorAll('.notification-list-item-message')].map((e) => e.textContent),
    };
  });
  console.log(JSON.stringify(info, null, 2));
} finally {
  await close(app);
}
