# Rename/move apply time on the 10,000-note vault — breakdown and options

December 12, 2026. Option A implemented the same day (see
"Implemented" below); no fsync, journal, or write-ordering change.

This note answers follow-up 3 of
`docs/perf/2026-12-12-large-vault.md` ("Rename ~2.0–2.3 s end to end
(503 linked notes)") with fresh numbers from current `origin/main`
(`6cd74e04`) and a code-level count of every fsync the apply path
issues. The headline number this note explains is the isolated rename
apply of about 474 ms measured by the probe
(`crates/pkm-vault-fs/examples/rename_probe.rs`, a throwaway example,
not committed). The full `large_vault_bench` run on the same vault
still reports about 1.85 s for `rename_apply`; the difference is what
ran before it in that process, explained below.

## How it was measured

- Host: the build desktop bench desktop (Ryzen 5 5500, 31 GiB, product
  `B550M DS3H AC`), release build through
  `scripts/run_heavy.sh`, checkout at `origin/main` (`6cd74e04`).
- Vault: `scripts/gen_large_vault.py --notes 10000 --seed 42` (10,002
  paths). The hub is note 0 (`Alpha/Overview/0/Note 00000.md`); the
  first 500 notes link to it. Preview finds 503 link updates in 503
  files across 499 directories (one edit per file; the generator puts
  each of the first 500 notes in its own leaf folder, so "one
  directory fsync per directory" saves almost nothing here — see
  option A).
- The probe opens one `Vault` with batch state, times `preview_batch`
  (which plans but writes nothing), times a second identical preview
  (a proxy for the re-plan inside apply, see below), then times
  `apply_batch`. Each run used a fresh copy of the vault. Three runs:

| Run | preview (plan scan) | second preview (re-plan proxy) | apply |
|---|---|---|---|
| 1 | 454 ms | 414 ms | 456 ms |
| 2 | 452 ms | 418 ms | 455 ms |
| 3 | 458 ms | 408 ms | 492 ms |

Median apply ≈ 470 ms (the 474 ms figure in the task is inside this
band). Warming the parse cache first (`backlinks` before preview)
does not change preview (427–469 ms) or apply (470–476 ms): the link
scan does not read through the parse cache at all (see the scan row
below).

The stock bench in the same conditions gives `rename_preview` 465 ms
and `rename_apply` 1,852 ms. The bench process has already run search,
backlinks, tasks, Bases and a save before the rename, and its apply
pays the same re-plan plus the same writes; the extra ~1.4 s is
process state (a 288 MiB RSS working set, caches holding every note,
allocator and page-cache pressure), not a different code path. Both
numbers are reported here so the isolated 474 ms is not mistaken for
the in-suite cost. The breakdown below is for the isolated apply,
where each phase can be attributed.

## Breakdown of the isolated apply (≈470 ms)

`apply_batch` for a move runs, in order
(`crates/pkm-vault-fs/src/batch.rs`, `apply_batch_inner`):

1. lock the save lock and the batch journal lock, load or create the
   journal (`BatchStore::load`);
2. `prepare` → `plan_move` → `plan_move_links`: the full-vault link
   scan. This is the re-plan: apply recomputes the plan from disk and
   refuses (`links_changed`) unless it equals the caller's
   `link_updates` byte for byte;
3. write the journal entry `Pending { link_revisions, … }`
   (`BatchStore::save`): staged write + file fsync + rename +
   directory fsync;
4. `apply_move`: rename the hub file (`rename_no_replace`), then
   fsync the source and destination directories;
5. for each of the 503 linked files, `apply_link_updates` →
   `edit_locked` → `stage_note` + `commit_note`: staged write, file
   fsync, rename over the note, directory fsync — two fsyncs per
   file, plus a re-read of the note inside `edit_locked` and again
   inside `commit_note`;
6. write the journal entry `Done` (`BatchStore::save`): another
   staged write + file fsync + rename + directory fsync.

Attribution from the probe numbers:

| Phase | Time | Share of ≈470 ms |
|---|---|---|
| Link scan (step 2, the re-plan inside apply) | ≈410 ms | ≈87% |
| Everything else (steps 1, 3–6: journal writes, the rename, 503 staged writes with their fsyncs) | ≈60 ms | ≈13% |

The scan dominates because `plan_move_links`
(`crates/pkm-vault-fs/src/link_update.rs`) walks every file in the
vault, reads and parses every Markdown note and canvas from disk
(`load_note` per file), and runs the pure link planner over the
collected sources. It does not consult `NoteParseCache` (the
stamp-keyed cache backlinks/tasks/Bases read through): warming that
cache with a `backlinks` call left preview and apply unchanged
(427–469 ms / 470–476 ms), which is the direct evidence. The same
full scan is paid twice per rename in the normal flow — once in
`preview_batch`, once again inside `apply_batch` — which is why the
end-to-end rename is ~2× the preview.

### fsync count (code count, isolated apply, 503 linked files)

Every `sync_all` on this path goes through `crate::durable`
(`sync_file` before a rename, `sync_directory_after` after it).
Audit is off in the bench (no sink configured), and the bench vault
has no recovery store (`Vault::open_with_batch_state` leaves
`recovery: None`), so neither audit appends nor recovery records
are issued; the rows below say what each would add when configured.

| # | Where | Count | fsyncs |
|---|---|---|---|
| 1 | Journal `Pending` write (step 3): file + directory | 1 save | 2 |
| 2 | Hub rename: source dir + destination dir (`move_directories`; same directory here, still two calls) | 1 rename | 2 |
| 3 | Per linked file (`stage_note` file fsync + `commit_note` directory fsync) | 503 files | 1,006 |
| 4 | Journal `Done` write (step 6): file + directory | 1 save | 2 |
| | **Total issued by an isolated apply** | | **1,012** |

For comparison, a `preview_batch` issues 0 fsyncs (it writes
nothing, journal included) and a single-note save issues 2 (one
staged file + one directory). The 1,012 fsyncs cost little on this
host: a micro-measurement of write+fsync-file+rename+fsync-dir on
the bench disk (small files, same shape as the vault writes) averaged
≈0.05 ms per file, so the whole write phase — 503 files plus reads,
parses and renames — lands at ≈60 ms. On a disk with real platter or
network latency per fsync this term grows linearly with the fsync
count; that is exactly the regime the December 12 large-vault note
measured (≈1.5 s of writes) on its host. The count, not this host's
price, is what the options below reason about.

Index updates: none are written during apply. There is no on-disk
link index to update; the search/parse caches are in-memory derived
data keyed by file stamp, and a rewritten note simply misses its
stamp on the next read. `check_state` reads journals; it does not
write during apply.

Recovery-record writes: none in the bench configuration, because
`open_with_batch_state` does not install a `RecoveryStore` and
`apply_move` refuses (`MoveUnavailable`) when one is present on
Linux/Windows. With recovery configured the move path is refused
outright, so there is no recovery record to count today; a future
recovery-enabled move would need its own design (see option D).

Audit writes (when a sink is configured): `audited` wraps the hub
rename and every link-update write, appending one intent record and
one result record per write; each append to `FileAuditLog` ends in
`sync_data`. That is 2 × (1 + 503) = 1,008 extra data syncs — as
many again as the write path itself. The bench configures no sink,
so the 474 ms contains none of this. Any fsync-count optimization
must decide whether audit intent/result records keep their
per-write sync contract or move to the journal's (one sync per
batch entry); see option D.

## Options, ranked

Criterion: data safety first. An option that can leave a
half-updated link set after a crash, with no replay that restores
it, is marked unacceptable regardless of speed.

### A. Reuse the parse cache for the link scan (recommended first step)

What: have `plan_move_links` read note sources through the existing
stamp-keyed `NoteParseCache` instead of `load_note` per file, the
same way backlinks/tasks/Bases already do. The planner still needs
every note's source and the full file list; the cache supplies
sources without re-reading unchanged files. Preview and apply's
re-plan both benefit; the scan falls from ≈410 ms toward the
tree-walk-plus-stamp-check floor that backlinks repeat measures
(≈50 ms at 10,000 notes).

Durability consequence: none. The cache is derived data keyed by
file stamp (size, mtime, inode, ctime); a note edited since it was
cached has a different stamp and is re-read, and a note changed
while being read is stored under `Stamp::NEVER` and never served
stale. The journal, the `links_changed` re-plan equality check and
every fsync stay exactly as they are. A crash at any point leaves
exactly what it leaves today, and the existing pending-journal
replay (`resume_move`) is untouched. This is the only option here
that removes the dominant cost without moving any durability
boundary: it spends memory (the cache already holds these sources
for backlinks) instead of weakening a sync.

### B. Keep the per-file fsyncs, batch only the journal saves (small, safe)

What: the two journal saves (Pending before the writes, Done after)
each cost a file fsync + directory fsync. They are already only 4
of the 1,012 fsyncs, so this is not where the time is; it is listed
because it is free of risk and removes lock-hold time around the
write phase. Concretely: nothing to change in count, but the Done
save could be skipped when the batch item is the last and the
journal file is deleted instead — same syncs. Honest verdict: not
worth a dedicated change; fold into D if D is ever built.

Durability consequence: none if the Pending save keeps its file +
directory fsync before any note is touched. The Pending record is
what lets a replay after a crash know the planned revisions and
finish the link updates (`resume_move`); weakening its sync would
risk replaying from a journal that never reached disk, which is
the half-updated-link-set failure this note must avoid. Do not
batch the Pending save into the write phase.

### C. Stage all 503 files, fsync all, then rename all, then one directory fsync per directory (acceptable with care, second)

What: restructure `apply_move` into: (1) write every staged file
and fsync each staged file (503 file fsyncs, no directory fsync
yet); (2) rename every staged file into place; (3) fsync each
affected directory once (499 directories here, but in general the
distinct directories of the linked files — the generator's layout
puts each linked note in its own folder, so on this vault the
saving is 503 → 499 directory fsyncs, i.e. nothing; on a vault
where linked notes share folders it is the difference between one
fsync per file and one per folder).

Durability consequence, point by point. Crash during (1): staged
temp files may be left behind; no note has changed; cleanup or
ignore-on-open handles them; the Pending journal still
replays. Crash during (2): some notes have the new link target,
some still the old, the hub has moved — a half-updated link set on
disk. This is recoverable today: the Pending journal records every
linked note's planned revision, and a replay (`resume_move` /
`resume_updates`) applies the updates still due and skips notes
already at their planned revision. The half-updated set is
transient, exactly as it is with today's per-file loop (which also
passes through half-updated states between files). Crash during
(3): renames are visible but a directory fsync is outstanding — a
power loss here can revert some renames (old or new name, never a
torn file, because each staged file was fsynced before its
rename). The Pending journal still describes the intended end
state, and replay converges to it: notes reverted to their old
content get their update applied again; notes that kept the rename
already hold the planned revision and are skipped. What recovery
cannot fix: a rename reverted by the filesystem after the process
reported success in a run where the directory fsync was skipped
entirely. That is why (3) must not be dropped — it may be batched
per directory, never omitted. With (3) kept, this option's crash
guarantees match today's: at every instant the journal can drive
the vault to the planned state.

Cost note: on this vault C buys ≈4 directory fsyncs (503 → 499)
and nothing else, because the layout scatters the linked notes.
Its win is on vaults where many linked notes share a folder, and
on hosts where a directory fsync is expensive. It does not touch
the ≈410 ms scan, which is why it ranks below A.

### D. One fsync group for the whole apply (unacceptable as stated; acceptable only in the C shape)

What people usually mean here: write all files, rename all, fsync
once at the end (or not at all per file). Two sub-cases:

- D1, "rename all, then fsync directories once, skip per-file
  fsyncs": UNACCEPTABLE. Without a file fsync before each rename, a
  crash can leave a renamed note whose contents are empty, torn or
  the pre-write bytes with a new name — the directory entry is
  durable while the data is not. The journal records planned
  revisions, and replay compares revisions: a torn note matches
  neither the base nor the planned revision, so replay reports a
  conflict instead of restoring it. The link set stays
  half-updated and recovery does not fix it. This is the failure
  the task rules out.
- D2, "stage all, fsync each staged file, rename all, fsync each
  directory once": this is option C. Acceptable, for the reasons
  given there.

If audit is configured, D needs a second decision: dropping the
per-record `sync_data` in `FileAuditLog` for batch writes would
leave intent records that may never reach disk. An unpaired intent
is detectable (the result-side check tells a reader to re-read the
path), so a batched audit sync that still flushes before the batch
reports success is a loss of audit durability, not of note data.
Treat it as its own contract change, never bundled silently into a
speed fix.

### E. Reuse the preview's plan in apply (attractive, needs a cheap change check)

What: `apply_batch` re-plans and refuses unless the fresh plan
equals the caller's `link_updates`. The re-plan is the safety
check that nothing the caller previewed has changed underneath
them. Reusing the preview plan without re-scanning is only sound
with a cheaper proof that the relevant inputs are unchanged: e.g.
the caller sends the preview's plan hash plus per-file stamps of
the 503 linked files and the hub, and apply re-reads only those
503 files' stamps (and re-reads any whose stamp moved, then
re-plans fully). The scan then costs a tree walk over 503 paths
instead of 10,000 notes.

Durability consequence: none by itself — it changes what apply
trusts, not what it syncs. The risk is correctness, not durability:
a stamp check is only as strong as the stamp (size, mtime, inode,
ctime). A same-size edit inside one mtime tick on a coarse-clock
filesystem could slip past; the per-file revision check inside
`edit_locked`/`commit_note` still catches a changed linked note at
write time and turns it into a reported conflict, so the failure
mode is a refused apply, not a wrong write. The hub rename itself
is revision-checked in `apply_move`. E is therefore deployable
safety-wise, but it is a protocol change (preview must emit stamps
or a plan token; hosts must round-trip it), so it ranks after A,
which needs no protocol change and removes most of the same cost.

## Ranking

| Rank | Option | Saves | Durability |
|---|---|---|---|
| 1 | A — parse cache for the link scan | ≈360 ms of the ≈410 ms scan, in both preview and apply | unchanged |
| 2 | C (= D2) — stage all, fsync files, rename all, fsync per directory | directory fsyncs: 503 → distinct dirs (499 here; large where notes share folders) | unchanged, given the Pending journal and per-directory fsync are kept |
| 3 | E — preview-plan reuse with a stamp check | most of the re-plan, if A is not enough | unchanged; protocol change, stamp-strength caveat |
| — | B — journal save batching | ≈4 fsyncs | unchanged if Pending keeps its syncs; not worth doing alone |
| ✗ | D1 — rename-all without per-file fsync | the most fsyncs | **unacceptable**: can leave torn/empty notes that replay reports as conflicts instead of fixing |

Recommendation: do A first. It removes roughly 80% of the isolated
apply time (and the same again from preview) with zero change to
the durability contract — the scan is the cost, and the cache that
already serves backlinks/tasks shows the pattern is proven in this
codebase. Do C second if a slow-fsync host or a folder-sharing
vault makes directory fsyncs the bottleneck; keep the Pending
journal syncs and the final per-directory fsyncs exactly as
specified in C. E only if A + C still miss a stated target. D1
must not be built.

Expected result after A (isolated apply): scan ≈50 ms + writes
≈60 ms ≈ 110 ms, preview ≈50 ms, with the same 1,012 fsyncs. After
A + C on this vault: ≈106 ms (499 directory fsyncs instead of 503).
On a host where each fsync costs ~3 ms (the December 12 note's
regime), A + C would take the write phase from ~3.0 s to ~1.5 s
and the scan from ~0.45 s to ~0.05 s.

## Implemented: option A (December 12, 2026, `iris/rename-apply-cache`)

`Vault::plan_move_links` (`crates/pkm-vault-fs/src/link_update.rs`) now
reads notes and canvases through the stamp-keyed `NoteParseCache`
(`cached_note`), exactly like backlinks/tasks/Bases, and the pure
planner gained `plan_link_updates_cached`
(`crates/pkm-retrieval/src/link_update.rs`), which consumes each note's
movable links (`metadata::links_to(source, MOVABLE_EXTENSIONS)`)
already extracted once per stamp and stored on `ParsedNote`
(`movable_links` in `note_cache.rs`). The original
`plan_link_updates` signature and semantics are unchanged (it now
delegates to the shared core); the web host's `plan_move_links` ABI is
untouched. No fsync count, journal entry, write ordering, or the
`links_changed` re-plan equality check changed: the planner still sees
every note's current source (a stamp mismatch re-reads), and an
external edit between preview and apply is still refused with
`links_changed`. Byte preservation outside edited ranges is unchanged.

Measured on the build desktop bench desktop (Ryzen 5 5500, 31 GiB), release
builds through `scripts/run_heavy.sh`, generated 10,000-note vault
(`--notes 10000 --seed 42`), hub `Alpha/Overview/0/Note 00000.md` with
503 link updates, isolated probe (fresh vault copy per run):

| Operation | Before (every call) | After, cold | After, repeat |
|---|---|---|---|
| Move preview (`preview_batch` scan) | ~454 ms | ~1,026 ms | **~128 ms** |
| Move apply (`apply_batch`, incl. re-plan) | ~470 ms median | — | **~179 ms** |

The cold "after" number is higher than the old every-call number
because the first scan also builds the parse cache (source, tags,
links, movable links, tasks, headings, properties per note); every
later preview/apply re-plan in the same client is ~128 ms (the
remaining cost is the tree walk, stamp checks, resolver builds, and
the candidate re-parse for the 503 edited links). End-to-end rename
(preview + apply) fell from ~920 ms to ~310 ms in this isolated
shape. The fsync count is unchanged at 1,012 for the 503-link apply.

Guard: `repeat_move_preview_and_apply_are_fast_and_fresh` in
`crates/pkm-vault-fs/tests/large_vault_scans.rs` builds a 6,000-note
temp vault and checks that a repeat preview takes at most cold/3
(measured pair on the bench desktop: cold ~480 ms, repeat ~140 ms;
at 2,000 notes the planner's fixed costs keep the ratio near cold/3
and cannot clear cold/4, hence the larger fixture and the measured
bound), that the cached plan equals a fresh vault's plan, and that an
external edit to a linking note between preview and apply is refused
with `links_changed` while a re-preview sees the new link. Red first:
before the fix the guard failed with
"repeat move preview 55 ms > cold/4 54 ms" at 2,000 notes (repeat
~= cold). Options C (directory-fsync batching) and E (preview-plan
reuse) remain later, separate decisions and were not built here.

## Caveats

- The 474 ms headline is the isolated apply on the bench desktop,
  whose fsyncs are nearly free (≈0.05 ms for file+dir). The fsync
  count (1,012) is the portable number; multiply by the target
  host's fsync price before budgeting.
- The in-suite bench apply (1,852 ms) includes process state the
  probe does not reproduce. If the suite number is the target,
  profile the bench process (RSS 288 MiB, all caches warm) — but
  note the probe's repreview-after-preview already shows the scan,
  not the writes, is the phase that scales with cache pressure.
- Audit: with a sink configured, add 1,008 `sync_data` appends
  (intent + result per write: 1 rename + 503 link updates). That
  doubles the fsync count and is a separate contract decision.
- Recovery: with a recovery store configured, moves are refused
  (`MoveUnavailable`) today, so there is no recovery-record cost to
  optimize and no recovery guarantee to reason about; C's safety
  argument rests on the batch journal replay, which is the
  mechanism that exists.
- Windows: directory fsyncs are write-through renames there
  (`crate::durable::sync_directory_after` is a no-op besides the
  test injection point), so options C/D change nothing on Windows;
  the per-file count that matters there is the file fsyncs.

## Cold preview repair (December 12, 2026, `iris/rename-cold-preview`)

Option A above made repeat previews fast but regressed the first
(cold) preview: routing the move scan through the shared parse cache
meant every cache miss paid the full `ParsedNote` fill — tags,
properties (frontmatter YAML), tasks, headings and link targets, on
top of two separate link extractions — even though the move planner
reads only the movable links and the source. Measured on the bench
desktop (release, `gen_large_vault.py --notes 10000 --seed 42`, hub
rename with 503 link updates, three fresh vaults per row):

| Cold preview (first call, fresh Vault) | ms |
|---|---|
| Pre-cache scan (`load_note` per file, old numbers) | ~450 |
| After option A (full parse fill per note) | 992–1,011 |
| After this repair (link-only fill) | 529–548 |

| Repeat preview / apply (repair) | ms |
|---|---|
| Repeat preview (2nd/3rd call) | 130–146 |
| Apply (re-plan inside is cached) | 177–191 |

Root cause: the cold scan's per-note cost was the full fill, not the
link extraction the planner needs (one syntax parse serves both link
sets through the thread-local parse cache in `pkm-syntax`). The repair
keeps the cache and the repeat win and removes only the eager work the
move scan never reads:

- `cached_note_links` fills only the link fields on a miss;
  `tags`/`properties`/`tasks`/`headings`/`link_targets` are derived
  lazily from the cached source on first use (`OnceLock` fields with
  accessors), so every scan still sees identical data per stamp.
- One link extraction instead of two: `movable_links` is extracted
  once and the md-only `links` set is its exact subset (wikilinks and
  embeds unchanged; a Markdown link kept exactly when its decoded
  target ends in `.md`).
- The pure planner gained `plan_link_updates_borrowed`
  (`crates/pkm-retrieval/src/link_update.rs`), sharing its core with
  `plan_link_updates_cached`, so the desktop host no longer clones
  every source and link slice into owned copies before planning.

No fsync count, journal entry, write ordering, or `links_changed`
detection changed; the stamp validation is untouched, so a cached
plan still equals a fresh plan and an external edit between preview
and apply is still refused (asserted by the guard below). Remaining
cold cost above the plain read walk (~164 ms at 10,000 notes) is the
link extraction, stamp validation, cache fill and the two resolver
builds — the same work the pre-cache scan paid, plus stamp/cache
bookkeeping.

Guard: `repeat_move_preview_and_apply_are_fast_and_fresh`
(`crates/pkm-vault-fs/tests/large_vault_scans.rs`, 6,000-note fixture).
Its cold bound is deterministic (December 12 follow-up): it counts
full vs link-only cache fills (`note_cache::fill_counts`, behind the
`fill-counters` feature; per-thread so parallel test binaries do not
pollute deltas) and asserts the cold preview performs zero full fills
while filling every note link-only, and that repeat previews perform
no new fills at all. A wall-clock walk-ratio bound preceded this (red
at 448 ms vs a 64 ms walk in release; in debug the repaired scan
measured ~14x the walk and a GitHub runner in gate c10 measured
~20.5x, failing marginally) — ratios between two code paths are too
noisy on shared runners, so the guard now asserts the property
itself. The repeat wall-clock ratio (2/3 of cold, hit ~0.51, miss
~1.0) stays only as a coarse backstop. Mutation-verified: forcing
the full fill makes the guard fail with "6001 full ParsedNote
fills".

## Files

- `crates/pkm-vault-fs/src/batch.rs` — `apply_batch_inner`, journal
  `Pending`/`Done` saves, `BatchStore::save` (2 fsyncs per save).
- `crates/pkm-vault-fs/src/moves.rs` — `plan_move`, `apply_move`
  (hub rename + 2 directory fsyncs, then per-file
  `apply_link_updates`), `resume_move`/`resume_updates` replay.
- `crates/pkm-vault-fs/src/link_update.rs` — `plan_move_links`:
  the full-vault scan (reads every note/canvas via `load_note`,
  no parse cache).
- `crates/pkm-vault-fs/src/lib.rs` — `edit_locked`, `stage_note`
  (file fsync), `commit_note` (directory fsync): 2 fsyncs per
  linked file.
- `crates/pkm-vault-fs/src/durable.rs` — `sync_file` /
  `sync_directory_after`, the only sync primitives on this path.
- `crates/pkm-vault-fs/src/note_cache.rs` — `NoteParseCache`, the
  stamp-keyed cache option A would reuse.
- `docs/perf/2026-12-12-large-vault.md` — the earlier rename
  numbers this note supersedes for the isolated apply.
