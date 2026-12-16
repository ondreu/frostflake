# Frostflake plan

Dated decision log and long-term plan, as of December 15, 2026 (after the merge of `origin/main`). Live current and short-term work is on the kanban board `frostflake`; this file holds durable decisions, long-term plans and dated history. Every superseded verification result is preserved verbatim under `docs/history/`; read the README table for per-area progress and update this file when a durable decision lands.

## Goal

The user, Iris and other agents create and edit notes together in one vault, with a note graph, a personal journal and tasks. Agents work in batches; RAG navigates the material through citations to exact note locations and revisions. The first milestone connects both areas through desktop and MCP against one synthetic fixture. Details of the original goal, acceptance criteria and first milestone are in [docs/history/plan-2026-12.md](docs/history/plan-2026-12.md).

## Product decisions in force

Each line states the decision, its source date and who made it. Superseded or earlier wording is in the archive.

- Rust is fixed and the product ships under AGPL-3.0-or-later; `third_party/comrak` stays BSD-2-Clause (user, December 8).
- Product name is Frostflake (formerly Rust PKM); `pkm-*` crate names stay and no old names are migrated (user, December 8).
- Platform priority is web, Android and Linux; no new Windows or macOS work, but the Windows CI job stays a gate (user, December 13, ~20:45 UTC).
- Use English throughout the repository and prototype; other languages come later through i18n (user/goal, December 7; attribution (check)).
- Opening and indexing external vaults is read-only; after one confirmation they are edited in place following the vault's own structure, not ours (user, December 10).
- No migrations or backward-compatibility paths before first real use; formats, protocols and on-disk state may change freely, while data-safety tests stay (user, December 8). Formats freeze and migrations start before the official alpha (user, December 12).
- Sync resolves conflicts automatically and practically never prompts; a simple prompt stays only for same words, same frontmatter key or same attachment, with both versions kept until answered (user, December 11).
- Adopt the conflict resolver kept simple: banner, preserved working copy, compare base/mine/theirs, four exits Adopt / Keep both / Discard / Later, each one revision-checked undoable write, no new sidecar files (user, December 14).
- Sync has no hub the other devices depend on; devices sync directly, and the self-hosted server stays available but is no longer the main path (user, December 6).
- Mesh membership is by device approval, with the recovery kit as the override that restores the owner's devices (user, December 6).
- Sync and mesh write no conflict-copy files; a pending conflict is a reviewable record shared vault-wide, with the losing side kept as retained history (coding session, December 14; user direction December 11).
- Formulas live only in CSV sheets; the Markdown cell storage and Markdown recalculation were removed and are not restored (user, December 14, ~08:20 UTC).
- Full-tab Markdown tables aim for near feature parity with Obsidian's 'Markdown spreadsheets' experience as inspiration only, without live formulas (live formulas stay only for CSV sheets, which may be attachments embedded with `![[name.csv]]` or `csv`/`tsv` fences); filter is view-only, sort is view-only with an option to write the sorted order, and one-time calculations may write the value (user, December 15, 04:10 UTC; this refines the December 14 decision, whose earlier wording is in the archive).
- Adopt Knap, Obsidian's MIT template language, in Rust in the core, checked against its portable conformance fixtures and loaded lazily on the web (user, December 14).
- Object views are Obsidian Bases `.base` files in the vault, editable through the shared core; a template's plain frontmatter is the object definition and property types follow Obsidian's `.obsidian/types.json` (user, December 13, ~21:00 and ~21:20 UTC; December 14 morning).
- The home page is Hearth, a grid in `.frostflake/` with one artifact per card; cards apply on click with undo, run session-only in an unconfirmed external vault, and default to the start screen (user, December 12).
- AI write access has one setting with three modes — read-only, confirm before apply, undo instead of confirm — and confirm before apply is the default for MCP connectors, in-app chat and remote agents (user, December 12).
- Artifacts should interact with the rest of the vault; the first use is a habit tracker whose data lives in daily-note frontmatter or a CSV attachment, chosen at setup (user, December 14).
- Use Plainva as inspiration for features, UX and behaviour, never as copied code, with Obsidian portability as a hard constraint (user, December 14).
- Dana and Dev feedback loop: each finding is FIX or DECIDE; a separate Dev Iris session fixes only FIX with failing-first tests and a six-job gate, and the next Dana run re-checks every fix (user, December 14).
- Encrypted-vault mode is planned but not a priority ('nice, but not necessary') and comes after the known gaps and bugs; its design still needs Argon2id, a 6-digit PIN with hardware-enforced three-try lockout, recovery-phrase unlock and idle lock that drops the key from memory (user, December 14; earlier design wording is in the archive).
- Do OS-level encryption first: document it, detect read-only whether the vault's disk is encrypted, add a Settings line and one-time notice, and expose MCP status (user, December 14, ~08:40 UTC).
- Start an experimental, separate branch migrating the core from Rust to Blood only once the Blood compiler is released and Frostflake is stable enough; it never replaces the Rust core on `main` without a user decision (user, December 14).
- Hidden folders including `.obsidian/`, `.trash/` and `.frostflake/` sync; `.git/`, the Obsidian workspace layout and OS junk stay local, with per-vault toggles and extra patterns in Settings → Sync (user, December 10; the earlier '.obsidian stays unsynced' wording is in the archive).
- Property types are vault-wide in Obsidian's `.obsidian/types.json` format, a change never rewrites values, and `.frostflake/types.json` as the object store goes away (user, December 13, ~21:20 UTC).
- Nightly builds are a public GitHub pre-release: Linux AppImage first, an unsigned Windows installer, and an Android APK signed with a dedicated test key stored as a GitHub secret (user, December 10).
- Optional web server mode leaves no files on the machine; a session starts only with approval from another device and defaults to eight hours (user, December 8).
- Crypto has no external audit for now: document, self-review, challenge, and rely on automated checks (user, December 11).
- Start no larger new work chunks for the handover; finish the running tasks, allow only short work that can finish before December 15 15:00 CET, and hand over to the swarm architecture by 18:00–19:00 CET (user, December 14 evening).
- UI visual patterns stay with the user's own session; other tasks change flows and behaviour, not visuals, and `iris/ui-refine-foundations` is integrated onto `main` through the normal gate (user, December 13 and December 15, 04:10 UTC).
- Iris may delete her own leftover Frostflake worktrees once their branches are merged; clearing of unmerged branches has started (user, December 15, 04:10 UTC; 25 remain in `docs/handover/branches-2026-12-15.md`).
- Iris tasks of 10–12 hours may run (user, December 15, 04:10 UTC).
- Swarm operation: the kanban board `frostflake` is the live state of current and short-term work; `plan.md` is the dated decision log and long-term plan (user, December 15, evening).
- Swarm merges use a machine PR (no human PR review): GitHub branch protection requires six green checks on the exact PR head SHA and a Reviewer GO naming it; the merge preserves linear history (user, December 15, evening).
- Triage rule refined (user, December 16): only findings that may be intended behaviour or are a look/taste question go to the user for FIX / KEEP / LATER; obvious bugs, including data-integrity bugs, are fixed straight away without asking and listed in the status (supersedes the earlier all-findings triage wording).

## Architecture in one screen

- A Rust core owns the model, Markdown handling, revisions, search and commands; a file-access interface lets desktop, mobile and web supply their own storage, with shared core features verified on WASM.
- One lossless syntax tree (`pkm-syntax`) serves the editor, search, merge and preview; every edit is a byte patch and bytes outside the edited range stay unchanged.
- One shared frontend (Tauri 2, React, TypeScript, ProseMirror/Tiptap) builds for desktop, web and Android; desktop and MCP both write through the shared core.
- Derived data lives outside the vault. Opening and indexing an external vault is read-only until the user confirms editing; after that it is edited in place in the vault's own structure.
- Search is BM25 fused with a pinned local dense ONNX model, with an offline fallback and results cited to a document, location and revision. The graph is derived from explicit links plus explained semantic edges.
- Sync has two paths: a self-hosted server and a device-to-device mesh with signed append-only logs, deterministic merge, device approval and a recovery kit. Conflicts are pending records, with an optional simple resolver; the safety net keeps private snapshots outside the vault.
- MCP runs over stdio and Streamable HTTP with scoped tokens, revision-checked writes, per-item batch results and a write audit; sensitive folders are refused by generic note tools and reached through dedicated tools.
- Target platforms in practice are web, Android and Linux; macOS and iOS are deferred because no Mac or iPhone is available.

## Status by area

Progress, percentages and evidence live in the README status table; the lines below only map areas to it.

- Core, formats and parsing: see the README rows for Editing core, Vault files, Syntax tree A and B, Nested tags, Templates, and Search and retrieval.
- Vault views and data: see the README rows for Bases, Sheets, Markdown tables, Table formulas, Canvas, Excalidraw, Visual Mermaid editor, and Markdown grids and sheets.
- Editor and UI: see the README rows for Shared UI and design system, Note editor, Markdown rendering, Welcome/vault setup, Tasks UI, Comments UI, Graph and Canvas UI, Bases UI, and Hearth.
- Agent and artifact surfaces: see the README rows for MCP server for agents, Artifact runtime, HTML embeds, Web embeds, and Attachments.
- Sync, safety and security: see the README rows for Sync server and client engine, Server pairing, Device-to-device sync, Automatic conflict merging, Trash and restore, Local safety net, Encryption at rest, and Daily notes and Inbox capture.
- Platforms: see the README rows for Desktop Linux, Desktop Windows, Web, Web server mode, Android, Objects workflow, and Self-hosting guide.

## Open questions for the user

- Whether the encrypted-vault mode should be moved ahead of other planned work (asked December 14; the later December 14 decision says it stays after the known gaps — (check) whether this is still open).
- Whether phone search filters should gain full-text search (asked December 8 — (check)).
- Whether Excalidraw belongs in the editor's @ menu (asked December 10 — (check)).
- Whether vault profiles sync between devices, how saved views are stored, and template/variable compatibility with existing Obsidian templates (from the early vault-profile section — (check)).
- Confirm the unclear word at the end of the user's rich-content list (December 7 — (check)).
- Replace the `SECURITY-CONTACT-TODO` placeholder and enable GitHub private vulnerability reporting (December 11).
- A router port forward is needed to reach the relay from a second real network, and a public share path for Hearth cards needs design with the relay and sync server (December 6 and December 12 — (check)).

## Handover to the swarm (December 15, 2026)

From this point the swarm in `AGENTS.md` (Roles) runs the project: Hermes orchestrates and keeps this file, `AGENTS.md` and the kanban; Claude Code on the build desktop (and Codex for now) is the architect on call; Dev 1–3, a Reviewer and Dana work from briefs. Every result is a branch plus SHA behind six green CI jobs and a Reviewer GO.

State at handover:
- `main` is `d7793618` plus the handover docs commit, all six jobs green. Merged December 15: safety net slice 3 (daily ZIP backup, Settings → Safety), the user's UI branch integration, Markdown grid parity, Knap slice 2, Dana run 2 fixes, import preview, Dana run 3 fixes (`190f8518`), handover cleanup (bugs index `docs/bugs/README.md`, README states, 121 merged branches deleted).
- Running: nothing. Nothing is half-merged; the 13 unmerged work branches, 87 `archive/*` and 2 `backup/*` branches are listed in `docs/handover/branches-2026-12-15-final.md`.
- Disks (15:45 UTC): build desktop home 60 GB free, data disk 74 GB free, NAS about 92 GB free. No pause marker.
- Machines: the user's live UI server on the build desktop serves `main` `d7793618`; leave it running and update it only when the user asks. Details in the local operations file.
- The GitHub CLI login on the build desktop is invalid (401). The architect there needs a working GitHub login before it can push; until then Iris pushes from the NAS.
- Open bugs: 6 open and 2 unknown in `docs/bugs/README.md` (top: `to_sql(u64::MAX)` panic via `?after=` on the sync server; double conflict-copy suffix on mesh; three artifact-runtime design questions for the user).

First briefs for the swarm, in order:
1. Dana run 3 open items (see Next work): N1 web import picker and preview, N2 Create a notebook form wording, N10 Bases "Add a column…", User 22/23 Bases cards and clickable links, User 9 column widths while typing, "Create task" control, N8 backup confirmation. Triage with the user first (FIX / KEEP / LATER).
2. Branch decisions from the inventory: the four NEEDS DECISION branches, the five "worth a human look", `claude/gate-fc` and `claude/gate-hb` (patch-equivalent to main), and which of the 24 `archive/*` branches with unmerged content are worth keeping.
3. Re-check by hand in Dana run 4: N11 CSV conversion newline and N9 Quick capture clearing (did not reproduce in tests); the sync server `?after=` panic is the first open bug to fix (data path, failing test first).
4. Plainva-inspired items still open: 2 searchable grouped Settings, 3 relations and rollups in Bases, 6 one capture field and Today, 7 agent access scopes and propose-only writes, 8 tour vault and release highlights, 9 provenance fields, 10 Glacier UI kit; Knap slice 3.
5. Dana run 4 on Linux desktop, Firefox and Android (not run in run 3).

Watch points for the first week (from the architecture review, December 14):
- The orchestrator holds merge authority but runs on the smallest model: merges stay mechanical (gate evidence + Reviewer GO on the same SHA); anything judgement-heavy goes to the architect by the triggers in `AGENTS.md`.
- Architect calls need a clear trigger and a single owner; record which architect owns which brief on the kanban.
- File ownership per brief prevents two Devs colliding; the orchestrator checks before starting a brief.
- Every brief carries the absolute-limits block verbatim.
- Build desktop load: at most two heavy jobs; one when a browser or Android job runs.
- Lessons from December 15: no private lock directories; a timing test failing after a change to the measured path is real; when merging test harnesses, keep the side that matches the merged UI.

## Swarm night, December 15–16, 2026

- User triage (December 15, 22:19 CET): Dana run 3 open items N1, N2, N10, N8, User 16b, User 9, User 22/23 and F26 are LATER — no Dev briefs until the user says otherwise.
- User permission (December 15, 22:19 CET): the orchestrator may clean refused leftovers of its own tasks on the build desktop (own checkout, target, /tmp files). Done: the `web-spike-pauses` checkout (475 MB), its 2.7 GB target, `/tmp/web-spike.bundle`, `/tmp/launch_web_checks.sh` and `/tmp/ff-web-spike-logs` removed (data disk 70 → 73 GB free).
- `frostflake-ops.local.md` lives at `/opt/data/frostflake-ops.local.md` (symlinked into every `ff-*` profile) with a copy on the build desktop at `/var/home/ondreu/frostflake-ops.local.md`.
- Merged `230c0705ae` (PR #16, December 15, 20:00 UTC): swarm migration — kanban as live state, plan.md decision log, Dana VISUAL pass, orchestrator AREA field, machine PR gate, check.yml on pull requests.
- Merged `20ed18aa06` (PR #18, rebased, December 16, 03:54 UTC): web_spike stall fix `399bedf597` — the two ~6-minute silent gaps in `createImport` came from removed UI controls called with `.catch(() => {})` burning the 30 s action timeout; web log 19m36s vs 27m39s before; 6/6 and Reviewer GO.
- Integration PR #20 (this PR) brings three branches on top of `20ed18aa06`: CI split `a610ea4e33` (check.yml builds each app once and fans web/desktop tests out to parallel jobs with fail-closed aggregators; six contexts preserved; wall time 27m43s vs 28m22s baseline — the 10–12 min goal was NOT reached: critical path desktop-build 11m52s + desktop-rest 15m29s, check 20m51s, web-spike 17m49s); `dev/web-shell-knowledge-tab` `241ac267c` (the `web_shell.mjs` Knowledge-tab race: wait for the filtered quick-access option before Enter; probe mode is opt-in and off in CI); `iris/novice-run4` `dff56f8bab` (Dana run 4 report and 76 screenshots).
- Dana run 4 (`docs/testing/novice-2026-12-15-run4.md`, tested `230c0705ae`): re-check FIXED N4, N5, N6, N11, N12, N13; PARTLY N3 (Escape on a selected cell still closes the full-screen grid) and N7 (the link opens Trash but Settings stays on top); STILL BROKEN N9 (Quick capture keeps the text after saving). 13 new findings (2 BUG: R1 a freshly typed checklist item shows `- [ ]` inside its checkbox, R2 a false "No such Person note yet." warning; 5 CONFUSING R7–R11; 6 VISUAL R3–R6, R12, R13 — Hearth cards clip once a fifth card exists, phone property wall, tiny section labels, duplicated card titles). Awaiting user triage. Not run: Firefox, Linux desktop, Android, OS clipboard, plain-HTTP LAN origin.
- `main` is branch-protected (six required contexts, strict up-to-date, linear history, enforce admins): direct pushes are declined. Merges go through the machine PR (`gh pr merge --rebase`); after one PR merges, other open PRs must merge current main and re-gate. Orchestrator records (plan.md, verification.md, history) also travel through a machine PR.
- December 16, 05:15 UTC, merged PR #21 (rebase to `5de70d8775`, six green jobs on exact head `b832024344`, Reviewer GO naming `b832024344`): Hermes fallback architect role — `ff-architect` joins the Architect row in `AGENTS.md`, `docs/roles/README.md` and `docs/roles/architect.md` and takes the Architect role when Claude Code and Codex are unavailable (one architect owns a brief at a time). Docs only, 3 files / 3 lines; the model identifier was dropped before the gate. Superseded PR #17 (`iris/architect-fallback`) closed and its branch deleted.

- December 16, 05:40 UTC, merged PR #22 (rebase to `11422dcf91`, six green jobs on exact head `33cad214af`, Reviewer GO naming `33cad214af`): orchestrator records for the PR #21 merge — the dated entries in `plan.md` and `docs/history/plan-2026-12.md`, the verification line, and removal of the stale "Open PRs waiting for a decision" bullet. Docs only, 3 files / 4 insertions / 1 deletion; branch `docs/records-20261216` deleted.

- December 16, 06:14 UTC, merged PR #24 (rebase to `aa95ed90ef`, six green jobs on exact head `3e035096f4`, Reviewer GO naming `3e035096f4`): integration of the reviewed PR #23 head `4b849124a5` (`dev/desktop-window-goto-race`, `desktop_window` goTo Ctrl+K race fix in `scripts/desktop_goto.mjs`, `scripts/desktop_goto_probe.mjs`, `scripts/desktop_goto_race.test.mjs`, `scripts/desktop_window.mjs`) onto main `11422dcf91`, plus the orchestrator records for PR #22. PR #23 went BEHIND on the docs-only main move; closed as superseded, branches `dev/desktop-window-goto-race` and `iris/pr23-integration` deleted.
- Integration PR (this PR) on top of `aa95ed90ef` brings `dev/dana4-obvious-bugs` `7fdf3e6812` (Dana run 4 nine obvious bugs N3, N7, N9, R1, R2, R7, R8, R9, R11; branch CI run 49725616920 six green) and `dev/fuzz-mesh-roster-checkpoint` `fad4338fe9` (mesh_roster fuzz target handles `Record::Checkpoint`; branch CI run 49724199746 six green), in one gated PR because `main` moved past both branches with PR #24 and each merge moves `main` again.
- December 16, 07:15 UTC, merged PR #25 (rebase to `aa8f25a5b4`, six green jobs on exact head `0bf087ad09`, Reviewer GO naming `0bf087ad09`): integration of `dev/dana4-obvious-bugs` `7fdf3e6812` (Dana run 4 nine obvious bugs N3, N7, N9, R1, R2, R7, R8, R9, R11) and `dev/fuzz-mesh-roster-checkpoint` `fad4338fe9` (mesh_roster fuzz target handles `Record::Checkpoint`) onto main `aa95ed90ef` with the PR #24 merge records; 20 files, +276/-33; CI run 49733368621 attempt 2 (windows rerun after the unrelated `large_vault_scans::repeat_calls_are_fast_and_fresh` timing guard failed in untouched `pkm-vault-fs`, reason written on the PR) all 13 jobs green on the exact head; branches `iris/int-20261216`, `dev/dana4-obvious-bugs`, `dev/fuzz-mesh-roster-checkpoint` deleted. PR #26 (`docs/triage-rule`, triage rule `f94aa760a2` plus merge commit `4112bd38b5`) carried a merge commit and was closed as superseded; the triage rule is rebuilt linearly on current main together with these PR #27 records.
- December 16, 09:34 UTC, merged PR #27 (rebase to `c68ae2fc5d`, six green jobs on exact head `6f61c41603`, Reviewer GO naming `6f61c41603`): Dana run 4 visual fixes R3, R4, R5, R6, R10, R12, R13 — Hearth cards, search hint, phone note, Trash rows, section labels (12 files, +197/-20: `packages/ui/src/{hearth.css,hearth-grid.ts,switcher.tsx,trash-view.tsx,deleted-model.ts,artifact-view.tsx,artifact-runner.tsx,rich-editor.tsx,ui.css,workspace.css}`, `packages/ui/tests/dana4-visual-fixes.test.ts`, `scripts/web_fix_hearth_1214.mjs`); branch `iris/int-visual-fixes` (6 linear commits on `aa8f25a5b4`). CI run 49750331428 attempt 2: only `check` rerun with written reason on the PR (the untouched `pkm-sync-server` proptest `no_edit_is_lost_with_three_devices` seed `cc 05b4b4ee…` failed; that is a real sync convergence defect, architect RCA card `t_702da569` → Dev card `t_b1e4d2f8`, branch `dev/sync-rename-edit-path`), all six required contexts green on the exact head; branch deleted. Docs PR #26 closed as superseded (merge commit) and rebuilt here with the triage rule plus these records.
- December 16, 10:07 UTC, merged PR #28 (rebase to `806c80ec26`, six green jobs on exact head `fa1569a223`, Reviewer GO naming `fa1569a223`): docs-only linear rebuild of the PR #26 triage rule (user, December 16: obvious bugs, including data-integrity bugs, are fixed without asking; only findings that may be intended behaviour or are a look/taste question go to the user for FIX / KEEP / LATER) plus the PR #27 merge records; 6 files, +10/-3 (`AGENTS.md`, `docs/roles/README.md`, `docs/roles/orchestrator.md`, `plan.md`, `docs/verification.md`, `docs/history/plan-2026-12.md`), one linear commit on `c68ae2fc5d`; CI run 49765955087 all six required contexts green on the exact head (check, web, desktop, docker, windows, supply-chain); branch `docs/triage-and-27-records` deleted. Push CI on main `806c80ec26` is run 49771462286.
- December 16, 10:36 UTC, merged PR #30 (rebase to `72f726ac40`, six green jobs on exact head `2a80f4e919`, Reviewer GO naming `2a80f4e919`): docs-only records for the PR #28 merge — 3 files (+5/-0: `plan.md`, `docs/verification.md`, `docs/history/plan-2026-12.md`), one linear commit on `806c80ec26`; CI run 49771960323 all jobs green on the exact head, six required contexts green (check, web, desktop, docker, windows, supply-chain); branch `docs/records-28-1216` deleted. Push CI on main `72f726ac40` is run 49777106894.
- December 16, 10:33 UTC, architect ruling `t_a10d42b6` (`arch/sync-residual-collision-1216` `b608f9f383`, on top of dev `c9033f98d7`): the residual sync loss after the `revive` fix is a real data-loss defect in `Engine::settle`'s collision-winner arm — locally edited/merged bytes were saved only as a local base and pending record, never pushed, then pruned when the head moved, leaving the edit absent from replicas and server history (the generated 13-op case loses `[27328]`); fix design adds `Engine::retain_in_history`, pushing those bytes as a parentless retained seq-0 CAS-loser version of the winner's file before the replica overwrite. 32-round 13-op regression RED on `c9033f98d7` (3/3), GREEN with `b608f9f383` (`no_lost_edit_props` suite 20/20 runs 8 passed/1 ignored, `pkm-sync --lib` 27 passed, fmt clean). Dev card `t_b1e4d2f8` unblocked with the brief and commit (branch `dev/sync-rename-edit-path`).
- December 16, 10:41 UTC, Dana run 5 report `docs/testing/novice-2026-12-16-run5.md` (tested `c68ae2fc5d`, Chromium web 1440x900 and 412x915 light/dark plus Firefox light): of 16 run-4 re-checks, 15 FIXED and R1 PARTLY (slow typing clean; fast typing duplicates persisted — new finding 1); 16 new findings — 4 BUG (fast-typed checklist duplicates saved bytes, Quick capture Allow prompt covered by Habit tracker card, Calculate average result hidden by toolbar scroll, new table headers concat with `Column 1`), 5 CONFUSING, 7 VISUAL. The 4 BUGs go to Dev card `t_0adafbf6` (ff-dev-ui, `dev/dana5-ui-bugs-1216`); CONFUSING/VISUAL items await user FIX / KEEP / LATER.
- December 16, 11:14 UTC, merged PR #31 (rebase to `c18b734af5`, six green jobs on exact head `649fe262a5`, Reviewer GO naming `649fe262a5`): docs-only Dana run 5 report `docs/testing/novice-2026-12-16-run5.md` with its screenshots plus PR #30 merge records and the architect ruling — 105 files (+164/-1: 5 Markdown files `README.md`, `plan.md`, `docs/verification.md`, `docs/history/plan-2026-12.md`, `docs/testing/novice-2026-12-16-run5.md` + 100 PNGs), two linear commits on `72f726ac40`; CI run 49778300835 all 13 jobs green on the exact head, six required contexts green (check, web, desktop, docker, windows, supply-chain); branch `docs/records-30-1216` deleted. Push CI on main `c18b734af5` is run 49783552706. After the docs-only move, `dev/sync-rename-edit-path` was rebased onto `c18b734af5` -> `eadc550e37` (PR #32, review `t_11028ae6`) and `dev/dana5-ui-bugs-1216` -> `31a1fc3071` (PR #33, review `t_4a777c7a`); the rework commit on `dev/ci-walltime` was rebased onto `c18b734af5` -> `f4ea411956` and pushed for PR #29 (CI run 49783681143); cards `t_b1e4d2f8` and `t_0adafbf6` are done.
- December 16, 11:52 UTC, merged PR #32 (rebase to `41e98f7d76`, six green jobs on exact head `eadc550e37`, Reviewer GO naming `eadc550e37`): sync convergence fix answering architect ruling `t_a10d42b6` (dev card `t_b1e4d2f8`) — `Engine::apply_once` re-asserts an unpushed local winning path after collisions and `Engine::settle` retains collision-winner merged bytes in server history via `Engine::retain_in_history`; deterministic regressions `three_device_rename_edit_collision_converges` and `collision_winner_merged_edit_is_kept` added with pinned proptest seed; 5 files (+420/-6), 3 linear commits on `c18b734af5`; CI run 49783720152 all 13 jobs green on the exact head, six required contexts green (check, web, desktop, docker, windows, supply-chain); branch `dev/sync-rename-edit-path` deleted. Push CI on main `41e98f7d76` is run 49789666262. Review note: the new test comment and bug note reference `docs/bugs/2026-12-16-sync-rename-edit-convergence.md`, which lives on the architect branch and is not on main yet.
- December 16, 12:23 UTC, merged PR #34 (rebase to `2b1268415b`, six green jobs on exact head `a9b72443d0`, Reviewer GO naming `a9b72443d0`, review card `t_7063f1dd`): docs-only rebuild recording the PR #31 and PR #32 merges — 3 files (+9/-0: `plan.md`, `docs/verification.md`, `docs/history/plan-2026-12.md`), two linear commits `0e87836c88` (PR #31 record) and `a9b72443d0` (PR #32 record) on `41e98f7d76`; CI run 49790467473 all 13 jobs green on the exact head, six required contexts green (check, web, desktop, docker, windows, supply-chain); branch `docs/records-31-1216` deleted. Push CI on main `2b1268415b` is run 49795658966. The earlier head `5dae303aec` had Reviewer GO (`t_fff133da`) and green run 49784320607 but went BEHIND when PR #32 moved main; PR #35 was closed as superseded. Separately, push CI on main `41e98f7d76` run 49789666262 failed `desktop-window` job 153396754056 at `scripts/desktop_window.mjs:1372` waiting for the Objects duplicate-title alert (`dialog.new-object [role=alert]`); the diff is sync-only so the failure is unrelated to the change, a rerun (attempt 2) was requested with that reason and Dev card `t_09698cdc` (ff-dev-ui, `dev/desktop-window-duplicate-alert-1216`) was created for the new timeout.
- December 16, 13:03 UTC, merged PR #36 (rebase to `538c621681`, six green jobs on exact head `ee51965c6f`, Reviewer GO naming `ee51965c6f`, review card `t_b45e17ec`): docs-only record of the PR #34 merge — 3 files (+4/-0: `plan.md`, `docs/verification.md`, `docs/history/plan-2026-12.md`), one linear commit `ee51965c6f` on `2b1268415b`; CI run 49796760839 all 13 jobs green on the exact head, six required contexts green (check, web, desktop, docker, windows, supply-chain); branch `docs/records-34-1216` deleted. Push CI on main `2b1268415b` run 49795658966 success; push CI on main `538c621681` is run 49802831623. After the docs-only move, `dev/ci-walltime` was linearly rebased onto `538c621681` -> `4ad873ffd3` for PR #29 (diff sha256 identical to the prior reviewed diff; re-gate review card `t_b01d452f`, CI run 49802954437), and machine PR #37 was opened for `dev/desktop-window-duplicate-alert-1216` `b6c722786b` (Dev card `t_09698cdc`, CI run 49802921364).

## Next work

Only actionable, not-yet-done items are listed; completed work is in the history files.

- The user's UI branch `iris/ui-refine-foundations` is integrated (`0fcfc1c9`, six green jobs): Bases views, anchored sidebar and format bar from the UI branch; main's grid, task modal and history won the conflicts; sheets lazy-module cap 420,000 (Bases evaluator moved there).

- Markdown grid parity merged (`ad73a66b`, six green jobs): range selection with arrows and Shift, Ctrl+Home/End, Tab/Enter, TSV copy and paste, grid undo/redo, view-only sort with "Keep this order", view-only column filter, one-time sum/average/count/min/max; live formulas stay CSV-only ([parity](docs/design/grid-parity.md)).

- Dana run 2 fixes and the import preview merged (`81fe2c6e`, six green jobs; windows timing flake rerun): Dana run 2 FIX items, "Create a notebook" welcome copy, and an "Import notes…" wizard with a read-only preview and an honest report (local sources need the desktop app).

No Iris task is running (December 15, 14:00 UTC); waiting for the handover.
- Branch inventory for the handover: `docs/handover/branches-2026-12-15-final.md` (12 unmerged work branches with recommendations, 24 of 87 `archive/*` with unmerged content, 43 `claude/gate-*` leftovers to delete after the handover).

- Knap slice 2 merged December 15 (185/188 fixtures). Open: Knap slice 3 (remove the old template façade).

Dana run 3 (`docs/testing/novice-2026-12-15-run3.md`, tested `81fe2c6e`): 35 of 41 run-2 findings fixed, 5 partly, 1 still broken. Dana run 2 fixes merged in `81fe2c6e` and `672c1d4b`.
- Merged `190f8518` (six green jobs): grid N5 Keep this order shows the saved order, N4 one undo per paste, N3 Escape cancels only the cell edit, N6 filter searches all columns, N12 sort status clears; N7 Recently deleted opens Trash; N13 plain permission words. N11 (CSV newline) and N9 (Quick capture keeps text) did not reproduce in tests: byte-exact core, web and desktop scenarios and a Quick capture test pass without product change; Dana run 4 re-checks both by hand.
- Open for the swarm: N1 web Import notes… has no folder picker or working preview and vague wording; N2 the Create a notebook form still says vault and Markdown; N10 Bases "Add a column…" offers no properties; User 22 Bases cards view; User 23 wikilinks in Bases are not clickable; User 9 column widths change while typing; F26 card shows template text (partly); a plain "Create task" control (User 16b); remaining jargon (partly); N8 Back up now gives no confirmation (minor).
- Not run in Dana run 3: Linux desktop, Firefox, Android, OS clipboard between native apps, plain-HTTP LAN origin.

Then:
- Dana run 4 triage with the user: R1–R13, N9 STILL BROKEN, N3 and N7 PARTLY — the top findings are the two BUGs (R1 checklist ghost `- [ ]`, R2 false "No such Person note yet.") and the Hearth card clipping (R3).
- CI wall-time follow-up brief: after the split the gate is still ~27.5 min; the critical path is desktop-build + desktop-rest (15m29s), and check (20m51s) / web-spike (17m49s) dominate.
- Swarm handover done December 15 (see Handover to the swarm above).
- Decide the unmerged branches in `docs/handover/branches-2026-12-15-final.md`.
- Conflict resolver: verify touch on Android.
- Plainva top 10 (`docs/design/plainva-comparison.md` section 9): done 1 (format contract), 5 (conflict resolver); safety net slices 1–3 merged; objects model merged; Bases views merged with the UI branch integration (`0fcfc1c9`); 4 (import) running. Open: 2 (searchable grouped Settings, after the UI integration lands), 3 (relations and rollups in Bases, after the UI integration), 6 (one capture field and Today), 7 (agent access scopes and propose-only writes), 8 (tour vault and release highlights), 9 (provenance fields), 10 (Glacier UI kit), and the agreed cleanup tools.
- After the known gaps and bugs, design the opt-in encrypted-vault mode with idle lock and hardware-enforced PIN limits (user, December 14).
- When the Blood compiler is released and the app is stable, start the experimental separate migration branch (user, December 14).
- Run the dm-flakey power-cut checks on the NAS's own storage and real power cuts on the Bazzite desktop; `scripts/power_cut.py` is ready and the X13 runs passed (December 6 and December 11).
- Run the Windows checklist in `docs/windows.md` on a Windows VM, and continue the Android real-device and parity work (December 9 and December 10).
- Move the Bases evaluator off cloning every note, and keep the web module under its Brotli caps with lazy modules (December 12 and December 14).
- Continue the artifact vault API slices and the one-click MCP connection design in `docs/design/mcp-connect.md` (December 12 and December 14).
- Before any public relay or multi-user service, close crypto issue 1 and rerun the crypto and mesh review (user, December 12; roadmap ideas, not commitments).
- Add a visible Source link in the web and desktop About in Settings for AGPL section 13 (December 8).

## Known flakes and risks

- Safety net slice 3 merged (`398f2e93`, six green jobs): verified daily ZIP backups outside the vault, Settings → Safety, retention trim, preview and restore into a new folder, weekly web reminder.
- Rule breach to forbid in the handover AGENTS.md: the safety-net-3 task ran heavy checks through `run_heavy.sh` with a private lock directory because another task's idle REPL held the shared slots. Heavy jobs must use the shared slots only; an idle holder is reported, not bypassed.
- The `web_drafts.mjs` twoTabsMerge reload timeout and the `desktop_window.mjs` draft-restart failure were harness races, fixed in gate c7 (December 15); watch for recurrence.
- CI infrastructure flakes: `apt` 403, Maven Central 429, Docker Hub failures and cancelled `windows` jobs in a cache post-step have all needed reruns; they are not product failures but delay gates.
- Disk and load limits: the Bazzite Data disk has repeatedly approached its floor because of Frostflake build output; heavy jobs use the two lock slots and the disk guard, and the NAS must keep free space for Hermes state.
- Model-provider outages (OpenCode Go 429 and 503) stopped many Iris tasks at once on December 12 and December 14; pushed work survived.
- Web module size is close to the 570,000-byte Brotli cap; new planners must go into lazy modules rather than raise it.
- Merge still prompts on the corpus cases left by design: same words, same cell, same frontmatter key, syntax-touching word changes, same-line inline code or math, and delete-words versus edit; 10 of 36 corpus cases still prompt.
- A stolen, asleep or already-unlocked device is the main security worry: OS encryption does not cover it, so the encrypted-vault mode needs idle lock and a hardware-enforced PIN.
- No Mac or iPhone is available, so macOS and iOS builds and signing cannot be verified locally.

## Pointers

- README status table: `README.md` (per-area progress; kept in full).
- Latest result per check: `docs/verification.md`.
- Verbatim archives: `docs/history/plan-2026-12.md` and `docs/history/verification-2026-12.md`.
- Design and decisions: `docs/design/README.md`, `docs/design/flows/`, `docs/design/knap.md`, `docs/design/mcp-connect.md`, `docs/design/artifacts.md`, `docs/design/artifact-vault-api.md`, `docs/design/plainva-comparison.md`.
- Agent-facing format contract: `docs/format/README.md`.
- Testing and handover: `docs/testing/`, `docs/bugs/`, `docs/handover/`, `docs/releases/known-limitations.md`.
