# rust-pkm UI sketches — shell directions

Four disposable takes on the **general look of the app shell**, not on individual
components. Same demo content in all of them so layouts can be compared side by side.

**Current direction (after review): `004-bubble-studio`** — Capacities-style
separated rounded panels on a calm canvas, grey + teal, dirty-white light theme,
resizable/collapsible panels, bubble editor toolbar, settings window and an AI
panel in the right column (Context shrinks to half). The first three (001–003)
are kept as the comparison history.

Open: `python3 -m http.server 8765` in this directory, then
`http://127.0.0.1:8765/001-quiet-studio/` etc. Fonts are self-hosted in `fonts/`
(Inter + JetBrains Mono), no network needed.

## What was copied from the references

| Reference | Grammar extracted | Where it shows |
|---|---|---|
| **Capacities** | warm off-white canvas; one large soft document card; tab strip with rounded active tab; pastel object/type chips; inline entity links; calm 16–17 px prose; minimal chrome | variant 1 and the editor column of 3 |
| **SolidCraft** | dense desktop chrome; menu bar; ribbon tabs with grouped commands and captions; browser tree; inspector panel; bottom history/timeline strip; status bar; 3–5 px radii; mono metadata; one accent colour | variant 2, structure of 3 |

The variants differ in **stance** (how much chrome, how the vault is navigated,
light or dark), not in colour identity: all three use the same product accent
(spruce green in light, a brighter variant on dark).

## Variants

| | 001 Quiet Studio | 002 Workshop (dark) | 003 Daylight Workshop |
|---|---|---|---|
| Stance | writer-first, calm | operator-first, dense | hybrid: calm surface, precise chrome |
| Chrome | tab strip only | menu + ribbon + history + status | top bar + tabs + status |
| Navigation | object/section list | file tree | Files / Views switch (vault profile) |
| Inspector | properties + timeline + agent | tabs: Links / History / Agent | tabs: Links / History / Agent |
| Density | low | high | medium-high |
| Default theme | light | dark | light |

| | 004 Bubble Studio |
|---|---|
| Stance | document-first, spatial: every region is its own rounded panel |
| Chrome | floating top bar + tabs inside the document bubble |
| Navigation | collections + pinned in the sidebar bubble |
| Inspector | context bubble with Links / History / Agent |
| Density | medium |
| Themes | light + dark (toggle) |

**Recommendation:** 004 is the current direction. It is the closest literal reading
of Capacities' "content lifted above the UI": panels are separated by gaps and
shadows, not lines, and the document is the largest surface. 003 remains the
fallback if the bubble layout feels too airy or costs too much width; 002 is the
best reference for the inspector and revision history.

Known caveat: the "Collections" in the sidebar (Notes / Projects / Sources / People
/ Meetings) borrow Capacities' typed objects. rust-pkm has no object-type model —
in the product those entries would be saved views over folders/tags, not object types.
