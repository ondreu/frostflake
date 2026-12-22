# Right side panel (inspector)

Agreed with the user on December 21, 2026. This replaces the "Context" panel as it stood on `main` at `b01bceb`. Line references below point at that commit.

## 1. Inventory (before the redesign)

**Frame** (`packages/ui/src/shell.tsx`)
- Header always says "Context" (`shell.tsx:100`, `:259–262`) with a collapse button; collapsed, a rail with panel and AI buttons (`:269–273`).
- Width: 300 px by default, adjustable from 200 to 380 (`:10`, `:13`); capped at 240 when the window is ≤1050 px (`:116`); an overlay when the window is narrower than sidebar + panel + 465 (`:117`). One global value is kept in localStorage `pkm-layout` (`:9`, `:128`).
- The AI dock shares the column below the panel with its own split (`:265–268`); collapsing the panel hides it.
- Hidden while Settings is shown (`:257`); forced open by `contextRequest` from `openBeside` (`editor.tsx:978`).

**Content** (`packages/ui/src/editor.tsx:1423–1477`, in render order)

| # | Section | When | Trigger |
|---|---|---|---|
| 1 | Open beside (second editor) | `beside` set; hides rows 2–4 | Ctrl-click in Explorer (native desktop, `:989`, `:1319`), Graph node (`:1607`), link inside the beside note (`:1441`); never on phone (`:975`) |
| 2 | Note card: folder · kind, title, path, words, `rev` hash | Note shown, nothing beside (`:293–304`, `:1444`) | |
| 3 | Properties | `propertyPlacement = "side"` (default, `settings.tsx:67`) and the rich Preview editor (`rich-editor.tsx:4225`, `:4438`; target at `editor.tsx:1701`) | Absent in Source, sheets, canvas, drawings; moves into the document while something is beside |
| 4 | Backlinks / Links / Similar (`context-panel.tsx:99–128`) | Note shown | Backlinks always; Links only if non-empty; Similar only if the host has it |
| 5 | Task details | Tasks view, task selected (`:1450`) | |
| 6 | Inbox details / summary | Inbox view (`:1456–1461`) | |
| 7 | Day card | Daily view (`:1462`) | |
| 8 | "No note selected" | Every other view except Graph (`:1463`), including an open attachment, a base, Search, Trash | |
| 9 | Graph summary | Graph view, nothing beside (`:1466–1474`) | |
| 10 | Batch, Recovery (desktop app only) | Batch in Source view; Recovery while a recovery ID is set (`apps/desktop/src/main.tsx:135–143`) | Appended last |

Not in the panel: comments are a rail in the document margin (`rich-editor.tsx:4287–4295`, `:4485`; phone sheet `:4487`). No outline exists. On a phone there is no panel at all (`shell.tsx:70–78`): properties are a fold in the note (`rich-editor.tsx:4261`), and backlinks, links, similar and note info are unreachable.

## 2. Problems

1. "Context" names nothing; the content changes by view.
2. Four visual languages (note card, properties card, uppercase link headers, per-view cards); nothing collapses.
3. Inconsistent empty states: Backlinks says so, Links disappears; attachments, bases and Search say "No note selected".
4. The note card repeats the tab and title and shows a revision hash.
5. Properties change place by view and when something opens beside.
6. A note opened beside wipes the main note's context and is squeezed into at most 380 px.
7. Recovery, a data-safety review, sits at the bottom.
8. One global width serves both link lists and an editor.
9. Nothing of it on the phone.
10. `PATTERNS.md` promised comments in the right context; they live in the margin.
11. The AI dock is tied to the panel.

## 3. Design

The right panel is the **inspector for what the main area shows**. Its header names that thing (Note, Task, Capture, Day, Graph, Attachment) and keeps the collapse button.

**Slots, top to bottom**
1. **Attention**, only when relevant: Recovery to review (later: conflicts).
2. **Peek**: a note opened from the Graph or by Ctrl-click.
3. **View card**, only in its view: Task details, Inbox, Day, Graph summary.
4. **Sections**, each in one shared frame: header row with title, count and chevron; a one-line muted empty state; collapse remembered per section.

| Section | Contents | Empty state |
|---|---|---|
| Properties | Preview: editable, as today. Source: read-only. Only when placement is "side" | "No properties" + "Add property" when writable |
| Outline | The note's headings, indented by level; click jumps; the heading at the reading position is marked. Works in Preview and Source | "No headings." |
| Backlinks | Backlinks with snippets, as today | "No notes link here yet." |
| Links from this note | Outgoing links, always shown | "This note links to no other notes." |
| Similar | Only when the host provides it | "No similar notes found." |
| Info | Kind, folder, word count, modified time. No hash, no full path. Collapsed by default | — |

- **Attachment open:** header "Attachment"; sections Info (kind, folder, size, modified) and Backlinks.
- **Base, Search, Trash, Hearth, AI:** "Nothing to inspect in this view."
- **Batch** (desktop, Source view) stays a section until Source-view tools get a home.
- **Comments stay in the document margin only.** No panel section.

**Peek (a note opened from the Graph or by Ctrl-click)**: it shows in the Peek slot with a header (title, *Open in tab*, *Close*) and an editable body. The panel switches to the peek width and returns to the normal width when the peek closes. After a Ctrl-click from the Explorer, the main note's sections stay below the peek, collapsed. Properties never move because of a peek.

**Widths** (per device):
- Normal: 300 px by default, 240 to min(520, 40 % of the window).
- Peek: 480 px by default, 360 to min(720, 50 % of the window).
- Each is remembered separately. Double-clicking the grip resets it; arrow keys on the grip resize it. The narrow-window overlay rule stays.

**AI dock decoupled:** it has its own open state. It sits below the inspector when both are open and takes the whole right column when only it is open. The collapsed rail shows separate inspector and AI buttons, each toggling only its own part.

**Phone:**
- The ⋯ menu gets **Links & info**, a bottom sheet that opens at half height and expands to full. It shows the same sections, order and collapse state as the desktop, except Properties, which stays the fold in the note.
- A chip at the end of a note ("3 backlinks"; hidden at zero) opens the same sheet.
- On a phone the Graph still opens a note in full.

## 4. Modularity

| Option | Effort | Risks | Phone |
|---|---|---|---|
| Free docking (drag panes anywhere, tabs, floating) | Weeks, and ongoing | Keyboard and screen-reader complexity, hard to test, fragile layout state | No meaning |
| **Left + right panels with adjustable width, user-chosen reorderable sections (chosen)** | 3–4 small PRs once the section frame exists | Hidden or collapsed sections must not fetch (Similar queries the index); view cards are not choosable; defaults must stay good | The sheet reuses order and hidden flags |
| Moving sections between left and right | Medium on top | Focus order and overflow against the Explorer column | None |

Most of the value is in one section frame with collapse and hide; reordering is cheap after that. Reordering is an accessible list (Settings → Workspace → Side panel, and *Customise panel…* in the panel header menu) with Up/Down buttons; drag is optional and later. Moving sections between left and right is deferred: the data model allows it, but nothing builds on it yet.

**Data model**: per device, inside the existing localStorage key `pkm-layout`. Missing fields take their defaults, so no migration is needed.

```ts
type SectionId = "properties" | "outline" | "backlinks" | "outgoing" | "similar" | "info";
type SectionState = { id: SectionId; hidden?: boolean; collapsed?: boolean };
type Layout = {
  side: number; rail: boolean;               // left column
  ctx: number; peek: number; context: boolean; // inspector: normal width, peek width, open
  ai: number; aiOpen: boolean;               // AI dock: height share, open (independent of `context`)
  sections?: SectionState[];                 // array order is display order; absent = defaults
};
// Pure and unit-tested: drops unknown ids, inserts new ids at their default
// position, leaves out ids the host cannot provide (for example "similar").
function resolveSections(saved: SectionState[] | undefined, available: SectionId[]): SectionState[];
```

Default order: Properties, Outline, Backlinks, Links from this note, Similar, Info.

## 5. Sketches

```
Desktop, note open                         Desktop, Graph + peek (panel widens)
┌────────┬──────────────────┬──────────┐   ┌────────┬────────────┬───────────────────┐
│Explorer│ # Reading list   │ Note   ◧ │   │Explorer│  (graph)   │ Graph            ◧│
│        │                  ├──────────┤   │        │   o──o     ├───────────────────┤
│        │ text …           │▾ Propert.│   │        │  /    \    │ Field notes       │
│        │                  │  status  │   │        │ o──●───o   │ [Open in tab] [x] │
│        │                  │▾ Outline │   │        │            │ text, editable …  │
│        │                  │  Intro   │   │        │            │                   │
│        │                  │▾ Backl. 2│   │        │            ├───────────────────┤
│        │                  │  Draft…  │   │        │            │▸ Graph · 42 notes │
│        │                  │▾ Links  3│   │        │            ├───────────────────┤
│        │                  │▾ Simil. 5│   │        │            │ AI dock           │
│        │                  │▸ Info    │   │        │            │                   │
│        │                  ├──────────┤   └────────┴────────────┴───────────────────┘
│        │                  │ AI dock  │
└────────┴──────────────────┴──────────┘

Phone: Links in the bottom bar, or the chip at the end of the note
┌──────────────────────┐
│ ‹  Reading list   ⋯  │
│ text …   [3 backlinks]│
│ ━━━━  (grab handle)  │
│ Links & info      ✕  │
│ ▾ Outline            │
│ ▾ Backlinks 2        │
│   Draft — "…kno…"    │
│ ▾ Links from note 3  │
│ ▸ Similar 5          │
│ ▸ Info               │
└──────────────────────┘
```

## 6. Phases (one small PR each)

| Phase | Scope | Done means |
|---|---|---|
| 1 | Shared section frame with remembered collapse; Properties, Backlinks, Links from this note, Similar and Info use it; note card → Info (no hash); header names the view; per-view empty text replaces "No note selected"; Recovery moves to the top slot | A browser probe that fails on `main` checks section order, headers, empty states and collapse after reload; unit tests for collapse storage; screenshots desktop + phone, light + dark |
| 2 | Normal and peek widths, new limits, reset; peek header; main note's sections stay (collapsed) under a Ctrl-click peek; properties stop moving; read-only Properties in Source | Probe for width rules, reset and peek; unit tests for the clamping |
| 3 | AI dock decoupled from the inspector | Probe: each toggle opens and closes only its own part, and both states survive a reload |
| 4 | Outline section | Unit tests for heading extraction and current heading; probe: clicking a heading jumps there |
| 5 | Phone sheet "Links & info" and the backlinks chip | Phone probe: open from ⋯ and from the chip, then open a backlink |
| 6 | Customise: hide, show, reorder; `resolveSections`; hidden sections do not fetch | Unit tests for `resolveSections`; probe for reorder persistence |
| 7 | Attachment Info + Backlinks | Probe on a vault with a linked attachment |
| later | Moving sections between left and right | — |
