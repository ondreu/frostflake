# Foundations

## Themes and token architecture

Glacier Light and Dark are the factory themes. The other built-in themes are data only, 17 colors per mode in `packages/ui/src/theme.ts`, from which every role is worked out; their sources and licenses are in `packages/ui/src/themes/SOURCES.md`. Custom themes can supply the same complete semantic token schema, with a light/dark color-scheme declaration and validated values. They must not require component CSS changes. Light and dark each keep their own theme ID (user, December 22); a theme with one mode is offered only there. Use independent density, motion, and font settings. Appearance settings contain theme selection; no toggle in the normal shell. Follow system preferences until the user chooses otherwise.

`packages/ui/src/tokens.css` is the canonical entry point, importing `themes/glacier-light.css` and `themes/glacier-dark.css`. `themes/contract.json` records required color roles. Theme colors are separate from brand colors, geometry, typography, motion and density. New components use `--color-*` only. Existing short names are migration aliases; in light mode `--accent` stays a dark accessible legacy ink because old CSS uses it for both text and fills. Migrate fill uses to `--color-accent` with `--color-on-accent`; focus uses `--color-focus`, links use `--color-accent-ink`. Do not remove aliases until all callers are migrated. Avoid raw hex/RGB in UI components except approved brand art and explicitly user-defined document/graph/canvas colors.

Canvas, deep canvas, surface 1–4 distinguish layers. Use accent only for primary action, selection, links, focus and meaningful status; use the appropriate fill/ink pair, not a single color everywhere. Green means success; red means danger; amber means attention. Offline and encryption are neutral. Surface borders can be quiet; required control boundaries use the stronger border. User content may use additional colors; maintain readable foregrounds. Syntax highlighting has theme-aware roles. See ACCESSIBILITY for contrast restrictions.

## Typography

Inter for UI and editor by default; JetBrains Mono for code, technical identifiers, optional paths and revisions. Use the existing locally distributed SIL OFL fonts, no CDN. UI and editor font family and scale are independently configurable. Support system scaling and text expansion without clipping, hard-coded text-dependent heights or loss of functionality. Respect international input, selection and IME. Default line heights: UI 1.45, editor 1.7.

| Role | Default CSS size | Weight |
| --- | --- | --- |
| Page title | 28px | 650 |
| Section heading | 20px | 600 |
| Subheading | 16px | 600 |
| Editor body | 15px | 400 |
| UI | 13px | 400–500 |
| Metadata | 12px | 400 |
| Compact label | 11px | 550 |
| Code / technical | 12–14px | 400 |

These are defaults, not maximum sizes. Use semantic roles and relative sizing; let controls grow with text. Editor heading hierarchy remains distinct from UI. Do not shrink labels to fit a broken layout. Use ellipsis only with an accessible way to recover the full text.

## Spacing, radii, elevation

Use 0, 2, 4, 8, 12, 16, 20, 24, 32, 40, 48, 64px. Small optical adjustments are allowed. Prefer gentle padding and rounded shapes. Shell outer inset and inter-panel gap: 8px. Resize grips live in the gap and reveal a 3px accent indicator on hover/focus. Their hit area does not reduce available panel content.

In CSS every padding, margin and gap is a `--space-*` token (`packages/ui/tests/spacing.test.ts` fails on a pixel number of its own). Things of one kind take their padding from the token of that kind, so they cannot drift apart:

| Token | Value | For |
| --- | --- | --- |
| `--pad-menu` | 4px | around the entries of a menu or a popover list |
| `--pad-item` | 4px, `--control-pad` | one entry of a menu; its height is `--control-height` |
| `--pad-notice` | 8px 12px | banners, warnings, short results |
| `--pad-tile` | 12px | small cards: a task, a capture, a board card |
| `--pad-card` | 16px | cards of settings and Hearth |
| `--pad-dialog` | 20px, 16px on a phone | dialogs and sheets |
| `--seg-height` | `--control-height` less the 2px rim | buttons in a segmented control, so the control is as tall as a button |

An icon and its text share one centre line, icons in one bar share one line, and a checkbox stands 8px before its label. Views that fill the panel with cards (a database, the graph) keep `--panel-gap` around and between them; a canvas and a drawing touch the edges under one 48px title bar. `node scripts/web_spacing_probe.mjs [--shots DIR]` checks all this on every screen, desktop and phone, in both densities.

| Radius | Use |
| --- | --- |
| 0px | inner table cells and dividers, blockquotes, grid cells |
| 6px | tags, small details, shortcut labels |
| 8px | outer Markdown table outline, without rounded individual cells |
| 9px | navigation rows, input fields, smaller controls |
| 12px | cards when necessary, popovers |
| 18px | floating workspace panels, dialogs |
| 999px | buttons, document tabs, grouped toolbars, short filled controls |

Four elevation levels: canvas (none), panel (subtle), popover (stronger), blocking dialog (highest). Use spacing and surface differences first; no excessive nested cards, gratuitous shadows, glass effects, gradients or neon. Settings and major views occupy the workspace rather than a modal. Reserve modal layers for actions that truly require interruption.

## Density

Ship Comfortable (default, 38px row / 36px control minimum) and Compact (28px row / 32px control minimum) during the UI pass. Use separate density variables; avoid shrinking type to achieve compactness. Touch layouts keep 44px minimum preferred targets, 48px where space allows, independent of desktop density. Visible icons can be smaller. Layout adapts to text scaling.

## Iconography

Lucide, through a shared semantic Icon registry, outline SVG, 24x24 viewBox, 1.75 stroke, rounded caps and joins, currentColor. Default 16px; inline 12, action 20, mobile 24, large 32. Keep touch and pointer hit areas larger than the glyph. No unrelated or approximate substitute icon. If a semantically correct Lucide glyph does not exist, create a matching SVG in the shared registry. Never mix arbitrary icon families. Use icon plus label for unfamiliar or important actions; icon-only for familiar actions with accessible name and tooltip. No fixed branding in function icons. Custom slash-menu previews are illustrations, not navigation glyphs.

## Motion

| Token | Duration | Use |
| --- | --- | --- |
| Instant | 0ms | input, value changes, tab content replacement |
| Fast | 100ms | hover, press, color |
| Normal | 180ms | menus, ordinary transitions |
| Slow | 240ms | sidebar and context collapse, AI dock expansion |
| Page | 300ms | mobile page transition |
| Caret | 100ms | optional smooth visual text caret |

Easing: cubic-bezier(.2,.8,.2,1). Animate panel composition smoothly; no sudden content jump at animation end. Manual resize directly follows the pointer, not a delayed animation. Transitions are interruptible; no artificial wait or bounce. No constant decoration in the normal editor; very subtle optional Glacier snowfall is allowed in the graph and Quick access, as well as welcome. Pause off-screen and under reduced motion. Menu fade + small displacement; dock height + fade; tab content immediate; task check and toast subtle; theme color transition only. Respect system reduced motion or explicit in-app reduction (either disables nonessential animation). Smooth caret: optional independent editor setting, visual position only; input and native selection remain immediate, fall back during IME, composition, selections, unsupported geometry, and reduced motion. Verify in real Tiptap and platform inputs before shipping. Loader sizes 20 inline, 36 standard, 56 workspace. Show real progress when known; otherwise an indeterminate indicator with meaningful status, not fake percentages. Keep the workspace usable during background operations whenever safe.

Nothing jumps. When something is added, removed or moved, what stays glides to its new place: lists and cards with `glideList` (`packages/ui/src/motion.ts`), the canvas with `canvas-glide.ts`, the graph by its camera, and what opens with the shared rules in `motion.css`. The new state is in place first and only the picture catches up, so input never waits. `scripts/web_motion_probe.mjs` reads the places frame by frame.
