# Artifact vault API

Status: design accepted by the user decision of 2026-12-14; slice 1 implemented
on `iris/artifact-vault-api`. Date: 2026-12-14. Supersedes the "Habit tracker |
none (in-artifact state)" line in [artifacts.md](artifacts.md#prebuilt-card-templates)
for the rebuilt starter.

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
- Portability: the resulting daily notes are plain Markdown with frontmatter.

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

## Operations (this design; slice 1 marked)

| Capability | Args from guest | Result |
| --- | --- | --- |
| `vault:query:notes` (later) | folder/type scope, bounded fields | typed rows, no paths |
| `vault:query:base` (later) | named Base + view from `listPaths` | bounded columns/rows |
| `vault:query:daily-properties` (slice 1) | `{from,to,keys?}` within 400 days | `{day:{key:value}}` for declared keys only |
| `vault:action:set-daily-property` (slice 1) | `{day,key,value}` | `{day,key,created,undoAvailable}` |
| `vault:action:set-section` (later) | named section + text, no byte range | one core-planned patch |
| `vault:action:create-note` (later) | type name + fields resolved from types | note token |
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

### Habit tracker starter

`habits = declared keys` (starter defaults: `run:read`). The card shows a week
strip and a current streak: it reads the last 7 days (and up to 400 days for
the streak) with `dailyProperties`, and ticking a day writes `run: read: true`
to that day's daily note. No habit data stays in the card's data section; the
old in-card records are not migrated (user decision: no migrations before real
use). The starter keeps its state section only as the host-managed trust-hash
exclusion mechanism, empty by default.

## Permission prompt and Settings (English defaults, i18n keys)

Prompt (`artifact.vaultPermissionPrompt`, shown once for the whole manifest):

> "Habit tracker wants to use your daily notes.
> • Read properties `run:read` for dates you choose, up to 400 days back.
> • Set `run:read` on a day's note; if that note does not exist, create it from
>   your daily template.
> It cannot read other notes, change other text or properties, or choose file
> paths. If a note changes after it was read, the write is refused. You will be
> asked again if this card's code changes.
> [Allow] [Not now]"

Per-action summaries stay short and name only what is requested. `window.confirm`
is the existing host prompt; the wording is an i18n key with the English string
above as its default.

Settings (`artifact-permissions` section, one row per card/capability):

> Habit tracker — Daily notes · read: `run:read` (last 400 days); write:
> `run:read`. Granted 14 Dec 2026. [Revoke] [Revoke all for this card]

Session-only cards have no persisted grants and show "Session only" instead.

## Constraints

- No new WASM in `pkm_web`; `WEB_BROTLI_CAP` unchanged, heavy code in a lazy
  module loaded only for manifest-declared capabilities.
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
habit state, and any write path that bypasses `planPropertyEdit`/`editNote`.

## Tests and evidence

- Shared/host unit tests: undeclared key refused; path outside daily notes
  refused; stale revision refused; unrelated bytes and properties preserved;
  manifest invalid → no grants; code change → grant invalid.
- `scripts/web_hearth.mjs` journey on OPFS and IndexedDB: grant, tick today and
  yesterday, assert exact daily-note bytes, reload, streak shown.
- `scripts/desktop_window.mjs` step: the same journey through the Tauri host.
- Repository gates: `check.yml` six jobs (check, web, desktop, docker,
  windows, supply-chain) green on one final SHA containing `origin/main`.
