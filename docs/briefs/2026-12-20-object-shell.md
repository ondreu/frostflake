# Brief: object notebook shell, Inbox processing and Databases (slices 3, 4 and 5 of docs/design/object-notebook.md)

/goal Make an object notebook look and work like one: no file explorer, everything reached through Objects; every new note is a typed object; the Inbox processes captures into objects; the schema is edited only in Settings → Objects; a folder notebook shows Databases instead of Objects. Web first, the same shared UI on desktop and Android. Branch `claude/object-shell-1220` from `main` after PR #124 (object notebook core) is merged.

Absolute limits (verbatim from AGENTS.md):

- Never delete the user's data. Never damage the machines.
- Never suspend, reboot or power off the user's machines; no Wake-on-LAN; never cut the network or Wi-Fi; no firewall, router, DNS or VPN changes. If a machine does not answer: stop, push, report.
- Never touch real disks; loop files only. Synthetic vaults only in tests.
- Tokens, keys, setup codes, recovery words and passphrases never appear in status, errors, logs, screenshots, UI or argv.
- No sudo without the user's approval. No paid model calls without the user's approval.
- If a command is refused by an approval gate or a deletion is blocked: do not retry or work around it; list it in the report.
- Stop or delete only processes and files your own task created.
- Heavy jobs only through `scripts/run_heavy.sh` with the shared slots (see Hardware). Never a private lock directory or another way around the slots.
- On the NAS and the build desktop, never touch the services, folders and ports the local operations file lists as the user's or Hermes's.

Speed mode is on (AGENTS.md "Speed mode"): this is UI work on top of reviewed core operations; it merges on six green jobs and the Orchestrator's reading, except where it calls a write path differently than the core's own tests do (then a Reviewer GO).

## Read first

`AGENTS.md`, `docs/design/object-notebook.md` (the product decisions; follow them, do not re-decide), `docs/design/conventional-ui.md` (the visual and interaction rules), `docs/objects.md`, `packages/ui/src/host.ts` (the optional `NoteHost` methods added by #124: `notebookKind`, `findFileWrapper`, `previewSchemaChange`/`applySchemaChange`/`undoSchemaChange`, `previewTypeChange`/`applyTypeChange`/`undoTypeChange`), `packages/ui/src/explorer.tsx` (`ExplorerPanel`, `ExplorerMode`, `ObjectsList`), `packages/ui/src/editor.tsx` (where the panels mount, ~1000 and ~1177), `packages/ui/src/mobile.tsx` (phone navigation, the `files` tab at ~156), `packages/ui/src/inbox-view.tsx` and `inbox-model.ts`, `packages/ui/src/objects-view.tsx` (`ObjectsSettingsSection`), `packages/ui/src/new-object.tsx`.

## Requirements

1. **Object shell** (when `host.notebookKind()` is `"objects"`):
   - No Files and no Tags mode; the left panel is **Objects**: one row per type (name, count, icon), plus Tables, Drawings, Canvases, Views and Files; opening a row shows that type's view (its `.base`) with its objects. The Templates folder is never shown.
   - The phone gets the same: the `Explorer` tab becomes `Objects`; Back returns to the type list.
   - **New** is always "New <type>" (a type picker, last used type first, Note as default); there is no "New note" without a type and no "New folder". Tables, drawings and canvases are created from the same menu.
   - Search, links, backlinks, Daily, Tasks, Hearth and the switcher stay as they are; the switcher lists objects with their type.
   - A file dropped or imported becomes a File object through `createFileObject` (wrapper in `Files/`, bytes in `Attachments/`); opening a File shows its wrapper with the file preview and the notes body.
   - Folder notebooks (`"folder"` or no `notebookKind`) keep today's Explorer exactly, except requirement 5.
2. **Settings → Objects is the only place the schema changes.** Add, remove and rename a property of a type through `previewSchemaChange` → a dialog with the exact counts ("Adds `due` to 41 Tasks and the Task template"; for remove/rename, how many notes have a value that leaves them) → `applySchemaChange`; then a named Undo (`undoSchemaChange`). A stale preview, a changed file or a refused Undo shows a plain sentence and changes nothing. The template note is not opened as an editable note in an object notebook (the properties panel of an object shows the type's properties; values are edited there; keys are not added there).
3. **Inbox processing** (object notebooks): every capture is an `Inbox item` with `processed: false`. The Inbox shows unprocessed items first and processed ones below (collapsed, with `processed_to` as a link). Each item offers:
   - **Convert to <type>**: `previewTypeChange` with a mapping step (old property → new property or drop, or start from the new template) → `applyTypeChange`, leaving a processed record per the design (A: the Inbox item stays with `processed: true` and `processed_to` linking the new object; follow the design note as merged), with Undo.
   - **Append to…**: pick an object (switcher), append the item's body under a dated heading through the existing revision-checked write, then mark processed with `processed_to`.
   - **Mark processed**.
   Folder notebooks keep today's Inbox modes unchanged.
4. **Type change outside the Inbox**: an object's menu offers "Change type…" with the same mapping dialog (shared component).
5. **Databases** in folder notebooks: the Objects mode is renamed **Databases** and lists every `.base` file in the vault (path shown when names repeat), opening the base; "New base" stays.
6. Copy: English strings through `t()` with English defaults; plain sentences, no internal terms (no "fingerprint", "receipt", "journal", "frontmatter" in UI text; "properties" is fine).

## Files and area

`packages/ui/src/**` (shell, explorer, editor, mobile, inbox, objects, new-object, settings, properties, switcher and new components), `apps/web/src/vault-app.tsx` and `apps/desktop/src/**` only to pass the notebook kind through, `scripts/web_*.mjs` and `apps/desktop/src-tauri/tests/*.mjs` probes, `packages/ui/tests/**`, `apps/web/tests/**`. Not: `crates/**`, `apps/web/src/browser-host.ts` and `storage.ts` write paths (call the host methods #124 added; if one is missing or wrong, stop and report), `packages/ui/src/welcome.tsx` and the Welcome flow (a Dev agent owns those in `dev/welcome-1220` at the same time).

## Tests

- Unit (`packages/ui/tests`): the panel mode for each notebook kind; the New menu offers only typed creation in object notebooks; the schema dialog text and counts from a preview; the mapping model (keep, rename, drop, start from template); the Inbox ordering and the three actions' plans; Databases lists every `.base` once with disambiguated names. Every bug you fix gets a test that fails without it.
- Browser probe `scripts/web_object_shell_probe.mjs` wired into `scripts/web_checks.sh` (one CI part): an object notebook on OPFS and IndexedDB × 1440x900 and 412x915 × light and dark: no Files mode, create a Task, add a property in Settings → Objects (count shown, all Tasks and the template get it, bytes outside the frontmatter unchanged), Undo restores bytes, capture → Convert to Person with a mapping → link to the new object from the processed record, Append to, Mark processed; a folder notebook shows Databases and the unchanged Explorer. Screenshots of every state; look at them.
- Keep every existing probe green; when a probe asserted the old object-notebook UI, update only those assertions and list each.

## Verification

If you run on the build desktop: everything through `scripts/run_heavy.sh` as AGENTS.md says (`node --experimental-strip-types --test packages/ui/tests/*.test.ts apps/web/tests/*.test.ts`, `tsc -p apps/web/tsconfig.json`, the probe, `scripts/web_checks.sh` parts you touched). In a cloud sandbox: run the Node tests and `tsc` directly, the probe if Playwright is available, and rely on CI for the rest. Push to `claude/object-shell-1220` after each meaningful step; the Orchestrator opens the PR. The six `check.yml` jobs must be green on the final head; check `WEB_BROTLI_CAP` (570,000) in the web job: new UI goes into lazy chunks rather than the main bundle, and the cap is never raised.

## Report

Branch plus full SHA; per requirement: done / partial / not done, with `file:line`; RED → GREEN test names; the probe matrix result and the screenshots you looked at; strings added; any host method that was missing or behaved unexpectedly; refused commands (listed, not retried).
