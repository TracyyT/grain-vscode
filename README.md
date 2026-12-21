# Grain

A 3D flower drawn in fine particles behind the code in your VS Code editor. As it slowly
turns, it grows up from the ground: the stem rises, the leaves unfurl and the flower opens.
It holds in full flower for a while, withdraws the way it came and grows again, about every
27 s. The rose can also open from a bud into full bloom and fold back again. Small sprinkles
slip off its petals and fade as they fall.

![Grain: a particle rose blooming behind code in VS Code](docs/demo.gif)

Grain is not a theme. It does not change your theme, colors, syntax highlighting or
settings. It only adds a transparent layer behind the text, and the rose's soft pastel
colors are chosen to match your theme's background.

Prefer something else? Choose it under **Selected object**, at the top of Grain's settings:

- **Rose** (default): a many-petalled rose on a leafy stem.
- **Lily**: a stem of oriental lilies, with three open flowers with recurved, spotted petals
  and long stamens, two buds, and lance-shaped leaves. With sprinkles on, it sheds only a
  few grains.
- **Dandelion**: a dandelion clock, a globe of seeds on a tall stem, with a small young globe
  beside it and a rosette of toothed leaves. As it grows, the seeds push out from the centre and each
  one's parachute opens. With sprinkles on, seeds drift slowly away.
- **Sunflower**: a large golden head on a tall stem, its brown disc packed with florets in the
  crossing spirals of a real sunflower, with a smaller head facing the other way and broad
  heart-shaped leaves. The disc fills from its heart, then the petals unfurl around it. It is
  golden on every theme unless you set a hue or petal color.
- **Succulents**: a clay bowl planted with three rosettes, their leaf edges blushing in the petal
  color, a striped haworthia, a round cactus in flower and strings of pearls trailing over the
  rim. Each plant opens from its heart, the pearls trail down and the cactus flowers last.
- **Christmas tree**: stacked layers of pine green with snow along their rims, gold garland
  draped in swags around each layer, red and gold baubles hanging from the rims, small lights and
  a small star on top. It grows in one sweep from the ground up: the trunk, then each layer with
  its garland, lights and baubles, and the star last. The decorations use vivid colors (red and
  gold with the default colors) that follow the Hue and Saturation settings.

> **Status: preview (0.5.0).** So far Grain has been tested only with VS Code 1.149 on macOS. Windows and Linux are handled (see
> [Which VS Code installations work](#which-vs-code-installations-work)) but not yet tested on
> real machines.

## Before you install: what Grain changes

VS Code has no official way for extensions to draw behind the editor text. To do it, Grain
adds **one line** to a file inside the VS Code application:

```
resources/app/out/vs/code/electron-browser/workbench/workbench.html
```

(On macOS this is inside `Visual Studio Code.app/Contents/Resources/app/`. The install dialog
shows the full path on your computer.)

It also puts a small script and a settings file in a `grain/` folder next to that file.

- **It always asks first.** Nothing is changed until you run **Grain: Install into VS Code**
  and confirm.
- **VS Code will say its installation "appears to be corrupt".** That happens because a VS Code
  file changed. It is expected, and Grain does not hide or suppress the warning.
- **It is fully reversible.** Grain backs up the original file before changing it.
  **Grain: Remove from VS Code and Restore Original Files** puts it back and checks it against
  VS Code's own checksum.
- **VS Code updates undo the change.** After an update, Grain asks before installing again.
- **It stays local.** The injected script reads only its own settings file: it makes no
  network requests and does not use `eval`. Its source is
  [`packages/vscode/src/inject/main.ts`](packages/vscode/src/inject/main.ts).
- **It removes itself cleanly.** If anything goes wrong, Grain takes itself out of the page
  and the editor looks exactly as VS Code drew it. When the extension is disabled or
  uninstalled, the script draws nothing. Disabling leaves the line in VS Code's file, though:
  to take Grain out completely, run **Remove** before disabling the extension.

- **Uninstalling cleans up too.** If you uninstall the extension without running Remove
  first, Grain restores VS Code's file by itself the next time VS Code starts. VS Code may
  need two restarts before it finishes removing the extension.

If you are unsure, try Grain first in a separate copy of VS Code, run with its own
`--user-data-dir` and `--extensions-dir`.

### Which VS Code installations work

Grain only installs into a copy of VS Code that your own user account can change. It never
asks for administrator rights and never changes folder permissions. If it can't install, it
says why before asking for anything.

| Platform | Works | Doesn't work |
|---|---|---|
| macOS | VS Code in Applications (or anywhere you can write) | An app still running from Downloads (move it to Applications first), or a copy only an administrator can change |
| Windows | The **User** installer (VS Code in your user folder) | The **System** installer (VS Code in Program Files) |
| Linux | The **.tar.gz** download, unpacked in your home folder | **.deb** / **.rpm** packages (installed system-wide), **Snap** and **Flatpak** (read-only by design) |

Remote windows (SSH, WSL, containers) work: Grain runs on your own computer, where the
window is drawn.

### Removing Grain manually

If VS Code won't start or **Remove** fails, you can undo Grain by hand. Either reinstall
VS Code, or:

1. Quit VS Code.
2. In the folder that holds `workbench.html` (see above), replace `workbench.html` with the
   copy in `grain/workbench.html.orig`. A second copy is in Grain's storage folder, named
   `workbench.<commit>.html`:
   - macOS: `~/Library/Application Support/Code/User/globalStorage/tracyyt.grain-3d/`
   - Windows: `%APPDATA%\Code\User\globalStorage\tracyyt.grain-3d\`
   - Linux: `~/.config/Code/User/globalStorage/tracyyt.grain-3d/`
3. Delete the `grain` folder next to `workbench.html`.

Instead of step 2, you can also delete the one line in `workbench.html` that starts with
`<!-- grain:begin -->`.

## Install

Grain needs VS Code 1.90 or later. Install **Grain - 3D Editor Background** from the
Extensions view (search for "Grain 3D Editor Background"), or from a terminal:

```sh
code --install-extension tracyyt.grain-3d
```

Then open the Command Palette (⇧⌘P / Ctrl+Shift+P), run **Grain: Install into VS Code**,
confirm, and reload the window.

**When Grain updates,** it shows a notice once, with a **What's New** button. Quit VS Code
(⌘Q, or File > Exit on Windows and Linux) and open it again: windows that stay open keep
showing the previous version.

To uninstall, run **Grain: Remove from VS Code and Restore Original Files**, then uninstall
the extension as usual.

### Building from source

To build the `.vsix` package file yourself, you need Node.js 22 or later:

```sh
git clone https://github.com/TracyyT/grain-vscode.git
cd grain-vscode
npm install
npm run package:vscode
code --install-extension packages/vscode/grain-3d-0.1.0.vsix
```

You can also install the file from VS Code: open the Extensions view, click **…**, and choose
**Install from VSIX…**. Then run **Grain: Install into VS Code** as above.

## Commands

All commands are under **Grain** in the Command Palette.

| Command | What it does |
|---|---|
| Install into VS Code… | Asks for consent, backs up the original file and adds Grain |
| Remove from VS Code and Restore Original Files | Restores the original file and deletes Grain's files from VS Code |
| Pause / Resume Animation | Stops or restarts the motion (does not change your settings) |
| Hide / Show Flower | Hides or shows the flower (does not change your settings) |
| Show Status | Shows whether Grain is installed and working |
| Open Settings | Opens the Grain Settings panel beside your editor |

## Settings

Run **Grain: Open Settings** to open the Grain Settings panel next to your editor. It has
sliders, switches and color pickers, and the flower in your editor changes as you move them.
Each change is saved to your VS Code settings, so it is kept and works in every window.

![The Grain Settings panel beside an editor with the rose behind the code](docs/settings-panel.png)

- **Selected object** at the top chooses what Grain draws.
- **↺** next to a setting puts it back to its default; **Reset all…** does this for every setting.
- A small sketch under the size and position sliders shows where the flower sits.
- **Open in VS Code Settings** shows the same settings in VS Code's own Settings screen
  (search for "grain"). Changes apply right away in either place, without a reload.

| Section | Settings |
|---|---|
| Object | Selected object (Rose, Lily, Dandelion, Sunflower, Succulents or Christmas tree) |
| General | Show the object, Pause the animation, Pause while VS Code is in the background |
| Size & Position | Object size, Horizontal position, Vertical position |
| Blooming | Auto-bloom, Cycle length, Most closed, Most open, Full-bloom hold (rose only) |
| Sprinkles | Falling sprinkles, Amount, Size |
| Details | Stem or base (the rose's stem with its sepals and thorns, the succulents' bowl), Leaves, Leaf size, Petal veins, Petal tones, Particles, Particle size |
| Colors | Opacity, Hue, Saturation, Petal / Petal edge / Leaf and stem colors (or match the theme) |
| Motion | One turn every, Direction, Viewing angle, Frame rate |

**Presets**

`grain.preset`, in VS Code's own Settings screen, sets the starting values that the other
settings override:

- **Signature Rose** (default) blooms and closes every 60 seconds and has petal veins, petal
  tones, falling sprinkles, a gently curved stem with thorns, and 135,000 particles.
- **Classic Rose** is a fully open rose that does not bloom, with plain petals and no sprinkles.

## Performance

These figures were measured in VS Code on a Mac with 135,000 particles at 20 frames per second:

- About 0.15 ms of JavaScript per frame. The blooming and growing motions are computed on the GPU.
- The sunflower and the succulents take about 130 ms each to build, the lily about 90 ms, the dandelion about 45 ms and the Christmas tree about 50 ms.
- About 65 ms to build the flower when VS Code starts. The flower appears a moment after
  VS Code starts its extensions, about a second after the window opens.
- About 12% total CPU while animating (renderer and GPU process combined), and close to 0%
  while paused.
- No measurable change in typing latency (key press to screen).
- The animation pauses when the window is unfocused or hidden. It also stays still when
  "reduce motion" is turned on in VS Code or the operating system.

## Project layout

| Folder | Contents |
|---|---|
| `packages/engine` | The particle engine: the rose, lily, dandelion, sunflower, succulents and Christmas tree, blooming and growing, sprinkles, WebGL2 renderer. No VS Code dependency. |
| `packages/vscode` | The VS Code extension, the injected script, the installer and the Marketplace icon (`media/`) |
| `playground` | A browser page for trying every option live (`npm run dev`) |
| `spike/phase0` | The original feasibility experiment |

### Development

```sh
npm test                # unit tests
npm run typecheck
npm run dev             # playground at http://127.0.0.1:5173
npm run build:vscode    # builds packages/vscode/dist
npm run package:vscode  # builds packages/vscode/grain-3d-0.1.0.vsix
```

The scripts in `packages/vscode/e2e` drive a separate, copied VS Code app, never your main
installation. The copy lives in `grain-sandbox` in your temporary folder, or wherever the
`GRAIN_SANDBOX` environment variable points.

## Credits

The rose's shape follows Paul Nylander's
[Rose-Shaped Parametric Surface](https://nylander.wordpress.com/2006/06/21/rose-shaped-parametric-surface/)
(2006), reimplemented independently. See [ACKNOWLEDGMENTS.md](ACKNOWLEDGMENTS.md).

## License

[MIT](LICENSE)
