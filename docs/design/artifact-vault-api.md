# Artifact vault API

Status: design accepted by the user decision of 2026-12-14; amended the same day
with the user's second decision: an artifact may declare **either** daily-note
frontmatter **or** a CSV attachment as its storage target, and the Habit tracker
starter supports both. Slice 1 is implemented on `iris/artifact-vault-api`.
Date: 2026-12-14. Supersedes the "Habit tracker |
none (in-artifact state)" line in [artifacts.md](artifacts.md#prebuilt-card-templates)
for the rebuilt starter.

> **Built-in cards (December 22, 2026).** The Habits card the app ships uses these capabilities without a prompt while its code is exactly what the app generates for its setup ([Hearth](hearth.md#built-in-cards-december-22-2026)). Everything below applies unchanged to every other card, including an edited copy of it.

> **The whole vault (December 27, 2026).** A page may also ask for "Read your vault" or "Read and change your vault" and then use the tools the app's AI has ([artifacts.md](artifacts.md#the-whole-vault-with-one-permission)). The scoped capabilities below stay for pages that need only those.

## Intent and why

An artifact today sees the vault through fixed queries and fixed verbs
([artifacts.md](artifacts.md#bridges-and-permissions)). That is safe but too
narrow: a useful card wants *its own* data in ordinary vault notes, so the same
data works in Obsidian, Bases and Dataview after Frostflake is closed. The
first requested case is a habit tracker whose ticks are frontmatter keys in
daily notes. The card is only a view; the vault is the record.

The API is a **scoped capability model**: the artifact declares in its manifest
what it wants (a daily-note scope, named property keys, bounded dates), and the
user grants those scopes in one readable prompt. Desktop, web, Android and MCP
are governed by the same rules.

## Goals, non-goals, anti-goals

Goals:

- One declaration in the artifact source, one consent prompt for the whole
  declaration, one Settings row per capability with revoke.
- Reads and writes constrained to declared scopes; no path or byte range from
  guest code.
- Every write revision-checked, byte-preserving, audited by the existing host
  write path, syncable and undoable.
- Property values typed by the vault's `.frostflake/types.json` object model
  (checkbox → boolean, number → number, text → string).
- Portability: daily notes are plain Markdown with frontmatter; the CSV target
  is an ordinary `.csv` attachment embeddable as `![[habits.csv]]`, openable in
  any sheet editor, with formulas staying in CSV as decided for CSV tables.
- A setup choice for the Habit tracker: keep ticks in daily notes or in one
  declared CSV file; both targets share the same capability/semantics.

Non-goals (this design): a general scripting API over the vault, network
access, arbitrary paths, arbitrary note sections in slice 1, cross-vault
grants, a second write implementation.

Anti-goals: a prompt that hides what keys can be read/written; a guest that
can widen its own scope at runtime; a "successful" write that overwrote
unrelated bytes or a concurrent edit; a card that keeps a grant after its
code changed.

## Approaches considered

1. **Fixed verbs only (status quo).** Extend `vault:query:daily-note` and
   `append-daily` with more parameters. Rejected: parameters become a hidden
   path/scope language, and a generic "write frontmatter" parameter would be
   unpermissionable in plain language.
2. **A new Rust core crate + WASM ABI for the vault API.** Rejected for slice 1:
   `pkm_web` is at its Brotli cap (`WEB_BROTLI_CAP` must not change), and the
   core planners the write needs already exist and are exposed on every host
   (`planPropertyEdit`, `dailyNote`, `readNote`, `editNote`, `properties`,
   `listDailyNotes`). A second implementation would diverge from MCP.
3. **Chosen: declarative scopes + a shared TypeScript capability module.**
   The host parses a small manifest from the artifact's trusted source, maps
   each declared capability to the existing host primitives, and enforces
   scopes before calling them. Heavy code lives in a lazy
   `artifact-vault-api.ts` module imported only when a card declares a vault
   capability; the main `pkm_web` bundle does not grow. Hosts differ only in
   how they implement `NoteHost`, which already shares the core through WASM
   (web) and Tauri commands (desktop/Android). MCP keeps its own scope model;
   the same semantics are named in §Scope model.

## Scope model

Scopes are data in the manifest, never arguments the guest can invent. A scope
is one of:

| Scope | Meaning | Enforcement |
| --- | --- | --- |
| `folder` | A named, visible vault folder (no hidden segment, no `..`) | Resolved against `listFolder`/`listPaths`; hidden paths refused |
| `objectType` | A type from `.frostflake/types.json` | Resolved to its configured folder and patterns; unknown type refused |
| `daily-notes` | The configured daily-note folder and format | Paths come from `listDailyNotes`/`dailyNote` and must be in the configured folder and in `listPaths` |
| `propertyKeys` | Explicit list of frontmatter keys | Checked on both read and write; undeclared keys never returned or written |
| `csv-file` | One fixed, visible attachment path chosen at setup (e.g. `Attachments/habits.csv`), declared columns and one key column | Path fixed in the manifest, never a guest argument; must exist in `listPaths`, be inside the attachments folder, be a `.csv`, and never be hidden; only declared columns are read or written |

Capabilities follow the existing naming: `vault:query:<name>` (read-only) and
`vault:action:<name>` (write, trusted gesture). Each carries its scope. The
MCP model in `docs/design/mcp-connect.md` §7.1 is reused where it fits:

- **The capability grants permission; the scope bounds it.** MCP separates
  `mcp:read`/`mcp:write` from folder restrictions bound to the grant. Here the
  capability is the verb and the manifest's scope is bound to the grant; a
  client asking for more gets a new prompt, never a silent upgrade.
- **Writes are a separate capability** from reads, exactly as `mcp:write` is
  separate from `mcp:read`; a read-only vault removes them entirely.
- **External/unconsented vaults are session-only and read-only**, mirroring
  Hearth's external vault rule: nothing is written to disk until the user has
  granted editing consent for that vault.
- **Revocation is checked before every call**, and a grant is bound to the
  artifact's content hash (code change ⇒ re-prompt); only the host-managed
  data section is excluded from that hash.

The grant record stays the device-local `frostflake-artifact-permissions:v1:`
entry, extended with the scope digest so a changed declaration cannot be
reused by a new scope with the same capability name.

## Manifest

The manifest is a small JSON block read by the **host** from the artifact
source, before the guest runs. The guest receives only the capabilities the
host already granted; it cannot submit a manifest, edit one at runtime, or
infer a path.

```html
<!doctype html>
<meta charset="utf-8">
<script type="application/frostflake-manifest+json">
{"version":1,"capabilities":[
  {"name":"vault:query:daily-properties","scope":{"type":"daily-notes","keys":["run:read","run:exercise"],"maxDays":400}},
  {"name":"vault:action:set-daily-property","scope":{"type":"daily-notes","keys":["run:read","run:exercise"]}}
]}
</script>
<main>…</main>
<script>…guest code…</script>
```

Rules: at most one manifest block; JSON ≤ 4 KB; ≤ 8 capabilities; keys ≤ 100
characters, ≤ 40 per capability; `maxDays` ≤ 400; only known capability names
and scope types; unknown fields are rejected rather than ignored (a newer
artifact must not be silently under-permissioned). A malformed manifest grants
nothing and leaves the card click-to-run. The manifest is part of the trusted
source hash, so editing it invalidates existing grants.

### CSV storage target (second decision, 2026-12-14)

A second manifest variant declares the CSV target instead of daily notes:

```html
<script type="application/frostflake-manifest+json">
{"version":1,"capabilities":[
  {"name":"vault:query:csv-rows","scope":{"type":"csv-file","path":"Attachments/habits.csv","columns":["date","run:read"],"keyColumn":"date","maxDays":400}},
  {"name":"vault:action:upsert-csv-row","scope":{"type":"csv-file","path":"Attachments/habits.csv","columns":["date","run:read"],"keyColumn":"date"}}
]}
</script>
```

- The path is fixed at setup and cannot be changed by guest code. It must be
  a visible `.csv` attachment in the attachments folder and appear in
  `listPaths`; a symlink-like traversal, hidden segment or other file is
  refused. No other file is ever opened, created or written by this target.
- `columns` is the complete declared allowlist. The header is read from the
  file and must contain the key column and every declared column; undeclared
  columns are left byte-for-byte untouched, never returned to the guest.
- Rows are keyed by the declared key column (a `YYYY-MM-DD` date for habits).
  Operations are `read rows/range`, `upsert row by key`, and `set cell`; no
  delete, no whole-file replace, no arbitrary row index from the guest.
- CSV text is RFC 4180: commas, quotes and newlines inside a cell are quoted by
  doubling quotes; the header is kept; only the byte range of the edited row
  (or the new appended row) changes. Parsing uses the core `sheet` reader;
  cell edits use core `planCellEdit`; a new keyed row uses the core CSV block
  planner's `insert_row` operation (landed with `iris/csv-tables`, merge
  `2e530af0`) through a temporary in-memory fence, with its byte offsets
  shifted back into attachment coordinates. The lazy capability module only
  enforces scopes and maps offsets; it owns no second CSV writer.
- Writes are revision-checked through `readNote` + `editNote` like every other
  vault write, audited by the host, synced with the file, and undoable via the
  inverse patch. A note changed since the read is refused with zero writes.
- The CSV file must exist at setup (setup creates it explicitly through the
  existing note/file creation path with the declared header only after the
  user picks the CSV target and path). silent creation during a read is never
  allowed.

## Operations (this design; slice 1 marked)

| Capability | Args from guest | Result |
| --- | --- | --- |
| `vault:query:notes` (later) | folder/type scope, bounded fields | typed rows, no paths |
| `vault:query:base` (later) | named Base + view from `listPaths` | bounded columns/rows |
| `vault:query:daily-properties` (slice 1) | `{from,to,keys?}` within 400 days | `{day:{key:value}}` for declared keys only |
| `vault:action:set-daily-property` (slice 1) | `{day,key,value}` | `{day,key,created,undoAvailable}` |
| `vault:action:set-section` (later) | named section + text, no byte range | one core-planned patch |
| `vault:action:create-note` (later) | type name + fields resolved from types | note token |
| `vault:query:csv-rows` (slice 1) | `{from?,to?,columns?}` | `{date:{declaredColumn:value}}` from keyed rows |
| `vault:action:upsert-csv-row` (slice 1) | `{key,cells}` or `{key,column,value}` | `{key,created,undoAvailable}`; one row patch |
| `vault:action:tasks` (later) | existing task tokens | task toggles via core planner |

## Slice 1 contract

### `vault:query:daily-properties`

Guest call: `frostflake.query.dailyProperties({from:"2026-12-08",to:"2026-12-14",keys:["run:read"]})`.
`keys` is optional (all read-declared keys when absent). Dates are strict
`YYYY-MM-DD`, `to >= from`, inclusive span ≤ 400 days; no other arguments. The
host pages `listDailyNotes`, intersects with `listPaths`, checks each path is
inside the configured daily folder and visible, then reads each note and its
typed properties through the core. Missing notes are omitted, not created.
The reply contains only declared keys and declared dates; values are booleans,
numbers or strings as declared by `types.json`. Reply is capped by the bridge
budget (≤ 400 days × 40 keys, ≤ 64 KB; otherwise refuse).

### `vault:action:set-daily-property`

Guest call: `frostflake.action.setDailyProperty({day:"2026-12-14",key:"run:read",value:true})`.
Only a declared write key, a valid date within the declared date window, and a
value of the declared kind are accepted. If the day's note does not exist, the
host calls `dailyNote(day, effectiveSettings)` to create it from the daily
template (one core write, never a silent fallback for UI callers). Then the
host reads the note at its revision, calls `planPropertyEdit(source,{set:{key:value}})`
(the same core planner as MCP `set_frontmatter`, with types enforcement) and
writes with `editNote({path,revision,patches})`. A changed note since the read
is refused (`conflict`) with no bytes written. All bytes outside the patch are
preserved exactly. The inverse patch is offered to the UI as Undo. The action
requires a trusted gesture, a writable vault and the capability grant; it is
refused in session-only external vaults.

### CSV operations in detail

`vault:query:csv-rows` accepts only `from`, `to`, `columns`. Dates bound the key
column; `columns` must be declared; reply is capped like the daily query. The
host reads the file at its revision, parses it with `sheet(source)`, maps the
header to declared columns, and returns only keyed rows in range.
`vault:action:upsert-csv-row` accepts only `key`, `cells` (or `column`+`value`
for `set cell`). Cells must be declared columns. If the key row exists, the
module computes one minimal byte patch over that row (using `planCellEdit`
for existing cells and RFC 4180 quoting for a row appended at EOF). The header
and all other rows/columns keep their exact bytes. The note's revision from
the read is passed to `editNote`; a conflict changes nothing. Undo uses the
inverse byte patch.

### Habit tracker starter

At setup the starter asks where to keep the data: **Daily notes** or **A CSV
file**. The choice is stored in the card's configuration; the manifest and
grants follow the choice. `habits = declared keys/columns` (starter default:
`run:read`). The card shows a week strip and a current streak: it reads the
last 7 days (and up to 400 days for the streak) through the selected target's
query, and ticking a day writes `run:read: true` (daily notes) or sets the
`run:read` cell of the row keyed by that date (CSV). No habit data stays in the
card's data section; the old in-card records are not migrated (user decision:
no migrations before real use). The starter keeps its state section only as
the host-managed trust-hash exclusion mechanism, empty by default.

## Permission prompt and Settings (English defaults, i18n keys)

Prompt (`artifact.vaultPermissionPrompt`, shown once for the whole manifest):

Daily-note variant:

> "Habit tracker wants to use your daily notes.
> • Read properties `run:read` for dates you choose, up to 400 days back.
> • Set `run:read` on a day's note; if that note does not exist, create it from
>   your daily template.
> It cannot read other notes, change other text or properties, or choose file
> paths. If a note changes after it was read, the write is refused. You will be
> asked again if this card's code changes.
> [Allow] [Not now]"

CSV variant:

> "Habit tracker wants to use `Attachments/habits.csv`.
> • Read the `date` and `run:read` columns for dates you choose, up to 400 days
>   back.
> • Add or update one row per date and set `run:read` in that row.
> It cannot open other files, change undeclared columns, delete rows or replace
> the header. If the file changes after it was read, the write is refused. You
> will be asked again if this card's code changes.
> [Allow] [Not now]"

Per-action summaries stay short and name only what is requested. `window.confirm`
is the existing host prompt; the wording is an i18n key with the English string
above as its default.

Settings (`artifact-permissions` section, one row per card/capability):

> Habit tracker — Daily notes · read: `run:read` (last 400 days); write:
> `run:read`. Granted 14 Dec 2026. [Revoke] [Revoke all for this card]
> Habit tracker — CSV · `Attachments/habits.csv` · columns `date`, `run:read`
> (key `date`, last 400 days). Granted 14 Dec 2026. [Revoke] [Revoke all for this card]

Session-only cards have no persisted grants and show "Session only" instead.

## Constraints

- No new WASM in `pkm_web`; `WEB_BROTLI_CAP` unchanged. Both targets' logic,
  including the minimal CSV row upsert, live in the lazy module loaded only
  for manifest-declared capabilities. Existing core parsers/planners
  (`sheet`, `planCellEdit`, `planPropertyEdit`) are reused, not duplicated.
- Both Glacier themes, desktop and phone (412 px and 360 px) use the shared
  components and semantic tokens; no new hard-coded colours.
- i18n keys with English defaults for every new string.
- Existing daily-note settings (folder, format, template, carry-over) are the
  only source of paths. No hidden folders, no artifact-supplied path, no
  arbitrary byte range.
- Bounded: 400 days, 40 keys, 64 KB reply, 16 KB request, trusted gesture for
  writes, read-only refusal, revoke before every call, hash-bound grants.
- No deletes, no renames, no truncation of user data; notes that do not exist
  are created only through the daily-note planner at an explicit write request.

## Out of scope

Network access (a separate `network:` capability, never part of the vault
API), arbitrary paths or hidden folders, vault-wide search through this API,
binary files, editing external/unconsented vaults, generic section editing and
object creation in slice 1, cross-vault grant portability, migration of the old
habit state, CSV row deletion/header rewriting/whole-file replacement, and any
write path that bypasses `planPropertyEdit`/`planCellEdit`/`editNote`.

## Tests and evidence

- Shared/host unit tests: undeclared key refused; path outside daily notes
  refused; stale revision refused; unrelated bytes and properties preserved;
  manifest invalid → no grants; code change → grant invalid.
- Shared/host unit tests for the CSV target: undeclared column refused, path
  outside the attachments folder or another file refused, stale revision
  refused, RFC 4180 quoting of a value containing a comma, header and other
  rows byte-identical, keyed upsert (not a duplicate row).
- `scripts/web_hearth.mjs` journeys on OPFS and IndexedDB: grant, tick today
  and yesterday, assert exact daily-note bytes and exact CSV bytes, reload,
  streak shown — for both storage targets.
- `scripts/desktop_window.mjs` step: the same journeys through the Tauri host.
- Repository gates: `check.yml` six jobs (check, web, desktop, docker,
  windows, supply-chain) green on one final SHA containing `origin/main`.