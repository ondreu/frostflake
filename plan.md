# Rust PKM plan

Status as of December 5, 2026. This file records project decisions and verification results. When resuming, start with **Next work** and update it after verifying changes.

## Goal

- **Knowledge base.** The user, Hermes, and other agents create and edit notes together. Agents work in larger batches. RAG helps navigate the material by citing specific locations in notes.
- **Personal work.** The user writes notes and a journal and manages tasks. Agents can also write here. Notes, journal entries, and tasks can link to the knowledge sources that informed them.
- In the first prototype both areas share a vault, note identity, links, and an index. Views, metadata, and permissions distinguish them. Access to personal folders is configurable per agent client.
- Rust is a fixed requirement. Target platforms are Windows, macOS, Linux, Android, iOS, and web. Desktop and MCP are equally important entry points. Mobile and web follow the first verification of the shared workflow.
- The project will use a FOSS license. The specific license is open.
- Obsidian, other editors, and sync tools may modify an external vault. Opening and indexing only read from the vault. Derived data lives outside it. Explicit edits touch only the target note. The save design must account for external changes between the final revision check and completion of the write.
- Use English throughout the repository and prototype, including notes, examples, comments, commits, and PRs. Iris will add i18n keys in a later pass. Additional UI languages use i18n.

## First milestone

Use one synthetic fixture to connect both areas and both entry points. Hermes finds source material through MCP, creates or updates 1–5 research notes with citations, and adds a checkbox with a due date and source link to a daily note. The user opens the results on desktop, navigates between both areas, and edits a paragraph. A new search returns the updated location and citation to the agent. URL and PDF import can build on this workflow. The first batch uses material already in the test vault.

Start with a small contract for reading a note, identifying its revision, and writing a precise change. Follow immediately with a simple MCP adapter and desktop screen so both clients inform the design. For remote testing, desktop and Iris should work against the same test vault, for example through a single running core instance. Local and remote verification are separate steps. Sync between two local copies is a separate milestone.

### Acceptance criteria

- Opening and indexing the fixture preserves every input file checksum and adds no files to the vault. The fixture includes diacritics, frontmatter, wikilinks, comments, tasks, and unknown inline syntax.
- Editing a paragraph leaves unrelated bytes intact. Source mode is available for constructs the editor cannot yet edit safely.
- After an external change, saving against a stale revision is rejected, the draft is preserved, and the user or agent receives the current revision. Verify this with overlapping work by a person and an agent.
- Before creating a note, look for an equivalent note even if the spelling or formatting of its title differs. Replaying a batch produces the same outcome without duplicates. Results report applied, skipped, and rejected items with the reason and available revisions for conflicts. A failed item can be corrected independently.
- Search returns paginated excerpts with a path, score, and citation bound to a document, location, and revision. Write status distinguishes a saved note from completion of incremental indexing so the agent knows when search reflects the change. Verify an older citation against its revision or mark it stale. Test automatic identity after a note rename or block move separately.
- The first RAG experiment compares full-text and hybrid search on Czech queries that cover diacritics, inflection, and paraphrase. Evaluate correct excerpts, filters, duplicate clusters, and verifiable citations. Answers should say when there is insufficient source material.
- Run the workflow locally through desktop and MCP. A separate test checks the actual Hermes client on the NAS and whether desktop can reach the same test vault.

## Technical direction to validate

- The Rust core owns the model, Markdown handling, revisions, search, and commands. An interface separates file access so desktop, mobile, and web can use their own storage. Verify the relevant shared core features on WASM.
- Start the UI with Tauri 2, React, TypeScript, and ProseMirror through Tiptap. The same frontend should build independently for the web. After the basic workflow, verify Czech typing, text selection, and builds on Android and iOS. Test browser storage on a small fixture. The desktop prototype can start with source mode and add WYSIWYG over the same write interface.
- Evaluate full-text search on desktop and server as the RAG baseline. Choose embeddings and ranking based on misses in full-text search, memory use, and latency. The index is derived and can use different storage on each platform.
- The working MCP contract includes `search`, `get`, revision-aware creation and editing, per-item batch results, and `resolve_citation`. Use structured results, idempotency keys for writes, and short paginated responses. Writes to existing notes require an expected revision. A revision conflict preserves both inputs for a diff and later merge.
- Offer local stdio to MCP clients during prototyping. Iris reported experience with Streamable HTTP on the NAS and issues with the Host header, support for a custom authentication header, and truncation of large responses. Test the actual Hermes client early using `initialize`, `tools/list`, a read, a revision-checked write with read-back, and a conflict. Use private instance access and keep secrets out of URLs, source code, and logs.
- The long-term design builds on the [original draft](docs/design-draft.md). Its proposals and recorded decisions can change. The first milestone defers custom sync, advanced tasks, tables, Bases, drawing, graphs, and calendar connectors.

## Next work

1. Connect the native desktop and the actual Iris client to one agreed remote synthetic test vault. Verify the shared state by editing from desktop, finding the change in Iris, replaying an Iris batch from desktop, and inspecting the same recovery record from both clients. Confirm a subsequent same-path edit after acknowledgment in that environment.
2. Prepare the first RAG evaluation and mobile and web spikes using the verified shared workflow.
3. Verify recovery across power loss and on additional target filesystems. Define retention before adding cleanup or automatic deletion. Keep external vaults read-only until the full workflow is verified.

## Status

- The first Iris consultation covered batches of 1–5 notes, traceable citations, overlapping edits with a person, a personal daily note, and transport verification from the NAS. See the later entries for implementation and verification.
- `pkm-core` provides UTF-8 note snapshots, SHA-256 revisions, and revision-checked byte-range edits. `pkm-vault-fs` adds native reads and conditional replacement of existing Markdown notes. It uses operations relative to an open directory via `cap-std`, prevents symlink traversal via `cap-fs-ext`, and stages a temporary file next to the target via `cap-tempfile`. Writes serialize within the process and recheck the disk revision after staging the new file.
- The Linux save path now copies owner, group, mode, and extended attributes to the staged file and verifies them against the live note before replacement. It rejects set-ID bits, visible file capabilities, and visible `trusted.*` attributes. Tests cover a metadata change during staging, preservation of named and empty extended attributes, and rejection of set-ID permissions without changing the note. A separate MCP check preserved the POSIX ACL, owner, group, and mode through both direct and batch edits with the current user as owner. The MCP smoke test, native Tauri build, all 19 Rust workspace tests, formatting checks, and Clippy passed.
- Linux atomic exchange passed on OverlayFS and tmpfs with a separate recovery directory on the same filesystem. The tests preserved a competing rename after the last revision check, a late write through an open file descriptor, and the displaced inode's ownership, mode, and attributes. An exchange after a concurrent delete returned `NotFound` and left the proposal intact.
- The opt-in Linux Rust API `Vault::open_with_recovery` uses exchange in the existing-note edit path. It persists the proposal, revisions, metadata fingerprint, and staged inode identity before exchange, then syncs both directories before marking a verified edit as applied. `recovery_reports` reads the current versions and distinguishes prepared, applied, and review states. Reports can change when an external editor writes again. The displaced inode and independent proposal are retained without automatic deletion or reversal.
- Recovery tests on OverlayFS and tmpfs covered abrupt process exit before and after the exchange, late writes through an existing descriptor, a second external replacement of the live path, concurrent removal, a missing displaced file, hard links, and sequential saves. A container fixture also verified refusal across filesystems and preservation of foreign ownership when permitted. Without permission to preserve the owner, the edit failed and left the live note intact. All 27 Rust workspace tests, Clippy, the MCP smoke test, and the native Tauri build passed. Power loss and other target filesystems remain open.
- On December 5, desktop and MCP gained a shared Linux test-recovery mode for direct and batch edits. Both take the same per-vault write lock. Batch replay uses the preassigned recovery ID and inspects a durable record before deciding an interrupted item's outcome. Existing batch results keep their original receipts. Desktop and MCP expose the live, proposed, and displaced versions. Acknowledgment is revision-bound and leaves all files intact. An unresolved record blocks new writes to the same path. The default configuration retains the existing checked rename behavior for test writes.
- The native Tauri window and the stdio MCP smoke client passed a shared-vault scenario on Linux. MCP read the desktop edit's recovery receipt and appended a task in a batch. A late write through the former note descriptor appeared in desktop's recovery panel. Desktop acknowledged the reviewed versions, MCP read the acknowledgment, and replay returned the same batch receipt with one task in the live note. All 29 Rust workspace tests, Clippy, frontend build, selection tests, and smoke tests for both MCP configurations passed.
- On December 5, Iris verified the native Linux window independently on the X13 laptop. The host runs Fedora 45; the build and test ran in a disposable Fedora 44 container with `webkit2gtk4.1-devel`, `webkitgtk6.0` (which provides `WebKitWebDriver`), Xvfb, and `tauri-driver` 2.2.0. A WebDriver session drove the real window at commit `c51db4f`: open a note with BOM and CRLF, save a selected-range replacement, reject a stale save after an external edit while keeping the draft, reload and apply the draft, acknowledge the recovery record, apply and replay a batch task without duplication, open a search hit, and reject a stale citation. The vault file set stayed unchanged. All 29 Rust workspace tests and both selection tests passed under umask 022. The run exposed a test-only umask dependence in `interrupted_batch_uses_the_durable_recovery_id_even_when_live_matches_proposal`; the test now sets the recovery-state directory to 0700 explicitly.
- The Linux interruption test now combines a process exit immediately after exchange with a later external save through the original file descriptor. Two independent recovery opens return the same record as `needs_review` and expose the live note, original proposal, and late displaced write. The case passed on OverlayFS and tmpfs. The OverlayFS run also passed all 29 Rust workspace tests, formatting, Clippy, and all three stdio smoke configurations. The desktop frontend build and both selection tests passed.
- On December 5, Iris verified local stdio on the NAS with the installed Hermes 0.22.2 `MCPServerTask` under an isolated `HERMES_HOME`. The `pkm-mcp` binary came from a rootless Podman build of `0be35d6` on the X13. The synthetic vault and 0700 recovery state shared one filesystem (`stat -f` reported `ext2/ext3`), and the session used umask 022. The client initialized, discovered all eight tools, verified a revision-checked edit and read-back, rejected a stale edit, and replayed the same batch after a server restart with an identical receipt and exactly one task. The only new vault file was the research note requested by the batch. Unrelated files and bytes matched the fixture. Iris did not run the desktop against that NAS fixture. The regular Hermes configuration was unchanged and the temporary test artifacts were removed.
- In the same Hermes run, a late write through the original descriptor appeared in the displaced version. Hermes read the live, proposed, and displaced versions, received `recovery_changed` for the older review revision, and successfully acknowledged the refreshed revision while preserving the live note and displaced file. The report still returned `needs_review` with `acknowledged: true`. The local recovery smoke test now verifies that this state permits a subsequent revision-checked edit on the same path and retains the displaced version. A subsequent edit via Hermes remains to be verified on the shared remote fixture.
- The initial 10 tests, Clippy, and formatting checks passed on Linux. Opening and reading the synthetic vault preserved all filenames and file bytes, including `.obsidian`. An edit changed only the requested range. Tests cover two overlapping requests in one process and an external change after temporary file staging. `cargo check` passed for Windows, macOS, Android, and iOS. `pkm-core` passed the WASM check. Runtime tests on the other platforms are pending.
- `pkm-mcp` uses the Rust SDK `rmcp` and local stdio. `read_note` returns the source and revision. `edit_note` requires `--allow-write`, takes a UTF-8 byte range, and returns a structured conflict for stale revisions. Use a synthetic vault for write tests. Linux and Docker smoke tests verified MCP 2025-11-25 initialization, read-only mode, writes, read-back, and preservation of an external edit.
- Iris verified she can launch stdio subprocesses in her container. The Docker client is installed there, and the container could not reach the daemon. Iris found Podman and a graphical session with WebKitGTK 4.1 on the Linux laptop. Running from the Iris environment and building Tauri are separate checks.
- For commit `b55f8f9`, rootless Podman built the image on the Linux laptop. All checks in `scripts/smoke_mcp.py` passed with a temporary synthetic vault, `--userns=keep-id`, and a `:Z` bind mount. The checks covered initialization, read-only mode, writes, read-back, and an external edit conflict.
- The same `pkm-mcp` binary was exported from the test image and run directly inside a container on the NAS. Its SHA-256 matched the image binary and the full smoke test passed.
- In that earlier NAS run, `hermes mcp test` required a configured server, so the smoke client verified the handshake. The later isolated `MCPServerTask` run above exercised the actual Hermes client.
- `apps/desktop` implements the first screen in Tauri 2, React, and TypeScript. It opens notes by relative path and edits a selected range through the same `pkm-core` and `pkm-vault-fs` as MCP. The initial native build and window test ran in a Linux container with WebKitGTK and Xvfb. Opening preserved note bytes. Editing a range selected with the mouse preserved the other bytes, including BOM and CRLF. MCP read the edit and appended to the same note. Desktop blocked a save against the stale revision, kept the draft after reloading the current revision, and applied it to the reselected range. Both selection-to-byte-range tests, 10 Rust workspace tests, and the MCP smoke test also passed.

### First batch and search contract

- On December 5, the working branch passed all 12 Rust workspace tests, both selection-to-byte-range tests, the production frontend build, and the MCP smoke test with batch writes enabled. The MCP run covered partial results, idempotent replay after restart, name deduplication, cursor expiration, citation resolution, and a conflict after an external edit.
- Iris recommended a durable per-item journal, a shared client lock, a validated cursor, name deduplication, and revision-bound citations in `rust-pkm-product-plan`. Tauri and MCP use the same Rust implementation.
- `apply_batch` accepts a client-generated `batch_id` and 1–6 items with unique `item_id` values. `create` takes Markdown, `edit` takes an expected revision and byte range, and `append_task` takes an expected revision and a complete checkbox line. Each item reports `applied`, `skipped`, or `rejected`. Conflicts include the expected and current revisions. Replay with the same ID and request. Send corrected items in a new batch. Creation compares normalized Markdown filenames across visible folders. An exact match or a candidate differing in diacritics blocks creation and returns the related path. Frontmatter aliases and an explicit choice of how to handle equivalent notes are left for a later iteration.
- Enable batch writes by launching both clients with `--allow-write` and setting `PKM_BATCH_STATE` to the same absolute path to an existing directory outside the vault. Both clients must use the same canonical vault location. The journal stores the planned revision before writing and records the outcome afterward so it is available after a restart. Recovery compares the on-disk contents with the planned revision. This test-data feature uses a local filesystem lock. Power-loss behavior, journal retention, and external edits after the final revision check remain to be verified.
- `search` reads current Markdown directly from the vault. It matches whole words on one line and ignores case and diacritics. It sorts hits by score, path, and byte offset. The default page size is 5, with a maximum of 20. `next_cursor` validates a fingerprint of the ordered results. A changed result set returns `cursor_expired`. Saved changes are searchable on the next query. `resolve_citation` verifies the path, SHA-256 revision, and byte range. A changed revision returns `stale`. Citation relocation and RAG evaluation remain open.
- On Linux, 12 Rust tests, formatting checks, and Clippy passed. The tests include recovery between writing a note and recording its journal outcome. The MCP smoke test verified simultaneous requests for the same batch, replay after restart and an external edit, rejection of a changed request with the same ID, partial results with conflicts, name checks, accent-insensitive search, pagination, cursor expiration, and citation consistency. The frontend build and both selection-to-byte-range tests passed. Headless Chromium used a test bridge from frontend commands to the actual Rust MCP backend to verify pagination, opening a result, a batch with a new note and task, replay, a stale citation, and search after an edit from the other client.
- On December 5, the native Tauri build passed on Linux with WebKitGTK 4.1. In a native window under Xvfb, an automation script drove the desktop controls through Tauri IPC while the stdio MCP process used the same synthetic vault and journal directory. Desktop created a research note and added a dated task. MCP found the new note and confirmed its citation, read the task, and edited the research note. Desktop rejected the stale citation, found and opened the updated note, and replayed the original batch without duplicating the task or overwriting the MCP edit.

## Desktop verification

Desktop has a separate Cargo workspace so building MCP requires no GUI dependencies. On Linux, desktop needs WebKitGTK 4.1 development libraries and a system compiler. Debian provides these through `libwebkit2gtk-4.1-dev`, `pkg-config`, and `build-essential`. Running the application requires a graphical session.

From the repository root with Node.js 24 and Rust 1.100.1, run the following.

```sh
npm --prefix apps/desktop ci
npm --prefix apps/desktop run build
node --test apps/desktop/tests/selection.test.ts
cargo +1.100.1 build --locked --features custom-protocol \
  --manifest-path apps/desktop/src-tauri/Cargo.toml
```

Launch `apps/desktop/src-tauri/target/debug/pkm-desktop /path/to/vault`. The default mode is read-only. To verify writes, add `--allow-write` and use a synthetic vault. Open an existing note, select a range in the Markdown field, enter a replacement, and save. After an external change, the editor must reject a save from the stale snapshot. Reload the latest version, select the range again, and continue with the original draft replacement.

For Linux recovery, set `PKM_TEST_RECOVERY_STATE` to an existing private directory outside the synthetic vault on the same filesystem and give both clients the same canonical vault and state paths. This configures both batching and recovery. Use the recovery panel or MCP's `list_recoveries`, `read_recovery`, and `acknowledge_recovery` tools to review records.

To drive the native window on Linux, run a WebDriver session through `tauri-driver`. On Fedora, `WebKitWebDriver` is provided by the `webkitgtk6.0` package, while the application still builds against `webkit2gtk4.1-devel`. A headless container needs Xvfb and `WEBKIT_DISABLE_COMPOSITING_MODE=1`, `WEBKIT_DISABLE_DMABUF_RENDERER=1`, and `WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1` (the last only inside the disposable test container). Launch the application through a small wrapper that appends the synthetic vault path and `--allow-write`, then set `tauri:options.application` to that wrapper. The recovery state directory must exist with mode 0700.

## MCP verification

The smoke test creates and removes its own temporary vault.

```sh
cargo build --locked -p pkm-mcp
python3 scripts/smoke_mcp.py target/debug/pkm-mcp '{vault}'
python3 scripts/smoke_mcp.py env 'PKM_BATCH_STATE={state}' target/debug/pkm-mcp '{vault}'
python3 scripts/smoke_mcp.py env 'PKM_TEST_RECOVERY_STATE={state}' target/debug/pkm-mcp '{vault}'
```

Recovery reports describe the observed versions in `status` and whether those versions have been reviewed in `acknowledged`. A report can have `status: needs_review` and `acknowledged: true` after a successful review. A subsequent write can proceed while the acknowledgment still matches the reviewed versions and there are no other unresolved records for the path. Review leaves the recovery files available.

The Docker image runs MCP over stdio without a network port. Run the same test with Docker or Podman using a temporary bind mount with a user who can access it.

```sh
docker build -t pkm-mcp:smoke .
python3 scripts/smoke_mcp.py docker run --rm -i --user "$(id -u):$(id -g)" \
  -v '{vault}:/vault:Z' pkm-mcp:smoke /vault
```

If crates.io requires a custom trusted CA, pass `--secret id=cargo_ca,src=/path/to/ca.pem` to expose the certificate only during the build step. Rootless Podman may require `--userns=keep-id`.
