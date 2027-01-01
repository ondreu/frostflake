# Open issues

What is known and not done, checked against the code on December 30, 2026. What is fixed is removed from here; git has it. Items already tracked in [known limitations](releases/known-limitations.md) are repeated here only when a removed report raised them; source and current evidence are given for each.

## Still open

- **Movements are not yet proved on a graphics card.** They were measured with software drawing. On the user's laptop the recorder (Settings, About) tells. A page that opens for the first time still loses pictures, and the wheel in WebKitGTK pushes notch by notch. Source: [movements](perf/2026-12-31-movements.md).
- **The Linux app shows 60 pictures a second on a 120 Hz laptop.** The page makes 125; the rest is lost between the page and the window. Two recordings on that laptop, with and without `FROSTFLAKE_DRAW_ONLY_CHANGES=1`, tell whether drawing only what changed helps. Source: [measurements](perf/2027-01-01-long-notes-edits-graph.md#the-desktop-app).
- **Waits that do not wait in nine older browser checks.** `page.waitForFunction` with an async function returns at once, so what stands after it may be read too early, or nothing was checked: `web_clear_site_data`, `web_hearth`, `web_dana2_recheck`, `web_hearth_arrange_probe`, `web_spike`, `web_tab_bin_probe`, `web_fix_hearth_1214`, `web_private_session`, `web_long_note_probe`. Ask with `page.evaluate` in a loop instead.
- **Enter and joining blocks in a note of thousands of lines** take about 50 ms, and over 200 on a processor four times slower. Source: [measurements](perf/2027-01-01-long-notes-edits-graph.md#left).
- **`web_close_flush.mjs` and the "hundred changes" part of `web_base_fixes_probe.mjs` fail now and then on a loaded machine**, before and after December 31. Both guard the user's data, so the cause should be found: a slow check or a late save. Source: verification, December 31, 2026.
- **Remaining UI jargon (partly).** Vault, object, Hearth, artifact, recovery words and similar terms remain in places. User triaged remaining jargon LATER; no fresh wording audit since Dana run 9, which listed 15 terms. Source: plan triage, Dana run 9 §(f); later wording fixes landed in PRs #65, #92 and #101.
- **Web console/network noise on load and Excalidraw open (minor, by design).** Excalidraw asks esm.sh for fonts; the CSP blocks the requests, so the browser logs refusals; nothing leaves the app. Accepted cosmetic noise. Source: bug report `2026-12-11-web.md` §WEB-11, `docs/excalidraw.md`.
- **Notes over 16 MiB cannot be read or edited through the vault API.** `MAX_NOTE_BYTES` caps reads at 16 MiB; the file is untouched; raising the cap is a product decision. Source: security hunt §Not fixed here; `crates/pkm-vault-fs/src/lib.rs:1313`.
- **Lossless syntax tree not consumed by editing.** Phase B is still incomplete; editing uses byte-patch planners such as `packages/ui/src/block-writer.ts`, not the tree. Source: `docs/releases/known-limitations.md`, bug audit 2026-12-18 (KL-SYNTAX).
- **`scripts/web_editor_input_probe.mjs` is out of date.** No job runs it; it still expects that an empty line writes no bytes, which changed on purpose. Source: verification, December 31, 2026.
- **Bases graph view and relations/rollups.** Graph-as-a-saved-Base is not built; relations, reverse columns and rollups have no on-disk contract. Source: known limitations, bug audit (KL-BASEGRAPH, KL-REL); `crates/pkm-retrieval/src/bases.rs` accepts table, list, cards, gallery, board, calendar and timeline.
- **Automatic merge still prompts in 7 of 36 corpus cases** (same word/heading word/cell/frontmatter key, same-line inline code/math, delete-words versus edit). Source: `docs/sync-auto-merge.md`, `crates/pkm-core/src/merge.rs`.
- **Windows manual checklist not run** on a real Windows machine. Source: `docs/windows.md`, known limitations, bug audit KL-WINDOWS.
- **macOS/iOS builds and signing not verified locally** (no Mac or iPhone; signing needs an Apple Developer account). Source: known limitations, bug audit KL-MAC.
- **A notebook in a phone's own folder needs "All files access".** Google Play wants that declared and may refuse it; a build for Play would then leave it out. On such storage only upper and lower case of a name cannot be changed, and a very large change takes longer. Pairing, camera, dictation, widgets and exports are little tried on a real phone. Source: [phone list](testing/android-phone-2026-12-25.md), `apps/desktop/src-tauri/android/README.md`.
- **Sync with the phone's app closed is measured in an emulator only.** Battery use over a day, each maker's battery saver, real Doze and the way through the relay need a real phone; Google Play has not seen the declaration of its foreground service. Source: [background sync](background-sync.md).
- **Direct sync, the private session and links are not tried between two real networks**, and no power cut on real storage. Source: [p2p](p2p.md).
- **Links need the Frostflake relay**, one guest of a link cannot be ended alone, and each device counts wrong passwords by itself. Source: [links](links.md#known-limits).
- **`SECURITY.md` has no contact yet**, and private vulnerability reports are not switched on at GitHub.
- **The web app holds the whole file list and all tasks in the page**, and a vault of 1,000,000 files was measured on Linux only. Source: [large vault](perf/2026-12-26-large-vault.md).
- **No app can allow a private session through an own server.** The link and the code come only from the command `pkm-sync-client add-session`; Add a device makes an ordinary device, which the session refuses. WebKit OPFS unverified. Source: `docs/web-server-mode.md`, bug audit KL-WEBSERVER.
- **Cryptography has no external audit**, and open issues in `docs/crypto.md` §7 remain. Source: known limitations, `docs/crypto.md`.
- **OKF-style provenance fields** have no convention and no badges. Source: known limitations, bug audit KL-PROV.
- **Mesh rename+edit concurrency keeps a second note.** A file moved and changed at once plus an edit elsewhere is not paired, so the edit stays in a second note at the old place. Source: plan open note December 22, 2026; no later fix found.
- **The device map is the first, simple one.** The continuous fading of links and the node panel of the approved design are not built. Source: [sync graph](design/sync-mesh-graph.md).

## Accepted by design (not open work)

- **What saving every second leaves for good** (user, December 25, 2026: accepted for now). A mesh log keeps a signed entry of about 312 bytes for every save, and a sync server keeps every version: about 2.3 MB and 180 MB for an hour of two people typing in a 50 KB note. Changing either needs a protocol change ([p2p](p2p.md), [sync](sync.md)).
- **Up to 15 bytes typed and deleted again can be in no version.** The local history keeps a version once text that no version holds has been deleted for 16 bytes in all, or two minutes have passed.
- V9R-04 pending-conflict resolve check-then-act across a sync round; V9R-05 generic grid planner errors; V9R-06 CSV export formula injection guidance; V9R-07 stale pending record path after rename; V9R-09 block-source drafts in memory. Source: `2026-12-12-v9-review.md`.
- DEX-02 and DEX-03 recovery-mode gating and refusal messages behave as verified (no bug). Source: `2026-12-12-desktop-explore.md`.
- Axum 422 bodies name missing JSON fields only; standard framework behaviour. Source: security hunt §Not fixed here.
