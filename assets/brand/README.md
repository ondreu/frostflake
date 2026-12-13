# Frostflake brand kit

Hexafold mark by the user (December 9, 2026), revision 07D with the lighter
ice tone `#C9E6F0`.

- `frostflake.svg`: the master, 128×128, transparent. Every colour icon is
  exported from it.
- `frostflake-symbolic.svg`: 16×16 monochrome silhouette for symbolic icon
  themes (Linux `hicolor/symbolic/apps`) and the Android 13 themed icon. Two
  zero-area subpaths from the export were removed. Not yet checked in GNOME
  App Icon Preview.
- `preview.png`: the mark on light and dark backgrounds.

Flamefold identifies Hearth. `flamefold.svg` is the supplied color master and
`flamefold-symbolic.svg` is the monochrome navigation mark. Use Hexafold
for application and launcher branding.

Where the Hexafold exports live:

| Target | Files |
| --- | --- |
| Desktop (Tauri) | `apps/desktop/src-tauri/icons/`: `icon.png` (512), `32x32.png`, `64x64.png`, `128x128.png`, `128x128@2x.png`, `icon.ico` (7 sizes) |
| Android | `apps/desktop/src-tauri/icons/android/`: legacy and round launcher PNGs, and an adaptive icon whose foreground keeps the mark inside the 66 dp safe zone on `#1F242C`; `scripts/android_smoke.sh` copies them into the generated project |
| Web | `apps/web/public/`: `favicon.svg`, `icon-192.png`, `icon-512.png`, `icon-maskable-512.png` (on `#1F242C`, inside the 80% safe circle), `apple-touch-icon.png` (180), `manifest.webmanifest` |

The adaptive foreground, maskable, and apple-touch exports were rendered from
the master SVG in Chromium by the coding session; the other PNGs and the ICO
come from the user's kit. Open: a simplified 16 and 24 px variant (two tones,
pixel-aligned) for the favicon and taskbar, and the Android 13 monochrome
layer from the symbolic icon.
