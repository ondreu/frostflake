# Attachments and getting content in

Design-first audit and target journey for paste, drag and drop, the
attachment folder, rename/move, previews, large files, Android share, folder
import, and what MCP can do with attachments. Written December 13, 2026 on
`iris/refine-attachments` (from `origin/main` a2da34b). No restyling: new UI
uses the existing components and tokens; behaviour, flows and copy only.

## Current journey

The core planner (`crates/pkm-core/src/attachments.rs`) already decides one
rule for every host: an external Obsidian vault's `.obsidian/app.json`
`attachmentFolderPath` (`/`, `./`, `./sub`, or a named folder) wins, else our
default `Attachments/`; names are made unique (`name 1.ext`) and never
overwrite; traversal, hidden or separator names are refused. The vault layer
(`crates/pkm-vault-fs/src/attachments.rs`) writes staged, link-free, audited,
64 MiB capped, and reads with scope checks. The web host re-implements the
folder/name rules in TypeScript (`apps/web/src/browser-host.ts`) and writes
through the browser store with `writeIf` (never overwrite).

Getting content in today:

- **Paste into a note**: the rich editor imports pasted files and inserts
  `![[...]]`/`[[...]]` at the cursor (`packages/ui/src/rich-editor.tsx`
  `paste`/`importFiles`); plain text keeps the old path. Read-only vaults get
  the text path silently when files are pasted.
- **Drop files into the editor**: web `handleDrop` imports and inserts at the
  drop point; desktop native drops arrive as absolute paths
  (`apps/desktop/src/drop.ts` + `import_paths`) and insert at the point under
  the pointer. A note changed meanwhile reports that the files landed but the
  links could not be inserted.
- **Drop files onto the explorer**: rows carry `data-drop-folder`; a folder
  row means that folder, a note row its folder, empty space the vault root.
  The web explorer imports file bytes; the desktop imports natively. Failures
  are reported per file.
- **Drop a link**: `dataTransfer` text/uri-list is ignored everywhere. Dropping
  a link from a browser onto a note does nothing (the editor's drop handler
  returns early with no files), and onto the explorer it is silently dropped.
- **Attachment folder setting**: there is no user setting. Our vaults always
  use `Attachments/`; an external vault's `attachmentFolderPath` is honoured.
  The explorer drop target is the only per-import override.
- **Rename/move a note**: moves are planned in the shared core
  (`crates/pkm-retrieval/src/link_update.rs`) and applied through the
  revision-checked batch. Inbound links and canvas file cards are rewritten.
  Relative Markdown image/link targets of the moved note itself are repaired
  by `plan_attachment_updates` — but only Markdown-form targets:
  `relative_targets` skips `[[...]]`/`![[...]]` wikilink embeds, so a moved
  note that embeds a neighbour with a relative wikilink (`![[img.png]]` in a
  `./`-folder vault) loses the embed silently.
- **Previews**: opening a file shows images inline (with full screen and
  native conversion for formats the webview cannot decode), text read-only,
  and everything else (PDF, audio, video, office) as a card with "Open with
  the default app" / "Download" and, on the web, "Open in a new tab" for PDF
  and media. Embedded PDF/audio/video in a note render as a plain link
  (`EmbedSpan` returns "other"), even though the import embed for those kinds
  is `![[...]]`. There is no in-app PDF page or media player.
- **Large files** (changed December 29, 2026; limits in
  [attachments.md](../../attachments.md)): imports are copied piece by piece. Reads cap at 64 MiB; text at 2 MiB. An over-limit
  import in a multi-file paste stops at the first failure and earlier files
  stay imported with their embeds already inserted.
- **Share to app (Android)**: text and files open the native capture sheet and
  land in the Inbox, also with the app closed
  (`docs/design/flows/daily-inbox.md`, "Quick capture on Android"). A file over
  64 MiB or one that cannot be read is named in the capture. A camera photo
  over 64 MiB stays on the phone until the user decides about it there.
- **Importing a folder of Markdown**: no flow. The welcome screen opens a
  folder in place (desktop) or creates an empty vault (web); there is no way
  to copy a folder from another app into the current vault. On the web there
  is no picker for it because the store is the vault.
- **MCP**: no attachment tools. `list_notes`/`list_files`-style listing
  reports other files with a `file_kind` from the name; `read_note` covers
  text modes. An agent cannot read an image/PDF's bytes or metadata, nor
  import a file (generated chart, screenshot, downloaded PDF) into the vault.
  There is also no way to ask where an import would land.

### Friction points, ranked

1. **MCP cannot touch attachments at all.** Agents produce images and fetch
   PDFs constantly; today they can only link, never attach or inspect. This
   is the biggest everyday gap for the primary user (the coding session and
   Hermes write most content).
2. **PDF/audio/video embeds fall back to a plain link in the note**, although
   the import embed deliberately writes `![[...]]` for those kinds. The user
   pastes a PDF, sees `![[...]]`, and clicks through to a card instead of a
   page. On the web the platform could show the PDF and play media inline.
3. **A dropped link does nothing.** Dragging a browser link (or a file from
   another app that arrives as a URI) onto the editor or explorer silently
   fails, which reads as "the app ignored me".
4. **Relative wikilink embeds break silently on note move** (above). Data is
   not lost, but the note is quietly wrong after a routine rename.
5. **No attachment-folder choice for our own vaults.** Users cannot keep the
   Obsidian-style `./` beside-note layout or choose another folder without
   editing JSON they cannot see; and the web copy of the folder rule has
   already diverged (an invalid `"./../x"` setting yields `null` → default
   folder on the web, but an `invalid_attachment_name` error on desktop/MCP).
6. **Folder import is missing.** Moving a folder of Markdown from another app
   means opening it in place and confirming editing, with no copy-into-vault
   path — the common "bring my notes over" case.
7. **Android share covers text only**, with no feedback for file shares, and
   the generated-project script is the only place the contract lives.
8. **Large-file and failure feedback is uneven**: the rich editor's paste
   failure goes through `errorMessage` (good) but the read-only drop message
   and two paste-path statuses are hardcoded English, not i18n keys; a
   multi-file paste aborts mid-way with earlier embeds inserted and no
   summary. The 64 MiB cap itself is right and stays.
9. **Folderless embeds rescan the vault**: a bare `![[img.png]]` with no
   resolver hit probes `fileKind` on up to two candidates (fine), but the
   `.base`/artifact fallbacks and the general miss path run `resolveLink`
   over the whole file list per embed per render — acceptable today, noted
   for the parity table, not changed here.

## Target journey

One sentence: anything the user or an agent brings in — pasted, dropped,
shared, or imported — lands in the vault under one folder rule, never
overwrites, says plainly what happened, and opens in the app where the
platform allows.

- **Paste/drop a file into a note** (unchanged mechanics): import, insert the
  embed at the cursor/drop point. New: a dropped link inserts the link text
  (the URL, shortened as the editor already renders links); a dropped
  link onto the explorer reports plainly that links are not imported.
- **Drop files onto the explorer** (unchanged targets): folder → that folder,
  note row → its folder, empty space → root. New: the result message names
  the folder that was used.
- **Attachment folder**: a per-device Settings choice (default folder,
  vault root, beside the note, beside in a subfolder, named folder) for our
  own vaults. An external vault's `attachmentFolderPath` still wins and is
  shown as the governing setting; an invalid external value is reported, not
  silently replaced. One shared rule (the core planner) behind desktop, web
  and MCP, so the web copy is deleted and the planner runs in WASM instead.
- **Rename/move**: the moved note's own relative embeds — Markdown and wiki —
  are rewritten to the new folder, byte-exact outside the target.
- **Previews**: an embedded PDF shows its first page (web) / a page card with
  Open (other hosts); embedded audio/video play inline where the webview
  supports it, else the existing card. Opening a file keeps today's views.
- **Large files**: the 64 MiB cap stays; the message names the limit and the
  file in words. A multi-file import reports which files landed.
- **Android share**: text shares keep working; a file share imports the file
  into the attachment folder and opens a note linking it; multiple files
  import all. (See open questions: the bridge lives in a generated project,
  so this ships as script + native command and is verified by compile, not
  by an emulator run in this task.)
- **Import a folder**: from the welcome screen and Settings → Vault, choose a
  folder; its Markdown notes and attachments copy into the current vault
  keeping the folder's shape, never overwriting (unique names), with a
  per-file report. On the web, a folder picker (`webkitdirectory`) feeds the
  same planner.
- **MCP**: `read_attachment` (metadata always; bytes/text on request, sized
  and scoped like every read) and `import_attachment` (bytes in, planned
  path + embed out; revision-free because it never overwrites, audited and
  scoped like every write). Read-only clients can read; import needs
  `--allow-write`.

Implemented in this task (reversible, recommended now): MCP tools, folder
import, link drops, wiki-embed move repair, the folder setting with the
shared core rule on the web, PDF/media embed previews, Android file share in
the bridge script + native command, i18n keys for the paste/drop statuses,
and scenario coverage in `web_spike`/`desktop_window` with byte-exact checks.

## Parity table

| Capability | Desktop | Web | Phone (Android) | MCP |
|---|---|---|---|---|
| Paste file into note → embed | yes | yes | editor paste (system) | n/a (import tool) |
| Drop file into editor → embed at point | yes (native paths) | yes (bytes) | n/a (no drag) | n/a |
| Drop link into editor | link text inserted | link text inserted | n/a | n/a |
| Drop files on explorer folder/note/root | yes | yes | n/a | n/a |
| Drop link on explorer | plain message, nothing imported | plain message | n/a | n/a |
| Attachment folder choice | Settings (device) | Settings (device) | Settings (device) | vault setting via planner |
| External vault's `attachmentFolderPath` | honoured, invalid reported | honoured, invalid reported | honoured | honoured |
| Rename/move keeps embeds working | yes (md + wiki) | yes | yes (same core) | yes (same batch) |
| Image preview (inline, full screen, convert) | yes | yes | yes | metadata + bytes |
| PDF preview page inline | open-external card | first page | open-external card | metadata + bytes |
| Audio/video inline player | card (webview-dependent) | `<audio>`/`<video>` | card | metadata + bytes |
| Text file view | yes | yes | yes | text via read_attachment |
| Large file (>64 MiB import / >64 MiB read) | `too_large`, named limit | same | same | same |
| Share text to app | n/a | n/a | yes → note | n/a |
| Share file(s) to app | n/a | n/a | yes → imported + note | n/a |
| Import a folder of Markdown | picker → copy in | folder picker → copy in | SAF later (see questions) | n/a (folder is host-side) |
| Read attachment bytes/metadata | via host commands | via host | via host | `read_attachment` |
| Import attachment bytes | via host commands | via host | via host/share | `import_attachment` |

## Open questions for the user (recommendation implemented, reversible)

1. **Attachment folder default for our own vaults.** Recommendation: keep
   `Attachments/` as the default, offer root / beside-note / beside+subfolder
   / named folder in Settings, and let an external vault's
   `attachmentFolderPath` override (shown, not editable here). Reversible:
   one setting.
2. **Folder import collisions.** Recommendation: never overwrite; a taken
   path gains ` 1`, ` 2`, … like attachments, and the report lists every
   file's final path. Reversible (no bytes are destroyed either way).
3. **Android file share destination.** Recommendation: import into the
   attachment folder and open a new note that embeds/links the file, exactly
   like a paste; text shares keep landing as a note body. Reversible.
4. **MCP import size.** Recommendation: same 64 MiB cap as the apps, bytes as
   base64 in the request/response (the transport already carries JSON), so
   agents and apps share one limit and one audit path. Reversible.
5. **PDF/video inline on desktop.** Recommendation: web shows the first page
   and plays media; desktop keeps the card (WebKitGTK PDF/media support
   varies) — the embed text is identical everywhere, only the rendering
   differs. Revisit if the desktop webview gains reliable support.
