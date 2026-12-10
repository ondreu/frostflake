# Frostflake UI drafts

The author-approved revision 3 design kit in `docs/design/README.md` governs visual design; the December 10 UI review governs behavior. The old draft is historical. Use shared semantic Glacier tokens, 8px gaps, both density modes, and inspect actual desktop and phone screens in both themes before merging. Use stable i18n keys with English defaults; translate other locales before release, preferably through a low-cost subagent.

Three static, clickable prototypes for the Frostflake shell: a desktop app, a
mobile app, and a component sheet. They are design artifacts only — no
application code, no backend, and synthetic notes.

The shared language is the final Frostflake palette: grey canvas, dirty-white
panels, one icy-blue accent, rounded separate panels with gaps instead of
border lines, and light and dark themes.

## Desktop — `desktop.html`

A four-panel shell: top bar, sidebar, document, and context.

- Drag the gap on either side of a panel to resize it; the sidebar collapses
  to a rail and the context panel collapses to the right rail.
- The AI chat is a separate right-column panel. It slides open, resizes with
  the context panel, and collapses with it into the rail.
- The note editor has the full toolbar, task query block, and New task button.
- Sidebar explorer: Files, Tags, Objects, Inbox, Tasks, Daily; Graph opens
  from the explorer.
- Views: note, graph, canvas, tasks (list / board / matrix), daily (editor /
  outliner), inbox (base), grid, settings.
- Settings: Appearance, Daily notes, Vault, Sync & devices, Agents, and
  keyboard; the sync panel includes the device graph.
- Command palette: ⌘K.

## Mobile — `mobile.html`

One app with a bottom dock: Home / Inbox / Tasks / Daily / Agent.

- **Home** — explorer with Files / Tags / Objects matching the desktop
  explorer, a small Graph pill beside the mode switch, Canvas as a normal
  file row (`Grid stability.canvas`), sync pill and Settings gear.
- **Inbox** — capture base with its own new-note button.
- **Tasks** — List, Board, and Matrix views.
- **Daily** — Editor / Outliner; the note panel fills the available screen.
- **Editor** — floating top pill and a bottom toolbar with two states:
  compact important tools by default; swipe up for all tools.
- **Graph / Canvas** — full-screen views opened from Home. Graph mirrors the
  desktop mesh; Canvas has a moving dot grid, edge labels, draggable cards,
  side ports, port-to-port connections, and a bottom tool bar.
- **Settings** — category index (Appearance, Daily notes, Sync & devices, AI,
  About); each category opens its own nested page.
- **AI** — full-screen sheet with scopes, conversation, quick actions, and
  input; no tool grid, Hermes selects tools itself.

Query state for screenshots: `?theme=dark` and
`?state=home|inbox|tasks|daily|editor|graph|canvas|settings|ai`.
Settings categories accept `&cat=appearance|daily|sync|ai|about`.

## Components — `components.html`

The final component vocabulary: theme tokens, buttons, inputs, AI dock and
rail, canvas ports, graph and sync, task query block, Kanban and Eisenhower
matrix, Daily / Inbox, and the grid ribbon. The theme toggle in the top right
flips light and dark.

## Run

Fonts are local (Inter and JetBrains Mono, SIL OFL; see `fonts/`), so the
prototypes work offline.

```sh
python3 -m http.server 8000 --directory docs/ui-first-draft
```

Open `http://localhost:8000/desktop.html`,
`http://localhost:8000/mobile.html`, or
`http://localhost:8000/components.html`. Add `?theme=dark` to the mobile or
component URL to start in dark.

## Shared tokens

| Token | Value |
| --- | --- |
| Canvas | `#EAE8E3` |
| Panel | `#FAF9F6` |
| Ink / muted | `#1A1D22` / `#707783` |
| Accent / accent ink | `#6E9DCB` / `#2F618F` |
| Accent strong | `#3F739F` |
| Good / destructive | `#5D8C77` / `#A4606C` |
| Dark canvas / panel | `#080A0D` / `#12151A` |
| Dark accent | `#8AB8E8` |
| Panel / card / control radius | 18 / 12 / 9 px |
| UI type | Inter |
| Paths and revisions | JetBrains Mono |

## Scope

These are visual prototypes. Interactions are mocked in HTML/CSS/JS and the
notes are synthetic. First-run setup, the full sync/conflict flow, MCP
activity, and loading/error states are still outside the mock.
