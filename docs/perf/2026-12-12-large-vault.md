# Large-vault performance: 10,000-note synthetic vault (December 12, 2026)

Priority 4 of `plan.md` ("large-vault speed (10,000+ notes)"). All numbers
are release builds through the shared core (`pkm-vault-fs`), measured on
the Bazzite bench desktop (Ryzen 5 5500, 31 GiB) over a generated vault.
Targets used for judging: open < 3 s, search < 200 ms, save < 50 ms,
rename < 2 s.

## How to reproduce

```sh
# Deterministic vault (seeded; same arguments, same bytes):
scripts/gen_large_vault.py /path/to/vault --notes 10000 --seed 42

# Benchmark (one process; mutates the vault at the end, so copy it first):
cargo build --release --example large_vault_bench -p pkm-vault-fs
target/release/examples/large_vault_bench /path/to/vault-copy
```

The generator writes 10,000 Markdown notes in nested folders (frontmatter
properties, tags, wikilinks including some to missing notes, checkbox
tasks with due dates), 2 `.base` files, and 200 small attachments. The
first 500 notes link to note 0, so note 0 is the heavily linked hub the
backlink and rename measurements use.

## Measurements (before → after)

| Operation | Target | Before | After | Notes |
|---|---|---|---|---|
| Cold open (open + list) | < 3 s | 14 ms | 14 ms | `Vault::open` is lazy; listing discovers the vault |
| Warm open | < 3 s | 13 ms | 12 ms | second handle, same listing |
| Search, cold (first query) | < 200 ms | 1,050 ms | 1,274 ms | builds candidates + BM25 terms; noisy, same order |
| Search, warm (2nd/3rd query) | < 200 ms | 560 / 534 ms | 161 / 164 ms | **the fix** (below) |
| Search, repeat (same query) | < 200 ms | 526 ms | 163 ms | **the fix**; now under target |
| Backlinks of hub (503) | — | 367 ms | 408 ms | unchanged (noise); see follow-ups |
| Tasks query (open, whole vault) | — | 409 ms | 486 ms | unchanged (noise); see follow-ups |
| Bases view (whole vault) | — | 502 ms | 614 ms | unchanged (noise); see follow-ups |
| Single-note save | < 50 ms | 11 ms | 11 ms | revision-checked staged write, fsynced |
| Rename preview (hub, 503 links) | part of < 2 s | 447 ms | 609 ms | full-vault plan scan; see follow-ups |
| Rename apply (hub) | < 2 s | 1,957 ms | 2,263 ms | borderline; see follow-ups |
| Peak RSS (whole run) | — | 207 MiB | 250 MiB | candidate cache holds sources + chunks |

The single worst result against its target was the repeat search:
526 ms against a 200 ms target (2.6× over), paid on every search after
the first in a long-lived client (desktop, MCP). Open, save, and (just)
rename met their targets.

## What was wrong and what changed

`Vault::criteria_candidates` rebuilt the search candidates from scratch
for every query: it walked the whole vault, re-read every note from
disk, and re-parsed it (including the syntax-tree parse inside
`parse_note`) — only BM25 term counts were cached. The candidate cache
was also thrown away between searches, so the cost was paid repeatedly.

The fix adds a per-note candidate cache (`CandidateCache` in
`crates/pkm-vault-fs/src/search.rs`), following the existing tag-cache
pattern: each note's criteria-independent search data (passages with
chunk text and keys, revision, meta, tags, source) is cached by path
under the file's `Stamp` (size, mtime, inode, ctime — the same stamp the
tag tree and sync replica already use). A repeat search over an unchanged
vault now only walks the tree, validates stamps, applies the per-query
criteria (tags, folder, properties), and re-scores BM25 from cached
terms. A note that changed (externally or through the vault) has a
different stamp and is re-read; a note changed while being read is kept
under `Stamp::NEVER` and never served stale; deleted notes are evicted
once the cache outgrows twice the live set, like the tag cache. No
format or protocol change; the cache is derived data shared between
views of a vault, exactly like the term cache.

Effect at 10,000 notes: repeat search 526 ms → 163 ms (under the
200 ms target). The remaining ~160 ms is tree walking, stamp checks,
candidate re-materialization (chunk clones), BM25 scoring over all
documents, and hit/citation building — see follow-ups.

Profiling note: no `perf` or `cargo-flamegraph` was available on the
bench desktop, so the rename split was measured with temporary
env-gated timing instrumentation (removed after): of the ~1.96 s rename,
~1.51 s was the 503 per-note link-update writes (stage fsync + rename +
directory fsync each — durability by design) and ~450 ms was re-planning
(a second full-vault scan in `apply_batch`'s prepare step). The search
split was established by code inspection: the only per-query full-vault
work was reading/parsing every note.

## Guard

`crates/pkm-vault-fs/tests/large_vault_search.rs` builds a deterministic
2,000-note vault in a tempdir and checks:

- the marker note is found by a cold search;
- a repeat search over the unchanged vault takes at most a quarter of
  the cold search (bench desktop, release: cold 122 ms, cached repeat
  10 ms, uncached repeat 54 ms against a 155 ms cold — so the assert
  fails when the repeat path regresses ~3× or more, independent of CI
  hardware speed), plus a generous 5 s backstop;
- an external edit between searches is seen by the next search (new word
  matches, edited-away word does not);
- a deleted note stops matching.

Mutation-checked: with the cache lookup disabled, the test fails
("repeat search over 2000 unchanged notes took 52 ms against a 122 ms
cold search"); restored, it passes in release (0.3 s) and debug (1.1 s).

## Follow-up (same day): shared parse cache for backlinks, tasks and Bases

The three remaining whole-vault scans from follow-up 2 above now read
through a stamp-keyed per-note parse cache (`NoteParseCache` in
`crates/pkm-vault-fs/src/note_cache.rs`), following the same pattern as
the search candidate cache: each note's source, revision, tags, links and
task lines are cached by path under the file `Stamp` (size, mtime, inode,
ctime). A note changed while being read is stored under `Stamp::NEVER`;
deleted and renamed notes are evicted (a rename is a new path). Backlinks
(`note_info.rs`), the tasks query (`tasks.rs`) and Bases views
(`bases.rs`; notes only — other files still contribute file facts, read
live) read through it. One cache is shared between views of a vault, so
whichever scan runs first warms the others.

Re-measured on the same generated 10,000-note vault (release, bench
desktop; the bench now calls each scan twice — the first call above is
the pre-fix shape, the repeat is the cached shape):

| Operation | Before (every call) | After, first call | After, repeat |
|---|---|---|---|
| Backlinks of hub (503) | 387 ms | 608 ms | **49 ms** |
| Tasks query (open, whole vault) | 434 ms | 47 ms | **46 ms** |
| Bases view (whole vault) | 520 ms | 447 ms | 437 ms |

The first-call backlinks number is higher than the old every-call number
because it also parses links and tasks for the cache; every later call
in the same client is ~50 ms (the remaining cost is walking the tree,
validating stamps, and resolving links). Tasks measured right after
backlinks is already warm (47 ms) — the caches are shared. Bases barely
improves: the view still clones every note's full text into `NoteInput`
and runs the evaluator, and that evaluator cost (~440 ms at 10,000 notes)
is now the floor; cutting it needs the evaluator to read from cached
arcs instead of owned strings. Peak RSS for the bench process rose from
250 MiB to 281 MiB (the parse cache holds sources that the candidate
cache also holds).

Guard: `crates/pkm-vault-fs/tests/large_vault_scans.rs` builds a
deterministic 2,000-note vault in a tempdir and checks, per scan, that
the best of two repeats takes at most a quarter of a fresh-vault cold
call (Bases: a half — its repeat floor is the evaluator, measured on the
windows runner at ~0.47 s against a ~1.08 s cold), an external edit, a
delete and a rename between calls are seen, and cached results equal a
fresh vault's. Each scan's cold call uses a fresh `Vault`, so an earlier
scan cannot warm it. Mutation-checked: forcing the cache lookup to miss
fails the guard ("repeat backlinks 36 ms > cold/4 82 ms"); restored, it
passes in release on the bench desktop (0.54 s).

## Other slow paths (follow-ups, not fixed here)

These met no stated target on a 10,000-note vault and are listed for
later work, smallest first:

1. **Cold search ~1.0–1.3 s.** The first search still reads and parses
   every note. A persistent on-disk candidate index (or parallel
   parsing) would cut it; the in-memory cache now makes it a one-time
   cost per client.
2. **Backlinks, tasks, Bases view.** Fixed by the shared parse cache
   (see the follow-up section above): repeat backlinks/tasks at 10,000
   notes fell from ~390/~430 ms to ~50/~46 ms. Bases still pays its
   evaluator (~440 ms); the remaining work there is feeding the
   evaluator from cached arcs instead of cloning every note's text.
3. **Rename ~2.0–2.3 s end to end** (503 linked notes). Preview plans by
   scanning the whole vault (~450–610 ms); apply re-plans (~450 ms) and
   then writes 503 notes one fsynced staged write at a time (~1.5 s).
   Options: reuse the preview's plan (the batch protocol currently
   re-plans to detect changes — a cheaper change check would help),
   and batch the directory syncs for the link-update writes (the
   per-note file+directory fsyncs are the durability contract and
   should not be weakened casually).
4. **Candidate re-materialization per search.** Even cached, every
   search clones every chunk string into fresh `Candidate`s. Storing
   `Arc<str>` chunks in the cache would remove that allocation pass.
5. **Peak RSS 250 MiB** for the bench process (candidate cache holds
   every note's source and chunks alongside the term cache). Fine for
   a desktop, worth watching for the web/WASM host.

## Files

- `scripts/gen_large_vault.py` — seeded synthetic-vault generator.
- `crates/pkm-vault-fs/examples/large_vault_bench.rs` — benchmark harness.
- `crates/pkm-vault-fs/src/search.rs` — the candidate-cache fix.
- `crates/pkm-vault-fs/src/note_cache.rs` — the shared parse cache.
- `crates/pkm-vault-fs/tests/large_vault_search.rs` — CI guard (search).
- `crates/pkm-vault-fs/tests/large_vault_scans.rs` — CI guard (scans).
- `docs/perf/2026-12-12-large-vault.md` — this document.
