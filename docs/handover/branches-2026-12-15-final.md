# Handover: non-main branch inventory - 2026-12-15 (final)

Generated 2026-12-15 11:14 UTC. Repository: `github.com/ondreu/frostflake`. Base: `origin/main` `59e87604cd701abf7c43a06d522284ddd6fa608b` committed 2026-12-15 10:49 UTC (fetched before the audit). Companion to `docs/handover/branches-2026-12-15.md` (25 unmerged branches at 05:00 UTC).

Suggestions are heuristic. Nothing was deleted, renamed, force-pushed, merged or pushed to main; the only write is this file on `iris/branch-inventory`.

> Update 11:30 UTC (coding session): `iris/dev-dana2` `b094ce8b` has since merged into main via `claude/gate-d2f` `672c1d4b`; treat it as merged.

## Summary

| Category | Count | Notes |
| --- | ---: | --- |
| Remote heads (incl. `main`) | 223 | authoritative `git ls-remote --heads origin` |
| Work branches (non-archive, non-gate, non-main) | 92 | 13 with real unmerged commits; 79 patch-equivalent/already on main |
| `archive/*` | 87 | 24 with real unmerged content; 63 already on main |
| `claude/gate-*` leftovers | 43 | deletable after handover, not deleted here |

Baseline comparison: of the 25 branches listed as unmerged at 05:00 UTC, **10 have since merged** (tip is now an ancestor of main): `claude/gate-c7`, `iris/conflict-resolver`, `iris/draft-restart-flake`, `iris/fix-editor-1214`, `iris/grid-parity`, `iris/knap-slice2`, `iris/safety-net-3`, `iris/twotabs-reload`, `iris/ui-refine-foundations`, `iris/ui-refine-integrate`. Three more (`claude/artifacts-runtime-current-main`, `claude/gate-fc`, `claude/gate-hb`) are now patch-equivalent on main though their tips were never merged. 12 remain unmerged below; `iris/dev-dana2` is new since the baseline and also has unmerged commits.

Five branches most worth a human look:

1. `iris/crypto-keychain` - 45 unique commits / 68 files, apparently duplicated by main's gate c12; someone must confirm nothing is lost.
2. `iris/dev-dana2` - live session, tip pushed 11:12 UTC today; 3 unique commits on top of main's merge. Ask the owner before touching it.
3. `backup/iris-ui-refine-pre-rebase2-20261213` - 18 unique commits / 58 files; main has the headline feature but the backup has never been compared commit by commit.
4. `backup/iris-ui-refine-foundations-pre-rebase-20261213` - 18 unique commits / 42 files; same question for the UI foundations line.
5. `archive/web-explore-20261215` - 1,100 files and no common ancestor with main; confirm it is only an old desktop checkout before erasing it.

## 1. Unmerged work branches

Tip SHA is 12 chars. 'Ahead' = `git rev-list --count origin/main..branch`. 'On main' uses `git cherry origin/main branch`: 'no' means at least one '+' (not patch-equivalent) commit remains.

| Branch | Tip | Last commit | Ahead | On main | One-line description | Recommendation |
| --- | --- | --- | ---: | --- | --- | --- |
| `iris/crypto-keychain` | `862bfd149057` | 2026-12-12 16:45 UTC | 50 | no (45 unique) | port main engine bench device to chained provisioning | **SUPERSEDED** - by gate c12 on main (`0d8cc53d`, merged via `386e0f53`/`717cebee`): the crypto keychain work landed 2026-12-12; these 45 commits are a stale parallel implementation. |
| `backup/iris-ui-refine-foundations-pre-rebase-20261213` | `4fb141f3422e` | 2026-12-13 16:56 UTC | 71 | no (18 unique) | fix(ui): use neutral button surface instead of accent outline | **SUPERSEDED** - by `461ce6fd` (neutral button surface) and the later UI-refine merges on main; pre-rebase backup snapshot, retain as backup only. |
| `backup/iris-ui-refine-pre-rebase2-20261213` | `d434bfe2006a` | 2026-12-14 08:05 UTC | 91 | no (18 unique) | feat(bases): reorder column and group chips by dragging | **SUPERSEDED** - by `aefcdde9` (reorder column and group chips by dragging) and the later UI-refine merges on main; pre-rebase backup snapshot. |
| `iris/fresh-note-keystrokes` | `098fd2f64252` | 2026-12-12 14:32 UTC | 6 | no (5 unique) | fix(editor): capture printable keys on keydown, not beforeinput | **SUPERSEDED** - by `a5e2fb30` (claude/fresh-note-keystrokes, same-tick caret focus) and gate-fn `d3d9bb26` on main; main replaced the beforeinput approach. |
| `iris/oc-i18n-strings` | `0db6c5a9cefe` | 2026-12-12 13:59 UTC | 4 | no (4 unique) | i18n: ./i18n.ts imports + allowImportingTsExtensions (Node tests and TS build) | **NEEDS DECISION** - main has only a partial i18n import fix (`b2f91deb`); 4 commits/17 files here are older than main's UI rework. Owner must confirm the stable key scheme still applies. |
| `iris/dev-dana2` | `b094ce8b3c84` | 2026-12-15 11:12 UTC | 5 | no (3 unique) | perf: reuse main lightweight templates_folder in Base queries | **NEEDS DECISION** - live branch, tip pushed 2026-12-15 11:12 UTC; 3 unique commits/52 files on top of main's `abe08d27` merge. Do not touch without asking the active owner. |
| `iris/oc-mcp-diff-versions` | `c1935b4c76f7` | 2026-12-12 14:06 UTC | 2 | no (2 unique) | fmt: apply CI rustfmt to diff_versions code | **NEEDS DECISION** - `diff_versions` is absent from main's pkm-mcp; 2 commits/3 files plus a bug doc, but overlaps main's newer MCP surface. Rebase and deconflict tool list first. |
| `claude/hearth-design-preparation` | `691d11821e0b` | 2026-12-13 09:24 UTC | 1 | no (1 unique) | Prepare the Hearth design handoff | **SUPERSEDED** - by `48d138c2` on main, which is the same 'Prepare the Hearth design handoff' change. |
| `claude/plan-pending` | `e8f16c4cf606` | 2026-12-13 10:38 UTC | 1 | no (1 unique) | Record local sync merge and the refinement direction | **ABANDON** - one 2026-12-13 planning note; current plan on main (`a931d447`, `5afeb0f6`) supersedes it. No code to rescue. |
| `iris/oc-mcp-frontmatter-append` | `7aebbd6a225e` | 2026-12-12 13:49 UTC | 1 | no (1 unique) | MCP: set_frontmatter and append_to_note tools | **NEEDS DECISION** - `set_frontmatter` already exists on main, `append_to_note` does not; decide whether to port just the missing tool rather than merge the branch wholesale. |
| `iris/oc-mcp-graph-outline` | `8226f6e53413` | 2026-12-12 13:39 UTC | 1 | no (1 unique) | Add read-only MCP backlinks and outline tools | **NEEDS DECISION** - backlinks are already on main, `outline` is not; partial overlap with the newer graph/MCP evaluator work (`e0fc7e28`). Port only the missing tool if wanted. |
| `iris/oc-readme-accuracy` | `8dce88a8aa7e` | 2026-12-12 10:58 UTC | 1 | no (1 unique) | Docs: README and function-audit accuracy fixes (oc-readme-accuracy) | **MERGE CANDIDATE** - doc-only, 3 files, no equivalent on main; low risk but 3 days old, rebase before merge. |
| `iris/v9-review` | `9dfc99014383` | 2026-12-12 16:44 UTC | 1 | no (1 unique) | fix(v9-review): disarm stale Source selections and re-derive comment edits | **SUPERSEDED** - by gate c12 on main (`0d8cc53d`, V9R-01/V9R-03 fixes); single stale fix commit. |

### Baseline branches that have since merged

| Branch | Tip now | State |
| --- | --- | --- |
| `claude/gate-c7` | `6af05b88468b` | tip is ancestor of main; 0 commits ahead |
| `iris/conflict-resolver` | `485bc1b760dd` | tip is ancestor of main; 0 commits ahead |
| `iris/draft-restart-flake` | `c519037a3b3e` | tip is ancestor of main; 0 commits ahead |
| `iris/fix-editor-1214` | `914ec350f7a5` | tip is ancestor of main; 0 commits ahead |
| `iris/grid-parity` | `ad73a66ba490` | tip is ancestor of main; 0 commits ahead |
| `iris/knap-slice2` | `cfbad0443a2c` | tip is ancestor of main; 0 commits ahead |
| `iris/safety-net-3` | `398f2e9388b6` | tip is ancestor of main; 0 commits ahead |
| `iris/twotabs-reload` | `7a4d31092f20` | tip is ancestor of main; 0 commits ahead |
| `iris/ui-refine-foundations` | `65d393ac1bfe` | tip is ancestor of main; 0 commits ahead |
| `iris/ui-refine-integrate` | `0d696cdef104` | tip is ancestor of main; 0 commits ahead |

Baseline branches now patch-equivalent only (tips not ancestors): `claude/artifacts-runtime-current-main` (b37dcc9eb03c), `claude/gate-fc` (a027d836d7e6), `claude/gate-hb` (94e87d10739b).

### Work branches with no unique commits (79)

Every commit is on main by hash or patch-equivalent (`git cherry` reports no '+' lines). Compact list; these are dry leftovers, not merge candidates.

| Branch | Tip | Ahead | Description |
| --- | --- | ---: | --- |
| `claude/artifacts-runtime-current-main` | `b37dcc9eb03c` | 1 | Merge remote-tracking branch 'origin/main' into claude/artifacts-runtime-curre |
| `claude/hearth-ui` | `6db9b667d3e5` | 0 | Implement the Hearth workspace and artifact cards |
| `design/ui-workflow` | `aacb626e8fe1` | 0 | Adopt V9 offline UI reference for initial Frostflake refactor |
| `iris/agent-format-contract` | `c51b5981a682` | 0 | docs: reflect the merged local snapshot safety net |
| `iris/android-kit-restore` | `9b79a67750de` | 0 | test(sync): keep the device list alive while borrowing its names |
| `iris/android-secret-store` | `b1c525ddf1a9` | 0 | test(web): re-enter Hearth if IME Enter navigation unmounts the search |
| `iris/android-x86` | `338a6eb892ae` | 0 | Record the Android x86_64 nightly hunt and its two checks |
| `iris/artifact-vault-api` | `62ec1a00a506` | 0 | Merge remote-tracking branch 'origin/main' into iris/artifact-vault-api |
| `iris/at-rest` | `f6637483895f` | 0 | docs(at-rest): record mapper-name fallback for btrfs mounts |
| `iris/branch-audit-1214` | `a1f2d7817773` | 0 | docs: record unmerged branch handover audit 2026-12-14 |
| `iris/bughunt-1213` | `abffdcab4197` | 0 | Merge remote-tracking branch 'origin/main' into iris/bughunt-1213 |
| `iris/bughunt-1214` | `a054eb9098b4` | 0 | fix(task-dates): keep week intervals and month days, bound natural intervals |
| `iris/bughunt-android` | `85d88b1b1c97` | 0 | docs: Android nightly phone smoke and bug hunt 2026-12-13 |
| `iris/bughunt-appimage` | `68cbe067fdfe` | 0 | Document AppImage bug hunt and add its reproducible harness |
| `iris/ci-flakes` | `41fc54ac6b93` | 0 | docs: record three CI flake root causes and loop evidence |
| `iris/ci-flakes-2` | `a2eb65955588` | 0 | fix(ui): only protect blur-closing controls from caret focus |
| `iris/cleanup-1215` | `c0704e30a2b7` | 0 | docs: hand over branch state after 2026-12-15 cleanup |
| `iris/cmr04-restore` | `39bb43930a23` | 0 | fix(sync): report the offered listing sequence in restore notice |
| `iris/cmr04-restore-ui` | `5aa88a8c7684` | 0 | Merge remote-tracking branch 'origin/main' into iris/cmr04-restore-ui |
| `iris/conflict-resolver` | `485bc1b760dd` | 0 | test: close the resolver journey's HTTP server and pairing child |
| `iris/csv-tables` | `2e530af02d3b` | 0 | Merge remote-tracking branch 'origin/main' into iris/csv-tables |
| `iris/daily-fallback-fix` | `f21e75591b53` | 0 | style(daily): rustfmt the detected-convention resolution |
| `iris/docs-compress` | `4924ec0dc79c` | 0 | docs: align fix task C cleanup note with the recorded wording |
| `iris/draft-restart-flake` | `c519037a3b3e` | 0 | Merge remote-tracking branch 'origin/main' into iris/draft-restart-flake |
| `iris/fix-editor-1214` | `914ec350f7a5` | 0 | Merge remote-tracking branch 'origin/main' into iris/fix-editor-1214 |
| `iris/fix-graph-1214` | `b0eb7e87809a` | 0 | Merge origin/main into graph work |
| `iris/fix-grid-1214` | `7603c23f93ac` | 0 | Merge remote-tracking branch 'origin/main' into iris/fix-grid-1214 |
| `iris/fix-hearth-1214` | `7a856628eaef` | 0 | Merge remote-tracking branch 'origin/main' into iris/fix-hearth-1214 |
| `iris/fix-misc-1214` | `1c8809950eef` | 0 | merge origin/main into iris/fix-misc-1214 |
| `iris/fix-tasks-daily-1214` | `2fdcf86c298b` | 0 | fix: keep date-strip day buttons clickable with a real mouse while dragging st |
| `iris/grid-parity` | `ad73a66ba490` | 0 | Merge origin/main: keep documentation history current |
| `iris/hearth-safety` | `fa159b312ad5` | 0 | Merge origin/main into iris/hearth-safety |
| `iris/hearth-search` | `fede7189110f` | 0 | Merge origin/main (e29de047) into iris/hearth-search: templates, attachments,  |
| `iris/hearth-ui` | `9dc942a00275` | 0 | Merge current origin/main (objects) into iris/hearth-ui |
| `iris/hunt-followups` | `7d2431520863` | 0 | Merge remote-tracking branch 'origin/main' into iris/hunt-followups |
| `iris/import-preview` | `eda8fd19d309` | 0 | Merge remote-tracking branch 'origin/main' into iris/import-preview |
| `iris/journeys` | `466dd0a755a4` | 0 | test(web-spike): type into the empty note once its caret is placed |
| `iris/knap-slice1` | `f193e0442577` | 0 | fix: apply the desktop conditional template after the definition-edit test |
| `iris/knap-slice2` | `cfbad0443a2c` | 0 | test: keep the slice-2 conformance host clippy-clean |
| `iris/knap-study` | `312b5eb36c3f` | 0 | docs(knap): study Knap and plan the Rust core adoption |
| `iris/knap-wasm-diet` | `46b4c3ab1c59` | 0 | Merge remote-tracking branch 'origin/main' into iris/knap-wasm-diet |
| `iris/lost-edit-3dev` | `7022993794a9` | 0 | Format the oracle retention check |
| `iris/mesh-stress-06` | `e8f72710a612` | 0 | Merge remote-tracking branch 'origin/main' into iris/mesh-stress-06 |
| `iris/no-lost-edit-props` | `3c8e71cef104` | 0 | Relax unsynced-edit oracle and fix clippy lints |
| `iris/novice-20261214` | `830e97c15772` | 0 | Add novice walkthrough report for 2026-12-14 |
| `iris/novice-20261215` | `32c45047285d` | 0 | docs(testing): Dana novice walkthrough run 2 on origin/main |
| `iris/objects-model` | `cb6a89a3ea3c` | 0 | Merge origin/main into iris/objects-model (final gate) |
| `iris/offline-flake` | `dfe47bb3e41d` | 0 | Merge remote-tracking branch 'origin/main' into iris/offline-flake |
| `iris/open-bugs-android` | `d69d26313a95` | 0 | Merge remote-tracking branch 'origin/main' into iris/open-bugs-android |
| `iris/open-bugs-web` | `9fb8485fa278` | 0 | docs(bugs): close WEB-07 with the offline shell evidence |
| `iris/pairing-flake` | `6a87075cbf54` | 0 | fix(sync-server): pairings use the store clock for expiry |
| `iris/parity-matrix` | `e0fc7e28ed59` | 0 | Parity matrix and MCP graph tool over the shared evaluator |
| `iris/plainva-study` | `28eeef1a8405` | 0 | docs: extend Plainva study with settings, features, workflows and objects verd |
| `iris/refine-attachments` | `c8651252b901` | 0 | Merge origin/main into iris/refine-attachments |
| `iris/refine-daily-inbox` | `b436f7b12317` | 0 | Merge origin/main into iris/refine-daily-inbox |
| `iris/refine-history` | `443cda1da5a8` | 0 | test(web): history diff shows publishing vs indexing (shown side) |
| `iris/refine-objects` | `afe8483cbbb1` | 0 | Merge remote-tracking branch 'origin/main' into iris/refine-objects |
| `iris/refine-tasks` | `bc848adc8a13` | 0 | style(mcp): rustfmt the detected daily settings line |
| `iris/refine-templates` | `2b240b69b556` | 0 | Merge origin/main into iris/refine-templates |
| `iris/safety-net` | `d8a8a85008c9` | 0 | Update MCP smoke expectations for safety tools |
| `iris/safety-net-2` | `7436bcad548d` | 0 | Merge remote-tracking branch 'origin/main' into iris/safety-net-2 |
| `iris/safety-net-3` | `398f2e9388b6` | 0 | docs: record daily ZIP backup verification on current main |
| `iris/sheets-lazy` | `69d5bb0cae58` | 0 | fix(sheets ABI): keep the BOM in the cell-patch byte check |
| `iris/sheets-phone-gaps` | `70f5ff89e2bd` | 0 | fix(bases): keep a typed group order when the saved definition loads |
| `iris/state-locks-audit` | `e5fe450ff055` | 0 | fix(web): serialize shared vault state and audit all stores |
| `iris/sync-gaps` | `8466d927dd60` | 0 | style: clippy autofixes |
| `iris/trash` | `e564b6374d09` | 0 | Merge origin/main into iris/trash |
| `iris/twotabs-reload` | `7a4d31092f20` | 0 | Merge remote-tracking branch 'origin/main' into iris/twotabs-reload |
| `iris/ui-connect-localsync` | `925c8a186d20` | 0 | Clean up the second driver process group after the two-app test |
| `iris/ui-connect-mermaid` | `f54f48ccb517` | 0 | Let the Mermaid toolbar grow to fit its rows |
| `iris/ui-connect-sheets` | `c3a424f9faa5` | 0 | fix(bases): expose definition button, patch only changed fields |
| `iris/ui-connect-tags-search` | `cb2b2574c913` | 0 | Restore Files explorer mode after desktop tag scenario |
| `iris/ui-connect-tasks` | `a168b36a8192` | 0 | fix(tasks): render ungrouped query results and preserve chosen-note line endin |
| `iris/ui-connect-vault` | `7b1a38c85adc` | 0 | Assert the daily note path, not its empty bytes |
| `iris/ui-refine-foundations` | `65d393ac1bfe` | 0 | docs(coverage): record extended Bases views and anchored sidebar |
| `iris/ui-refine-integrate` | `0d696cdef104` | 0 | Merge origin/main into iris/ui-refine-integrate (Knap slice 2) |
| `iris/wasm-headroom` | `3130dc60013f` | 0 | Restore the Hearth host methods dropped by the main merge |
| `iris/web-sync-lost-edit` | `5bc049904ca1` | 0 | Merge remote-tracking branch 'origin/main' into iris/web-sync-lost-edit |
| `iris/websync-flake` | `882bde278943` | 0 | Merge origin/main into iris/websync-flake |

## 2. `archive/*` branches

Created today from old desktop checkouts. 'Files' = `git diff --name-only <merge-base with main>..branch`. The one-commit `wip: archive of ... before cleanup` marker (`.trackerignore`) is bookkeeping and is excluded when deciding 'all on main'. A `*` in the Files column means no common ancestor exists, so the count is a full tree diff against main.

### 2a. Real unmerged content (24)

| Branch | Tip | Files | All on main? | Note |
| --- | --- | ---: | --- | --- |
| `archive/web-explore-20261215` | `e0703b6d1e7b` | 1100* | no | 1 non-marker commit(s) not patch-equivalent in main |
| `archive/iris-bughunt-a2-a3-20261215` | `bbf0e3f4915e` | 1075* | no | 1 non-marker commit(s) not patch-equivalent in main |
| `archive/iris-property-kinds-20261215` | `16a884279501` | 1071* | no | 3 non-marker commit(s) not patch-equivalent in main |
| `archive/t6-seeding-20261215` | `384473dbb3f9` | 925* | no | 2 non-marker commit(s) not patch-equivalent in main |
| `archive/frostflake-inbox-iris-20261215-2` | `5941b5f1f7cc` | 759 | no | 1 non-marker commit(s) not patch-equivalent in main |
| `archive/frostflake-inbox-iris-20261215-3` | `5941b5f1f7cc` | 759 | no | 1 non-marker commit(s) not patch-equivalent in main |
| `archive/v9-review-20261215` | `010add48f29a` | 171 | no | 1 non-marker commit(s) not patch-equivalent in main |
| `archive/objects-bindings-20261215` | `7ca3611bb53d` | 37 | no | 2 non-marker commit(s) not patch-equivalent in main |
| `archive/sync-frostflake-20261215` | `ba30d0b92a80` | 35 | no | 1 non-marker commit(s) not patch-equivalent in main |
| `archive/property-editor-kinds-20261215` | `fccd52f47afc` | 29 | no | 1 non-marker commit(s) not patch-equivalent in main |
| `archive/iris-tasks-filter-20261215` | `b5ac41c4d897` | 22 | no | 3 non-marker commit(s) not patch-equivalent in main |
| `archive/rust-pkm-20261215` | `dbc1b708314f` | 22 | no | 2 non-marker commit(s) not patch-equivalent in main |
| `archive/rust-pkm-rotation-20261215` | `90223f74fc59` | 21 | no | 1 non-marker commit(s) not patch-equivalent in main |
| `archive/refine-tasks-20261215` | `4c99723625bc` | 19 | no | 2 non-marker commit(s) not patch-equivalent in main |
| `archive/iris-oc-i18n-strings-20261215` | `0db6c5a9cefe` | 17 | no | 4 non-marker commit(s) not patch-equivalent in main |
| `archive/frostflake-inbox-iris-20261215` | `9870869a2f2d` | 13 | no | 1 non-marker commit(s) not patch-equivalent in main |
| `archive/frostflake-tasks-core-20261215` | `51c0d7fb1446` | 13 | no | 3 non-marker commit(s) not patch-equivalent in main |
| `archive/rust-pkm-engine-20261215` | `e6ca31a3ddec` | 12 | no | 1 non-marker commit(s) not patch-equivalent in main |
| `archive/iris-ui-polish-20261215` | `bd347d53952b` | 9 | no | 1 non-marker commit(s) not patch-equivalent in main |
| `archive/iris-oc-mcp-graph-outline-20261215` | `8226f6e53413` | 5 | no | 1 non-marker commit(s) not patch-equivalent in main |
| `archive/repo-20261215-3` | `2676e63a4a7f` | 4 | no | 1 non-marker commit(s) not patch-equivalent in main |
| `archive/iris-oc-mcp-diff-versions-20261215` | `c1935b4c76f7` | 3 | no | 2 non-marker commit(s) not patch-equivalent in main |
| `archive/iris-oc-mcp-frontmatter-append-20261215` | `7aebbd6a225e` | 3 | no | 1 non-marker commit(s) not patch-equivalent in main |
| `archive/iris-oc-readme-accuracy-20261215` | `8dce88a8aa7e` | 3 | no | 1 non-marker commit(s) not patch-equivalent in main |

### 2b. Everything already on main (63)

| Branch | Tip | Files | Basis |
| --- | --- | ---: | --- |
| `archive/android-kit-main-20261215` | `211e98ca6ba3` | 1 | merge base |
| `archive/bughunt-android-1213-20261215` | `dca5ce572466` | 1 | merge base |
| `archive/checkout-20261215` | `c3182cffc1cc` | 0 | merge base |
| `archive/ci-flakes-2-8a3496f4-20261215` | `72c5e188252f` | 1 | merge base |
| `archive/cmr04-restore-ui-20261215` | `c6e04871dbe3` | 8 | merge base |
| `archive/comment-render-fix-20261215` | `b50a1d073187` | 8 | merge base |
| `archive/comments-core-20261215` | `10370db8c509` | 14 | merge base |
| `archive/conventions-bindings-20261215` | `e761f0cb9d03` | 14 | merge base |
| `archive/crypto-preauth-cap-20261215` | `63765ece0d3f` | 1 | merge base |
| `archive/desktop-explore-20261215` | `3bac7b98b01a` | 166 | merge base |
| `archive/draft-restart-flake-20261215` | `989884c1c267` | 2 | merge base |
| `archive/ff-ui-live-main-20261215` | `5a68aeac398a` | 1 | merge base |
| `archive/fresh-note-keystrokes-20261215` | `4840574c2b12` | 1046* | tree diff vs main (no common ancestor) |
| `archive/frostflake-mesh-b2-20261215` | `3ff0e37e402c` | 1 | merge base |
| `archive/frostflake-mesh-wouldblock-20261215` | `ad16f1a9e14c` | 7 | merge base |
| `archive/frostflake-slash-menu-20261215` | `30018c2253fa` | 23 | merge base |
| `archive/frostflake-table-planners-20261215` | `9d09c7b009d5` | 13 | merge base |
| `archive/hearth-search-20261215` | `7e8ef02af55c` | 4 | merge base |
| `archive/iris-bughunt-1214b-20261215` | `21a979ecc072` | 7 | merge base |
| `archive/iris-bughunt-new-20261215` | `889ba33cf513` | 1 | merge base |
| `archive/iris-crypto-review-20261215` | `f7ec32427400` | 13 | merge base |
| `archive/iris-daily-core-20261215` | `a121e9360bb6` | 12 | merge base |
| `archive/iris-fix-hearth-1214-20261215` | `7cd7c750bc64` | 7 | merge base |
| `archive/iris-hearth-safety-20261215` | `3444ef7cf2bd` | 19 | merge base |
| `archive/iris-objects-model-gate-20261215` | `5551ddaaa3e9` | 6 | merge base |
| `archive/iris-open-bugs-web-20261215` | `64216fe864f6` | 6 | merge base |
| `archive/iris-pinned-notes-20261215` | `0e06d0fc5fbe` | 1 | merge base |
| `archive/iris-refine-daily-inbox-20261215` | `2bfdc1114943` | 3 | merge base |
| `archive/iris-sync-auto-merge-20261215` | `4e811717fe44` | 5 | merge base |
| `archive/iris-sync-pending-conflicts-20261215` | `52089f94a571` | 4 | merge base |
| `archive/iris-t8-block-planners-20261215` | `fa89bed1d67d` | 0 | merge base |
| `archive/iris-twotabs-reload-20261215` | `6917f0e9f111` | 5 | merge base |
| `archive/iris-ui-connect-97aaa0-20261215` | `9be19ac50632` | 1 | merge base |
| `archive/iris-ui-connect-vault-20261215` | `6bb1eaf67ae0` | 1 | merge base |
| `archive/iris-ui-live-setup-20261215` | `5a0a4ab2e1e8` | 1 | merge base |
| `archive/iris-webflows-20261215` | `61116574ef51` | 0 | merge base |
| `archive/journeys-cc78287-20261215` | `ffe077e04803` | 4 | merge base |
| `archive/kit-emulator-main-20261215` | `1099b7bfbdec` | 1 | merge base |
| `archive/mermaid-core-20261215` | `e06dcc4c826d` | 35 | merge base |
| `archive/mesh-b1-20261215` | `626f58dc144b` | 1 | merge base |
| `archive/novice-20261214-20261215` | `662eae3977d7` | 7 | merge base |
| `archive/novice-20261215-20261215` | `9cde8a93c24a` | 8 | merge base |
| `archive/object-replay-20261215` | `b23938ccc570` | 6 | merge base |
| `archive/ra-gate-20261215` | `4f2ccbda654e` | 0 | merge base |
| `archive/refine-history-iris-20261215` | `f4ca53ad0607` | 3 | merge base |
| `archive/refine-tasks-shots-20261215` | `614806cd1661` | 2 | merge base |
| `archive/refine-templates-20261215` | `769a5704a626` | 2 | merge base |
| `archive/rename-apply-cache-20261215` | `4ba4536f18d1` | 7 | merge base |
| `archive/repo-20261215` | `65b48567f9ff` | 0 | merge base |
| `archive/repo-20261215-2` | `5dd791503f7e` | 19 | merge base |
| `archive/repo-20261215-4` | `a421cce8020d` | 6 | merge base |
| `archive/repo-20261215-5` | `5dd791503f7e` | 19 | merge base |
| `archive/rust-pkm-a2git-20261215` | `57a3af1849ee` | 1 | merge base |
| `archive/rust-pkm-android-20261215` | `c7f04bc713cb` | 1 | merge base |
| `archive/rust-pkm-dev-20261215` | `4e55636191ac` | 2 | merge base |
| `archive/rust-pkm-floor-20261215` | `275c01e747e1` | 5 | merge base |
| `archive/rust-pkm-search-20261215` | `9268f8a75a81` | 1 | merge base |
| `archive/sheets-followup-20261215` | `92afe9dc21bd` | 49 | merge base |
| `archive/sheets-lazy-20261215` | `98cd9f6cc75e` | 7 | merge base |
| `archive/t5-create-note-20261215` | `1d6995efd977` | 1 | merge base |
| `archive/table-refs-20261215` | `1903eb77ee47` | 10 | merge base |
| `archive/ui-refine-integrate-20261215` | `38511cfd3d5e` | 0 | merge base |
| `archive/websync-flake-20261215` | `973e3c16aba5` | 5 | merge base |

## 3. `claude/gate-*` deletable gate leftovers (43)

All of these are disposable gate/merge scratch branches created by the coding gates. They are listed for the record only: **Iris will delete them after the handover, not now**. A tip with 0 commits ahead is already an ancestor of main.

| Branch | Tip | Ahead | What it holds |
| --- | --- | ---: | --- |
| `claude/gate-aa` | `4b24c52020f2` | 0 | Merge remote-tracking branch 'origin/iris/at-rest' into HEAD |
| `claude/gate-an` | `96d457064d3b` | 0 | Merge remote-tracking branch 'origin/iris/open-bugs-android' into HEAD |
| `claude/gate-at` | `4f2ccbda654e` | 0 | Merge remote-tracking branch 'origin/iris/refine-attachments' into HEAD |
| `claude/gate-av` | `4a9f4c5c1581` | 0 | Merge remote-tracking branch 'origin/iris/artifact-vault-api' into HEAD |
| `claude/gate-ax` | `5e5ea2fe9f2c` | 0 | Merge remote-tracking branch 'origin/iris/android-x86' into HEAD |
| `claude/gate-bc` | `8b3265c487c7` | 0 | Merge remote-tracking branch 'origin/iris/bughunt-1213' into HEAD |
| `claude/gate-bh` | `c3aea1e19c00` | 0 | Merge remote-tracking branch 'origin/iris/bughunt-1214' into HEAD |
| `claude/gate-bh2` | `a3cf6ebcf0fa` | 0 | Merge remote-tracking branch 'origin/main' into HEAD |
| `claude/gate-c4` | `225735c97da9` | 0 | Merge remote-tracking branch 'origin/iris/fix-graph-1214' into HEAD |
| `claude/gate-c5` | `0dbc2275b584` | 0 | Merge remote-tracking branch 'origin/iris/fix-tasks-daily-1214' into HEAD |
| `claude/gate-c7` | `6af05b88468b` | 0 | Merge remote-tracking branch 'origin/iris/conflict-resolver' into HEAD |
| `claude/gate-c8` | `81fe2c6e9eda` | 0 | Merge remote-tracking branch 'origin/main' into HEAD |
| `claude/gate-cmr04` | `e482fe13d88e` | 0 | Restore test: set the new revive flag on the seeded file state |
| `claude/gate-d2f` | `672c1d4b32c1` | 6 | perf: reuse main lightweight templates_folder in Base queries |
| `claude/gate-di` | `a79963dd999a` | 0 | Merge remote-tracking branch 'origin/iris/lost-edit-3dev' into HEAD |
| `claude/gate-fc` | `a027d836d7e6` | 1 | Merge remote-tracking branch 'origin/iris/agent-format-contract' into HEAD |
| `claude/gate-fl` | `dcff06f23200` | 0 | Merge remote-tracking branch 'origin/iris/ci-flakes' into HEAD |
| `claude/gate-gc` | `dba5cb754900` | 0 | Nightly: cache Gradle dependencies for the Android build |
| `claude/gate-gr` | `496b111a524c` | 0 | Merge remote-tracking branch 'origin/iris/fix-grid-1214' into HEAD |
| `claude/gate-hb` | `94e87d10739b` | 1 | Merge remote-tracking branch 'origin/iris/bughunt-1214b' into HEAD |
| `claude/gate-he` | `28b8d46dc845` | 0 | Merge remote-tracking branch 'origin/iris/hearth-ui' into HEAD |
| `claude/gate-he2` | `323dc6f46b8e` | 0 | Merge remote-tracking branch 'origin/iris/fix-hearth-1214' into HEAD |
| `claude/gate-kr` | `55302b6ce9da` | 0 | Merge iris/android-kit-restore: recovery kit restore rejoins the kit's vault |
| `claude/gate-le` | `3af25507fda3` | 0 | Merge remote-tracking branch 'origin/iris/lost-edit-3dev' into HEAD |
| `claude/gate-ls` | `3bbd8938e385` | 0 | Merge remote-tracking branch 'origin/iris/bughunt-android' into HEAD |
| `claude/gate-m6` | `60d3a0bd6a08` | 0 | Merge remote-tracking branch 'origin/iris/mesh-stress-06' into HEAD |
| `claude/gate-mcp` | `377849fe5668` | 0 | Merge remote-tracking branch 'origin/iris/mcp-tools-6-10' into HEAD |
| `claude/gate-mi` | `8ffa2bc9318c` | 0 | Merge remote-tracking branch 'origin/iris/fix-misc-1214' into HEAD |
| `claude/gate-np` | `a7a90afd34d0` | 0 | Merge remote-tracking branch 'origin/iris/no-lost-edit-props' into HEAD |
| `claude/gate-ow` | `e7cf62a08bd4` | 0 | Merge remote-tracking branch 'origin/iris/open-bugs-web' into HEAD |
| `claude/gate-pf` | `1de9753044ab` | 0 | Merge remote-tracking branch 'origin/iris/pairing-flake' into HEAD |
| `claude/gate-pm` | `e0fc7e28ed59` | 0 | Parity matrix and MCP graph tool over the shared evaluator |
| `claude/gate-rt` | `e1e8cd3c4136` | 0 | Merge iris/refine-tasks: tasks refinement |
| `claude/gate-sg` | `25bc04c4fdf6` | 0 | Merge iris/sync-gaps: shared pending conflicts and merge gaps |
| `claude/gate-sh` | `129cd7867735` | 0 | Merge remote-tracking branch 'origin/iris/sheets-lazy' into HEAD |
| `claude/gate-sl` | `d0d7fda48466` | 0 | Merge iris/state-locks-audit over main |
| `claude/gate-st` | `fa5edaa355f1` | 0 | Stress tests: the direct transport serves history checkpoints |
| `claude/gate-tp` | `e7a1ecfa0b2f` | 0 | Merge remote-tracking branch 'origin/iris/refine-templates' into HEAD |
| `claude/gate-typ` | `50d8583e41a3` | 0 | Merge remote-tracking branch 'origin/iris/typing-rollback' into HEAD |
| `claude/gate-ui1` | `a4f1ac902a6e` | 0 | Merge remote-tracking branch 'origin/main' into HEAD |
| `claude/gate-ui3` | `0fcfc1c9de8a` | 0 | Merge remote-tracking branch 'origin/main' into HEAD |
| `claude/gate-vault` | `55c7e5b0c9dd` | 0 | Merge iris/ui-connect-vault over main |
| `claude/gate-wt` | `1ceb76bb43bd` | 0 | Merge remote-tracking branch 'origin/iris/refine-history' into HEAD |

## Method and caveats

- `git fetch origin` first; branch list from `git ls-remote --heads origin` (223 heads). No branch was modified.
- Patch equivalence: `git cherry origin/main <branch>`; '+' = unique patch, '-' = already on main.
- Archive classification ignores the `wip: archive of ...` marker commit; 'all on main' means every older commit is patch-equivalent or already in main by hash.
- Five archive branches have unrelated history (no merge base); their file counts are full tree diffs and are marked `*`.
- Recommendations are proposals, not decisions; check the diff before any merge or deletion.
