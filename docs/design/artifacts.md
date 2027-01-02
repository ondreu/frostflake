# Agent-built artifacts

Frostflake implemented the HTML artifact runtime in December 2026. [Runtime
implementation](#runtime-implementation) describes the supported guest APIs.
[Home page](#home-page) describes Hearth.

This document describes how AI agents — MCP clients, the in-app chat, and remote agents such as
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

## Runtime implementation

Executable HTML runs in a QuickJS guest on a dedicated worker. The guest
receives a virtual document and a bounded message API. Frostflake constructs
the visible preview from an allowlist of elements and attributes. The guest
has no browser Window, native document, storage, fetch, or Tauri IPC.
A host-side watchdog terminates unresponsive workers and the VM also limits
execution time, memory, and stack size. This implements the isolation goals
of the frame proposal below without executing artifact code in a WebView
frame, where a tight loop could prevent the host from stopping it.

Inline classic scripts and the virtual DOM operations used by plain HTML and
the bundled Preact+htm profile are supported (`artifact-guest-dom.ts`),
including `innerHTML`, `querySelector`, `classList`, `dataset`, events that
bubble, timers, animation frames and inline SVG. Canvas, `<style>` blocks,
browser navigation, external scripts and other DOM APIs are not. What a page
may use is written once, in `ai-artifact-rules.ts`, and both the chat and
Hearth's card maker give that text to the model.

**Test run (December 23).** Before the user sees an artifact the AI made, the
app runs it in this same sandbox off-screen, with made-up vault data, and
presses its buttons (`ai-artifact-check.tsx`). Errors with their line, logs,
elements and styles the sandbox drops, and the measured layout at 640 and 360
px (empty, cut off, sideways scroll, weak contrast) go back to the model. It
may repair three times in one reply; what is still wrong after that is shown
with the artifact. The layout is measured, not a picture: no screenshot is
taken or sent.

**Artifact as an object (December 23).** A `.artifact.html` file is its own
object type with a row, a New menu entry and the folder `Artifacts/`. It opens
on the whole panel (`artifact-page.tsx`), with its code one press away; saving
code is checked against the version it was opened from.
A legacy bare HTML fence still uses the static sandboxed preview.

**A plain `.html` file (December 27).** It is not an artifact and opens as a
still page (`html-page.tsx`, [Attachments](../attachments.md#security)). If it has
inline scripts, **Run scripts** gives it to this same runner with an artifact's
rules: no access to the vault without a question, grants for the session only.
The sandbox takes no style sheets, so a running page has the app's look.

**One interpreter, many sandboxes (December 27).** `emscripten-module.wasm` is
compiled once and handed to every worker, which makes its own instance with its
own memory. A worker made ready in advance knows nothing of any page, serves one
page and ends with it. [Measurements](../perf/2026-12-27-hearth-canvas.md).
The broker supports CORS-enabled HTTPS GET requests to approved exact hosts.
It omits credentials and referrers, refuses redirects and app origins, and
size-caps response text.

File artifact grants use their workspace-relative path. Inline artifact
IDs include the note path, fence byte offset and cleaned content revision.
Moving or changing an inline fence can require a new grant. State changes
do not affect the cleaned content revision.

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
| 3 | **HTML app** (inline fence, or `.artifact.html` file) | Opaque-origin sandboxed iframe, click-to-run (see "Security model"); reuses `ArtefactFrame` with a script-enabled profile | Medium | The headline feature: calculators, dashboards, mini-tools, simulators. Claude's render types center on single-page HTML and React components (https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them). Plain HTML/JS, or the vendored Preact+htm profile ("DECISION — Framework"); no build step, no JSX/React. Can keep its own state in a host-managed data section. |
| 4 | **Vega-Lite chart** (inline fence, or `.vl.json` file) | Vega-Embed renders the declarative JSON spec; data either inline in the spec or supplied by the data bridge from a named Bases view | Medium | Vega-Lite is "a high-level grammar of interactive graphics" with "a concise, declarative JSON syntax", compiling specs to Vega automatically (https://vega.github.io/vega-lite/). Declarative JSON is safe to validate, diff, and feed from `evaluate_base` rows — no arbitrary code to run. |
| 5 | **KaTeX math** (fenced ` ```math ` or `$$…$$`) | KaTeX renders synchronously, no page reflow, self-contained with no dependencies (https://katex.org/) | Low | Agents produce formulas constantly; KaTeX is a pure function from TeX string to HTML, trivially sandboxed. Obsidian renders `$$…$$` natively. |
| 6 | **JSON Canvas / Excalidraw embed** | Existing canvas/excalidraw views | Low (already built) | Already supported in core and MCP. An artifact here means: agent creates the file, and `embed_artifact` links it from a note. Listed so agents know to offer it. |
| 7 | **GeoJSON map** — *later, not planned* | Not built. Research is kept in the appendix "Possible later: maps" | — | Left out for now (December 12 user decision). |
| 8 | **Markdown slides** (fenced ` ```slides ` or a note with `slides: true`) | A minimal deck renderer over the note's headings (in-app only); export to HTML/PDF later | Medium | Claude ships Slides templates that export to PowerPoint/PDF (https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them). Low in Frostflake terms if it is "headings become slides, `---` becomes a break". |
| 9 | **Table / Bases view embed** | Existing Bases rendering | Low | Not a new type: `embed_artifact` can insert `![[view.base]]`-style embeds. Included so the type list an agent sees is complete. |

Explicitly not artifacts in v1: React/JSX components (needs bundling or a
runtime; Claude ships them, but Frostflake has no build pipeline for user
content — decided December 12: no JSX/React; the vendored Preact+htm
profile, which needs no build step, is the component option, see
"Framework" below), GeoJSON maps (later, not planned), and anything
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
  `vega-lite`, `math`, `slides`. (Mermaid stays the plain
  ```mermaid fence; `artifact mermaid` is not a form. `artifact` with no
  type is the legacy spelling and means `html`.)
- Attributes follow the type as `key=value` pairs, values bare or
  double-quoted. Recognised in v1: `title="…"` (card heading, default per
  type), `profile=preact-htm` (HTML only; selects the vendored Preact+htm
  runtime, see "DECISION — Framework"), `height=NNN` (pixels, clamped; default per type — the static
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
  access, or bridge permission; `profile` only selects which host-vendored
  runtime is injected and is not a privilege. Privileges come only from the host's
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
| HTML app (plain or Preact+htm profile; optional in-artifact data section) | ` ```artifact html ` fence (default, ≤ threshold), or `name.artifact.html` file | The fence itself, or `![[name.artifact.html]]` | File shows as a file; the fence shows as a code block with source visible in Obsidian (raw HTML text unless an HTML-embed plugin is installed, e.g. the sandboxed-iframe approach in https://community.obsidian.md/plugins/html-widget-embed). Content is never lost — it degrades to source. |
| Mermaid | ` ```mermaid ` fence, or `name.mmd` | The fence itself; `![[name.mmd]]` for the file form | Fence renders natively. `.mmd` file shows as text. |
| SVG | ` ```artifact svg ` fence (default), or `name.svg` | The fence itself, or `![[name.svg]]` | Renders natively, including in reading view (file form). |
| Vega-Lite | ` ```artifact vega-lite ` fence holding JSON (default), or `name.vl.json` | The fence itself; `![[name.vl.json]]` for the file form | Fence shows as a code block with JSON source; file shows as a file. No silent breakage. |
| KaTeX math | `$$…$$` or ` ```math ` fence | Inline/display math | Renders natively (`$$…$$`); the fence form shows as text. |
| GeoJSON | Later, not planned (appendix "Possible later: maps") | — | — |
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
  switch in v1. After the first Run the user's choice is remembered as a
  per-artifact permission (decided December 12; see "The data bridge").

### Limits

- Size: refuse to render (show source + reason) above a byte cap for
  inline frames (2 MB HTML, accepted December 12). Oversized artifacts still open Full screen.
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
- The **query bridge** is read-only and query-shaped: "run this named
  Bases view / `evaluate_base`-equivalent query and return rows". Named
  queries only (tasks, search, recent notes, frontmatter, Bases views),
  aggregate-only where possible (the artifact asks for a chart's data, not
  the vault). The home page ("Home page" below) defines the full set.
- Permission is per artifact (a recorded grant keyed by file path or home
  card id plus content hash), asked once, revocable in Settings. Per the
  December 12 user decision (`plan.md`), grants are Android-style
  remembered permissions, and an optional setting asks again when the
  content changes; it is off by default. The content hash excludes the
  artifact's data section (see "Stateful data: inside the artifact"). Network
  access follows the same model: allowed per approval, naming its hosts,
  never a vault-wide widening. This mirrors the direction of Claude's
  connector-backed Live Artifacts
  (https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them)
  but stays local: the bridge can only call what MCP already calls
  read-only.
- Writes from an artifact never touch bytes. There are exactly two write
  channels, both through the shared core: the artifact's own **data
  section** (`frostflake.state`, a byte patch of that section only), and
  the **action bridge** (a fixed verb list such as append to the daily
  note, toggle a task, create a note from a template; each verb its own
  named permission, revision-checked, audited, undoable, and only from a
  user gesture; see "Home page"). Anything broader is a `preview_batch`
  plan the user confirms before `apply_batch`, the same
  confirm-before-apply the agent dock already uses. An artifact can never
  rename, delete, or write an arbitrary path or byte range.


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

**Phase 2 — data-shaped artifacts and state.** Vega-Lite fences fed inline
or from a named Bases view via the query bridge (per-artifact grant,
hash-keyed); Markdown slides renderer; the in-artifact data section and
`frostflake.state` (`get`/`append`/`replace`), with the record-union merge
rule in `pkm_core::merge` and the content-hash exclusion; the vendored
Preact+htm profile (declaration, pinned versioned injection, integrity
check).

**Phase 3 — home page.** `.frostflake/home/` (`layout.json`, `cards/`),
the grid with edit mode and phone single column, the dedicated home MCP
tools under the AI write mode, the prebuilt card templates, "Add card with
AI" with the card-making skill, the query bridge and the action bridge with
their named permissions, lazy rendering, the new-vault seed, and the
external-vault opt-in.

Maps are not in any phase; see the appendix "Possible later: maps". There
is no sidecar-file phase: state lives inside the artifact.

## Framework: plain HTML+JS vs React/Preact

This section records the comparison behind the December 12 framework
decision: plain HTML/JS, React/Preact with JSX, and the middle option. The app itself is built with React 19 + Vite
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
consistent. That is a real cost; it is why the Preact+htm profile is a
first-class option and why in-artifact state (below) is decided.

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
`<script type="module">`, and the host injects the small vendored files into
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

### DECISION — Framework

**Status: DECIDED (December 12, user decision).** Artifacts are **plain
HTML + JS (+ SVG/Canvas/web components)**, and a **vendored Preact+htm
profile is a first-class v1 option**. There is no build step, no JSX, and
no React. The reasoning above stands: JSX needs a transpiler or a
bundler-in-the-app and would force compiled output into the vault, while
Preact+htm keeps the source readable, hand-editable and diffable.

**Declaring the profile.** An artifact opts in explicitly; the default is
plain:

- File form: `<meta name="frostflake-profile" content="preact-htm">` in
  the artifact's `<head>` (or before the first element).
- Inline form: the fence attribute `profile=preact-htm` on the info
  string (` ```artifact html profile=preact-htm `). If both are present
  the fence attribute wins.
- Unknown profile values degrade like unknown attributes: the artifact
  runs as plain HTML (so a Preact artifact fails visibly rather than
  getting an unreviewed runtime). A profile is **not a privilege**: it only
  selects which host-vendored files are injected; it cannot widen
  `sandbox`, the CSP, network or bridge permissions.

**Injecting the pinned runtime offline.** For `preact-htm` the host inserts
the runtime into the frame document itself, after the injected CSP and
before any artifact byte:

- The runtime is **vendored in the app bundle** (Preact, hooks, signals,
  htm) and served from the host as inline script text into the `srcdoc`
  (or a `blob:` module URL created by the host), so it needs no network
  and no `connect-src` or `script-src` host entry. The same frame CSP
  applies unchanged (`default-src 'none'; script-src 'unsafe-inline'…`,
  `connect-src 'none'`); the runtime gets no extra privilege and cannot
  reach the parent or bridge channels except through the same shim every
  artifact gets.
- It is **versioned and integrity-checked**: the profile name carries a
  version (`preact-htm@1` is what `preact-htm` resolves to in v1; an
  artifact may write the full form to pin), the vendored files are hashed
  at build time, and the host verifies the SHA-256 against the build-time
  manifest before injecting. A host that ships a newer runtime keeps
  serving the old pinned one for artifacts that name it, so artifacts
  written today still run on a later app version. Upgrading a profile
  version is a deliberate artifact edit, never silent.
- The artifact imports from a fixed global (`window.preact`,
  `window.preactHooks`, `window.htm`, and `html = htm.bind(preact.h)`
  pre-bound) rather than a URL; no `import` from a CDN, which the CSP
  would refuse anyway.
- SKILL.md teaches the dialect (agents know JSX better than htm tagged
  templates: components are `<${Foo}>`, spread is `...${props}`), and
  offers the plain profile as the default for small artifacts.

## Stateful data: inside the artifact

**Status: DECIDED (December 12, user decision).** State lives inside the
artifact itself. There is no sidecar file and no `.frostflake/` state
store for artifacts in notes or in the vault. (Home-page cards are the
one place under `.frostflake/`; they are whole artifacts that keep their
own state in the same way — see "Home page".) The earlier comparison of
five homes (inside the artifact, note frontmatter, a separate fenced data
block, `.frostflake/` storage, a bound Base/CSV) led here; of those,
`.frostflake/` storage is dropped (invisible in Obsidian, unreachable by
generic MCP tools because of the hidden-folder refusal, SECRET-01 in
`plan.md`, and the most conflict-prone), a separate data fence is folded
into the in-artifact section below, note frontmatter stays a
possibility only for tiny per-note flags (it taxes every parse of the
note, `docs/perf/2026-12-12-large-vault.md`), and a bound Base/CSV stays
for tabular data (below).

### The data section

An artifact has at most one **host-managed data section**:

- **HTML file artifacts and inline `artifact html` fences** (the Preact
  profile included) carry it as one block, by convention the last element:

  ```html
  <script type="application/json" data-frostflake-state="ndjson">
  {"id":"01J…","ts":"2026-12-12T08:00:00Z","d":"a1","v":{"habit":"read","done":true}}
  {"id":"01J…","ts":"2026-12-12T21:10:00Z","d":"b2","v":{"habit":"walk","done":true}}
  </script>
  ```

  The body is **newline-delimited JSON, one record per line**. The same
  block works in a file and inside a fence body, so there is one format,
  not two. Other artifact types hold no state in v1 (SVG, Vega-Lite and
  slides are not interactive in a way that writes data).
- Each record is one JSON object on one line with a host-assigned `id`
  (sortable, unique), a timestamp `ts`, the writing device `d`, and the
  artifact's own payload `v` (any JSON). Deletion is a **tombstone
  record** (`{"id":…,"del":"<target id>"}`), not a removed line, so a
  merge cannot resurrect it; `replace` (below) compacts tombstones away.
- The host escapes `<` inside strings as `<`, so a record can never
  close the `<script>` element or inject markup; records that are not one
  valid JSON object per line are kept byte-for-byte and skipped on read,
  never rewritten, so a hand edit in Obsidian cannot lose neighbours.
- **Size cap (proposed): 256 KB for the section, 16 KB per record.**
  Beyond the cap `append` fails with `state_full`; the artifact can
  `replace` with a compacted set, or the user binds a Base/CSV instead.
  The cap sits inside the 2 MB render cap and the 100 MiB sync file limit
  (`docs/sync.md`); it is a constant to confirm with the other caps.

### Who writes it

Never the artifact. The frame has no vault access; the artifact calls the
host over the validated `postMessage` channel, and the **host writes the
section as a byte patch through the shared core**, exactly like a Mermaid
fence edit: a revision-checked range change through `apply_batch`
semantics, so every byte outside the section (code, prose around a fence,
BOM, CRLF, final newline) is preserved. The patch touches only the data
section. State writes are the artifact recording the user's own gesture
in its own section, so they do not ask for confirmation one by one (that
would make a tracker unusable); they are bounded to that one section,
appear in version history and recovery like any other write, and are
refused as `read_only` while the vault is open read-only (external vaults
before the user confirms editing) — the artifact keeps its session-only
copy in memory and is told so. Agents that edit the artifact through
`update_artifact` preserve the section byte-for-byte unless the edit says
otherwise.

### Artifact API

Available to any HTML artifact (both profiles) as `frostflake.state`,
provided by a host-injected shim before artifact bytes, like the CSP:

| Call | Behaviour |
| --- | --- |
| `frostflake.state.get()` | Resolves the current records (tombstones applied), in `(ts, id)` order. Re-fires `frostflake.state.onchange` when a sync brings new records. |
| `frostflake.state.append(record)` | Adds one record as one new line at the end of the section. Cheap, merge-friendly, the default way to write. Resolves the stored record with its `id`. |
| `frostflake.state.replace(records)` | Rewrites the whole section (compaction, bulk edit, reset). It carries the revision the artifact last read; if the section changed since, it fails with `state_conflict` and returns the current records so the artifact can re-apply its change. |

### Sync merge, conflicts, Obsidian, bytes

- **Concurrent appends (two devices):** the sync three-way merge treats
  code blocks conservatively (`docs/sync-auto-merge.md`: same-place code
  edits pend), and two appends at the end of one section are the same
  place for a plain text merge. This design therefore needs **one new
  merge rule in `pkm_core::merge`**: when both sides changed only inside
  the data section of the same artifact, the result is the union of
  records by `id`, ordered by `(ts, id)`, tombstones winning over their
  target, with every other byte taken from the unchanged three-way result.
  Without that rule the fallback is the existing per-block pending
  conflict, which is safe but fires for the common case of two devices
  ticking a habit.
- **`replace` and true conflicts:** a whole-section rewrite on one device
  against a change on another cannot be unioned; it goes through the
  **existing pending-conflict flow** (a prompt, history holds the loser,
  no conflict-copy files, nothing lost). The artifact sees `state_conflict`
  while its own write is local, and `onchange` after the user resolves.
- **Obsidian:** the section is visible source at the bottom of the HTML
  file or the fence — readable, copyable, hand-editable, never lost, and
  the host hides it in the rendered fence view. A reader without
  Frostflake sees the data as lines of JSON, which beats an invisible
  store.
- **Byte preservation:** state writes are byte patches against the
  section; tests (red first, on a synthetic vault) must show every byte
  outside it identical, including CRLF and a note edited externally
  between two writes.
- **Content hash:** the section is **excluded from the trust content
  hash**. The hash is computed over the artifact with the section's body
  removed, so saving data never triggers the optional "ask again when
  content changes" prompt; changing the code does. Code is never allowed
  to hide inside the section: the host treats its body strictly as data
  (it is delivered over the bridge, not executed, and an artifact cannot
  smuggle script into it because only `application/json` content is kept).

### When to bind to a Base/CSV instead

For **tabular data the user also works with in notes** (expenses, a
reading list, tasks with fields), the artifact stays a view over a `.base`
or `.csv`: it reads `evaluate_base` / `read_sheet` rows through the
query bridge and writes cells or properties through `set_cell` /
`set_frontmatter` batch items (`docs/design/mcp-tool-gaps.md`). Merge is
per cell and per key (`docs/sync-auto-merge.md`), the data is plain
Obsidian-native notes and sheets, and sheet edits keep BOM, CRLF and every
other byte (`docs/verification.md`). Rule of thumb for the skill file:
data that belongs to the artifact (a habit log, a scratchpad, settings) goes
in its data section; data that belongs to the vault (rows other notes and
views also use) is bound.

## Home page

**Hearth** follows the [approved visual and layout handoff](hearth.md). The home
page is a **grid of artifact
cards**, stored in `.frostflake/home/`. The user chose a grid of several
cards over one large artifact holding everything, because one big artifact
loses modularity: a card can be added, removed, replaced, moved or
rewritten by an agent on its own. It also lives in `.frostflake/` and not
in a note such as `Home.md`: the cards are app-specific UI, not content
the user reads in Obsidian.

### Storage

```text
.frostflake/home/
  layout.json            grid: which cards, where, how big
  cards/<id>.html        one artifact file per card, own in-artifact state
```

`layout.json` (schema version 1, written through the validated config
path with byte-stable formatting like `pinned.json`: unknown fields
survive, one trailing newline):

```json
{
  "version": 1,
  "columns": { "wide": 12, "medium": 8, "phone": 1 },
  "cards": [
    {
      "id": "c_8f3a",
      "artifact": "cards/c_8f3a.html",
      "title": "Tasks",
      "template": "tasks",
      "grid": {
        "wide":   { "x": 0, "y": 0, "w": 6, "h": 4 },
        "medium": { "x": 0, "y": 0, "w": 8, "h": 4 }
      },
      "phoneOrder": 1,
      "permissions": ["query:tasks"]
    }
  ]
}
```

- Positions are on a **column grid per breakpoint** (`wide`, `medium`) and
  a **phone single column** whose order is `phoneOrder` (the phone has no
  x/y). A breakpoint missing for a card is derived from the nearest larger
  one and repacked, so a card added on desktop appears on the phone
  without a manual step.
- Each card is a **complete artifact file** (`cards/<id>.html`, HTML
  profile or Preact+htm profile) and keeps its **own state in its own
  data section** (see "Stateful data: inside the artifact"). Moving the
  card file moves its data; deleting the card deletes its data (version
  history keeps it, so recovery works).
- `permissions` mirror the per-artifact grants (below); the grant record
  itself is the source of truth in Settings, not this list.

### Sync

The folder syncs like `.frostflake/chats/` (device sync includes
`.frostflake/`; `docs/sync.md`, exclusions). Merge rules:

- `layout.json` merges **per card entry, keyed by `id`**: two devices
  adding different cards both keep theirs; edits to different cards or to
  different fields of one card merge.
- A concurrent **move or resize of the same card** resolves
  **last writer wins for position only** (that card's `grid` and
  `phoneOrder`, by timestamp); it never drops a card and never touches the
  card's file or other fields.
- A concurrent remove on one side and a move on the other keeps the card
  (the conservative outcome); the removal can be repeated. A removed card's
  file stays recoverable from history.
- Card files are ordinary artifact files: their data sections merge by
  the record-union rule, their code by the usual conservative rule.
- Not visible in Obsidian by design. Because the cards are not notes, two
  actions make them portable: **Export card** (writes `name.artifact.html`
  into the vault through the normal batch preview) and **Copy to note**
  (inserts an inline `artifact html` fence under a chosen heading,
  including a copy of the current data section).

### MCP

Generic note tools refuse hidden folders (SECRET-01), and that stays. The
home page is reached only through **dedicated home tools**:
`list_home_cards`, `add_home_card`, `update_home_card` (code or fields),
`remove_home_card`, `move_home_card`. They write through the shared core
under the **AI write mode** (`docs/design/mcp-connect.md` §7.0): read-only
connectors do not see the write tools; the default **confirm before
apply** shows each change as a preview (a card's source and its grid
position) and applies only after the user confirms; **undo instead of
confirm** applies at once with a one-click undo. The same scope and
folder rules as other MCP writes apply; the tools never take a path, only
a card id, so they cannot be used to reach other hidden folders.

### Prebuilt card templates

The app ships a small template set the user can add, edit and remove like
any card (a template is just an artifact the host copies into
`cards/`):

| Template | What it does | Needs |
| --- | --- | --- |
| Tasks | Due work from every note, completed in place | tasks; toggle task |
| Daily note | Today's date and first lines, one line to add | daily note, note preview; append, create, open |
| Quick capture | Text saved to Inbox | capture to Inbox |
| Notes | Opened last, opened most | recent and frequent notes |
| This week | Seven days with daily notes and due tasks | tasks, daily notes; toggle task |
| Habits | Named habits with a week of ticks and a streak, in daily notes or a CSV file | manifest-declared `vault:query`/`vault:action` scopes ([vault API](artifact-vault-api.md)) |
| Pinned notes | The pinned list (`.frostflake/pinned.json`) | pinned notes |
| Note | The first lines of a chosen note | selected note, note preview |
| Look back | A note from a year, month or week ago, or an older one | resurface, note preview |
| Month | A month with daily notes and due tasks | daily notes, due days, tasks; toggle task |
| List | The checkboxes of one chosen note | checkboxes; toggle task, append to that note |
| Focus timer | 25 minutes of work, 5 of break | nothing |
| Clock | Time, week and other cities | nothing |
| Snowflake | The day's crystal, grown by finished tasks | done days, daily notes |
| Valley | A village with a lit window for each task due | tasks; toggle task |
| Constellation | Notes as stars, their links as lines | pinned, recent and frequent notes, note links |
| Snow globe | An old note in the snow | resurface |
| Breathe | One minute of slow breaths | nothing |

Behaviour and trust rules: [Hearth, Built-in cards](hearth.md#built-in-cards-december-22-2026). The queries added for them return host tokens, titles, days and plain text, never a path: `frostflake.query.dailyNotes({ from, to })`, `notePreview({ token })` for a token from an earlier query, `resurfaceNote({ skip })`, `dueDays({ from, to })` with the number of open tasks due each day, `doneDays({ from, to })` with the number finished each day, `noteLinks({ tokens })` with the links among up to 50 notes the page already has (it reads those notes alone and says nothing of a link to any other), and `checkboxes({})` for the note chosen for the card. `frostflake.host.clock({ zones })` and `frostflake.host.cities({ text })` give what the sandbox lacks, the 12 or 24 hour clock and time zones; they say nothing about the vault and need no permission. A tasks row carries its note as `{ token, title }`.

**Add card with AI** opens the AI chat with a **card-making skill**
loaded (the artifact types, grid sizes, the bridge API, the Preact+htm
profile and the rule "ask for the narrowest permission that works"); the
result is inserted through `add_home_card` under the AI write mode, so the
default shows a preview first.

### Bridges and permissions

The app's own unchanged cards need no question (December 22, 2026); the rest of this section is about every other card.

A card sees the vault only through two narrow bridges, never raw file
access, and each is a **named per-artifact permission**, Android-style:
asked once per capability with plain wording, remembered, listed in
Settings and revocable, with the same optional "ask again when the code
changes" setting (off by default). Data-section changes do not count as a
code change.

- **Query bridge (read-only).** Named queries only, executed by the host
  with the same read paths MCP uses: a tasks query (`query_tasks`),
  search, recent notes, pinned notes, frontmatter, and a named Bases view
  (`evaluate_base`). Rows come back size-capped and aggregate-friendly. A
  card granted `query:tasks` cannot read note bodies, and a card with no
  query permission has no read access at all.
- **Action bridge (narrow writes).** A fixed verb list, each its own
  permission: append a line to the daily note, toggle a task, create a
  note from a named template. Each action is a revision-checked plan
  applied through the shared write path (`apply_batch` semantics, audited,
  undoable), runs only from a user gesture in the card, takes no path or
  free-form byte range from the artifact, and is refused while the vault
  is read-only. The artifact never writes bytes, renames or deletes.

### The whole vault, with one permission

(User, December 27, 2026.) A page that needs more than the narrow bridges has
`frostflake.vault`: the calls the app's AI has, by the same names in camel case
(`move_task` is `moveTask`).

- **One write path.** `artifact-vault-calls.ts` plans a change with the AI's own
  tools (`ai-tools*.ts`, `ai-change.ts`) and writes it through the same
  revision-checked host calls. It adds only the form of the answers: data
  instead of text for a model. A change that cannot be undone is refused, and so
  are changes to other pages.
- **One permission**, "Read your vault" or "Read and change your vault", asked
  at the first call, for everything the code needs. It holds for exactly the code
  the user allowed, whatever "Ask again when code changes" says, and is listed
  and revocable in Settings. The narrow permissions stay for pages that need only
  those.
- **Out of reach**: hidden folders and with them settings, keys and AI chats.
  `pageHost` is a list of the host calls that are open, not of those that are closed.
- **What a page may not write** (`artifact-vault-guard.ts`): the code of a page in
  a note, a base whose formulas make pictures, a packed drawing, and template
  code other than a name or date format that stands alone between spaces, quotes or
  brackets. A template can be filled in later (a daily note), so the result cannot
  be checked; alone, it cannot join its neighbours to an address.
- **A page in a note** that holds template code, in the page or around it, does not
  get the vault: used as a template, the note could let the page out of its block.
  As a file of its own it may. Nor does a page fill in a template with a page in it,
  move one into the templates folder, or put template code into a name.
- **Web addresses.** An address can carry notes ("https://host/?d=…"), and
  pictures, covers and frames load by themselves. So any address a page writes
  that the vault does not have yet needs the permission for the internet for its
  host, with the sentence "This page could send your notes to <host>.". It counts
  however it is written (letters by number, templates, properties, canvas cards),
  and also for the narrow calls of a page that may read the vault. The whole file
  before and after is compared, so it cannot be put together from pieces. What
  the user has already may stay and move. No markup is parsed: patterns for
  pictures were tried first and a reviewer got past them in many ways.
  A user's template that puts an address together ("https://host/?d={{title}}")
  is asked about too, before it is filled in: the page gives what goes into it.
  Names, date formats and simple filters are read with the page's own values; a
  template with other code (`{% if %}`, `{% set %}`, comments, cut blanks) a page
  cannot fill in, because what comes out cannot be told beforehand.
  A mail link (`mailto:`) is an address of its reader's domain.
- **The Trash** hides files of hidden folders from a page, and a page cannot delete or bring
  back other pages (.html files). A note with a page in it goes there and back like any
  note: nothing in it changes, and its page still needs the user's word to run.
- **Reading** is open: a page may read notes with the code of other pages in them, and
  .html files as text. Only their code stays as it is.
- **A permission taken back** while a question is open stops the change that waited for it.
- **The internet.** A page that may read notes and also names a host, or asks for
  one later, says "This page could send your notes to <host>." in the question.
- **Changes elsewhere.** A page hears `refresh` (`frostflake.vault.onchange`)
  after its own changes and after others. While something is dragged it waits.
- **Trying a page** uses a small made-up vault that remembers changes
  (`artifact-vault-sample.ts`).

### Gestures, dragging and keys

A click, a drop, a key, a sent form, or a changed tick box or list is a gesture.
Its handler may make up to 200 vault changes, one after another, as long as each
call follows within 1.5 seconds of the answer before it, and for a minute at
most; the time the user is asked something in does not count. All of them are
one Undo. Two gestures whose changes mix (two quick presses) are one Undo, too. Load, timers, typing and events the page makes
itself are no gesture.

The sandbox has no layout, so the app follows the pointer (`artifact-drag.ts`):
`draggable="true"` on an element or a shape of a drawing, then `dragstart`,
`dragenter`, `dragover`, `dragleave`, `drop` and `dragend` reach the page with
`dataTransfer`. With a mouse a drag starts after 6 pixels; a finger rests a
moment first, so that it can still scroll; on drawings it starts at once.

### One click, one action

(`artifact-gesture.ts`; December 24, 2026)

For the narrow bridges: every `action.*` call, `state.append`, `state.replace` and the first request to
a network host need the user's click. The host makes a pass for a real click;
the sandbox says which click handler a call came from, also after a short
`await` in it. The first call that needs the click uses the pass up. It lasts
1.5 seconds. A call on load, from a timer, after a later click, or a second
action from the same click is refused, and the refusal names the call, the
reason and the pattern that works.

`data-open-note="<token>"` on an element opens that note at a press, without a
script. The host does it, with the same permission and the same pass; the token
must come from a query the artifact made. A button inside a row keeps its own
use.

`frostflake.action.appendNote({ note, line })` adds one line at the end of any
note, as `appendDaily` does for today's. `note` is a path or a name only one
note has; `token` from a query works too. Permission is per note
(`vault:action:append-note:<path>`): the question names the note and the first
line, another note is another question, and Settings lists and revokes each.
Hidden folders, drawings, a read-only vault and a name more than one note has
are refused before the question. The line is added to the note as it is after
the answer. Every line can be undone.

### Rendering and limits

- **Lazy render:** only cards in or near the viewport run; the rest show
  their last static snapshot or a placeholder, and an off-screen card is
  suspended, so a home of twelve cards costs a few live frames.
- The same limits as any artifact: 2 MB size cap, about 5 s CPU watchdog,
  one bounded guest worker per active card and **no network by default**
  (a card that asks for hosts needs the named per-artifact network
  permission, like any artifact).
- Click-to-run applies: a card that arrived by sync, or from an agent,
  shows "Run" until the user allows it; a template the user just added
  from the app's own set runs at once.
- Both **density modes**, shared semantic Glacier tokens exposed to the
  card through CSS variables, and 8px grid gaps; the grid is the same
  component on desktop, web and phone (single column).
- **Edit mode** (toggled on the home page) shows drag handles and resize
  corners, Add card, and per-card menu (Edit source, Export card, Copy to
  note, Permissions, Remove). Moving and resizing write `layout.json` only.
  Phone edit mode reorders; it does not resize.

### New vault and external vault

- A **new Frostflake vault** gets Tasks, Notes, Quick capture and Daily
  note. Search lives in the Hearth header. Add the home folder through
  `pkm_objects::seed::seed_plan` so that the existing seed
  safety rules apply (a non-empty folder is refused with nothing
  written).
- An **opened external vault** gets nothing: `.frostflake/` inside an
  external vault is still a write, so nothing is written until the user
  confirms editing and then opts in (Add card, or "Set up home page"); until
  then the home shows a read-only empty state with the offer. Cards that
  need only reads (tasks, recent notes) can render from a read-only vault
  held in memory as session-only cards.

## Open questions for the user

Decided December 12 (user answers, `plan.md`):

1. **Caps: decided (accepted).** 2 MB inline HTML, ~5 s CPU watchdog, and
   an 8 KB fence-body threshold above which artifacts move to files. The
   state-section cap (256 KB, 16 KB per record) is proposed with them.
2. **Trust granularity: decided.** Remembered per-artifact permissions,
   Android-style, listed and revocable in Settings; an optional setting,
   off by default, asks again when the content changes (the data section
   is excluded from the hash).
3. **Network in artifacts: decided.** Allowed in v1 per approval, as a
   remembered per-artifact permission naming its hosts (Android-style,
   revocable in Settings). The frame CSP in "Security model" describes the
   grant shape; implementation names the hosts at grant time and never
   widens the default profile silently.
4. **Framework: decided.** Plain HTML + JS plus a vendored Preact+htm
   profile, no build step, no JSX/React ("DECISION — Framework").
5. **State: decided.** Inside the artifact, one host-managed data section;
   no sidecar and no `.frostflake/` state; Base/CSV binding for tabular
   data ("Stateful data: inside the artifact").
6. **Defaults for remote agents: decided.** The artifact shows in chat
   with Save, which makes a standalone artifact; an agent may also embed
   it in a note under the AI write mode (confirm before apply by default).
7. **Maps: decided, not planned.** Left out for now; research kept in the
   appendix "Possible later: maps".

Decided December 12, about the home page (user answers, `plan.md`):

1. **Name and look: decided.** The home page is called **Hearth**. Its
   default look is fireplace-like: calm and subtle like today's Quick
   access view, but warm and cozy instead of snowy and cold. It uses the
   shared semantic tokens in both themes; the warmth is a background and
   accent treatment, not a new palette for the rest of the app.
2. **Action bridge: decided.** An action from a card applies at once from
   the user's click, with undo. A **display a note** card (renders a chosen
   note read-only) is part of the template set.
3. **Read-only external vault: decided.** Cards may run session-only
   (layout and card state in memory, nothing written) until the user
   confirms editing.
4. **Where it shows: decided.** Hearth is the default for new Frostflake
   vaults. Desktop and phone may independently choose Quick access.
5. **Seed cards: decided in the handoff.** Tasks, Notes, Quick capture and
   Daily note. Search is part of the Hearth header.
6. **Sync and sharing: decided.** Cards sync with the vault. Sharing a
   card to another vault, and publicly, should be possible; permissions
   are asked again on the receiving side and a shared card carries no
   grants.

## Appendix: Possible later: maps

Status: **not planned** (December 12, user decision: maps are left out for
now). This appendix keeps the research so a GeoJSON map artifact can be
picked up later without redoing it; nothing in it is in any phase.

A GeoJSON map artifact (listed as "later, not planned" in the type table) would render the agent's own points, lines and polygons.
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
  server on the user's own server host/local network sees nothing leave the home.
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

### If maps are ever built

**Status: not planned.** If they are, the research points to this order. Default to **(i) shapes/SVG only** in the first GeoJSON phase: zero privacy
cost, zero licence surface, zero network grants, ships offline. Add basemaps
only behind the already-decided per-artifact network permission, with
**(ii)/(iv) self-hostable vector tiles / user-downloaded PMTiles packs** as
the supported full-map path (attribution always on-map; packs device-local,
never vault-synced; worker-src widening reviewed). Do **not** make **(iii)
public raster tiles** a default or a bundled endpoint: it leaks browsed
places on every view, conflicts with the frame's no-referrer rule, and its
provider terms forbid the offline use Frostflake needs.
