# oc-artifacts-research — 2026-12-12

Worker item `oc-artifacts-research` on branch `iris/artifacts-design`.
Docs only: `docs/design/artifacts.md` (three new sections, each ending in a
RECOMMENDATION whose status line is **OPEN (awaiting user decision)**),
plus this report. No code changes. Existing user decisions in the document
were preserved verbatim in substance and strengthened where the text
predated the December 12 answers in `plan.md`:

- Android-style remembered per-artifact permissions (granted once per
  capability, listed/revocable in Settings; optional re-ask on content
  change, off by default) — kept, and now referenced from the data-bridge
  and network paragraphs.
- Network access per approval, per-artifact, naming its hosts — kept; the
  frame CSP paragraph now states the grant shape (named hosts only, never
  the default profile) instead of an absolute "none".
- Caps accepted December 12 (2 MB render, ~5 s CPU, 8 KB inline threshold)
  are cited as decided in the new sections.

Branch hygiene: rebased onto `origin/main` (clean, no conflicts) before
editing. Committed locally on `iris/artifacts-design`; not pushed (desktop
cannot push — dispatcher pushes from the NAS).

## Sections added to docs/design/artifacts.md

1. **## Maps: where do the tiles come from?** — compares (i) shapes/SVG
   only, (ii) self-hostable vector tiles (MapLibre GL / PMTiles),
   (iii) public raster tiles, (iv) offline tile packs, on privacy
   (tile coordinates leak browsed places), licensing/attribution
   (ODbL + OSMF tile policies: visible attribution, ≥7-day cache,
   contactable User-Agent, bulk/offline download prohibited from the
   foundation endpoints, valid Referer required — which conflicts with
   the frame's `no-referrer`), download/storage size (100 MiB sync file
   limit, vault files held in memory, packs must be device-local), and
   fit with the per-artifact network permission (including the reviewed
   `worker-src` widening vector rendering needs). Ends with
   **RECOMMENDATION — Maps** (Status: OPEN).
2. **## Framework: plain HTML+JS vs React/Preact** — what vanilla
   HTML+JS+SVG/Canvas/web components does well for agent-written
   artifacts; what React/Preact adds; costs (JSX needs a transpile/build
   step — browsers cannot parse it — breaking readable-source/byte-patch
   editing; bundle size ~45 KB gzip React+ReactDOM vs ~3 KB gzip Preact
   core; offline is fine only if host-vendored, which creates a permanent
   host-version compatibility surface; sandbox/CSP impact). Middle option:
   vendored Preact+htm with no build step (htm <600 B, tagged templates are
   plain JS, source stays readable). Ends with **RECOMMENDATION —
   Framework** (Status: OPEN).
3. **## Stateful data without sidecar files** — five homes compared on
   sync merge behaviour (per `docs/sync-auto-merge.md`: frontmatter per
   key, blocks per fence, table cells per cell, pending-conflict prompts,
   no conflict-copy files), Obsidian readability, byte preservation, and
   size limits (8 KB inline / 2 MB render / 100 MiB sync / frontmatter
   parse-cache tax): (1) inside the artifact file/fence, (2) host note
   frontmatter, (3) fenced data block in the note, (4) `.frostflake/`
   app storage, (5) bound Base/CSV. Ends with **RECOMMENDATION — Stateful
   data** (Status: OPEN) and a comparison table.

Incidental consistency edits (same file, needed so the new sections did
not contradict the rest): GeoJSON row now points at the Maps section;
the "not artifacts in v1" paragraph points at the Framework section;
Phase 3 now states the no-sidecar direction and supersedes the earlier
sidecar wording; Open questions 3–6 now point at the three new sections
and record the December 12 network decision. No existing decision was
removed or weakened.

## Recommendations (all OPEN — awaiting user decision)

- **Maps:** default to shapes/SVG only for the first GeoJSON phase; add
  basemaps only behind the per-artifact network permission via
  self-hostable vector tiles / user-downloaded PMTiles packs (attribution
  always on-map, packs device-local). Do not default to public raster
  tiles — they leak browsed places on every view, clash with the frame's
  no-referrer rule, and their terms ban the offline use Frostflake needs.
- **Framework:** target plain HTML+JS (+SVG/Canvas/web components) by
  default; offer vendored Preact+htm (no build step, readable source,
  ~4 KB gzip host-injected) as an opt-in for stateful/list-heavy
  artifacts. Do not target JSX/React artifacts — they demand a build
  step or bundler-in-the-app and put compiled output in the vault.
- **Stateful data:** bound Base/CSV for tabular state (per-cell/per-key
  merges, native in Obsidian) and a fenced data block (append-only lines)
  for non-tabular state; note frontmatter only for tiny flags; avoid
  `.frostflake/` storage for user data (invisible in Obsidian, refused
  to generic MCP tools, most conflict-prone). No sidecar files.

## Sources verified

In-repo: `docs/sync.md` (100 MiB limit, `.frostflake/` syncs),
`docs/sync-auto-merge.md` (merge granularity, pending conflicts),
`docs/objects.md`/`docs/pinned.md` (`.frostflake/` config pattern),
`docs/design/mcp-tool-gaps.md` (`set_frontmatter`/`set_cell`),
`docs/verification.md` (frontmatter/sheet byte preservation),
`packages/ui/src/artefact-view.tsx` (existing `srcdoc` frame + CSP),
`apps/web/package.json` + `packages/ui/tsconfig.json` (host is React 19,
JSX — artifacts must not inherit it), `plan.md` (December 12 answers).

Upstream (fetched this run): OSMF raster tile policy
(operations.osmfoundation.org/policies/tiles/), OSMF vector tile policy
(operations.osmfoundation.org/policies/vector/), Preact site
(preactjs.com — ~3 KB), Leaflet site (leafletjs.com — ~40 KB JS),
MapLibre GL JS docs (maplibre.org — vector tiles, PMTiles, worker/CSP
needs), htm README (github.com/developit/htm — <600 B, no transpiler),
Protomaps docs (protomaps.com — PMTiles archive format, ODbL).
