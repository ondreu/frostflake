# UI first draft

Four static, clickable pages for the Rust PKM shell: a desktop shell, an
Android layout, a component sheet, and the planned views. They are design
artifacts only — no application code, no backend, and synthetic notes.

The shared language comes from `../ui-brief.md`: grey canvas, dirty-white
panels, one teal accent, rounded separate panels with gaps instead of border
lines, light and dark themes. All four pages use the same tokens; the mobile
theme toggle sits in the home header.

## Desktop — `desktop.html`

A four-panel shell: top bar, sidebar, document, and context.

- Drag the gap on either side of a panel to resize it (sidebar 200–360 px,
  context 240–420 px).
- The top-bar panel icon collapses the sidebar to a 64 px icon rail.
- The context panel closes with its X and reopens from the “Context” pill in the
  document header.
- Formatting lives in pill groups above the document (block type, inline
  format, blocks, Cite / Link).
- The AI panel opens in the right column: Context shrinks to half; with Context
  hidden, the AI panel takes the whole column.
- Settings (⌘, or the gear) covers Appearance, Editor, Vault, Sync, Agents, and
  Keyboard. Appearance has theme, accent swatches, canvas tone, and shadows.
- Command palette: ⌘K. Ask Hermes also opens from the document header.

![Desktop shell](shots/desktop-light.png)

![Desktop with the AI panel](shots/desktop-ai.png)

The same shell in dark:

![Desktop in dark](shots/desktop-dark.png)

## Mobile — `mobile.html`

One app with three states, not three separate screens.

- **Home** — note list, search pill, bottom dock, new-note FAB. The sun/moon
  button next to the avatar switches the theme.
- **Editor** — floating top pill and a bottom formatting toolbar.
- **AI** — a full-screen sheet over the editor: scopes, conversation, quick
  actions, a 2×2 tool grid, and an input. The sheet slides up; the chevron
  returns to the editor.

Tap a note to open the editor, the spark in the toolbar to open AI, the chevron
to go back. The dock's Agent button opens AI over the home screen.

| Home | Editor | AI |
| --- | --- | --- |
| ![Home](shots/mobile-home.png) | ![Editor](shots/mobile-editor.png) | ![AI](shots/mobile-ai.png) |

![Home in dark](shots/mobile-home-dark.png)

## Component sheet — `components.html`

The shared vocabulary, not a screen: tokens, buttons, inputs, lists and tree,
tabs, dialogs and toasts, sync badges, diff view, and empty states. The theme
toggle in the top right flips the whole sheet.

![Component sheet](shots/components.png)

## Planned views — `views.html`

Graph, Tasks, Projects (Bases), and JSON Canvas in one shell. The graph is a
dot map: hover reveals the note and its edges; click opens the note in the
full editor in the right column. The side editor takes roughly a third of the
width and uses the same header, WYSIWYG toolbar, typography, tags, and tasks as
the full note view; there is no raw Markdown editor.

Tasks are aggregated from checkboxes in notes; Projects is a Bases table and
board; Canvas is a JSON Canvas mock with text, file, link, and group cards.

![Graph with the side editor](shots/views-graph.png)

## Run

Fonts are local (Inter and JetBrains Mono, SIL OFL; see `fonts/`), so the
prototypes work offline.

```sh
python3 -m http.server 8000 --directory docs/ui-first-draft
```

Open `http://localhost:8000/desktop.html`,
`http://localhost:8000/mobile.html`,
`http://localhost:8000/components.html`, and
`http://localhost:8000/views.html`. Add `?theme=dark` to the mobile or
component URL to start in dark; the views page has its own Light/Dark switch in
the sidebar.

## Shared tokens

| Token | Value |
| --- | --- |
| Canvas | `#E8E5DF` |
| Panel | `#FBFAF7` |
| Ink / muted | `#211F1B` / `#6E6961` |
| Accent / accent ink | `#127A72` / `#0C5B55` |
| Destructive / diff | clay `#A4606C`, moss `#5C7A4A` |
| Dark canvas / panel | `#17181A` / `#232529` |
| Dark accent | `#5CC2B4` |
| Panel / card / pill radius | 18 / 12 / 999 px |
| UI type | Inter |
| Paths and revisions | JetBrains Mono |

## Scope

This is a first draft. The desktop shell, component sheet, and views page have
light and dark themes; the mobile app switches between them from the home
header. The sheet covers buttons, inputs, lists/tree, tabs, dialogs/toasts, sync
status, diff, and empty states. The views page covers the planned graph, tasks,
Bases, and JSON Canvas surfaces; its interactions are visual only.

Still missing against the UI brief: first-run and vault setup, the full
sync/conflict flow, MCP activity screens, and loading/error states in context.
Components are indicative, not final.
