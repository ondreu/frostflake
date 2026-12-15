# Bug reports index — status on current `origin/main`

Authoritative index for every report in `docs/bugs/*.md`. Status was derived from
`git log`/`git merge-base --is-ancestor` on `origin/main`, the named failing-first tests,
`plan.md`, `docs/history/plan-2026-12.md` and `docs/verification.md`. No builds were run.
A FIXED entry names the commit or test that is an ancestor of `origin/main` at the time of
writing (`origin/main` = `f1b632d01b`).

## Summary

| Status | Findings |
| --- | ---: |
| FIXED | 95 |
| OPEN | 6 |
| WON'T FIX/BY DESIGN | 46 |
| UNKNOWN | 2 |
| **Total** | **149** in 30 reports |

### OPEN findings, ordered by severity

| Finding | Report | Severity | Why open |
| --- | --- | --- | --- |
| B5. Conflict-copy naming: double suffix on mesh | [2026-12-11-sync.md](#2026-12-11-sync) | Low | Report §B5: "not fixed here"; suggested possible-by-design but no decision recorded in plan.md/history and no fix commit on main |
| D2. `to_sql(u64::MAX)` panic via `?after=` — reachable | [2026-12-12-oc-server-panics.md](#2026-12-12-oc-server-panics) | Low | Report §D2: reachable contained panic (500 + panic log); "not fixed in this pass"; recommended follow-up not found on current main |
| WEB-11. Console/network noise on load and Excalidraw open | [2026-12-11-web.md](#2026-12-11-web) | Minor | Report status table + §WEB-11: still open, cosmetic; documented in docs/excalidraw.md, outside the task scope |
| Maps — shapes/SVG first, basemaps only behind network permission | [2026-12-12-oc-artifacts-research.md](#2026-12-12-oc-artifacts-research) | Design decision | Report §Recommendations: all OPEN, awaiting user decision |
| Framework — plain HTML+JS by default, vendored Preact+htm opt-in | [2026-12-12-oc-artifacts-research.md](#2026-12-12-oc-artifacts-research) | Design decision | Report §Recommendations: all OPEN, awaiting user decision |
| Stateful data — bounded Base/CSV + fenced data block, no sidecars | [2026-12-12-oc-artifacts-research.md](#2026-12-12-oc-artifacts-research) | Design decision | Report §Recommendations: all OPEN, awaiting user decision |

### UNKNOWN — needs a decision or runtime check

- **V9R-02. Unload/hide flush is fire-and-forget; debounce tail can die** (Medium) — 2026-12-12-v9-review.md: Report: pre-existing, "not fixed here"; no explicit fix commit or test on main found (related flush-serialization commits exist but are not tied to this finding)
- **V9R-08. Window chrome: minimal capability; `set_decorations` failure** (Info) — 2026-12-12-v9-review.md: Report: verify at runtime — no runtime verdict or commit on main found

## Reports

### 2026-12-11-new-features

| Finding | Severity | Status on origin/main | Evidence |
| --- | --- | --- | --- |
| A1. Parentheses in Markdown link targets percent-encoded | Medium (functional) | FIXED | `88747b3645` — stop encoding parens in md links |
| A2. Rename-then-rename-back not byte-identical (path-styled wikilinks) | Medium (functional) | FIXED | `2d9d70d999` — keep wikilink form through renames |
| A3. Delete does not report broken canvas file cards | Medium (functional) | FIXED | `2d9d70d999` — delete reports canvas cards |
| B1. Collision suffix could push an over-length name past the limit | Low | FIXED | `88747b3645` — cap collision suffix at portable length |
| B2. Hostile `attachmentFolderPath` refuses the whole import | Low | WON'T FIX/BY DESIGN | Report §B2: DOCUMENTED (intended); plan.md decision line 17 — external vaults keep their own structure |
| C. Vault seeding | — | WON'T FIX/BY DESIGN | Report §C: SKIPPED — seeding was not on main, no finding to triage |
| D1. Emoji-only titles refused | Low | WON'T FIX/BY DESIGN | Report §D1: DOCUMENTED (intended) |

### 2026-12-11-sync

| Finding | Severity | Status on origin/main | Evidence |
| --- | --- | --- | --- |
| B1. Mesh churn does not converge; devices permanently diverge | High | FIXED | `6b096c7515` (chunked history rounds), merge `cb63dcba5c`; plan.md/README B1 December 12 |
| B2. Mesh state grows without bound (`mesh.log`, RAM) | High | FIXED | `f1330fb9ef`, `4e8d4093a8`; gate `ecabb4c6e6` (mesh B2 compaction, MERGE_ALGORITHM 9) |
| B3. Sequential mutual removal destroys the mesh (CLI cascades) | High | FIXED | `7ed5cce26c` — refuse self-removal cascades, deliver removals |
| B4. Server-path initial push ~40x slower, full state per file | Medium | FIXED | `dd0ceb2585` (batch initial push, 64 at a time), merge `e83206b6d1` |
| B5. Conflict-copy naming: double suffix on mesh | Low | OPEN | Report §B5: "not fixed here"; suggested possible-by-design but no decision recorded in plan.md/history and no fix commit on main |

### 2026-12-11-web

| Finding | Severity | Status on origin/main | Evidence |
| --- | --- | --- | --- |
| WEB-01. No UI to create a plain note in a fresh vault | Broken function | FIXED | `6f2c1cb1`, `b091865c` — status table + `web_fresh_note.mjs` |
| WEB-02. "Add text" pending block loses typed structure on Escape | Data loss | FIXED | `14ffc9cd` — status table + pending/structure web-spike cases |
| WEB-03. No rename/delete for notes in the web UI | Broken function | FIXED | `cc782870`, `4dfb68bb` — status table + `renameDelete` case |
| WEB-04. Paste/drop image into editor is a silent no-op | Broken function | FIXED | `d5402637` — status table + `web_attachments.mjs` |
| WEB-05. Desktop web has no full-text search UI | Broken function | FIXED | `f59111e7` — status table + tags/search harness |
| WEB-06. External Markdown link in Preview opens nothing | Broken function | FIXED | `e15ddc7d` — status table + probe |
| WEB-07. Reloading while offline loses the app | Broken function | FIXED | `7500d372`, `b2f91deb` (RED `98e3552`, GREEN `f0b8bd9`) — separate `sw.js` precache |
| WEB-08. Reopening a done task from an empty filtered view unreachable | Broken function | FIXED | `27165da8` — status table + probe |
| WEB-09. Source view textarea read-only with a silent caret | Minor | FIXED | `3693910` (RED tests `14434495`, `2adfd49d`) — Source hint |
| WEB-10. `%%comment%%` renders as literal text in Preview | Minor | FIXED | `716b03ad` — `comment-render.test.ts` |
| WEB-11. Console/network noise on load and Excalidraw open | Minor | OPEN | Report status table + §WEB-11: still open, cosmetic; documented in docs/excalidraw.md, outside the task scope |

### 2026-12-12-android-smoke

| Finding | Severity | Status on origin/main | Evidence |
| --- | --- | --- | --- |
| AND-01. First-run vault creation always fails on Android | High | FIXED | `f96fd4555b` (merge of iris/android-smoke), `c89d102dfd` — named staging + no-replace rename |
| AND-02. Seeded/replacement draft is React-state only | Medium | FIXED | `8bef44f23a` (keep Source replacement drafts across process kill; RED `c6e9ff8b88`) — report re-check at 85d3a28b was still open |
| AND-03. Phone search did not surface seeded note to automation | Low (harness) | WON'T FIX/BY DESIGN | Report §Re-check: NOT APPLICABLE — harness timing, no product defect |
| AND-04. Settings/Sync and dock steps need Home navigation first | Low (harness) | WON'T FIX/BY DESIGN | Report §Re-check: NOT APPLICABLE — harness navigation, no product defect |

### 2026-12-12-desktop-explore

| Finding | Severity | Status on origin/main | Evidence |
| --- | --- | --- | --- |
| DEX-01. Recovery-mode lock wait fails instead of waiting | Medium | FIXED | `3454ef9511` — bounded lock wait falls through to blocking lock past deadline |
| DEX-02. Recovery gate blocks edits only after an interrupted exchange | — | WON'T FIX/BY DESIGN | Report §DEX-02: no bug, verified on that SHA |
| DEX-03. move/delete refused in recovery mode surfaced consistently | — | WON'T FIX/BY DESIGN | Report §DEX-03: no bug, verified on that SHA |

### 2026-12-12-mesh-stress

| Finding | Severity | Status on origin/main | Evidence |
| --- | --- | --- | --- |
| MESH-STRESS-01. Log rewrite could append into an unlinked inode | Medium | FIXED | Test `a_flush_past_a_tight_budget_compacts_the_log`; merged via `93a6413c7e` (iris/mesh-stress-hunt) |
| MESH-STRESS-02. Kill window is safe by construction | Low | WON'T FIX/BY DESIGN | Report §MESH-STRESS-02: documented, no defect — no reopen failure or UnknownParent |
| MESH-STRESS-03. Criss-cross merge base made identical logs show different files | High | FIXED | `2b397a676d` (virtual criss-cross base, MERGE_ALGORITHM 10), `9d01090141`, `35ec7b5c4b` |
| MESH-STRESS-04. View depended on local content retention | High | FIXED | `9d01090141` (want and keep criss-cross pair bases) + three compaction tests named in report |
| MESH-STRESS-05. Unbounded `mesh.log` in a continuously running device | Medium | FIXED | `f1330fb9ef` (amortized compaction), `4e8d4093a8` (flush once per service round) |
| MESH-STRESS-06. Dropped merge base split one-shot views | Medium | FIXED | `c5f1975176` (keep text merge bases resident across compaction), recorded `6ef0ee4a48` |

### 2026-12-12-oc-artifacts-research

| Finding | Severity | Status on origin/main | Evidence |
| --- | --- | --- | --- |
| Maps — shapes/SVG first, basemaps only behind network permission | Design decision | OPEN | Report §Recommendations: all OPEN, awaiting user decision |
| Framework — plain HTML+JS by default, vendored Preact+htm opt-in | Design decision | OPEN | Report §Recommendations: all OPEN, awaiting user decision |
| Stateful data — bounded Base/CSV + fenced data block, no sidecars | Design decision | OPEN | Report §Recommendations: all OPEN, awaiting user decision |

### 2026-12-12-oc-core-panics

| Finding | Severity | Status on origin/main | Evidence |
| --- | --- | --- | --- |
| F1. `comments::remove_comment` slices a forged anchor | Medium | FIXED | Gate `beb3524827` (c10b core panics), merge `d5fac4154d` |
| F2. `table::set_cell` row overflow edits the header | Medium | FIXED | Gate `beb3524827`, merge `d5fac4154d` |
| F3. `sheet::Sheet::set` unbounded padding from host indices | Medium | FIXED | Gate `beb3524827`, merge `d5fac4154d` |
| F4. Sync server panics on client sequences past `i64::MAX` | Medium | FIXED | Gate `beb3524827`, merge `d5fac4154d` |
| F5. Sync glob matcher stack overflow / exponential run | Medium | FIXED | Gate `beb3524827`, merge `d5fac4154d` |
| F6. Batch replay panics on damaged journaled pinned base | Low | FIXED | Gate `beb3524827`, merge `d5fac4154d` |
| F7. Resume link updates trust journal/request byte ranges | Low | FIXED | Gate `beb3524827`, merge `d5fac4154d` |
| F8. `Vault::read_range` context overflow | Low | FIXED | Gate `beb3524827`, merge `d5fac4154d` |
| Documented-only panic sites across seven crates (unreachable) | Unreachable | WON'T FIX/BY DESIGN | Report §Documented only: unreachable from user/network input, no churn made |

### 2026-12-12-oc-core-tests

| Finding | Severity | Status on origin/main | Evidence |
| --- | --- | --- | --- |
| Audit/test-only: no library bugs found; 36 tests added/kept | — | WON'T FIX/BY DESIGN | Report §Bugs found/fixed: no defect found; verification coverage only (gate `beb3524827`) |

### 2026-12-12-oc-durability-audit

| Finding | Severity | Status on origin/main | Evidence |
| --- | --- | --- | --- |
| F1. `.frostflake/` creation not synced in vault root | High | FIXED | `ad12f95d79` — `types_folder` sync point; test `a_failed_vault_folder_sync_refuses_to_create_the_types_file` |
| F8. Desktop app-state writes: staged temp not cleaned; bare `fs::write` | Low (grouped) | FIXED | `ad12f95d79` — `write_file_durably` helper; tests in `durable_file.rs` / `vaults.rs` |
| F2. TempDir+hard-link leaves bare-UUID folder on crash; FAT/exFAT | Medium | WON'T FIX/BY DESIGN | Report §3 documented-only: no honest failing-first unit test without a new fault seam |
| F3. Vector cache appends never synced; rewrite renames without parent sync | Medium | WON'T FIX/BY DESIGN | Report §3 documented-only; no fix on main found |
| F4. `sync_location` syncs each created folder under one point name | Low | WON'T FIX/BY DESIGN | Report §3 documented-only |
| F5. Desktop app-state renames not write-through on Windows | Low | WON'T FIX/BY DESIGN | Report §3 documented-only |
| F6. `probe_hard_links`/recovery prune leave no sync; swallowed error | Low | WON'T FIX/BY DESIGN | Report §3 documented-only |
| F7. `FileAuditLog::open_file` creates log without syncing parent | Low | WON'T FIX/BY DESIGN | Report §3 documented-only |
| F9. Batch journal staging leftovers in state folder invisible to `check_state` | Low | WON'T FIX/BY DESIGN | Report §3 documented-only |
| F10. `SeedFile` stage name embeds the vault path | Low | WON'T FIX/BY DESIGN | Report §3 documented-only |

### 2026-12-12-oc-error-messages

| Finding | Severity | Status on origin/main | Evidence |
| --- | --- | --- | --- |
| Leak: raw OS error with absolute vault path in user/agent text | Privacy | FIXED | Gate `beb3524827`, merge `d2eb2147b3` — 2 core sites + 17 desktop appends |
| Leak: worker/runtime dumps shown to desktop users | Privacy | FIXED | Gate `beb3524827`, merge `d2eb2147b3` — 15 worker sites |
| Dump: `[object Object]` and error-name prefixes in UI | Clarity | FIXED | Gate `beb3524827`, merge `d2eb2147b3` — 3 `String(error)` fallbacks |
| Leak/unclear: web store and session messages shown to users | Privacy | FIXED | Gate `beb3524827`, merge `d2eb2147b3` — web `describe` prefix cleanup |
| Unclear: relation and refusal wording | Clarity | FIXED | Gate `beb3524827`, merge `d2eb2147b3` — 8 store + 3 sync + 3 collides + 3 Tauri + 1 MCP messages |
| Documented-only message groups (6) with reasons | — | WON'T FIX/BY DESIGN | Report §Documented only: operator stderr, redacted sync `last_error`, structured conventions reasons, etc. |

### 2026-12-12-oc-self-hosting-drift

| Finding | Severity | Status on origin/main | Evidence |
| --- | --- | --- | --- |
| B1 (docs, minor): stale `/dev/shm/…` example path in §3 | Minor (docs) | WON'T FIX/BY DESIGN | Report §B1: left as-is — clearly an example; message format exact |
| B2 (docs, minor): hand-written Caddy example in §4 | Minor (docs) | WON'T FIX/BY DESIGN | Report §B2: no fix made — shipped file already referenced; example is minimal |

### 2026-12-12-oc-server-panics

| Finding | Severity | Status on origin/main | Evidence |
| --- | --- | --- | --- |
| F1. `with_sources` inherit-chase loop has no bound (hang) | High | FIXED | `da23c0e9f8` (bound panic/allocation paths), merge `5f3b860a33` |
| F2. Unbounded blob read on the download path | High | FIXED | `da23c0e9f8`, merge `5f3b860a33` |
| F3. Push accepts unbounded metadata and chunk lists | Medium | FIXED | `da23c0e9f8`, merge `5f3b860a33` |
| F4. Epoch wraps unbounded in count and sealed size | Medium | FIXED | `da23c0e9f8`, merge `5f3b860a33` |
| F5. Small JSON endpoints relied on Axum implicit 2 MiB default | Medium | FIXED | `da23c0e9f8`, merge `5f3b860a33` |
| F6. Vault sequence `+= 1` can overflow in release | Low | FIXED | `da23c0e9f8`, merge `5f3b860a33` |
| F7. Pairing sequence `MAX(seq) + 1` in SQL can overflow | Low | FIXED | `da23c0e9f8`, merge `5f3b860a33` |
| F8. MCP single-item batch results indexed with `[0]` | Medium (hardening) | FIXED | `da23c0e9f8`, merge `5f3b860a33` |
| F9. Three `expect`s in MCP tool handlers | Low (hardening) | FIXED | `da23c0e9f8`, merge `5f3b860a33` |
| D1. Sync-server numeric conversions from stored/query input | — | WON'T FIX/BY DESIGN | Report §Audited, no fix needed: inputs already constrained |
| D2. `to_sql(u64::MAX)` panic via `?after=` — reachable | Low | OPEN | Report §D2: reachable contained panic (500 + panic log); "not fixed in this pass"; recommended follow-up not found on current main |
| D3. `body_of` serialization `expect` | — | WON'T FIX/BY DESIGN | Report §Audited, no fix needed |
| D4. `path.parent().expect(..)` in `put_blob_for` | — | WON'T FIX/BY DESIGN | Report §Audited, no fix needed |
| D5. MCP `items[0]` callers' invariants | — | WON'T FIX/BY DESIGN | Report §Audited, no fix needed |
| D6. MCP mermaid `fence.body_start + patch.start_byte` | — | WON'T FIX/BY DESIGN | Report §Audited, no fix needed |
| D7. MCP `mesh.rs` fingerprint slice | — | WON'T FIX/BY DESIGN | Report §Audited, no fix needed |
| D8. MCP `civil_from_days` arithmetic | — | WON'T FIX/BY DESIGN | Report §Audited, no fix needed |
| D9. MCP HTTP transport bounds | — | WON'T FIX/BY DESIGN | Report §Audited, no fix needed |
| D10. Sync-server request-decode allocations inside JSON cap | — | WON'T FIX/BY DESIGN | Report §Audited, no fix needed |
| D11. `heads()` and `file_versions` history size | — | WON'T FIX/BY DESIGN | Report §Audited, no fix needed |

### 2026-12-12-security-hunt

| Finding | Severity | Status on origin/main | Evidence |
| --- | --- | --- | --- |
| SECRET-01. Whole-vault MCP clients could read/write hidden folders | Medium | FIXED | `b73963df78` (refuse hidden-folder note paths), `f0470ee6eb`; plan.md decision line 36 |
| SECRET-02. Unbounded note reads (memory exhaustion) | Low | FIXED | `b73963df78` — `MAX_NOTE_BYTES` 16 MiB cap; RED `hidden_folder_note_paths_are_refused` / `oversized_note_is_refused` |
| Axum 422 bodies name missing JSON fields | Info | WON'T FIX/BY DESIGN | Report §Not fixed here: standard framework behaviour, no values echoed |

### 2026-12-12-sync-server-stress

| Finding | Severity | Status on origin/main | Evidence |
| --- | --- | --- | --- |
| SSS-02. Rename loses to a concurrent delete | High | FIXED | `7fb9ddada4`, `ac211f9d3a` (rename beats concurrent delete) |
| SSS-04. Rename-vs-rename with edits on both sides splits the file | High | FIXED | `7fb9ddada4`, `d9b162f90e`, `9d01090141` |
| SSS-08. Remote rename onto a claimed path wedges the pull | High | FIXED | `fe0cce9ea3`, `f20fbc10ce`, `ad72648058` |
| SSS-09. Untracked occupant at a rename target wedges the pull | High | FIXED | `1b72afb735` — occupant moves aside |
| SSS-10. Tombstone survivor with matching bytes never re-asserts | High | FIXED | `94f4eed3d0` — re-assert tombstone survivors |
| SSS-11. Collision sibling occupied by untracked copy wedges the pull | High | FIXED | `67c72af28c` — disk-aware sibling name for collision loser |
| Driver bug: seed 2 divergence was a census race | Harness | FIXED | Report §Driver bug: fixed in the harness driver (not a product defect) |
| SSS-01/03/05/06/07. Investigated, no defect | — | WON'T FIX/BY DESIGN | Report §SSS-01/03/05/06/07: documented, no defect found |

### 2026-12-12-typing-rollback

| Finding | Severity | Status on origin/main | Evidence |
| --- | --- | --- | --- |
| TYP-01. Typed text rolled back after a concurrent save reconciled | Data loss risk | FIXED | `ab93d4f4c8` (keep merged pending text when a save reconciles), `87cdafe23b` — RED/GREEN evidence |

### 2026-12-12-v9-review

| Finding | Severity | Status on origin/main | Evidence |
| --- | --- | --- | --- |
| V9R-01. Source view: stale selection writes the wrong byte range | High | FIXED | `0d8cc53d9e` — gate c12 V9 review fixes |
| V9R-02. Unload/hide flush is fire-and-forget; debounce tail can die | Medium | UNKNOWN | Report: pre-existing, "not fixed here"; no explicit fix commit or test on main found (related flush-serialization commits exist but are not tied to this finding) |
| V9R-03. Core comment planner trusts a client-supplied anchor | Medium | FIXED | `0d8cc53d9e` — gate c12 V9 review fixes |
| V9R-04. Pending-conflict resolve is check-then-act across a sync round | Low | WON'T FIX/BY DESIGN | Report: accepted |
| V9R-05. Grid planner rejections surface as generic errors | Low | WON'T FIX/BY DESIGN | Report: accepted |
| V9R-06. CSV export formula injection | Low | WON'T FIX/BY DESIGN | Report: accepted |
| V9R-07. Engine pending shortcut: stale record path after rename | Low | WON'T FIX/BY DESIGN | Report: availability only, accepted |
| V9R-08. Window chrome: minimal capability; `set_decorations` failure | Info | UNKNOWN | Report: verify at runtime — no runtime verdict or commit on main found |
| V9R-09. Block-source drafts are in-memory only | Low | WON'T FIX/BY DESIGN | Report: pre-existing pattern, by design |

### 2026-12-12-web-explore-2-v9

| Finding | Severity | Status on origin/main | Evidence |
| --- | --- | --- | --- |
| WEX2V9-01. Rename silently truncates a dotted title | High | FIXED | `687e1e230c` — keep dotted titles; refuse hidden titles |
| WEX2V9-02. Custom organization sliders/presets | Design | WON'T FIX/BY DESIGN | Report: documented, no web repro |
| WEX2V9-03. Rename is a host API, not a V9 UI gesture | Low | WON'T FIX/BY DESIGN | Report: documented |

### 2026-12-12-web-explore

| Finding | Severity | Status on origin/main | Evidence |
| --- | --- | --- | --- |
| WEX-01. Two tabs: second tab's edit refused, text only in a banner | Data loss risk, Medium | FIXED | `5024f863`, `ea05c6e5`, merged in `a52d0fbe` — `web_drafts.mjs` cases 2–3 |
| WEX-02. Unsaved draft lost on page reload | Data loss risk, Medium | FIXED | `768b3774`, `5ee38102` — `web_drafts.mjs` cases 1 and 4 |
| WEX-03. No rename/move/delete/trash in the web UI | Broken function, Medium | FIXED | `cc782870`, `4dfb68bb` — `renameDelete` case |
| WEX-04. Source select-all then typing appends instead of replaces | Minor | FIXED | `0d8cc53d`, `bc626d74` — probe confirmed both stores |

### 2026-12-12-write-path-fuzz

| Finding | Severity | Status on origin/main | Evidence |
| --- | --- | --- | --- |
| No data-loss bug found in write-path properties/fuzz | — | WON'T FIX/BY DESIGN | Report §Result: no defect found; properties added and batch-atomicity contract clarified |

### 2026-12-13-android-hunt

| Finding | Severity | Status on origin/main | Evidence |
| --- | --- | --- | --- |
| Recovery-kit restore claimed a new vault instead of rejoining | High (data safety) | FIXED | `16b811e690` (restore from a recovery kit rejoins its vault), merge `55302b6ce9` |
| Secret store unavailable in the x86_64 nightly | Medium (blocking setup) | FIXED | `f9cf9b3a7e` (keep JNI secret helper in release builds; RED `197fe0481e`) |
| Harness-only "bugs" (fast typing attach, passphrase restore not exercised) | Harness | WON'T FIX/BY DESIGN | Report §Bugs / §Results: not applicable, no product defect |

### 2026-12-13-appimage-hunt

| Finding | Severity | Status on origin/main | Evidence |
| --- | --- | --- | --- |
| No new product bug in exercised scenarios | — | WON'T FIX/BY DESIGN | Report §Result: no defect found |
| Recovery kit with a passphrase — not present in this nightly | Build scope | WON'T FIX/BY DESIGN | Report §Recovery kit: absence in that nightly, not a defect; later verified in android-hunt |
| Harness findings (fixed in the committed harness) | Harness | FIXED | Report §Harness findings: fixed in harness, not product bugs |

### 2026-12-13-bughunt

| Finding | Severity | Status on origin/main | Evidence |
| --- | --- | --- | --- |
| BUG-1. `writeConfig` masks a read-only refusal as a generic sync failure | Medium | FIXED | `97457301` — refuses read-only folders with `read_only`; `web_welcome.mjs` green |

### 2026-12-13-ci-flakes

| Finding | Severity | Status on origin/main | Evidence |
| --- | --- | --- | --- |
| 1. web_sync: the second pending conflict | CI harness | FIXED | `1f925917cc` / `ab5e3df353` — order round 2 like round 1; 50/50 loops both stores |
| 2. web_shell: context-panel resize | CI harness | FIXED | Report §2: harness waits for real conditions; post-fix loops 50/50 OPFS and IndexedDB |
| 3. desktop_window: draft restart | CI harness | FIXED | `6af05b8846` (gate c7, harness race per plan.md), `2eb351d352` — 50/50 restarts |
| 4. desktop_window: sourceView "element not interactable" | CI harness | FIXED | `8a3496f4dc` (loop harness), `bb6a8aafd0`; fixed in app via `focusStillWanted()` per report §4 |
| 5. web_shell: checkDesktop resize timeout | CI harness | FIXED | `8a3496f4dc` (loop harness); caret-restore paths fixed per report §5 and docs/verification.md |

### 2026-12-14-hunt-b

| Finding | Severity | Status on origin/main | Evidence |
| --- | --- | --- | --- |
| B-1. Live CSV fence lost after non-ASCII text | Medium | FIXED | `0304fed821` — byte offsets for CSV fences (RED `6ae79f90bb`) |
| B-2. Saved grid cell edit cannot be undone | Medium | FIXED | `0304fed821` (grid undo), `7ab5e482a0` (multi-cell paste as one undo step) |
| B-3. Failed Bring back discards the parked Hearth cards | High | FIXED | `0304fed821`, `94d49415e0`, `598f3e9e24` — keep Hearth recovery on failed bring-back |

### 2026-12-14-hunt

| Finding | Severity | Status on origin/main | Evidence |
| --- | --- | --- | --- |
| FIX-1. `every N weeks on <weekdays>` spawns every week | High | FIXED | `a054eb9098` — keep week intervals |
| FIX-2. Monthly recurrence drifts from the 31st to the 28th | Medium | FIXED | `a054eb9098` — keep month days |
| FIX-3. Absurd natural intervals panic or produce nonsense dates | Low | FIXED | `a054eb9098` — bound natural intervals |
| LOST-EDIT. Unacknowledged edit then delete (phantom loss) | Phantom | WON'T FIX/BY DESIGN | Report: no real data loss; the test oracle was fixed, not product behaviour |
| FIX-4. Version compare allocated an unbounded LCS table | Medium | FIXED | `a05bff961a` — bound the diff; `65291e26aa` records the 1214 hunt merge |
| FIX-5. Restore blocked by a directory at the original path | Low | FIXED | `a05bff961a` — restore beside directories |
| WEB. Second pending conflict wait (harness, not data loss) | Harness | WON'T FIX/BY DESIGN | Report §WEB: harness wait only; no product defect; underlying flake fixed in `ab5e3df353` |

### 2026-12-14-offline-flake

| Finding | Severity | Status on origin/main | Evidence |
| --- | --- | --- | --- |
| 1. Concurrent service-worker update check dropped | High | FIXED | `5165c83246` — queue service-worker update checks |
| 2. CRLF table-to-CSV conversion corrupted the attachment | Medium | FIXED | `6c37c43ce7` (preserve note line endings), RED `4ed39986e9`, pin `5c6b99abd5` |
| 3. A conversion could not be undone | Medium | FIXED | `cb26b3df15` — record table conversions in editor undo history |

### 2026-12-14-outliner

| Finding | Severity | Status on origin/main | Evidence |
| --- | --- | --- | --- |
| No block outliner existed (Daily "Outliner" was a note column) | Functional | FIXED | `8bff0275d3`, `c448cf04df` — byte-safe outliner model and view; RED `0ccef04c19` |
| Folding: no control or model | Functional | FIXED | `8bff0275d3`, `c448cf04df` — test `outliner-model.test.ts` (all six tests green) |
| Indent / outdent: no operation | Functional | FIXED | `8bff0275d3`, `c448cf04df` — subtree indent/outdent test |
| Move: no operation | Functional | FIXED | `8bff0275d3`, `c448cf04df` — move up/down with descendants test |
| Zoom: no operation | Functional | FIXED | `8bff0275d3`, `c448cf04df` — fold/zoom visibility test |
| Item editing could rewrite bytes belonging to other blocks | Data safety | FIXED | `8bff0275d3` — patches confined to edited lines; byte-exact single-item edit test |

### 2026-12-14-websync-flake

| Finding | Severity | Status on origin/main | Evidence |
| --- | --- | --- | --- |
| web_sync: second pending conflict wait timed out in CI | Medium | FIXED | `ab5e3df353` / `1f925917cc` — drive the second round after the laptop publishes; report Status: fixed |

### 2026-12-15-twotabs-reload

| Finding | Severity | Status on origin/main | Evidence |
| --- | --- | --- | --- |
| Intermittent two-tabs reload timeout (harness dialog policy) | CI harness | FIXED | `a9d24aead2` (accept beforeunload in web drafts harness), RED `7ab935270c`, `web_drafts_dialogs.test.ts`; no product bug |

## Notes

- A finding marked WON'T FIX/BY DESIGN was explicitly documented as intended, accepted,
  unreachable from user/network input, or a harness/verification artefact; the citation names
  the report section, `plan.md` decision or the relevant history entry.
- UNKNOWN means the report left a runtime verification open and no commit or verdict on
  `origin/main` resolves it; it is not counted as FIXED.
- Severity labels are kept as the reports wrote them (for example "broken function",
  "data loss risk", "CI harness"), so the OPEN ordering above groups them into broad bands.
