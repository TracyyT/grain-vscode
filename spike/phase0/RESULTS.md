# Phase 0: integration spike results

Throwaway spike. It checks whether a live WebGL particle layer can run behind the editable code in VS Code desktop on macOS, and whether it can be removed again without a trace. Nothing in this folder is the shipping extension.

**Environment:** VS Code 1.149.0 (stable, commit `fd90a6de`), macOS 27.2.1, Apple M5 Pro, 48 GB, Retina (DPR 2).
**Isolation:** All tests ran on an APFS clone of `Visual Studio Code.app` in a scratch folder, with separate `--user-data-dir` and `--extensions-dir`. Hash check: the main installation's `workbench.html` matches its recorded SHA-256 before and after every run.

## Result

**Behind-the-code rendering works.** In the final run, all 35 integration checks and all 8 patcher unit tests pass.

| Area | Result |
|---|---|
| Patch | One line, `<script src="./grain/grain-inject.js">`, added to `out/vs/code/electron-browser/workbench/workbench.html`, plus a `grain/` folder next to it |
| Security policy | Allowed by the page's existing `script-src 'self'`. No CSP or Trusted Types violations. Nothing in VS Code's security settings is changed |
| Integrity warning | VS Code shows "Your Code installation appears to be corrupt". Grain does not suppress it, and the consent dialog says it will appear |
| Consent | Modal dialog. Nothing is written until the user confirms |
| Backup | The original file is saved in the extension's global storage (survives updates) and in `grain/workbench.html.orig` |
| Restore | Byte-for-byte original, verified against VS Code's own `product.json` checksum. The integrity warning is gone after the next start |
| Refusals | Grain will not patch a `workbench.html` that differs from the release (another tool modified it). A read-only install fails cleanly with nothing written |
| VS Code update | Detected (commit changed, marker gone). Grain asks before re-applying and never does it silently |
| Layering | The canvas sits between the editor's background (`.monaco-editor`) and the text layer |
| Theme preserved | With the flower hidden, the editor matches Grain fully removed in the same session to within 1/255 per channel (text anti-aliasing rounding). After restore, the editor is pixel-identical to the unpatched baseline |
| Interaction | Clicks, typing, selection, scrolling, file switching, split editors and diff editors all work. The canvas has `pointer-events: none` |
| Scrolling | The text scrolls and the flower stays fixed |
| Theme switch | Detected automatically. The palette is rebuilt from the new theme |
| Reduced motion | Honors `workbench.reduceMotion` and the OS setting by showing a static frame |
| Pause on focus loss | Verified in a real session (0 fps while unfocused) |
| Config | `grain/grain-config.json` read with `fetch` from the same folder. No network access |

### How the layering works

Inside each code editor, VS Code paints `editor.background` twice: once on `.monaco-editor`, and again on `.lines-content.monaco-editor-background`, the layer that scrolls with the text. That second copy would cover anything placed below it, so Grain:

1. inserts its own transparent `<canvas>` as the first child of the editor's `.overflow-guard`, which puts it above the `.monaco-editor` background and below the text, selections and cursor;
2. makes only the duplicate `.lines-content` background transparent, and only in editors that contain a Grain canvas (CSS keyed on `:has(> .grain-canvas)`).

The theme's own background, painted by `.monaco-editor`, shows through unchanged. The line-number gutter, minimap and sticky scroll keep their opaque theme backgrounds, so the flower appears only behind the code. Grain never changes a theme setting, a color variable, a syntax color, or a class on a VS Code element.

## Measured performance

These figures were measured, not estimated. The sandbox ran without Playwright and stats were read over the DevTools protocol, 20 s per row (8 s for the unfocused rows). CPU is in **% of one core**, summed over all VS Code processes. This machine has 16 cores. Window: 1400×900 at DPR 2. Flower box: about 555×555 CSS px.

| Scenario | fps | JS ms/frame | Renderer CPU | GPU-process CPU | Total CPU | GPU-process RSS |
|---|---|---|---|---|---|---|
| Unpatched, idle | – | – | 0.2 | 0 | 1.4 | 90 MB |
| Unpatched, typing 10 chars/s | – | – | 15.9 | 3.0 | 21.2 | 97 MB |
| Grain 30k, 15 fps | 15.0 | 0.20 | 4.9 | 7.0 | 13.4 | 107 MB |
| Grain 30k, 20 fps | 20.1 | 0.20 | 3.7 | 8.4 | 12.3 | 107 MB |
| Grain 30k, 30 fps | 30.1 | 0.18 | 5.1 | 11.2 | 16.3 | 107 MB |
| Grain 30k, 60 fps | 60.2 | 0.18 | 9.2 | 20.1 | 29.5 | 104 MB |
| Grain 10k / 60k / 120k, 30 fps | 30.1 | 0.16–0.18 | 5.1–5.6 | 11.4–12.0 | 17.4–17.9 | 102–106 MB |
| Grain 30k, 30 fps, typing 10 chars/s | 30.0 | 0.07 | 16.5 | 8.1 | 25.9 | 117 MB |
| Grain paused (static) | 0 | – | 1.9 | 0 | 2.0 | 112 MB |
| Grain, window unfocused (auto-pause) | 0 | – | 0 | 0 | 0.1 | 113 MB |

- **Particle count barely matters:** 10k vs 120k is within noise. The cost is per frame, not per particle, so frame rate is what matters.
- **Most of the cost is Chromium putting an updated canvas layer on screen**, mainly in the GPU process. Our JavaScript takes about 0.2 ms per frame.
- **Generating the particle cloud** (one-time, on load or when settings change): 10k 19 ms, 30k 27 ms, 60k 49 ms, 120k 92 ms. GPU memory: 28 bytes per particle per editor (0.8 MB for 30k).
- **Renderer memory:** the renderer's RSS (540–650 MB) varies between runs by more than any difference Grain makes. The GPU process grows by about 12–20 MB.
- **System-wide GPU utilization** (`ioreg` "Device Utilization %") read about 1% idle and 20–29% while animating, but it is system-wide: one unpatched, unfocused run also read 31%. Treat it as indicative only.

### Optimizations made during the spike (all measured)

| Change | Effect |
|---|---|
| Wait with a timer until the next frame is due, then request one animation frame. Before, animation frames were requested at the 120 Hz refresh rate and most were skipped | Loop-only renderer CPU 12.4% → 2.9% |
| Draw only the flower's bounding box instead of the whole editor area | Smaller layers to update and composite |
| One small WebGL canvas per visible editor, instead of copying from one shared WebGL canvas into 2D canvases | Removed about 12% GPU-process CPU spent updating 2D canvases |
| Redraw on DOM changes only when an editor is added or removed | While typing, the frame rate stays at the cap (it reached 37.6 fps against a 30 cap before) |

## Bugs found and fixed during the spike

1. **Monaco rewrites `className` on its own elements** whenever focus changes, which removed the class Grain had added. Without it, the canvas lost its CSS, and a sizing feedback loop doubled its size every frame until it rendered as a white block over the code. **Fix:** Grain never adds classes to VS Code elements. The canvas has inline styles, the CSS is keyed on Grain's own canvas, and canvas size comes from the editor container's size, capped at 4096 px. A regression check now covers this.
2. Pause-on-blur and minimize can't be tested through Playwright, because its focus emulation keeps the page "focused". They were tested over raw CDP instead, and a 1 Hz `document.hasFocus()` / visibility check was added as a backup to the events.

## Limitations and open issues

1. **The automatic contrast limit makes the flower nearly invisible in the default themes.** This needs your decision before Phase 1.
   - Grain computes the largest particle opacity that keeps every syntax color, line number and selected-text color at ≥ 4.5:1 (or ≥ 90% of its original contrast if it was already below 4.5:1). This is a worst-case guarantee over the whole flower.
   - Default Dark Modern has syntax colors just above the threshold: `#f44747` at 4.58:1 (this is `.mtk11`; most likely the invalid-code color, not yet confirmed), and the selection-text pair at 4.53:1. So the safe opacity is **0.9%** (dark) and **0.6%** (Default Light Modern): effectively invisible. At a 35% override the flower looks right (screenshot generated locally at `results/raw/patched-dark-override-opacity35.png`), but that breaks the 4.5:1 guarantee.
   - Proposed fix for Phase 1: **text-aware masking.** Monaco knows where text is on screen, so the shader can keep particles at the safe opacity only directly behind text and use a higher opacity in empty space. The flower then stays visible where the editor is empty while text contrast is still guaranteed. Alternatives: relax the target (for example, evaluate only colors actually used in the open file), or let users opt into a fixed opacity.
2. **Minimize was not verified.** Minimizing a window from a script needs macOS Accessibility permission, which was not requested. A minimized window also loses focus, so pause-on-blur (on by default, verified) covers it. Pausing on hidden visibility relies on Chromium's occlusion detection and was not observed directly. A 10-second manual check is enough.
3. **Real on-screen capture was not used.** Screen Recording permission was not granted, so screenshots come from Chromium's compositor via DevTools. The white-block bug did show up in those screenshots, so they do reflect real rendering problems.
4. **Fixed per-frame cost.** At 30 fps Grain adds about 15 percentage points of one core in total (about 1% of this machine). Recommended defaults: 20 fps, plus pausing when unfocused. The rotation is slow (90 s per turn), so 20 fps looks smooth.
5. **The integration depends on VS Code internals** (`.overflow-guard`, `.lines-content.monaco-editor-background`, the location of `workbench.html`). They are all in one place, checked at startup, and on any error Grain removes itself and leaves the editor as VS Code drew it. Each VS Code release needs a smoke run.
6. **Not tested yet:** notebooks, the merge editor, peek views (deliberately excluded), remote windows, VS Code Insiders, and uninstalling without running restore. The uninstall hook is planned for Phase 1.
7. **The rose looks rough.** The geometry, lighting and palette are first-pass. Making the flower recognizable and refined is Phase 1 work.

## Rose formula attribution

The petal surface follows Paul Nylander's parametric rose. He published it as a Mathematica program, and secondary sources credit it to him: Wolfram Demonstrations "A Rose for Valentine's Day", and a tex.social write-up that quotes his code. A formula is mathematics, not copyrightable code. Grain's implementation is written from scratch and credits him in the source. Before release: confirm the original page on Nylander's site, then add the credit to the README and gallery.

## Files

```text
spike/phase0/
├── inject/grain-inject.js     # the script injected into the workbench (single file, no dependencies)
├── extension/                 # minimal extension: consent, apply, restore, status
│   ├── extension.js
│   ├── patcher.js             # verified backup / patch / restore
│   └── inject -> ../inject
├── test/patcher.test.mjs      # unit tests (npm test)
├── fixtures/                  # sandbox settings and sample files
├── scripts/
│   ├── setup-sandbox.mjs      # creates the isolated copy + fixtures
│   ├── sandbox.mjs            # paths + launcher for the isolated copy (refuses /Applications)
│   ├── discover.mjs           # read-only DOM layer discovery
│   ├── integration.mjs        # 35 end-to-end checks
│   ├── focus-perf.mjs         # measured performance + focus behaviour (raw CDP)
│   └── png.mjs                # PNG decode/diff for screenshot comparison
└── results/raw/               # screenshots, JSON, logs (git-ignored)
```

Reproduce (the sandbox defaults to `$TMPDIR/grain-sandbox`; override with `GRAIN_SANDBOX=…`):

```sh
npm install && npm test
node scripts/setup-sandbox.mjs                      # clone VS Code into the sandbox (reads /Applications, never writes it)
node scripts/integration.mjs
node scripts/focus-perf.mjs                         # full table (about 6 minutes)
GRAIN_PERF_MODE=rows node scripts/focus-perf.mjs    # frame-rate rows with pause-on-blur off
GRAIN_PERF_MODE=cost node scripts/focus-perf.mjs    # per-stage cost breakdown
```

`--remote-debugging-port` is passed only to the sandbox copy by `focus-perf.mjs`, for measurement.
