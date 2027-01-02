# Hearth handoff

The supplied Hearth mockups and interaction specification establish the visual and layout direction. This page reconciles that direction with the Frostflake implementation. The attached `hearth-design-handoff.zip` contains the reference renderer, overview, and 20 screenshots. They are design references. Production verification belongs in [COVERAGE](COVERAGE.md). The [artifact contract](artifacts.md#home-page) governs storage, sync and trust.

## Workspace and visual direction

Hearth warms only the workspace inside the existing Glacier shell. Keep existing panel chrome, commands, shortcuts and responsive collapse. The home preference offers Hearth or Quick access, with separate desktop and phone choices. New Frostflake vaults default to Hearth in a window; the phone starts on Quick access until Hearth is chosen there (user, December 22, 2026). Preserve existing workspace restoration and user choices. Quick access remains available and does not mount Hearth cards. Keep the existing new-tab and no-tab Quick access behavior.

Use the supplied [Flamefold master](../../assets/brand/flamefold.svg) and [symbolic mark](../../assets/brand/flamefold-symbolic.svg). Flamefold identifies the feature. Hexafold remains the application mark. Use Inter, a 24 px / 650 populated heading and a 28 px / 650 empty heading. The marks are 32 px and roughly 88 px respectively. Check the mark at 16, 24 and 32 px.

| Scoped Glacier role | Dark | Light |
| --- | --- | --- |
| Canvas | `--color-canvas` | `#E8E4DE` |
| Artifact surface | `#292E2E` | `#FFFAF2` |
| Decorative border | `#50443A` | `#BCAE9E` |
| Strong input boundary | `#96806B` | `#887464` |
| Primary ink | `#EEE6DB` | `#30261E` |
| Muted ink | `#C0B5A7` | `#665244` |
| Ember accent | `#FFB36B` | `#94451E` |
| On ember | `#211810` | `#FFFAF2` |
| Ambient tint reference | `#D3753638` | `#E3A15C17` |

Use shared semantic fallbacks for other themes and for focus, interaction and status roles. Check composed contrast after applying light and hover layers. Clip the warm radial light to Hearth and anchor it at the mark. Use sparse, slow embers rising upward with a much less luminous light mode. Reduced motion stops the decoration: motes stay visible as a static warm glow at fixed, spread positions, with no animation. Turning ambient effects off removes the particles and glow. Keep effects behind all controls and pause off-screen work. On a desktop the fire is bigger (user, December 25, 2026): a light around the flame that breathes, a wide warm air, a glow along the lower edge and 36 embers; the phone keeps its ten and its quiet light. While the page is hidden, its window is not the active one, or nothing was touched for a minute, the embers burn down and every animation stops; the light stays (`hearth-rest.ts`).

## Layout and interactions

- With cards, keep the mark, Hearth title, compact search and trailing settings control in a fixed header. Use 32 px top, 24 px horizontal and 28 px bottom padding on desktop. The search caps at 320 px and uses 32 px compact or 36 px comfortable height. Phone puts title, settings and More on one row and the tiles (Inbox, AI, Graph) above the cards; its search is the "Find a note" field above the dock, and the settings open as a bottom sheet. The canvas, light and embers run to the bottom edge; the search field and the dock float on them without a band of their own, and cards fade out just above the field (user, December 22, 2026). 16 px horizontal padding and 44–48 px targets.
- At zero cards, center the large mark, title and search, preserving the top-right settings anchor. "Start with four cards" and "Choose cards" sit below the search (December 22, 2026); Settings offers the same later. "No thanks" takes this offer away for good, with Undo (user, December 25, 2026): the layout keeps `starterOffer: false`, so it holds on every device of the vault; for a vault Hearth may not write to, the device remembers it. Preserve focus when the first card is added or the last is removed.
- Use Quick access search, recents and commands, including the actual configured shortcut and the existing Deep search destination. Anchor bounded results to the field without changing dashboard geometry; the window is up to 720 by 640 px, as a passage needs room (user, December 23, 2026). Handle empty, loading, no matches and failure, plus pointer, keyboard, touch and IME behavior.
- Project the saved layout into a 12-column wide or 8-column medium grid using the workspace's actual width. Phone is one independently ordered scrolling column. Cards use 8 px gaps, 16 px radius (20 px on the phone) and 16 px padding. Default desktop geometry is a two-by-two grid.
- Fixed is the desktop default. When insufficient space would hide a card, allow temporary vertical scrolling without persisting projected geometry. Explicit Scrollable mode permits vertical growth and keeps the header fixed. Preserve cards when switching modes and offer rearrangement when the fixed layout overflows.
- Settings contains Add a card, Edit layout, Scrollable dashboard, Ambient effects and Restore default layout. Show handles only while editing; a mouse can also take the card itself. See [Arranging](#arranging-december-25-2026). Phone reorders without resize. New cards append to phone order. Removing a card leaves its referenced note and any saved library definition intact. Preview and confirm a default restore that affects custom cards and preserve their recoverable source and state.
- Card menus expose applicable source edit, configure, export, copy to note, copy to another vault, permissions, Save to My cards and Remove. Use the existing permission and preview paths. Display public sharing as Planned. On the phone the menu is a bottom sheet that Back closes; on the desktop it opens towards the side with room.
- Messages (added, removed, restored, a card's own Undo) share one bar at the bottom that leaves after ten seconds unless it is hovered or focused. A failed restore keeps its dialog and shows the reason.

### Arranging (December 25, 2026)

- **The others move aside** while a card is held, before it is let go. The way with the least growth of the dashboard wins, then the shortest: cards close up or make room in a column, or two cards change places. Everything is worked out from where the cards stood at the start, so going back undoes it on the way.
- **The drop place** is a filled frame, in sight as long as a card is held. It is where the card lands: the nearest place that works, also when the pointer is between two. On a fixed dashboard without room below, a message names Scrollable dashboard.
- **Leaving changes nothing.** Escape, a cancelled touch, another window, a change of Hearth from elsewhere, and letting go well outside Hearth bring every card back; nothing is written before the drop. One drop is one write of the layout, with Undo.
- **Resizing** follows the hand and shows the size it will have; 3 columns by 3 rows is the least.
- **Keyboard:** the arrows on a handle go to the next place or size that works, Enter or going on to something else keeps it, Escape takes it back. The message bar says where the card is.
- **Phone:** the handle drags a card up or down the column, which scrolls at its ends; the arrows stay. Cards are cut short while they are put in order.
- `hearth-grid.ts` holds the rules (`placeCard`, `stepCard`, `layoutWithPlaces`), `hearth-arrange.tsx` the pointer and the keys. The saved format is the same, and opening an older layout writes nothing.

## Default cards and library

Seed a new Frostflake vault once. An intentionally empty dashboard stays empty. Each starter is an independent artifact.

| Starter | Behavior |
| --- | --- |
| Tasks | Open tasks across the vault, including undated, in All by default. Today includes overdue work; Upcoming and Finished are separate views, on local due dates. Toggle through the existing task plan and offer Undo. |
| Notes | Recent uses actual note opens. Frequent is planned to rank opens in a rolling 30-day window, breaking ties by recency. Keep raw history local and exclude unavailable notes. |
| Quick capture | One input into the existing Inbox model. Keep the draft on failure or read-only refusal. Clear only when a revision-checked write succeeds. |
| Daily note | Preview today's configured note. Open it or offer explicit creation if absent. Refresh on local date rollover or resume. A selected-note card remains a separate template. |

### Built-in cards (December 22, 2026)

Under Add a card, thirteen tiles under Everyday and five pictures above them (below); Month, List, Focus timer and Clock came on December 25, 2026 (user). Each does one thing, loads by itself and keeps its size when it reloads.

| Card (template id) | Shows | A press can |
| --- | --- | --- |
| Tasks (`tasks`) | Up to eight tasks with due day and note; All, Today (with overdue), Upcoming, Finished | complete or reopen a task, open its note, open Tasks |
| Daily note (`daily-note`) | The date and the first lines of today's note | open or create today's note, add one line to it |
| Quick capture (`quick-capture`) | One field | save a note to Inbox |
| Notes (`notes`) | Opened last, opened most | open a note |
| This week (`upcoming`) | Seven days with marks for daily notes and due tasks, and the chosen day's list | move between weeks, complete a task, open a note |
| Habits (`habit`, `habit-csv`) | Seven days and the streak of up to seven habits the person names | tick a day |
| Pinned notes (`pinned-notes`) | Pinned notes in their order | open a note |
| Note (`selected-note`) | The first lines of one note, picked from a searchable list | open the note |
| Look back (`resurface`) | The daily note from a year, month or week ago, then older notes in an order that changes daily | open the note, show another |
| Month (`month`) | One month from Monday, marks for daily notes and due tasks, and the chosen day's list | move between months, complete a task, open a note |
| List (`list`) | The open checkboxes of one chosen note, the ticked ones on request | tick, add an entry at the note's end, open the note |
| Focus timer (`timer`) | 25 minutes of work, 5 of break, sessions finished today | start, pause, resume, stop |
| Clock (`clock`) | Time, date, ISO week, up to three other cities | add or remove a city |

**Pictures (user, January 2, 2027).** Cards to look at, with a little to do.

| Card (template id) | Shows | A press can |
| --- | --- | --- |
| Snowflake (`snowflake`) | The day's own crystal. Each finished task adds branches in the accent (up to six), a daily note the star inside; the last seven days stand below | look at an earlier day, open its daily note |
| Valley (`valley`) | A winter village. Sun and moon follow the clock, the season and the real phase, as a mood and no almanac. Each lit window is a task due today or before, seven at most | read a task, complete it, open its note |
| Constellation (`constellation`) | Up to 40 pinned, last and most opened notes as stars, the links between them as lines; the same notes give the same sky | show the links of one note, open it |
| Snow globe (`snow-globe`) | Snow that settles over an old note, as Look back finds it | shake it, open the note |
| Breathe (`breathe`) | A flower that opens for 4 seconds and closes for 6, six times | start, stop |

They are drawn on the card as it is, in mixes of the theme's text, surface and accent; no panel, no colour of their own, and their words are the same row as on other cards (user, January 2, 2027). The accent marks what is the person's: earned branches, lit windows, pinned or chosen stars. Empty vaults get a whole picture and one line that says what will fill it.

What moves is named with `data-motion` from a fixed list and run by the app (`artifact-motion.css`): place, size, turn and opacity alone. It halts out of view and in a hidden window; what goes on and on also halts after a minute without a touch and while another window is used, like the embers. With reduced motion the pictures stand still and Breathe keeps its words and dots. The card's code draws once and waits.

Their sources (`hearth-showcase-sources.ts`) load when the library opens or such a card is on the page; until then the app trusts no card that says it is one of them. Previews in the library run no card.

A link in a task shows the name of the note and opens it (Tasks, This week, Month and List; user, January 2, 2027). The card gets a token that opens that note on a press and reads nothing.

List shows every checkbox of its note. One without the task tag only gets its mark and never shows up in Tasks; one with it is completed like everywhere else. Adding writes to the chosen note alone, also when another note is open, and a new entry carries no tag. Focus timer keeps the moment it ends, so closing Hearth, scrolling away or a restart does not disturb it; it makes no sound and cannot call while Hearth is closed. Focus timer and Clock save their own data in the card's file, only on a press. Cities come from the device's time zones and a short list of other names; nothing is looked up on the network.

This week replaces Upcoming dates, which read dates only from the twelve notes opened last and so missed most of a vault. Habits asks for the names first and says what a tick writes: a property at the top of that day's note, or a row in a new `Attachments/habits.csv`. Its query covers 90 days.

**Rules for a built-in card.**

- It reads without a question and writes only after a press or Enter in the card. Opening Hearth, refreshing, scrolling and coming back never write to a note. Every write shows a message with Undo. When a card creates today's daily note, that note stays; Undo takes back the line or the property.
- Its access is a fixed list per card (`hearth-builtin-access.ts`) and holds only while the code is byte for byte what the app ships and the card may run on this device. A Habits card is checked by generating it again from its own setup. Any other code, from an import, sync, an agent or Edit source, starts inert behind Run and asks for each kind of access once; after a no it asks again only when the person presses something in it.
- An untouched built-in card from an earlier version shows the current version. That happens in memory; the saved file is not rewritten and an edited card is never replaced.
- It names its parts with `data-ui` (list, row, check, chip, primary, field and so on). `artifact-dom.tsx` holds the allowlist and `hearth-cards.css` draws them with semantic tokens, so a card follows theme, density and phone sizes without CSS of its own.
- Hearth asks open cards to read again after a change in the vault, on return to the app and at midnight, with a `refresh` event on the document. Unsent text is kept for the session.

My cards uses independently reusable definitions. Re-add creates a new instance and defaults to clean state. Restoring a saved state snapshot is explicit and grants never travel. Cross-vault personal history and library retention are open policy details. Explicit export/copy stays in scope through the normal permission and review paths.

Import accepts local supported HTML or self-contained exports, validates them and previews metadata and requested access before creating a new instance. Library previews never execute guest code. Newly inserted built-in cards run at once. Synced, imported and agent-produced cards require Run. Use the existing agent entry with the card-making skill only when review and insertion work end to end. Until then, show Create with AI as Planned.

## Implementation order and dependencies

| Slice | Reuse and remaining work |
| --- | --- |
| Shell | Reuse `packages/ui/src/editor.tsx`, `shell.tsx`, `settings.tsx`, `workspace.css` and `switcher.tsx`. The editor restores desktop tabs; the shared settings have no Hearth/Quick access startup preference. Add the preference without replacing restored tabs. Expose a shared search presentation suitable for the anchored results and preserve the existing palette. Use a focused test fixture for previewing shell states. |
| Layout and data | Add a shared, validated layout/operation contract and a bounded host API that addresses cards by ID. The normal artifact path validators in the web and Tauri hosts reject hidden paths. Route this specific directory through dedicated Hearth operations, using core write plans, revision checks and the per-card merge contract. Apply layout operations as user actions. Dashboard overflow is a view projection. |
| Artifacts and library | Reuse `artifact-view.tsx`, the worker and scoped permissions. Preserve visible-path validation and generic MCP isolation. Extend the named bridge where required for Inbox capture and bounded Daily/Note interactions. The current bridge exposes recent note tokens rather than a 30-day history. Add local usage tracking only for the Frequent behavior. Define vault-local catalog and recovery behavior before persisting reusable definitions. |
| Release evidence | Pair the reference states with actual app captures on synthetic vaults. Require green check, web, desktop, docker, windows and supply-chain CI on the exact candidate commit. Record results in `COVERAGE.md`, `docs/verification.md`, `plan.md` and the README. |

Use a session-only Hearth for an external vault before editing consent. Guest state, layout edits and card previews must leave vault files untouched. Run cards near the viewport and stop workers when leaving Hearth. Keep state, trust and failure isolated per card. Preserve content when layout merges, writes fail or card sources disappear. See the archived [Hearth brief](../history/codex-hearth.md) for the original tooling and delivery requirements.

## Acceptance coverage

Pair reference states 01–20 with production captures at 1440×900, 1280×720, 412×915 and 360×800, including light/dark, comfortable/compact and 320 CSS px reflow where applicable. Include populated/empty, Quick access, search, settings, edit mode, both library tabs, import, scrollable and fixed overflow, read-only and untrusted cards. Verify 200% zoom, keyboard/focus, touch and IME, screen reader behavior, composited contrast and reduced motion. Verify separate desktop and phone layout, settings persistence, concurrent add/add and remove/move, reset and recovery, failed writes, permission revocation, per-card watchdog and runtime teardown. Inspect native Linux and physical Android where the interaction depends on the platform.

## Cards that follow an artifact (December 24, 2026)

A card either holds a page of its own (`cards/<id>.html`) or follows an
artifact file of the vault. The layout entry of a following card has
`follows: "<path>.artifact.html"`.

- **What runs.** The file as it is now, read again after every change in the
  vault, with the data saved in the file. The assistant's and MCP's
  `add_home_card` with a path, and the import of an artifact, make a
  following card. The card's own page is kept as a copy for a time when the
  file is gone, and for export.
- **Existing copies** keep running their own page. **Follow an artifact** in
  the card's menu, or `update_home_card` over MCP, links one. What the copy
  saved itself stays in its own page, and the question says so.
- **Permissions** belong to the file, so a card and the same artifact in a tab
  share them, and moving the file asks again. The first Run records what the
  code asks for (`artifact-asks.ts`). A changed page that asks for nothing new
  runs; one that asks for more waits, names what is new, and has **Run the new
  version**. With "ask again when the code changes" on, every change waits.
  Code that reaches the bridge in a way the list cannot read counts as asking
  for something new. Each kind of access is still asked for at its first use.
- **A file that is gone** is said on the card, with **Choose the artifact** and
  **Use the last copy**.
- **Why it stopped.** `artifact-stops.ts` has the one text for each reason; the
  card shows it and the assistant reads the same text. `artifact-runs.ts` keeps
  the version, state, reason and last five errors of each run in memory only.

### What the assistant and an MCP client can do here

| | Assistant in the app | MCP client |
| --- | --- | --- |
| Add a card, let it follow a file, let a copy follow one | yes | yes |
| The page a card runs, the file it follows, a missing file | `read_home` | `list_home_cards` |
| State, version that runs, last errors with their line, why it stopped | `read_home` | no: only the app's window knows it, and writing it into the vault would sync what the user does |
| Try a card in the real sandbox | `try_card` | no: the server has no sandbox and no window; its help says never to claim that a card works and what to ask the user |

`try_card` runs the card's page in the same worker sandbox with the permissions
it has now. Reads that are allowed use the vault; what the user has not been
asked for yet gets made-up data. It presses the page's buttons without the
user's click, so nothing is written and no note opens: each such call is
reported as "Not tried, ask the user to click".

## Implementation status (December 13)

First slice merged from `claude/hearth-ui` (Codex) onto current `main` as
`iris/hearth-ui`. Each item below is judged against the sections above
(Workspace and visual direction, Layout and interactions, Default cards and
library, Acceptance coverage). Done means implemented and exercised on a
synthetic vault in this gate; Partial means present but bounded or missing
one behaviour from the contract; Missing means not implemented.

### Workspace and visual direction

| Item | Status | Note |
| --- | --- | --- |
| Hearth warms only the workspace inside the Glacier shell | Done | Scoped `.hearth` canvas/surface/border/ink/ember roles; panel chrome unchanged. |
| Home preference Hearth/Quick access, separate desktop/phone | Done | `home` in the shared settings for a window, `pkm-phone-home` on the device for the phone (`home-choice.ts`); restored workspace wins. |
| New Frostflake vaults default to Hearth | Done | Device flag set at create (`initializeHearthOnDevice`); editor starts in Hearth. |
| Quick access remains available, does not mount cards | Done | Quick tab/panel renders the switcher only; Hearth screens unmount with the tab. |
| Flamefold master + symbolic marks at 32/~88 px | Partial | Marks wired (32 px header, 88 px empty); 16 px check not exercised. |
| Scoped colour table (dark/light) | Done | Exact canvas/surface/border/boundary/ink/muted/ember/on-ember values. |
| Ambient radial light clipped to Hearth, anchored at the mark | Done | Radial gradient clipped to the workspace, anchored top-left. |
| Sparse upward embers, reduced motion static | Done | 10 motes cross the card in 9-14 s; reduce stops the animation and parks visible motes at fixed spread positions. |
| Ambient effects off removes particles and glow | Done | `hearthAmbient` setting hides `.hearth-light`. |
| Composited contrast check | Partial | Solid pairs checked in preparation; composited hover/light layers unverified. |

### Layout and interactions

| Item | Status | Note |
| --- | --- | --- |
| Fixed header: mark, title, compact search, settings | Done | 32/24/28 px desktop padding; search caps at 320 px, 32 px compact / 36 px comfortable. |
| Phone header rows and 44-48 px targets | Done | Title, settings and More on one row; search above the dock; 44 px minimum targets. |
| Empty state: centered mark/title/search, settings anchor | Done | Centered 88 px mark and 28 px heading; focus preserved on add/remove via React. |
| Quick access search/recents/commands in header | Done | Anchored switcher reuses recents, commands and the one search without reflowing the grid. |
| Actual configured shortcut shown | Done | One definition (`switcher-search.ts`) read by the editor listener and the label; Hearth header shows the same text. |
| Deep search destination from Hearth search | Done | Anchored results footer offers Deep search with the typed query; editor opens the existing view prefilled. |
| Search empty/loading/no-match/failure, keyboard/touch/IME | Done | One clear line per state (`switcherSearchState`); IME composition blocks submit/navigation, Enter after compositionend runs; touch rows are click targets. |
| 12-column wide / 8-column medium projection, phone column | Done | Projection derives medium from wide and repacks collisions without mutating saved rects. |
| 8 px gaps, 12 px radius, ~16 px padding, 2x2 default | Done | CSS grid tokens; default layout is two-by-two on desktop. |
| Fixed default with temporary overflow scroll | Done | Fixed mode scrolls the view without persisting projected geometry. |
| Scrollable mode toggle | Done | Persisted on the layout (`scrollable`); header stays fixed. |
| Edit mode: add/move/resize/remove, handles only while editing | Done | Pointer grips plus keyboard equivalents; handles render only in edit mode. |
| Keyboard equivalents, Escape cancels gesture, Undo | Done | Arrow-key grips, Escape cancels drag, Undo restores the previous layout. |
| Phone reorder without resize; new cards append to phone order | Done | Phone order buttons move entries; adds append with the next phoneOrder. |
| Removing a card leaves referenced note and library definition | Done | Layout CAS only; card file and referenced notes untouched (hearth_safety test). |
| Restore default with confirm, custom cards recoverable | Done | Preview names replaced/added cards; confirm parks layout entry, source and state under a recovery id; Edit layout brings them back. Card files never touched. |
| Card menus: source/configure/export/copy/permissions/save/remove | Done | All present in card actions; configure wires the selected-note path. |
| Public sharing shown as Planned | Done | Disabled Planned entry in the card menu. |

### Default cards and library

| Item | Status | Note |
| --- | --- | --- |
| Seed once; intentionally empty stays empty | Done | Seed plan writes starters once; empty layout is a valid saved state. |
| Tasks starter (All/Today/Upcoming/Finished, toggle+undo) | Done | Views map to the shared task query; completing uses the shared planner, so a repeating task keeps its next occurrence; revision-checked with undo. |
| Notes starter Recent (actual opens) | Done | Recent opens recorded on the device and filtered to visible notes. |
| Notes Frequent 30-day ranking, ties by recency | Done | Local 30-day window, count then recency; raw history stays on device. |
| Quick capture into Inbox, draft kept on failure | Done | Create-only note plus Inbox metadata; text clears only after success. |
| Daily note preview/open/create, date rollover refresh | Done | Preview/open/create work; card re-reads on visibilitychange/focus and a minute tick, never auto-creating. |
| Selected-note card as separate template | Done | Configure dialog sets the note path; bounded preview via token. |
| Pinned notes template | Done | Pinned list query with tokens; opens on click. |
| Habit tracker template | Done | Rebuilt on the [artifact vault API](artifact-vault-api.md): setup chooses daily-note frontmatter or a declared `Attachments/habits.csv`; week strip and streaks read the vault, ticking writes `run:read`, no in-card habit data. |
| This week (replaced Upcoming dates) | Done | Seven days of daily notes and due tasks from the whole vault. |
| Resurface a note template | Done | Random recent note with Show another. |
| Add artifact dialog/sheet with search | Done | Native dialog on desktop, sheet layout on phone; search filters both tabs. |
| Templates tab: four starters + five curated templates | Done | All templates listed with not-executed source previews. |
| My artifacts: reusable definitions, re-add clean, snapshot explicit | Done | Device-local vault-scoped catalog; grants never stored; snapshot opt-in only. |
| Import HTML: validate + preview before creating | Done | Size/type/external-code checks; metadata, hosts and bridge calls previewed; starts inert. |
| Library previews never execute guest code | Done | Source shown as text only. |
| First-party templates may run; synced/imported/agent cards need Run | Done | Trusted-template autorun is hash-verified; imports start click-to-run. |
| Create with AI | Done | Description only goes to the model; preview with made-up data; then a foreign card with Run and its prompts (`ai-card.ts`, `hearth-create.tsx`). |
| Export/copy stays in normal permission/review paths | Done | Export downloads a file; copy-to-note and copy-to-vault go through batch/host checks. |
| Cross-vault personal history / retention policy | Missing | Open policy detail from the handoff; library is vault-local only. |

### Acceptance coverage

| Item | Status | Note |
| --- | --- | --- |
| Reference states paired with production captures (1440/1280/412/360, themes, densities, 320 px) | Partial | web_hearth captures desktop/phone light/dark + 360/1280; full 01-20 pairing and density matrix pending. |
| Populated/empty, search, settings, edit, both tabs, import, overflow, read-only/untrusted | Partial | Covered by web_hearth.mjs except scrollable-overflow state and density captures. |
| 200% zoom, keyboard/focus, touch/IME, screen reader, reduced motion | Partial | Keyboard/focus and reduced-motion covered; zoom, touch/IME and SR pass pending. |
| Separate desktop/phone layout + settings persistence | Done | Independent home preferences and phone order verified in browser. |
| Concurrent add/add and remove/move merge | Done | Core merge tests (disjoint fields, geometry clocks, remove-vs-edit) plus vault-level synthetic layouts on two devices in hearth_safety. |
| Reset and recovery | Done | Restore previews changes, parks replaced cards under a recovery id (layout entry, source, state), nothing user-made is lost; Edit layout brings them back. Proven in hearth-recovery tests and web_hearth. |
| Failed writes | Done | Stale-revision refusals leave external bytes untouched (hearth_safety test). |
| Permission revocation | Done | Grants rechecked before every bridge request through the per-card guard; revoking mid-session refuses the next call at once and the card shows its stopped state. Proven with a card that keeps calling the bridge (hearth-bridge-guard tests, web_hearth). Vault grants are additionally bound to the code hash and a scope digest; a manifest or code change re-prompts. |
| Per-card watchdog and runtime teardown | Done | Worker watchdog stops a hanging card without freezing Hearth or other cards; bridge flood budget pauses a flooding card; off-screen cards pause; leaving Hearth stops every worker. A stopped card says why, with the line for an error in its code, and has Run again. Proven in hearth-watchdog tests and web_hearth. |
| Native Linux / physical Android inspection | Partial | Native desktop gate runs in CI; physical Android pending. |
| Session-only external vault writes nothing | Done | Read-before-consent stays in memory; tree-byte test proves no writes. |

### Follow-up slices suggested by the gaps

1. Full acceptance matrix: 20 reference states, densities, 200% zoom, touch/IME, screen reader.
2. Create-with-AI insertion path: done December 22.
3. Cross-vault library policy (history, retention, import of definitions).
4. Composited contrast pass and 16 px mark check.
