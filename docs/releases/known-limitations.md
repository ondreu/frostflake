# Known limitations — release template and current list

Every release note gets a short **Known limitations** section. It is not a
change log and not a promise: it says what was actually exercised and what was
not. Copy the template below into the release notes, fill it with the facts
for that release, and link to the dated [verification log](../verification.md)
for the evidence. Do not fetch or copy another project's release text.

## Release-note template (copy this)

```markdown
## Known limitations

**Changed**
- What this release changes, in plain words.

**Verified**
- What ran on synthetic vaults / in CI, with the check names and the exact commit.

**Not verified**
- What was built but is still only tested, simulated, or unchecked on a physical
  device; name the platform and the missing coverage.

**Known limitations**
- The concrete gaps a user or an agent should expect: unfinished formats,
  view types, platforms, and safety features. Say "not built" where it is not
  built. Link to the relevant design or plan entry.

None of this is a promise that the release is safe on a real vault.
```

## Current list (this branch)

Honest snapshot from the [README status tables](../../README.md#status),
[plan.md](../../plan.md) and the named code paths. This is the list to carry
into the next release note until a check proves otherwise.

**Changed in this branch:** an agent-facing on-disk contract at
[docs/format/README.md](../format/README.md), the read-only MCP resource
`frostflake://format`, a docs index grouped by task, and this template. No
product behaviour or vault format changed.

**Verified here:** the resource text is the committed contract document; the
docs index links resolve; the CI gate on the final commit is reported with its
run id in [docs/verification.md](../verification.md).

**Not verified / not built:**

- Nothing is used on a real vault yet. The README status section says every
  feature runs on synthetic vaults until the prototype is complete; the status
  tables were last updated December 10, 2026 (README, Status).
- The Knap-compatible template engine is **Designed**, not built: no
  `crates/pkm-knap` exists on this branch; the Rust port and conformance
  fixtures are a plan (README, Core; `docs/design/knap.md`). Templates today
  use the earlier renderer.
- The lossless syntax tree is not yet consumed by editing: phase A is
  "Testing" and phase B "In progress (98%)" (README, Core). Comment and block
  rules are enforced by the current parsers and byte-patch planners, not by
  the new tree everywhere.
- Bases implement table, list and cards. Calendar, timeline, gallery,
  pinboard and graph-as-a-saved-Base view are not built; group order is kept
  but not editable (README, Apps; comparison section 1). Relations, reverse
  columns and rollups have no on-disk contract yet
  (`crates/pkm-retrieval/src/bases.rs`).
- Automatic conflict merging is "In progress (55%)". Same words, the same
  table cell, the same frontmatter key, syntax-touching word changes, inline
  code/math on the same line and delete-words-vs-edit stay pending-conflict
  prompts (README, Sync).
- Windows is "In progress (45%)": tests run under Wine and CI, not by hand on
  a Windows machine (README, Apps). macOS and iOS builds are not part of this
  branch's local verification. Android is "In progress (35%)"; web server mode
  is "In progress (80%)" and WebKit OPFS remains unverified (README, Apps).
- Sync has no external cryptographic audit; several issues in
  `docs/crypto.md` remain open (README, Security and cryptography).
- The daily ZIP backup is slice 2 of the safety net and is not built. Local
  pre-write snapshots and `Recently deleted` are slice 1, verified on
  synthetic vaults; they do not give a lost device a whole-vault external
  copy (README, Core; `docs/design/safety-net.md`; `docs/verification.md`).
- MCP has audited revision-checked writes but no per-app folder grants or a
  read-only mode switch (comparison item 57; `crates/pkm-mcp/src/main.rs`).
  A read-only *vault* is respected; a read-only *server mode* is not offered.
- The optional vault `AGENTS.md` is a committed template. No Settings → Vault
  action writes it in this change; adding it to a vault is a manual user
  action, and a read-only external vault refuses the write.
- OKF-style provenance fields (`generated`, `verified`, `sources`,
  `stale_after`, `status`) have no convention and no badges (comparison
  section 4). No vault migration or backward-compatibility layer exists by
  decision.
- `pkm_objects::TypeSet::parse` and the seed generator still use the old JSON
  type-set shape in memory to generate default templates. It is not read as
  an on-disk definition; stale doc comments in `crates/pkm-objects/src/lib.rs`
  still name `.frostflake/types.json` as the object store. The contract in
  `docs/format/README.md` follows the code path (`definition_of`,
  `sync_template`, `PROPERTY_TYPES_PATH`), not those comments.
- `docs/design/plainva-comparison.md` brief item 1 names
  `docs/vault-file-format.md` and a tool-style resource `vault_format`; this
  change follows the task's names, `docs/format/README.md` and the MCP
  resource `frostflake://format`. The brief was a pointer, not a shipped API.

Report a mismatch or an untested claim here rather than guessing in a release
note. Dated evidence belongs in `docs/verification.md`, decisions in
`plan.md`.
