# Layout and product patterns

## Desktop / web workspace

Four floating panels in three columns: sidebar, central workspace with document tabs, context and separate AI dock below context. 8px gap and shell inset, 18px radii, quiet surfaces. Native desktop custom draggable title strip with system window controls; no application name. Web does not imitate native window controls. Sidebar defaults around 270px and context 300px; widths and AI height resizable and retained per device. Collapsed rails remain visible (suggested 64px left / 48px right); click their empty area or explicit expand control to restore, specific icons open their action. Right rail also collapses AI, AI icon restores it. Panels are independently collapsible except workspace; a discoverable exit from focus/fullscreen restores the layout. Drag is direct, programmatic collapse smoothly reflows the whole layout. Persist explicit user sizes; temporary responsive collapse must not overwrite those choices. Derive breakpoints from minimum usable widths, not device type; context yields first, then navigation, then single-screen mode. No horizontal overflow of shell chrome.

Tabs represent notes, canvases, bases, graph, tasks, search, settings, AI. Ctrl-click note or graph node opens second editor in right panel on desktop, preserving main view. Search icon opens full search tab with folder/tag/type/property/date/text/semantic filters (review wins over older search box); retain a separate command palette. Theme and Daily editor/outliner settings are in Settings only. Sidebar: vault dropdown, New object with type arrow, Inbox, Tasks, Daily, Pinned, Files/Tags/Objects, Graph, Settings. The right panel is an inspector for the current view (see [side-panel.md](side-panel.md)): note properties, outline, backlinks with surrounding context, links, similar notes, info, and a second editor (peek). Comments stay in the document margin. AI dock is a neutral placeholder now, not a hardcoded named assistant; chat also opens as workspace tab. Advanced protocol/config is under settings.

## Content widths

Readable document max width default 72ch (proposed initial token; user can choose readable/full per vault and a secondary toolbar toggle). Comfortable editor padding, reduced on narrow windows; images and diagrams follow document width. Full width still provides gentle text margins. Application views ignore document line-width settings. Graph, Canvas, Excalidraw and full-screen Grid: **0px outer content padding**, clipped only at rounded panel boundary; their toolbar may float over canvas, not eat a surrounding gutter. Grid can occupy entire window with no shell padding and clear exit. Bases 0–8px by view, Kanban 8px, Settings 16–24px. Internal control spacing remains; safe areas and overlays must not cover data or controls. Graph uses solid wikilink edges and semantic edges with score-based opacity up to 70%; accessible alternative for graph relationships. Keep canvas and drawing interactions usable with keyboard/touch.

## Settings and context changes

Settings replaces the central and, where useful, right workspace; keep left navigation visible. Categories and content in the workspace, not a modal or stack of cards. On close return to prior view with state preserved. On mobile nested full-screen pages with Back. Prefer workspace for major activities, Context for contextual information, popover for local choices, dialogs for consequential interruptions only.

## Phone and narrow layout

Not a shrunk desktop: one hand, one screen at a time (`docs/ui-spec.md` "Mobile"). Bottom dock Home/Explorer/add/Tasks/Daily (icons + labels); Inbox, AI and Graph are tiles on Home. A note opens full-screen with a bottom bar (Back, AI or Search, add, Links, More); no split editor. Every menu, properties, links, capture and the AI over a note is a bottom sheet (`phone-sheet.tsx`): handle, swipe, tap outside, Escape and Android's back all close it. New sheets use `PhoneSheet`/`SheetMenu`, or `usePhoneLayer` for a surface of their own, so back works. Formatting toolbar on the keyboard with compact, half-open, full-open states; explicit tap affordance as well as gesture. Graph, Canvas, Grid and AI full screen. Settings category list → nested page. Respect safe areas, OS keyboard/visual viewport (`--keyboard-inset`), back navigation, touch targets, text expansion and reduced motion; no hover-only action. Touch and keyboard interactions must reach the same features. Keep real device-specific settings when using responsive web layout.

## Persist workspace

Per-device and per-vault: open tabs and active tab, sidebar/context widths and collapse, AI dock size, scroll position, caret/selection where safe, view/filter/search draft, graph/canvas pan and zoom, settings page and last workspace. Preserve across switching views, opening Settings, changing vaults, and restart when applicable. Distinguish user content (vault) from transient UI preferences (device). No sensitive note or query data in telemetry; keep local state scoped. Persist meaningful state without overwriting explicit choices on temporary narrow resize; fall back gracefully when an object no longer exists.

## Welcome and vault flow

See BRAND. Three equal choices: Create a vault (default ready-to-use Frostflake vault), Open a folder (external Markdown/Obsidian vault), Join a synced vault. Actual creation, read-only consent, convention detection, templates and join flow follow UI review and spec. Welcome branding is separate from the day-to-day shell. Use short clear labels; no technical setup for a default vault. Initial sample notes demonstrate basics by example, not mandatory tutorial. External editing requires explicit confirmation, no implicit writes. Keep controls accessible immediately, irrespective of animation.

## Final review refinements

- Sidebar Files, Tags and Objects are functional separate modes; pin top-level controls and footer, scroll only the explorer content. Search icon sits beside New object; Canvas, drawings and Bases are files, not fixed navigation actions. New object opens a compact single-column type menu.
- New tab / no tabs: one home button beside Search — Hearth by default, Quick access when chosen in Settings — plus search and recent notes; no duplicate home shortcut. Never create a file until requested. Subtle Hexafold and optional slow Glacier snowfall.
- Graph: RAG similarity 30–100% maps linearly to 0–70% edge opacity; below 30% invisible. Solid wikilinks stay distinct. Click a node to open the second editor; preserve pan/zoom.
- Tasks: desktop List, Board and complete Eisenhower Matrix (urgent/not urgent × important/not important); phone List only. Native inline task metadata.
- AI dock: visible horizontal resize affordance in the 8px gap; keyboard and pointer resizing; retain height per device. Full chat can open as a tab.
- Phone: a Properties chip directly below the note title opens the editable frontmatter in a bottom sheet. Bases open from files and object types with native table/cards/board, horizontal scrolling as necessary. Three-stage bottom toolbars remain in visual workspaces, safe-area aware. The dock's Home shows Quick access or Hearth, chosen in Home's More menu.
- Editor's source, width and history belong in secondary toolbar options, not prominent header chrome.
