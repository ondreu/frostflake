# Attachment backlinks, size and modified — verification (branch claude/attachment-backlinks)

Stacks on `claude/side-panel-7` (PR #156, head `314232c`), which added the attachment's Info section and left Backlinks, Size and Modified for this change (the user approved a core link query and a `fileInfo` host call). Synthetic vaults only. No generated WASM committed.

## What changed

- **Core (`crates/pkm-retrieval/src/file_backlinks.rs`)**: `file_backlinks(target, paths, notes, limit)` returns the notes that link to or embed a vault file of any extension, each with the link (kind, target, alias, byte range), an `embed` flag and the same block context as note backlinks (`backlink_context::for_link_range`: block text trimmed to about 280 characters, highlight in UTF-16 and bytes). Wikilinks, embeds (`![[Chart.png|300]]`), Markdown links and images (`![](../Assets/Chart.png)`, `%20`, `<…>`) count; code, comments, frontmatter and external URLs do not. Names resolve over every vault file with the existing `LinkResolver` (written path, then the file of that name in the note's folder, then the shortest path); a Markdown link that names no file relative to its note is then read like a wikilink path, as Obsidian does for links written in its shortest-path style. Before a note is parsed, a substring test on the file name (any case, or its `%20` form; any `%` for names a link would percent-encode) skips notes that cannot link to it. `file_backlinks_json` serves WebAssembly.
- **Native (`pkm-vault-fs`)**: `Vault::file_backlinks(path, limit)` (read scope respected: notes outside it are never searched; reuses the stamp-keyed parse cache for note sources) and `Vault::file_info(path)` (size and modified time from metadata, without reading the bytes; same path, scope and link rules as `read_attachment`).
- **Web**: `pkm_file_backlinks` export in the lazy `pkm_workflows.wasm` (next to the graph, which already carries the link and context code); `core.fileBacklinks`; browser host `attachmentBacklinks` (all visible paths, notes outside hidden folders, as the graph) and `fileInfo` from `store.files()` (OPFS `File.size`/`lastModified`; IndexedDB size only; the in-memory store's write counter is not a time, so no Modified there; a lazy server-mode file not fetched yet reports nothing).
- **Desktop**: Tauri commands `file_backlinks` (at most 200 links) and `file_info`; `tauri-host.ts` maps them.
- **MCP**: `read_attachment` takes `include_backlinks` (read-only; at most 50 links plus `total`).
- **UI**: `NoteHost.attachmentBacklinks?(path)` and `fileInfo?(path)`. `AttachmentSections` shows **Backlinks** (same `Backlink`/`Snippet` rows as a note's, one row per linking note, sorted by name; count; "No notes link here yet." only after the query ran; "Backlinks could not be read." on an error; hidden when the host lacks the method or the user hid Backlinks) and **Info** with Kind, Folder, **Size** ("70 bytes", "1.5 KB", i18n keys, reader's number format) and **Modified** (local date and time) when known. On a phone the attachment's ⋯ menu gains **Links & info**, opening the existing sheet with the same two sections (before: no panel for an attachment on a phone).

## Tests

- Rust unit (`file_backlinks::tests`, 8): every link form, `%20` and angle targets, shortest path and same-folder preference, shortest-path Markdown fallback, code/URLs/non-notes ignored, embed flag, limit and total, trimmed context, JSON round trip and refusal.
- Rust integration (`crates/pkm-vault-fs/tests/file_backlinks.rs`, 4): attachments on disk with every link form, a never-linked file's real empty answer, missing file, read scope (an out-of-scope note is never searched, an out-of-scope file is refused), `file_info` size and time, and a 4,000-note vault (one in fifty embeds the chart): cold and warm scans equal and bounded (whole test binary 0.8 s in a debug build).
- MCP (`read_attachment_lists_backlinks_only_when_asked`).
- WASM ABI (`scripts/web_workflows_abi.mjs`): `pkm_file_backlinks` export, embed context, empty answer, bad request status 5.
- UI unit (`packages/ui/tests/attachment-info.test.ts`): size wording in two locales, modified date, grouping of links by note.
- Full runs: `cargo test -p pkm-retrieval -p pkm-workflows-web -p pkm-vault-fs -p pkm-mcp` all pass (including `large_vault_scans` timing guards); `cargo clippy … --all-targets -D warnings` clean; UI unit tests 804/804; `tsc` web and desktop clean. The desktop Rust crate was not compiled here (no WebKitGTK in the session container); CI's desktop jobs build it.
- WASM size: `pkm_workflows.wasm` 1,806,542 → 1,824,484 raw, 437,962 → 440,215 Brotli bytes (cap 450,000). `pkm_web.wasm` unchanged in content; `WEB_BROTLI_CAP` untouched.

## Probe (`scripts/web_side_panel_probe.mjs`, checks "attachment" and phone "attachment sheet")

Seeds `Report.md` (embeds `![[Chart.png|300]]`), `Index.md` (links `[[Loose.txt]]`) and `Never.txt`. Desktop: sections `backlinks, info`; Backlinks count 1, row "Report", snippet `The trend ![[Chart.png|300]] keeps rising.` with the embed marked; Info `Size 70 bytes` and (OPFS) a Modified date; `Loose.txt` lists Index with its sentence; `Never.txt` shows count 0 and "No notes link here yet."; clicking the row opens Report. Phone: the ⋯ menu's Links & info opens a sheet with `backlinks, info`, the marked embed and the size; the row opens Report.

### RED (side-panel-7 build, `314232c`)

```
FAIL chromium/desktop attachment: chromium/desktop: Backlinks, then Info
+ actual - expected
  [
-   'backlinks',
    'info'
  ]
FAIL chromium/phone attachment sheet: locator.click: Timeout 30000ms exceeded.
  - waiting for getByRole('menu', { name: 'More' }).getByRole('menuitem', { name: 'Links & info' })
FAIL chromium: 2 of 15 assertions failed
```

### GREEN (this branch)

`web_side_panel_probe.mjs --browser chromium` 15/15 (OPFS) and 15/15 (`--store indexeddb`); `web_graph_panel_probe.mjs` 7/7.

## Screenshots (`attachment-backlinks/`)

Desktop 1440×900 and phone 412×915, light and dark, before (side-panel-7 build) and after, of `Assets/Chart.png` embedded by `Report.md` (wikilink embed with width) and `Projects/Plan.md` (a relative Markdown image and a bare embed): `before-desktop*.png`, `before-phone*.png` (the ⋯ menu, which had no Links & info), `after-desktop*.png`, `after-phone*.png` (the Links & info sheet).
