# Changelog

## 0.5.3

- A new logo.

## 0.5.2

- The README shows all six plants, and the settings section shows choosing between them.
- "Hide / Show Flower" is now **Hide / Show Object**, and Grain's messages say "plant" in
  place of "flower".
- After installing, Grain says that VS Code's "appears to be corrupt" warning is expected and
  harmless. The README explains why and how to turn the warning off.

## 0.5.1

- After an update, Grain says so once, with a **What's New** button, and asks you to quit and
  reopen VS Code, since open windows keep showing the previous version until then.

## 0.5.0

- New: a bowl of succulents, with rosettes, a striped haworthia, a round cactus in flower and
  strings of pearls trailing over the rim.
- Settings: choose what Grain draws under **Selected object**, now at the top. The other options
  of the old Flower section are under **Details**. Your saved settings still apply.
- Settings: the Signature Rose and Classic Rose buttons are gone from the panel. The choice is
  still in VS Code's Settings as `grain.preset`. **Reset all** now resets it too.

## 0.4.0

- A new flower: a sunflower, with a large golden head whose florets spiral as in a real one, a
  smaller head facing the other way and broad heart-shaped leaves. It is golden on every theme
  unless you set a hue or petal color.

## 0.3.1

- Fixed: after an update, a window still running the previous version could switch the flower
  back to the rose. The newest version now wins, and Grain asks for a reload after an update.

## 0.3.0

- A Christmas tree: stacked layers of pine with snow along their rims, gold garland draped
  around each layer, red and gold baubles, lights and a small star. Like every flower it grows
  from the ground up, holds, withdraws and grows again while it turns; the decorations rise with
  the layers they hang on.

## 0.2.0

- A new flower: a dandelion clock, with a globe of seeds, a small young globe on a second stem
  and a rosette of toothed leaves. Its sprinkles drift down slowly, like seeds.
- Every flower now grows: the rose, like the lily and the dandelion, rises from the ground,
  holds in full flower, withdraws and grows again while it turns. The rose can still bloom
  as well.

## 0.1.0

First release, as a preview.

- A slowly turning 3D rose drawn in fine particles behind the code, in soft colors that match
  your theme. It can bloom from a bud and back, with fine petal veins and falling sprinkles.
- A second flower: a lily that grows up from the ground, holds in flower, withdraws and grows
  again while it turns.
- Grain Settings panel, with presets (Signature Rose, Classic Rose) and every setting in one
  place. All settings apply right away, without a reload.
- Installs into VS Code only after you confirm, keeps a backup, and removes itself cleanly with
  **Grain: Remove from VS Code and Restore Original Files**.
- Explains when an installation can't be changed (system-wide, Snap, Flatpak, read-only),
  without asking for administrator rights.
