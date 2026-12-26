# Open issues

Findings still open after removing dated reports, handovers and briefs (checked against `origin/main` on December 23, 2026). Items already tracked in [known limitations](releases/known-limitations.md) are repeated here only when a removed report raised them; source and current evidence are given for each.

## Still open

- **Sync between devices: deleting one of several files with the same bytes removes others (data loss, open for the user's decision).** Of four empty or identical notes, deleting one leaves one on every device; an edit made to another in the same pass ends up in the one that is left. Every file with the deleted one's bytes counts as a target of a rename, and all but one are hidden as rivals (`Replica::rename_links`, `crates/pkm-mesh/src/lib.rs`). The texts stay in the history. Two rivals can only come from two devices renaming the same file, so targets made by one device should not hide each other. Found December 26, 2026, reproduced with two devices in memory; also on `main`. Not changed there because it is a merge rule.
- **Remaining UI jargon (partly).** Vault, object, Hearth, artifact, recovery words and similar terms remain in places. User triaged remaining jargon LATER; no fresh wording audit since Dana run 9, which listed 15 terms. Source: plan triage, Dana run 9 §(f); later wording fixes landed in PRs #65, #92 and #101.
- **Web console/network noise on load and Excalidraw open (minor, by design).** Excalidraw asks esm.sh for fonts; the CSP blocks the requests, so the browser logs refusals; nothing leaves the app. Accepted cosmetic noise. Source: bug report `2026-12-11-web.md` §WEB-11, `docs/excalidraw.md`.
- **Notes over 16 MiB cannot be read or edited through the vault API.** `MAX_NOTE_BYTES` caps reads at 16 MiB; the file is untouched; raising the cap is a product decision. Source: security hunt §Not fixed here; `crates/pkm-vault-fs/src/lib.rs:1313`.
- **Lossless syntax tree not consumed by editing.** Phase B is still incomplete; editing uses byte-patch planners such as `packages/ui/src/block-writer.ts`, not the tree. Source: `docs/releases/known-limitations.md`, bug audit 2026-12-18 (KL-SYNTAX).
- **Bases graph view and relations/rollups.** Graph-as-a-saved-Base is not built; relations, reverse columns and rollups have no on-disk contract. Source: known limitations, bug audit (KL-BASEGRAPH, KL-REL); `crates/pkm-retrieval/src/bases.rs` accepts table, list, cards, gallery, board, calendar and timeline.
- **Automatic merge still prompts in 7 of 36 corpus cases** (same word/heading word/cell/frontmatter key, same-line inline code/math, delete-words versus edit). Source: `docs/sync-auto-merge.md`, plan December 19; merge algorithm 15.
- **Windows manual checklist not run** on a real Windows machine. Source: `docs/windows.md`, known limitations, bug audit KL-WINDOWS.
- **macOS/iOS builds and signing not verified locally** (no Mac or iPhone; signing needs an Apple Developer account). Source: known limitations, bug audit KL-MAC.
- **Android folder picking not wired; no real-device run.** The 2026-12-23 emulator run could not confirm any phone fix (too slow to focus; no touch reached the app). Source: `docs/testing/android-phone-2026-12-23.md` (kept), known limitations, bug audit KL-ANDROID.
- **Web server mode has no visual UI; WebKit OPFS unverified.** Source: known limitations, `docs/web-server-mode.md`, bug audit KL-WEBSERVER.
- **Cryptography has no external audit**, and open issues in `docs/crypto.md` §7 remain. Source: known limitations, `docs/crypto.md`.
- **MCP has no per-app folder grants and no read-only server-mode switch.** Source: known limitations, bug audit KL-MCP, `docs/design/mcp-connect.md`.
- **Optional vault `AGENTS.md` is a manual template**; no Settings action writes it. Source: known limitations, `docs/format/AGENTS.md.template`.
- **OKF-style provenance fields** have no convention and no badges. Source: known limitations, bug audit KL-PROV.
- **No real vault has been used yet**; every verification ran on synthetic vaults. Source: known limitations.
- **Object notebooks ignore a saved daily template path, and the Daily type's own template is not applied to new daily notes yet.** Source: plan decision December 23, 2026; `packages/ui/src/daily-model.ts` still blanks the template in an object vault.
- **Mesh rename+edit concurrency keeps a second note.** A file moved and changed at once plus an edit elsewhere is not paired, so the edit stays in a second note at the old place. Source: plan open note December 22, 2026; no later fix found.
- **Service worker `addAll([])` edge.** `apps/web/public/sw.js` calls `cache.addAll(urls)` without an empty-list guard. Source: Reviewer follow-up December 20, 2026.
- **Sync panel device-graph slice 1 not finished.** The desktop shows the earlier star device map; the continuous-fade graph, node details panel and quiet sections of the approved design are not built; web has no mesh. Source: `docs/design/sync-mesh-graph.md`, handover 2026-12-19.
- **Typing on answers a conflict between devices.** In the mesh, a save anywhere in a note with a pending conflict settles it with the shown side; the other side is only in the history, which thins out. The server path keeps the question open. Needs a decision ([sync-auto-merge](sync-auto-merge.md), "Usable meanwhile").

## Accepted by design (not open work)

- **What saving every second leaves for good** (user, December 25, 2026: accepted for now). A mesh log keeps a signed entry of about 312 bytes for every save, and a sync server keeps every version: about 2.3 MB and 180 MB for an hour of two people typing in a 50 KB note. Changing either needs a protocol change ([p2p](p2p.md), [sync](sync.md)).
- **Up to 15 bytes typed and deleted again can be in no version.** The local history keeps a version once text that no version holds has been deleted for 16 bytes in all, or two minutes have passed.
- V9R-04 pending-conflict resolve check-then-act across a sync round; V9R-05 generic grid planner errors; V9R-06 CSV export formula injection guidance; V9R-07 stale pending record path after rename; V9R-09 block-source drafts in memory. Source: `2026-12-12-v9-review.md`.
- DEX-02 and DEX-03 recovery-mode gating and refusal messages behave as verified (no bug); attachment import reads full bytes after a 64 MiB metadata pre-check (minor). Source: `2026-12-12-desktop-explore.md`.
- Axum 422 bodies name missing JSON fields only; standard framework behaviour. Source: security hunt §Not fixed here.

## Checked and closed (from the removed reports)

- Clear-Site-Data wipe of `app.frostflake.dev` notebooks: repository fixes merged; live host checked December 23 and no longer sends the header.
- AND-02 seeded/replacement draft kept across process kill: fixed by `8bef44f23a` (later re-check closed it).

- V9R-02 (unload/hide flush) fixed in PR #89 (`a66f0476`): `pagehide`/`beforeunload` save a vault-scoped close copy.
- V9R-08 (desktop window chrome) fixed in PR #90 (`8975fdc3`): falls back to native window chrome when borderless is refused.
- B5 (double conflict-copy suffix) closed: conflict copies are retired; `crates/pkm-sync/src/naming.rs` only reads legacy names.
- D2 (`to_sql(u64::MAX)` panic) fixed by `5e31d81144`: `to_sql` now uses `i64::try_from(value).unwrap_or(i64::MAX)`.
- RUN9-07 (long Explorer titles) and RUN9-N1 (card-menu divider contrast) fixed in PR #88 (`2abaaa66`).
- RUN9-EMPTY (empty notebook) and RUN9-REVOKE (revoked card) could not be reproduced; guards added in PR #98 (`56831e30`), and the Hearth "Run again" control is present (`packages/ui/src/hearth.tsx:849`).
- ART-MAPS, ART-FRAME and ART-STATE design questions were decided December 12, 2026 in `docs/design/artifacts.md`: maps are later/not planned, plain HTML+JS with vendored Preact+htm profile, state stored inside the artifact.
- Pictures and PDFs can now be renamed and deleted from the Explorer (PR #219).
- Type rename moves its objects with the type (`crates/pkm-vault-fs/src/objects.rs`).
- Bases timeline was kept (rendered by `packages/ui/src/bases.tsx` and documented in `docs/ui-spec.md`).
- USER-16b plain "Create task" control is superseded by the Tasks redesign (PRs #183 and #223) with "New task"/"Add task" controls.
- `apps/web/tests/object-notebook.browser.mjs` is wired into CI (PR #141).
- Web `IndexedDbStore.read` and other later follow-ups are covered by merged PRs #69, #76, #137 and #140.
