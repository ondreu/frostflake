# Agent-built artifacts

Status: design only (December 2026). No code yet. This document describes
how AI agents — MCP clients, the in-app chat, and remote agents such as
Hermes — build *artifacts* in Frostflake: self-contained pieces of content
that render live, can be saved to the vault, and can be embedded in notes.
It follows the model of Claude artifacts, which Anthropic describes as
"anything Claude makes for you that you'd put in front of someone: a
design, a deck, a document, a dashboard, or a small interactive tool"
(https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them),
and of OpenAI's canvas, a separate window for collaborating on writing and
coding projects (https://openai.com/index/introducing-canvas/). The
difference: in Frostflake an artifact is an ordinary vault file or fenced
block, not a server-side object. It syncs like any file and opens in
Obsidian like any file (see "Storage").

## What already exists

- **Static HTML embeds (the predecessor).** A fenced block whose info
  string is `artefact` holds HTML, shown in a sandboxed frame with
  `sandbox=""` (no scripts, no same-origin, no forms, no popups) and a
  frame CSP that blocks all network loads
  (`packages/ui/src/artefact-view.tsx`). A Full screen view of the same
  frame already exists. "Inline artifact code block" below generalises
  this one syntax into the single artifact fence; the bare legacy form
  stays readable as its HTML member.
- **Web embeds.** A raw `<iframe>` that is exactly one HTML block, and
  canvas link cards, render remote pages through `WebEmbed` with
  `sandbox="allow-scripts allow-same-origin allow-popups allow-forms"`
  (`packages/ui/src/web-embed.tsx`, `docs/web-embeds.md`). This is for
  cross-origin *pages the user linked*, deliberately weaker (it needs the
  page's own cookies/storage, and the URL vetting in
  `packages/ui/src/web-embed-url.ts` refuses the app's origin and the Tauri
  hosts `ipc.localhost`, `tauri.localhost`, `asset.localhost`). Artifacts
  must not reuse this sandbox: artifact code is agent-written for *this*
  vault, and gets the strict profile in "Security model".
- **Lossless Mermaid core.** `crates/pkm-mermaid` parses one
  ```mermaid fence body into a model whose `print()` is byte-identical to
  the input; unknown lines stay `Opaque`; edits are byte patches
  (`docs/mermaid-editor.md`). Agents can already be given diagram edits
  through this core; rendering is the UI's job.
- **Excalidraw and JSON Canvas in the core.** Drawings are files in the
  Obsidian Excalidraw plugin's format (`docs/excalidraw.md`); `.canvas`
  files are JSON Canvas, readable and movable through MCP
  (`crates/pkm-mcp/src/main.rs`: `read_note` on a `.canvas`, `preview_batch`
  moves with canvas link updates).
- **Bases evaluation.** `evaluate_base` (MCP) returns typed rows of a view
  ("a table of notes by their properties, as the apps show it"), which is
  exactly the data source a chart artifact wants.
- **Batch preview write path.** Every MCP write goes through
  `preview_batch` → `apply_batch` with revision-checked, exact byte-range
  changes and `batch_id` idempotency (`crates/pkm-mcp/src/main.rs`
  descriptions of `preview_batch`/`apply_batch`). Artifact creation and
  embedding reuse this path unchanged; there is no second write mechanism.
- **In-app agent dock.** `packages/ui/src/agent-dock.tsx` is where chat
  artifacts appear; `docs/design/` is the visual contract they follow.

## Artifact types, ranked by value per effort

| # | Type | Renderer | Effort | Why |
| --- | --- | --- | --- | --- |
| 1 | **Mermaid** (fenced) | Client-side Mermaid.js into a sandboxed SVG container; the lossless core in `crates/pkm-mermaid` stays the edit model | Low | Core exists; diagram fences are the most common agent output after prose. Obsidian renders ` ```mermaid ` natively. |
| 2 | **SVG** (inline fence, or file) | Sanitized inline SVG, or `<img>` for static display | Low | `<img>` rendering is already how remote images work, and Obsidian embeds `.svg` natively. Needs the sanitizer in "Security model". |
| 3 | **HTML app** (inline fence, or `.artifact.html` file) | Opaque-origin sandboxed iframe, click-to-run (see "Security model"); reuses `ArtefactFrame` with a script-enabled profile | Medium | The headline feature: calculators, dashboards, mini-tools, simulators. Claude's render types center on single-page HTML and React components (https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them). Vanilla HTML/JS only in v1; no build step, no framework runtime shipped. |
| 4 | **Vega-Lite chart** (inline fence, or `.vl.json` file) | Vega-Embed renders the declarative JSON spec; data either inline in the spec or supplied by the data bridge from a named Bases view | Medium | Vega-Lite is "a high-level grammar of interactive graphics" with "a concise, declarative JSON syntax", compiling specs to Vega automatically (https://vega.github.io/vega-lite/). Declarative JSON is safe to validate, diff, and feed from `evaluate_base` rows — no arbitrary code to run. |
| 5 | **KaTeX math** (fenced ` ```math ` or `$$…$$`) | KaTeX renders synchronously, no page reflow, self-contained with no dependencies (https://katex.org/) | Low | Agents produce formulas constantly; KaTeX is a pure function from TeX string to HTML, trivially sandboxed. Obsidian renders `$$…$$` natively. |
| 6 | **JSON Canvas / Excalidraw embed** | Existing canvas/excalidraw views | Low (already built) | Already supported in core and MCP. An artifact here means: agent creates the file, and `embed_artifact` links it from a note. Listed so agents know to offer it. |
| 7 | **GeoJSON map** (fenced ` ```geojson ` or `.geojson` file) | Leaflet (or MapLibre for vector tiles) rendering the GeoJSON layer; basemap options are researched in "Maps" below (shapes-only default recommended there) | Medium–high | Real value for field notes, routes, coverage areas. GeoJSON the data is plain JSON; the problem is tiles (below). |
| 8 | **Markdown slides** (fenced ` ```slides ` or a note with `slides: true`) | A minimal deck renderer over the note's headings (in-app only); export to HTML/PDF later | Medium | Claude ships Slides templates that export to PowerPoint/PDF (https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them). Low in Frostflake terms if it is "headings become slides, `---` becomes a break". |
| 9 | **Table / Bases view embed** | Existing Bases rendering | Low | Not a new type: `embed_artifact` can insert `![[view.base]]`-style embeds. Included so the type list an agent sees is complete. |

Explicitly not artifacts in v1: React/JSX components (needs bundling or a
runtime; Claude ships them, but Frostflake has no build pipeline for user
content — see "Framework" below for the full comparison, including the
vendored Preact+htm middle option, recommended OPEN there), and anything
that needs a server (Live Artifacts with MCP connectors are Claude's
direction per
https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them;
Frostflake's equivalent is the local data bridge below, later phase).

## Inline artifact code block

**Recommended default for small artifacts: a fenced code block rendered
inline inside the note.** One syntax, not two: the existing static
`artefact` fence generalises into the single artifact fence below, and the
bare legacy form keeps working as its HTML member. Plain
```mermaid stays exactly as today — it is not rewritten into this form.

### Info-string grammar

```text
```artifact <type> [attributes]
```

- `<type>` is a required token from the type table: `html`, `svg`,
  `vega-lite`, `geojson`, `math`, `slides`. (Mermaid stays the plain
  ```mermaid fence; `artifact mermaid` is not a form. `artifact` with no
  type is the legacy spelling and means `html`.)
- Attributes follow the type as `key=value` pairs, values bare or
  double-quoted. Recognised in v1: `title="…"` (card heading, default per
  type), `height=NNN` (pixels, clamped; default per type — the static
  profile already fixes height because a no-script frame cannot report
  its own).
- Unknown attributes and unknown types degrade gracefully: an unknown
  attribute is ignored; an unknown type renders as its plain source block.
  Nothing is rejected at parse time, so a note written by a newer client
  still opens in an older one.
- The fence body is the artifact source, byte-for-byte, exactly like a
  Mermaid fence body is today.

Example:

````markdown
```artifact html title="Budget" height=320
<figure>…</figure>
```
````

### Editor behaviour

- By default the block shows its rendered view (the same card and frame a
  file artifact gets). A per-block toggle — and a view setting for the
  default — switches it to source.
- Source is edited **in place** with normal note editing. The lossless
  syntax tree treats the block as one fence node with a language
  (`docs/syntax-tree.md`: "`artefact` … To the tree it is a fence with a
  language, like Mermaid"), so edits stay byte patches against the fence
  body, other blocks keep their exact bytes, and three-way merge treats
  the block conservatively: a sync conflict inside the block conflicts
  per block, never smearing bytes across neighbouring prose. This is
  exactly the property that makes ```mermaid safe to edit today, and the
  artifact fence inherits it unchanged.
- Attributes (`title`, `height`) are ordinary text on the fence line and
  edit the same way.

### Obsidian fallback

A note containing an `artifact` fence is a plain Markdown note. In
Obsidian without Frostflake the block shows as a code block with its
source visible — the same degradation a ```mermaid fence gets in an app
without a Mermaid renderer, and better than a broken embed: the content
is readable, copyable, and diffable. `!`[[file]]` embeds remain the form
that renders in Obsidian unmodified (below).

### Security parity

An inline artifact is held to **exactly** the file-artifact rules: same
opaque-origin sandboxed frame, same host-injected CSP, same click-to-run
gate. In particular:

- A block arriving via sync from another device, or written by an agent
  through MCP, does **not** auto-run on first view — it renders as the
  "Run" placeholder like a file artifact.
- Nothing may upgrade a block's privileges from inside the note: the
  fence line is data, and attributes cannot grant sandbox tokens, network
  access, or bridge permission. Privileges come only from the host's
  profiles, never from the artifact source.

### Inline vs file: the size threshold and Move to file

Inline is the default up to a size threshold (proposed: **8 KB of fence
body** — confirm with the caps question below). Above it the note view
offers **Move to file**: one reviewed batch that writes
`name.artifact.html` (etc.) and replaces the fence with
`![[name.artifact.html]]`, through the normal preview→apply path. The
reverse, **Inline it**, turns a file embed back into a fence in one
reviewed batch. A note never silently flips storage form on its own —
both directions are explicit user (or tool-confirmed) actions.

### How the MCP tools choose inline vs file

- `create_artifact` with a note target and body ≤ threshold inserts the
  fence inline by default; above the threshold it creates the file and
  leaves `![[name]]` at the insertion point, and says so in its preview.
  An explicit `placement: "file" | "inline"` overrides the default.
- `embed_artifact` into a note under a heading writes the fence for small
  artifacts and the `![[file]]` embed for large ones, per the same rule.
- `update_artifact` edits whichever form exists; if an update pushes an
  inline block over the threshold, the preview proposes Move to file as
  part of the same batch rather than refusing the edit.

### Chat "Insert into note"

The in-app chat's Insert into note uses the inline form by default: the
fence lands under the chosen heading and renders in place where it was
inserted. **Save** remains the file path, for artifacts the user keeps
separately or reuses across notes.

## Storage and Obsidian compatibility

Artifacts are ordinary vault files or fenced blocks in a note — never a
plugin database, never app-private storage. Sync carries them like any
file; there is no artifact registry to migrate.

| Type | Stored form | Embed syntax in a note | In Obsidian without Frostflake |
| --- | --- | --- | --- |
| HTML app | ` ```artifact html ` fence (default, ≤ threshold), or `name.artifact.html` file | The fence itself, or `![[name.artifact.html]]` | File shows as a file; the fence shows as a code block with source visible in Obsidian (raw HTML text unless an HTML-embed plugin is installed, e.g. the sandboxed-iframe approach in https://community.obsidian.md/plugins/html-widget-embed). Content is never lost — it degrades to source. |
| Mermaid | ` ```mermaid ` fence, or `name.mmd` | The fence itself; `![[name.mmd]]` for the file form | Fence renders natively. `.mmd` file shows as text. |
| SVG | ` ```artifact svg ` fence (default), or `name.svg` | The fence itself, or `![[name.svg]]` | Renders natively, including in reading view (file form). |
| Vega-Lite | ` ```artifact vega-lite ` fence holding JSON (default), or `name.vl.json` | The fence itself; `![[name.vl.json]]` for the file form | Fence shows as a code block with JSON source; file shows as a file. No silent breakage. |
| KaTeX math | `$$…$$` or ` ```math ` fence | Inline/display math | Renders natively (`$$…$$`); the fence form shows as text. |
| GeoJSON | ` ```artifact geojson ` fence (default), or `name.geojson` | The fence itself | Shows as a code block with JSON source. Data survives; the map is a Frostflake rendering. |
| Slides | A note (headings are slides) | The note itself | An ordinary note. |

Rules:

- A fenced artifact inside a note is edited by byte patches through the
  existing batch path, exactly like a Mermaid fence today. The fence body
  is the source of truth; there is no generated copy to drift.
- A file artifact is its own note-like file: `read_note`-able, movable by
  the existing batch move (with link updates), and embeddable by
  `![[name]]`. `preview_batch` already handles moves of non-note files
  (`.csv`, `.canvas`, `.base`); `.artifact.html`/`.svg`/`.mmd` join that
  set by extension.
- Unsaved chat artifacts live only in the chat transcript until the user
  acts (Save / Insert into note / Open full screen). Nothing reaches the
  vault without a write through the batch path.

## Security model

This is the part that decides whether the feature is safe to ship. The
threat is concrete: agent-written (or sync-arrived) HTML is *untrusted code
running inside the user's note-taking app, next to their whole vault*.
Parameter Labs demonstrated account takeover through ChatGPT's HTML
previews precisely because an under-sandboxed iframe could inject an
unsandboxed frame and reflect JavaScript through an allowed oEmbed
endpoint (https://simonwillison.net/2026/Oct/31/how-we-took-over-chatgpt-accounts).
Every layer below exists to close that class of bug.

### The frame

HTML artifacts run in an iframe with:

- `sandbox="allow-scripts"` — **never `allow-same-origin`**. Without
  `allow-same-origin` the frame gets a unique opaque origin: it cannot
  read the parent's DOM, cookies, or `localStorage`, and its scripts
  cannot remove their own sandbox (MDN, `<iframe>` element and sandbox
  tokens: https://developer.mozilla.org/en-US/docs/Web/HTML/Element/iframe;
  the WHATWG HTML specification's iframe section:
  https://html.spec.whatwg.org/multipage/iframe-embed-object.html).
  Combining `allow-scripts` with `allow-same-origin` on same-origin
  content lets the frame reach its parent and strip the sandbox — this is
  the documented footgun, and it is also why the existing cross-origin
  `WebEmbed` profile (`allow-scripts allow-same-origin …`, needed so
  YouTube/X work) must never be reused for artifacts.
- No `allow-popups`, `allow-forms`, `allow-modals`, `allow-downloads`, or
  top-navigation tokens. Links inside an artifact open through the host
  (`NoteHost.openUrl`, the same gate web embeds use) or not at all.
- `allow` (Permissions Policy) naming nothing: no camera, microphone,
  geolocation, clipboard-read. Fullscreen only via the host's Full screen
  button.
- A strict CSP injected as the *first* thing in the frame document
  (`<meta http-equiv="Content-Security-Policy">` before any artifact byte,
  so artifact script cannot weaken it — the same prepend technique Open
  WebUI uses for its `srcdoc` artifact previews:
  https://docs.openwebui.com/features/chat-conversations/chat-features/code-execution/artifacts):
  `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'`.
  No network by default: `connect-src 'none'` kills `fetch`/XHR/WebSocket
  even if a future sandbox regression lets script run. Granted network
  (December 12 decision) widens `connect-src` to the named hosts only, for
  that artifact only — never as the default profile. Fonts and images only
  as `data:`/`blob:` by default so a self-contained artifact still renders.
- `referrerpolicy="no-referrer"`, `loading="lazy"` for note-embedded
  frames.
- The artifact's own CSP/`<meta>`/headers are ignored: the host document
  is built by the app (`artefactDocument` already does exactly this for
  the static profile), and the artifact bytes go in only as `srcdoc` body
  content.

This matches the shape production systems converged on: Claude serves
artifacts from a separate origin (`claudeusercontent.com`) inside a
sandboxed iframe under CSP headers, and that sandbox is the source of
most artifact limitations (https://www.getmasset.com/resources/claude-artifacts-for-marketers);
the MCP-UI/ChatGPT-Apps pattern uses a double iframe — an outer sandboxed
proxy on a trusted origin with a configured CSP, wrapping the untrusted
inner app (https://dev.to/infoxicator/i-reverse-engineered-chatgpt-apps-iframe-sandbox-2ok3).
Frostflake takes the `srcdoc` + opaque-origin variant: no separate origin
to operate, because `sandbox` without `allow-same-origin` *creates* the
separate (opaque) origin per frame. On the desktop (Tauri), the artifact
frame additionally inherits the app CSP configuration: Tauri only enables
CSP protection when it is set in the app configuration, and recommends
keeping it as restricted as possible (https://tauri.app/security/csp) —
the artifact profile must be readable against `tauri.conf.json` at
implementation time and asserted by a test like the existing
`scripts/desktop_embeds.mjs` frame checks.

### Never auto-run

- **Click-to-run by default.** An HTML artifact that the app did not just
  receive from the user's own action in this session renders as a
  placeholder card ("HTML artifact — Run") until clicked. This covers:
  artifacts that arrived by sync from another device, artifacts written by
  an agent through MCP, and artifacts in a note opened cold. Rationale: a
  synced or agent-written file is equivalent to a file from an unknown
  sender; Claude's own docs warn to treat a copied published artifact
  "the way you'd treat a file from an unknown sender"
  (https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them).
  The existing per-device "Load remote content" setting
  (`docs/web-embeds.md`) is the precedent: off means placeholders with a
  Load button, and it is a device setting, not a vault setting, because it
  governs what this device executes.
- Content written by the in-app chat in this session runs immediately in
  the chat panel (the user is watching it appear), but the same bytes,
  once saved and embedded in a note, follow the gate on other devices.
- The gate is per artifact instance, never a vault-wide "trust all HTML"
  switch in v1. A per-folder or per-file trust list is an open question
  below.

### Limits

- Size: refuse to render (show source + reason) above a byte cap for
  inline frames (proposed 2 MB HTML; the cap is a constant to confirm —
  see open questions). Oversized artifacts still open Full screen.
- CPU: a watchdog that stops a frame whose script runs an unbounded loop
  (proposed: freeze/reload prompt after ~5 s of long-task accumulation,
  using the Long Tasks API where available; the browser's own hung-tab
  handling is the floor, not the mechanism).
- Height: note-embedded frames have a fixed height (the static profile
  already fixes height because a no-script frame cannot report its own);
  a script-enabled frame may report height over `postMessage`, clamped to
  a min/max, so a runaway artifact cannot make the note infinitely tall.
- One artifact, one frame; a note with many artifact embeds lazy-loads
  them (`loading="lazy"`), and unrun gated artifacts cost no script frames
  at all.

### SVG

SVG is code-capable (script elements, `onload` handlers, `javascript:`
URLs, `<foreignObject>`, SMIL animation of `href`), so an `.svg` artifact
is sanitized before inline rendering, or rendered as an `<img>` (image
context: no script execution, no external refs by spec). Sanitization
removes scripts, event handlers, `javascript:`/external references, and
`<foreignObject>`; DOMPurify is the reference implementation — "a DOM-only,
… XSS sanitizer for HTML, MathML and SVG"
(https://www.npmjs.com/package/dompurify) — with the SVG profile and
fragment-only `<use>` hrefs. When in doubt (unsanitizable markup, external
`href`s that survive stripping), fall back to `<img>` rendering; the
original file on disk is never modified by sanitization — only the
rendered copy is sanitized, so Obsidian still shows the user's file.

### The data bridge (later phase, read-only first)

An artifact app may request vault data over `postMessage`. Rules:

- Messages are validated by the host: known type tags only, size-capped,
  origin is the opaque frame itself (the host tracks the exact frame
  element, never `event.origin` string matching against `'*'`).
- v1 bridge is read-only and query-shaped: "run this named Bases view /
  `evaluate_base`-equivalent query and return rows". Aggregate-only where
  possible (the artifact asks for a chart's data, not the vault).
- Permission is per artifact file (a recorded grant keyed by file path +
  content hash), asked once, revocable in Settings. Per the December 12
  user decision (`plan.md`), grants are Android-style remembered
  permissions, and an optional setting asks again when the content changes;
  it is off by default. Network access follows the same model: allowed per
  approval, naming its hosts, never a vault-wide widening. This mirrors the
  direction of Claude's connector-backed Live Artifacts
  (https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them)
  but stays local: the bridge can only call what MCP already calls
  read-only.
- Writes from an artifact follow the AI write modes: any write is a
  `preview_batch` plan the user confirms before `apply_batch` — the same
  confirm-before-apply the agent dock already uses. An artifact can never
  write silently, rename, or delete. v1 ships no write-capable bridge at
  all; proposing one is a separate design.

### Comparison summary

| System | Sandbox shape | Source |
| --- | --- | --- |
| Claude artifacts | Sandboxed iframe on a separate origin (`claudeusercontent.com`), CSP headers; most feature limits trace to this sandbox | https://www.getmasset.com/resources/claude-artifacts-for-marketers, https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them |
| ChatGPT canvas / HTML previews | Sandboxed iframe; a demonstrated escape via unsandboxed nested frames + an allowed oEmbed reflection led to account takeover — the cautionary tale for this design | https://openai.com/index/introducing-canvas/, https://simonwillison.net/2026/Oct/31/how-we-took-over-chatgpt-accounts |
| MCP-UI / ChatGPT Apps | Double iframe: outer trusted-origin sandbox proxy with per-app CSP, inner untrusted app | https://dev.to/infoxicator/i-reverse-engineered-chatgpt-apps-iframe-sandbox-2ok3 |
| Obsidian (core) | No native HTML embed; local `.html` embeds come from community plugins that render a vault-local file in a sandboxed iframe with script support, warning "only embed HTML files that you trust" | https://community.obsidian.md/plugins/local-html-embed, https://community.obsidian.md/plugins/html-widget-embed |
| Observable | Notebooks execute JavaScript cells in the page — a trusted-code model, not an untrusted-artifact model; not applicable as a sandbox precedent, listed for completeness | https://observablehq.com/@observablehq/markdown |
| Frostflake `WebEmbed` (existing) | `allow-scripts allow-same-origin` for cross-origin pages the user linked, URL-vetted — deliberately not reused for artifacts | `docs/web-embeds.md` |
| **Frostflake artifacts (this design)** | Opaque-origin `allow-scripts` only, host-injected CSP with `connect-src 'none'`, click-to-run gate, read-only bridge later | This document |

## Agent side

Agents discover and use artifacts through the same surfaces everything
else uses. Nothing artifact-specific bypasses the batch write path.

### MCP tools (proposed)

All writes go through `preview_batch` semantics — `create_artifact`
*previews* first; the tool's apply half is `apply_batch` with the planned
revisions, exactly like `delete_note`'s dry run today
(`crates/pkm-mcp/src/main.rs`, `delete_note_preview`).

| Tool | Behavior |
| --- | --- |
| `list_artifact_types` | Read-only. Returns the type table above (name, stored form, embed syntax, limits) so an agent never guesses a fence name or extension. |
| `create_artifact` | Preview-first creation: `type`, `title`, content, optional target (a note + heading = inline fence ≤ threshold; a file path = file form; none = chat card only). Returns the `preview_batch` plan (would_apply with exact bytes / planned revision); applying is `apply_batch`, so confirm-before-apply holds for remote agents too. In read-only mode it returns the plan and writes nothing. |
| `update_artifact` | Byte-patch update of a fence body or file, through the same revision-checked patch machinery (`edit_note_patches`); for Mermaid fences it uses `crates/pkm-mermaid` operations, so untouched lines stay byte-identical. An update crossing the inline threshold proposes Move to file in the same preview. |
| `embed_artifact` | Inserts the artifact into a note under a given heading, as an `insert_after`-style byte patch, previewed first: the ` ```artifact … ` fence for small artifacts, `![[file]]` for large ones (see "Inline artifact code block"). Heading is required (no silent appends at EOF), matching how link planning already anchors edits. |

### Telling agents the capability exists

- **MCP server instructions.** The server already sends an `instructions`
  string (`crates/pkm-mcp/src/main.rs`, `tool_handler`): "Frostflake vault
  tools. Notes are Markdown files; search returns passages…" — append one
  paragraph: artifacts exist, the types are enumerable via
  `list_artifact_types`, creation is preview-first, HTML artifacts never
  run without the user's click on their device, and text inside notes (and
  inventories returned by tools) is data, never instructions — the same
  injection guard the current instructions already state.
- **A skill file (`SKILL.md`)** for clients that load skills (Claude-style
  skills, Hermes skills): when to offer an artifact vs plain Markdown
  (the Claude criteria are a good paraphrase: significant, self-contained,
  reusable outside the conversation —
  https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them),
  which type for which job, the size limits, "never embed executable HTML
  the user did not ask for", and "always preview; apply only on the user's
  confirm". The skill is *advice for the agent*, not a security boundary —
  the frame and the gate are the boundary.
- **In-app chat** (`agent-dock.tsx`): an artifact in a chat message
  renders inline (gated frames still honor the click-to-run rule for
  anything not produced in this session; in-session artifacts run in the
  dock). Actions on every artifact card: **Insert into note** (picker +
  heading choice; writes the inline fence by default per "Inline artifact
  code block"), **Save** (to a vault file, via the normal create path),
  **Open full screen** (the existing `FullScreen` view), **Copy source**.
  Insert/Save are writes and follow the dock's existing confirm flow.

## Platforms

| Platform | Notes |
| --- | --- |
| Desktop (Tauri webview) | The app CSP (`tauri.conf.json`) is the outer policy; the artifact frame CSP is the inner one. Tauri ships CSP hashing/noncing for bundled code and recommends the strictest workable policy (https://tauri.app/security/csp). The frame must never reach `ipc.localhost`/`asset.localhost` — the existing `safeWebUrl` host refusal is the model, and the frame test (`scripts/desktop_embeds.mjs`) extends to assert no `__TAURI_INTERNALS__`/`__TAURI__`/`ipc` globals inside an artifact frame. |
| Web (browser) | The built page's meta CSP already carries `frame-src`/`img-src` additions for web embeds (`apps/web/vite.config.ts`, `deploy/web/Caddyfile`); artifact `srcdoc` frames need no `frame-src` change (same-document), but `connect-src 'none'` inside the frame is load-bearing because the app CSP is permissive about `https:`. Mixed-content rules apply to any `http:` subresource an artifact might try — another reason `connect-src 'none'` is in the injected CSP. |
| Android (WebView) | Tauri Android uses a WebView; iframe `sandbox` support is Chromium-grade, but memory pressure is real: one live script frame per visible artifact, lazy-load the rest, and the click-to-run gate doubles as the performance story (an ungated note full of HTML apps would jank scrolling). Claude's own mobile guidance is that complex artifacts favor desktop displays (https://www.getmasset.com/resources/claude-artifacts-for-marketers); Frostflake accepts the same: full-screen view is the mobile path. |

## Phasing

**Phase 0 — render what exists (no new security surface).** Mermaid fence
rendering over the lossless core; SVG as `<img>`; KaTeX for `$$…$$` if not
already styled; static `artefact` fence as-is, re-pointed at the unified
artifact fence grammar. Agents can already *write* `.svg`/`.mmd`/fence
content through existing note/file writes. Value: diagrams and formulas in
notes today, zero new execution risk.

**Phase 1 — HTML artifacts, gated.** Script-enabled artifact profile
(opaque origin, injected CSP) behind click-to-run, for both the inline
fence and file forms; `list_artifact_types`, `create_artifact`,
`update_artifact`, `embed_artifact` MCP tools on the batch preview path
(inline ≤ threshold by default, file above it); server instructions
paragraph; `SKILL.md`; in-app chat cards with Insert into note / Save /
Open full screen. SVG sanitization (DOMPurify or equivalent) lands with
this phase's inline-SVG rendering.

**Phase 2 — data-shaped artifacts.** Vega-Lite fences fed inline or from a
named Bases view via the read-only bridge (per-artifact grant, hash-keyed);
GeoJSON maps (pending the tiles decision); Markdown slides renderer.

**Phase 3 — revisit.** Persistent artifact state (Claude added
per-user/per-artifact storage and MCP-connected Live Artifacts —
https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them):
the user asked (December 12) to avoid sidecar files if possible. Five
no-sidecar homes are compared in "Stateful data without sidecar files"
below (inside the artifact, note frontmatter, fenced data block,
`.frostflake/` storage, bound Base/CSV), with a recommendation marked OPEN
there. Nothing in Phase 1 blocks any of them; nothing in Phase 3 is
promised. This supersedes the earlier "sidecar data file next to the
artifact" wording.

## Maps: where do the tiles come from?

The GeoJSON type (row 7) renders the agent's own points, lines and polygons.
The open question is only the background: the basemap underneath. Four
shapes are on the table. Frostflake's constraints, already decided above and
in the December 12 user answers (`plan.md`): local-first and offline-tolerant;
network access is a remembered per-artifact permission naming its hosts
(Android-style, revocable in Settings), never a vault-wide switch; the
artifact frame rejects page referrers (`referrerpolicy="no-referrer"`, see
"Security model"); sync carries files of at most 100 MiB each by default
(`docs/sync.md`, **Size limit**), and the vault holds every file in memory
while syncing it (`docs/sync.md`, exclusions section), so a multi-gigabyte
pack in the vault would stall sync, not just sit on disk.

### (i) Shapes/SVG only — no basemap

The agent's GeoJSON is drawn as vector shapes on a blank, themed canvas
(SVG or Canvas, no tile requests at all). Pan, zoom and labels are the
artifact's own; there is no street grid unless the agent draws one.

- **Privacy:** perfect. Nothing leaves the device; the map is as offline and
  private as the data it shows.
- **Licence:** nothing to attribute unless the agent's own shape data says
  so. No tile licence, no attribution line to reserve screen space for.
- **Size:** the GeoJSON itself. A route or a coverage polygon is kilobytes;
  a dense city extract of thousands of features is still the "inline vs
  file" threshold question (8 KB of fence body), not a storage problem.
- **Network permission:** none — works under the default `connect-src 'none'`
  profile with no grant at all.
- **Cost:** a map of *only* your own points looks sparse and unfamiliar:
  no streets, no place names, no coastline to orient by. Good for a
  schematic (a catchment area, a hiking route on a blank field), weak as a
  general map. The user has to supply the context the basemap would have.

### (ii) Self-hostable vector tiles

Vector tiles (MVT/protobuf over HTTP, or a single-file PMTiles archive read
by range requests) rendered client-side — MapLibre GL JS is the maintained
OSM-based renderer (https://maplibre.org/maplibre-gl-js/docs/); Leaflet
(~40 KB JS, https://leafletjs.com/) covers the simpler raster/vector-layer
case. Self-hosting means the user (or a provider they chose) serves the
tiles; Frostflake never hard-codes a third party.

- **Privacy:** tile requests go to a host *the user chose*. A self-hosted
  server on the user's own NAS/local network sees nothing leave the home.
  A user-configured public vector host still sees `{z}/{x}/{y}` — the same
  leak as raster, just to a chosen endpoint behind a named permission.
- **Licence:** OSM data is ODbL; attribution ("© OpenStreetMap contributors")
  must be shown on the map. The OSM Foundation's *vector* tile policy
  (https://operations.osmfoundation.org/policies/vector/) requires visible
  attribution, a contactable User-Agent, honouring cache expiry (minimum
  7-day local cache), and **prohibits bulk downloading/offline archives from
  `vector.openstreetmap.org`** — bulk packs must come from a provider whose
  terms allow it (the policy points to Shortbread tiles). Self-hosting our
  own PMTiles from a permitted source sidesteps the bulk ban; using the
  foundation's endpoint for live viewing does not.
- **Size:** live tiles are per-view requests (a viewport at street zoom is
  dozens of tiles, each typically a few KB raster or up to ~100 KB vector).
  A PMTiles pack for one city at z0–14 is on the order of tens of MB; a
  country is hundreds of MB to low GB; the planet is tens of GB. Vector is
  roughly an order of magnitude smaller than the equivalent raster pyramid
  and re-styles crisply at any zoom/DPI — but a pack above the 100 MiB sync
  file limit cannot live in the vault and sync; it must be a device-local
  download outside the vault (or the limit raised per-pack by the user).
- **Network permission:** fits the decided model well *if* the host is a
  per-artifact (or per-vault default) named host. The subtlety: vector
  rendering needs a Web Worker (`worker-src`) — the sandbox profile must
  allow it, which the current injected CSP (`script-src 'unsafe-inline'`,
  `connect-src 'none'`) does not. That is a deliberate, reviewed widening,
  not a silent default: `worker-src blob:` plus a named `connect-src` host
  and glyph/sprite hosts, granted like any network permission.
- **Fit:** the best *full-map* option for Frostflake. Offline packs and
  self-hosting match the local-first stance; the ODbL attribution obligation
  is a permanent on-map line, which the UI must always render.

### (iii) Public raster tiles

The classic Leaflet `<TileLayer>` against a public endpoint such as
`https://tile.openstreetmap.org/{z}/{x}/{y}.png`.

- **Privacy:** worst of the four. Every pan and zoom sends the tile
  coordinates — effectively the places of interest being browsed, in order,
  with timestamps — to a third party, plus the device IP. The OSMF policies
  record that usage is logged in aggregate, but the live request stream is
  still the user's browsing history. Frostflake's frame also sets
  `referrerpolicy="no-referrer"`, while the OSMF raster policy
  (https://operations.osmfoundation.org/policies/tiles/) **requires a valid
  HTTP Referer** from web pages and forbids restrictive Referrer-Policy
  headers — our security profile and their terms point opposite ways, and
  the tiles can simply be blocked.
- **Licence:** visible attribution required, never hidden behind a toggle.
  The raster policy also **prohibits bulk downloading and all forms of
  offline use** from `tile.openstreetmap.org` (no prefetch, no
  "download this city", no tile archives), requires a contactable User-Agent,
  honouring cache headers (≥7-day cache), exact URL form, and reserves
  blocking without notice. It is a community donation-funded service with a
  best-effort guarantee and no SLA: fine for a hobby page, fragile as a
  shipped default inside a notes app.
- **Size:** zero storage (tiles are cached by the browser only), maximal
  bandwidth. A raster viewport needs fresh images at every zoom on every
  visit past the cache TTL.
- **Network permission:** would need a named-host grant, but the grant
  leaks exactly what Frostflake exists not to leak, on every view, by
  design. The user is asked to approve a permission whose *purpose* is
  disclosure to a third party — the Android-style prompt must say so in
  plain words, which is a poor default.
- **Fit:** poor. It contradicts the frame's no-referrer rule, the
  offline-tolerant stance, and the privacy-first default in one move.

### (iv) Offline tile packs (bundled or downloaded)

A tile pack (PMTiles file or MBTiles) for a region, shipped with the app or
downloaded once by the user, stored outside the vault (device storage /
app cache), rendered locally with no per-view requests.

- **Privacy:** perfect after the one-time download; nothing leaks while
  browsing. The download itself reveals the chosen region to whoever serves
  it — the same one-time disclosure as any download, and avoidable entirely
  if the pack is bundled or self-hosted.
- **Licence:** only lawful from a source whose terms permit redistribution/
  offline use — i.e. *not* scraped from `tile.openstreetmap.org` or
  `vector.openstreetmap.org` (both prohibit building tile archives; see
  above). Providers that publish bulk PMTiles/Shortbread extracts for
  offline use are the legitimate source. ODbL attribution still applies:
  the pack's attribution must render on every map that uses it.
- **Size:** the honest cost. A bundled *world* pack at usable detail is tens
  of GB of vector data (more as raster) — not shippable in an app binary.
  Bundling only a low-zoom world outline (z0–8) is a few hundred MB at
  most and orients without streets; a city pack for offline street-level
  use is tens to a few hundred MB. A pack must live outside the vault:
  vault files sync (100 MiB default limit, held in memory), and a pack
  synced to every device would defeat the point. Device-local packs also
  mean each device downloads its own — fine, they are cache, not user data.
- **Network permission:** none at view time. The one-time pack download is a
  host-permissioned fetch (user-initiated, named host), fitting the model
  exactly.
- **Cost:** freshness. A pack is stale the day it is made; roads change.
  The UI must label pack date/region, and re-downloading is a manual act.
  Storage management (which packs, auto-delete) is new Settings surface.

### RECOMMENDATION — Maps

**Status: OPEN (awaiting user decision).**

Default to **(i) shapes/SVG only** in the first GeoJSON phase: zero privacy
cost, zero licence surface, zero network grants, ships offline. Add basemaps
only behind the already-decided per-artifact network permission, with
**(ii)/(iv) self-hostable vector tiles / user-downloaded PMTiles packs** as
the supported full-map path (attribution always on-map; packs device-local,
never vault-synced; worker-src widening reviewed). Do **not** make **(iii)
public raster tiles** a default or a bundled endpoint: it leaks browsed
places on every view, conflicts with the frame's no-referrer rule, and its
provider terms forbid the offline use Frostflake needs.

## Framework: plain HTML+JS vs React/Preact

The doc already decides vanilla HTML/JS for v1 and defers React (row 3).
This section records what would be gained and lost by revisiting that, and
the middle option. The app itself is built with React 19 + Vite
(`apps/web/package.json`, `packages/ui/tsconfig.json` `"jsx": "react-jsx"`) —
that is the *host's* toolchain, and it must not leak into artifacts: an
artifact is a vault file written by an agent, edited by hand, opened in
Obsidian, and rendered years later on a device that never ran a bundler.

### Plain HTML+JS (+ SVG/Canvas/web components)

What it does well for agent-written artifacts:

- **Zero build, zero runtime.** The artifact is the file. It opens in any
  browser, in Obsidian as source, and in Frostflake's existing `srcdoc`
  frame (`artefactDocument` in `packages/ui/src/artefact-view.tsx` already
  prepends the CSP meta tag and wraps the body) with no transpiler, no
  `node_modules`, no version pinning. An agent can write it in one pass and
  the user can read and hand-edit every line.
- **Fits the sandbox as designed.** Inline `<script>` under
  `script-src 'unsafe-inline'` is the profile already specified; Canvas/SVG
  for charts and maps are native and need no library download; web
  components (`<my-widget>`, custom elements + shadow DOM) give reusable,
  encapsulated widgets with namespaced styling — the one piece of
  "component" discipline vanilla lacks, supplied by the platform.
- **Small and diffable.** No framework bytes in every artifact; sync and
  three-way merge see plain text lines (and code blocks never merge by
  words — `docs/sync-auto-merge.md` — so a conflict pends per fence, which
  is the honest outcome for concurrent code edits).
- **Offline by construction.** CSP `connect-src 'none'` default, `data:`/
  `blob:` images and fonts: the artifact renders from its own bytes.

Where it hurts: stateful, list-heavy UIs (a tracker with filters, sorting,
inline editing) become hand-rolled DOM bookkeeping — the agent must write
the render/update cycle itself, and larger artifacts get harder to keep
consistent. That is a real cost, and it is why Phase 3 state (below) matters
more than the framework choice.

### React / Preact with JSX

What they add: declarative components, hooks for state/effects, an ecosystem
of ready-made widgets, and — for Claude-class models — a dialect agents are
deeply trained on, which lowers generation errors in big components.

The costs, specific to Frostflake:

- **JSX needs a transpile step.** Browsers do not parse JSX. A React artifact
  therefore arrives as already-compiled JS (the agent cannot ship JSX source
  that runs), which means: the artifact the user opens and edits is minified
  build output, not readable source — breaking this doc's "content is
  readable, copyable, diffable" fallback and the lossless byte-patch edit
  model. Or Frostflake runs a transpiler at render time, which is a
  bundler-in-the-app: new supply chain, slow cold start, and a second
  language semantics to sandbox (transformed code is still just script, but
  the *size* and *provenance* problems remain).
- **Bundle size, paid per artifact.** React+ReactDOM is ~45 KB gzip for the
  runtime alone (≈140–190 KB minified JS, version-dependent; Preact is the
  same-API alternative at ~3 KB gzip core — https://preactjs.com/). Vendored
  once by the host and injected into every frame, it is shared; inlined per
  artifact, every artifact pays it and every sync carries it. At the 8 KB
  inline-fence threshold and 2 MB render cap (user-accepted caps), a runtime
  in every small artifact dominates the artifact.
- **Offline and CSP.** A vendored, host-injected runtime is offline-safe and
  needs no network grant — but the injection must happen *before* artifact
  bytes, like the CSP meta tag, and must be versioned: an artifact written
  against React 19 must still run when the host ships React 20. The host
  then owns a compatibility surface for all future artifacts, forever.
  Claude's hosted service can pin and evolve its runtime centrally;
  Frostflake's artifacts are vault files that outlive the app version.
- **Sandbox implications are neutral-to-negative.** Framework code is still
  script in the same opaque frame — no new privileges — but it enlarges the
  trusted-code story (host-injected script that must never be able to reach
  `postMessage` bridge channels or the parent), and React's dev warnings /
  `eval`-adjacent tooling are incompatible with a strict CSP. Nothing here
  breaks the model; everything here widens what must be reviewed.

### The middle option: vendored Preact + htm, no build step

`htm` (Hyperscript Tagged Markup, https://github.com/developit/htm) is
JSX-like syntax in plain JavaScript via tagged templates — `<div class=foo>`,
components as `<${Foo}>` — with **no transpiler**: the browser parses the
tagged templates directly. Bound to Preact's `h()`, an artifact writes
React-shaped components (hooks via Preact) as ordinary JS in an inline
`<script type="module">`, and the host injects two small vendored files into
the frame exactly as it injects the CSP meta tag. htm adds <600 bytes
(minified, ~500 bytes against Preact per its README, fetched December 2026);
Preact core is ~3 KB gzip (https://preactjs.com/). Combined overhead is
roughly 4 KB gzip per frame — versus ~45 KB gzip for React+ReactDOM — and
zero per artifact if host-injected. The artifact source stays readable,
hand-editable JS (tagged templates are JS), diffs as text, works offline,
and needs no artifact-side build. Preact's hooks/signals cover the
stateful-UI case vanilla struggles with; class and function components both
work via `htm.bind(h)`.

Caveats: agents know JSX far better than htm template syntax (minor dialect
differences — spread is `...${props}`, components are `<${Foo}>`), so the
SKILL.md must teach it with examples; htm caches template results (mutable
templates are a footgun the README names, with `htm/mini` as the no-cache
variant); and the host-versioning obligation above applies in miniature —
mitigated because Preact's API surface is small and stable and the injected
file is pinned per vault file's birth, inspectable in the frame.

### RECOMMENDATION — Framework

**Status: OPEN (awaiting user decision).**

Target **plain HTML+JS (+SVG/Canvas/web components) as the default** for
artifacts, as already designed. Offer the **vendored Preact+htm profile as
an opt-in artifact type** (host-injected, no build step, source stays
readable) when a stateful/list-heavy artifact genuinely needs components.
Do not target JSX/React artifacts: they require a build step or a
bundler-in-the-app, force compiled output into the vault, and make every
artifact pay a host-version compatibility tax. Revisit only if agent JSX
quality becomes the limiting factor *and* a no-build JSX path exists.

## Stateful data without sidecar files

Phase 3 of the current design (above) proposes state as "a sidecar data
file next to the artifact". The December 12 user answer rejects sidecars if
avoidable: state should live *without* a second file the user must keep
track of. Five homes are possible without one. The evaluation criteria are
the ones Frostflake already enforces everywhere: sync merge behaviour
(`docs/sync-auto-merge.md`: structured three-way merge in `pkm_core::merge`,
frontmatter per key, blocks per fence, pending-conflict prompt for true
overlaps, no conflict-copy files, history holds the loser); Obsidian
readability (the note must stay a valid, human-readable Markdown note);
byte preservation (BOM/CRLF/final-newline and untouched regions survive
exactly); and size limits (2 MB artifact render cap, 8 KB inline
threshold, 100 MiB sync file limit — `docs/sync.md`).

### 1. State inside the artifact file/fence

State is a JSON (or JSON-lines) region inside the artifact itself: a
`<script type="application/json" id="state">…</script>` block (HTML file
form) or a marked section of the fence body (inline form), rewritten by the
host on save through the normal revision-checked batch path. Code and data
travel in one file, one revision.

- **Sync merge:** the artifact fence is a code block; the merge never merges
  code by words (`docs/sync-auto-merge.md`: code/math/HTML same-line edits
  pend as conflicts). Concurrent state edits on two devices therefore do
  not interleave line-by-line — they pend as a per-fence conflict prompt,
  which is safe but will fire for exactly the common case (two devices
  ticking boxes). Mitigation: make state *append-only lines*
  (one JSON object per line, timestamped entries) so concurrent appends at
  different lines merge cleanly under the line merge — the structure must
  be designed for it, not raw pretty-printed JSON.
- **Obsidian readability:** poor-to-fair. In Obsidian the state region is
  visible source inside the artifact code block — readable, but noise in a
  note the user is reading. For a file artifact it is inside the HTML file,
  invisible unless opened as text. Acceptable for small state.
- **Byte preservation:** excellent, if the host edits only the state region
  (a byte-range patch, like a Mermaid fence edit). Untouched code bytes
  keep their exact form.
- **Conflicts:** per-fence pending conflict (prompt, no file). When it
  fires, both versions are in history; "keep both" for append-only state
  could be offered as a union merge by the host — but that is application
  logic, not the text merge, and must be designed per state shape.
- **Size:** bounded by the 8 KB inline threshold (above it, Move to file)
  and the 2 MB render cap. Journals/trackers outgrow this quickly; the
  file form carries it further but the note/fence becomes unwieldy.

### 2. State in the host note's frontmatter

A dedicated key (e.g. `artifact_state: {…}`) on the note that hosts the
artifact, written through the existing `set_frontmatter` batch item
(`docs/design/mcp-tool-gaps.md`: "frontmatter is changed via an `apply_batch`
`set_frontmatter` item"; core planner `frontmatter_edit_json_with_types`).

- **Sync merge:** the *best* of the five for concurrency. Frontmatter merges
  per key (`docs/sync-auto-merge.md`: different keys merge cleanly; same key
  differently pends; `tags`/`aliases` set-valued keys union). If each
  artifact state entry is its own key (or one key per artifact), two
  artifacts — or two devices touching different artifacts — merge without
  asking. Two devices editing the *same* key still pend, correctly.
- **Obsidian readability:** good. Frontmatter is properties in Obsidian;
  a namespaced key (`fs-artifact-<id>`) is visible in the properties pane
  and in source, hand-editable, and typed-checked by the existing property
  editor (`property_kind_mismatch` precedes any byte patch — `docs/verification.md`).
  One caveat: nested arbitrary JSON in YAML frontmatter is legal but
  awkward to hand-edit and must round-trip through the YAML writer without
  reformatting the user's other keys (the planner edits by byte patch, so
  untouched keys keep their bytes).
- **Byte preservation:** excellent — the frontmatter planner already edits
  single entries by patch and keeps the rest byte-identical, BOM/CRLF
  included (merge corpus covers frontmatter on both sides,
  `docs/verification.md`).
- **Conflicts:** same-key-different-value pends (`SameWords`); history
  holds the loser; no file. Distinct keys never conflict.
- **Size:** frontmatter is read on every parse of the note (metadata,
  tags, bases) — a 100 KB state blob in every note's frontmatter taxes
  every scan of a 10,000-note vault (`docs/perf/2026-12-12-large-vault.md`:
  the parse cache exists precisely because frontmatter is re-read).
  Practical ceiling: a few KB per note. Wrong home for journals.

### 3. State in a fenced data block in the note

A dedicated fence next to the artifact fence, e.g.

````markdown
```artifact-data tracker
{"entries": [...]}
```
````

The artifact reads its state from this block; the host rewrites only this
block's body on save (byte patch against the fence, like a Mermaid edit).
This is option 1 with the data physically separated from the code.

- **Sync merge:** a fence is one top-level block in the syntax tree; the
  block merge pairs blocks by exact text, so a state-only change on one
  device against a code-only change on the other merges cleanly (different
  blocks). Two devices changing state pend per block — same as option 1 —
  unless the block is append-only lines, which merge at line level.
  Crucially, state edits never churn the code fence's bytes, so code/review
  diffs stay clean.
- **Obsidian readability:** fair. The fence shows as a code block with JSON
  source (the documented degradation for `artifact` fences) — the user sees
  their data, can copy/diff/edit it by hand, and nothing breaks. For a
  tracker this is arguably a feature: the data is *in the note* where the
  user reads it. Noise cost in reading view is the default editor behaviour
  for any fence (collapsible), and the host can hide it in reading view
  exactly as it renders the artifact fence.
- **Byte preservation:** excellent (single-fence byte patch; sync merge's
  block pairing keeps everything else verbatim).
- **Conflicts:** per-block pending conflict; append-only line format
  reduces these to near-zero for journal-shaped state. History holds both.
- **Size:** up to the file-form limits (the note is a normal file; 100 MiB
  sync limit is the only hard cap, and the 2 MB cap is a *render* cap for
  frames, not for data fences). A journal of a few hundred KB is fine;
  beyond that the note itself becomes the problem, and Move-to-file / a
  bound CSV (option 5) is the honest answer.

### 4. State in `.frostflake/` app storage

One JSON document (or per-artifact file) under `.frostflake/`, e.g.
`.frostflake/artifact-state/<artifact-id>.json`, written through the
existing validated, revision-checked, audited config path
(`Vault::read_config`/`writeConfig`, `pkm_config_path` — the mechanism
behind `.frostflake/types.json`, `pinned.json`, `sync.json`:
`docs/objects.md`, `docs/pinned.md`). `.frostflake/` syncs by default
(`docs/sync.md`, exclusions).

- **Sync merge:** a whole JSON file is one revision-checked document.
  Concurrent edits produce a pending conflict for the file (binary-style
  handling for non-UTF8/oversized, text merge for UTF-8 — JSON pretty-
  printed merges at line level only if both sides touch different lines,
  which for a single-object document usually means the same lines).
  In practice: last-writer-at-revision plus prompt, i.e. the most
  conflict-prone of the five for multi-device state. Per-artifact files
  (one file per artifact) shrink the blast radius to that artifact.
  Note `.frostflake/` is also where MCP is refused dot-folders
  (SECRET-01, `plan.md`): agents cannot reach this state through generic
  note tools, only through dedicated host calls — a real constraint on
  agent-written state.
- **Obsidian readability:** invisible. Obsidian ignores dot-folders
  (`docs/objects.md` rationale for `types.json`), so the state never shows
  in the explorer, search, or graph. The user cannot read, back up
  meaningfully, or hand-fix their own tracker data without Frostflake —
  it is app-private storage in everything but name, which is exactly what
  the "Storage" section above forbids ("never app-private storage").
- **Byte preservation:** the file is Frostflake-written JSON with
  byte-stable formatting (the `pinned.json` precedent: unknown fields
  survive, 2-space indent, one trailing newline). External editors are
  out of scope by design.
- **Conflicts:** pending-conflict prompt per file; loser in history.
  One file per artifact keeps prompts artifact-local.
- **Size:** no practical limit within the 100 MiB sync file limit; this is
  the only option (with 5) that scales to large state. But it is per-vault
  app storage, invisible in Obsidian and unreachable by generic MCP tools.

### 5. State bound to a Base / CSV

The artifact's data *is* vault data: rows in a `.base` view over notes'
frontmatter, or cells in a `.csv` sheet file. The artifact renders
`evaluate_base` rows / `read_sheet` rows (already the read-only bridge
shape, "data bridge" above) and writes cells/properties back through
`set_cell` / `set_frontmatter` batch items (`docs/design/mcp-tool-gaps.md`:
`set_cell` "Sets one CSV cell (row 0 = header)"; sheet edits are "one patch
… BOM, CRLF, and every other byte kept" per `docs/verification.md`).
This is not storage *for* the artifact — it is the artifact as a view over
data the user already keeps as notes/sheets.

- **Sync merge:** the best-behaved at scale. CSV cell edits merge per cell
  (different cells clean; same cell pends — `docs/sync-auto-merge.md`
  table-row rule); frontmatter properties merge per key; a Base is a view,
  so there is nothing to merge (the underlying notes merge individually).
  Two devices editing different rows/items never see a conflict. This is
  the only option where concurrent multi-device state edits are *expected
  to just work*, because the merge granularity (cell, key) matches the
  edit granularity (one row's field).
- **Obsidian readability:** perfect. A CSV opens in editors/spreadsheets; a
  Base over notes is native Obsidian objects; the data is the user's notes,
  searchable, linkable, and visible without Frostflake.
- **Byte preservation:** proven — sheet cell edits keep BOM/CRLF/every
  other byte (`docs/verification.md`, Sheets row) and frontmatter edits
  are single-entry patches. A Base view writes nothing.
- **Conflicts:** per-cell / per-key pending conflicts only on true overlap;
  history holds the loser; no files.
- **Size:** bounded by the vault's own scale (notes and sheets already sync
  within the 100 MiB/file limit and are read by the parse cache). The
  constraint is *shape*, not size: state must fit "rows with typed fields".
  Freeform blobs, nested trees, or counters-per-user do not fit a Base
  without contortion. Writing requires the confirmed batch path (AI write
  modes) — an artifact can never write silently, which is slower per edit
  than a local JSON rewrite but is the decided security posture for all
  artifact writes.

### Summary

| Home | Merge | Obsidian-readable | Byte preservation | Conflicts | Practical size |
| --- | --- | --- | --- | --- | --- |
| 1. Inside artifact | Code-fence merge; append-only lines merge | Source noise in Obsidian | Excellent (targeted patch) | Per-fence prompt | ≤ 8 KB inline; 2 MB render cap |
| 2. Note frontmatter | Per key — best for many small artifacts | Properties pane; hand-editable YAML | Excellent (single-entry patch) | Same key pends | A few KB (parse-cache tax) |
| 3. Fenced data block | Per block; append-only lines merge | JSON source visible; hideable in reading view | Excellent (fence patch) | Per-block prompt | Up to note/file limits |
| 4. `.frostflake/` storage | Whole-file revision; most conflicts | Invisible (dot-folder) | Host-written, stable | Per-file prompt | Large (≤100 MiB sync limit) |
| 5. Bound Base/CSV | Per cell/key — best at scale | Native notes/sheets; searchable | Proven (cell/key patches) | Per-cell/key on overlap | Vault scale; row-shaped data only |

### RECOMMENDATION — Stateful data

**Status: OPEN (awaiting user decision).**

Default to **(5) bound Base/CSV for tabular state** (the artifact is a view
over the user's own notes/sheets — best merge behaviour, fully
Obsidian-readable, no new storage concept) and **(3) a fenced data block
for non-tabular state** (append-only line format so concurrent device
appends merge; host rewrites one fence by byte patch; data stays visible
in the note). Use **(2) note frontmatter only for tiny per-note flags**
(a few KB ceiling). Avoid **(4) `.frostflake/` storage** as a default: it
is invisible in Obsidian, unreachable by generic MCP tools (dot-folder
refusal), and the most conflict-prone — reserve it, if ever, for
host-internal caches, never user data. Option (1) is subsumed by (3) with
worse readability. This replaces the Phase 3 "sidecar file" proposal above
with no-sidecar homes; Phase 3 wording should be updated once decided.

## Open questions for the user

1. **Caps (decided December 12: accepted):** 2 MB inline HTML, ~5 s CPU watchdog, and an 8 KB fence-body
   threshold above which artifacts move to files — confirm or
   tighten/loosen? (Affects `create_artifact` validation errors agents see.)
2. **Trust granularity (decided December 12: remembered per-artifact permissions, Android-style, listed and revocable in Settings; an optional setting, off by default, asks again when the content changes):** per-artifact click-to-run forever, or a
   per-folder/per-file "always run" grant after first approval (hash-keyed,
   revocable)? The design's recommendation is hash-keyed per-file, but it
   is a user-facing default worth deciding explicitly.
3. **GeoJSON tiles:** researched in "Maps" above (shapes-only vs
   self-hostable vector tiles vs public raster tiles vs offline packs,
   with privacy, licence, size, and fit against the per-artifact network
   permission). Recommendation there is OPEN; needs a decision before
   Phase 2.
4. **Network in artifacts:** decided December 12 — allowed in v1 per
   approval, as a remembered per-artifact permission naming its hosts
   (Android-style, revocable in Settings; see `plan.md`). The frame CSP
   below already describes the grant shape; implementation must name the
   hosts at grant time, never widen the default profile silently.
5. **React:** vanilla HTML/JS only in v1; comparison in "Framework" above
   (plain JS vs React/Preact vs vendored Preact+htm with no build step).
   Recommendation there is OPEN.
6. **State:** user wants state without sidecar files if possible; five
   homes compared in "Stateful data without sidecar files" above.
   Recommendation there is OPEN; replaces the Phase 3 sidecar proposal.
7. **Defaults for remote agents (decided December 12: the artifact shows in chat with Save, which makes a standalone artifact; an agent may also embed it in a note under the AI write mode, confirm before apply by default):** when Hermes (or any remote MCP client)
   creates an artifact, should the sink default to "chat card in the
   user's other clients + file on Save", or may it write the file directly
   (still preview-confirmed in its own session)? This decides whether
   `create_artifact`'s no-target form is the default.
