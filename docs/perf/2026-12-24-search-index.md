# The search index on disk (December 24, 2026)

Goal: a desktop vault of 1,000,000 notes works in less than 2 GB, and a second
start has search complete within 2 s. Before, every start read every note, and
the index, note cache and link graph lived in memory.

## Storage: three options

Measured with records like ours (a card, a scan record and a word list per
note) in a release build on the session container (4 cores, 15 GB, warm disk).

| 1,000,000 notes | Own flat files | SQLite (`rusqlite`, bundled) | redb 5 |
|---|---|---|---|
| Writing it, beyond making the records | 1.3 s | 21.5 s | 19.7 s |
| File | 1,130 MB | 1,270 MB | 2,281 MB |
| Open and read every card | 430 ms | 133 ms | 205 ms |
| 1,000,000 single reads | 226 ms | 1,514 ms | 548 ms |
| Change one note | 0.7 ms | 2.5 ms | 4.2 ms |
| Program size added (stripped) | none | 2.0 MB | 1.1 MB |
| A second window on the same file | to be written | yes | refused |

At 100,000 notes the order is the same; words by their beginning take 18 ms or
less in all three.

**SQLite.** Two windows on one notebook, a kill in the middle of a write and a
full disk are ordinary cases here, and SQLite handles all three. redb locks the
file for one process and takes twice the room. Flat files are the fastest, but
the number leaves out merging, locking and recovery, which we would have to
write and prove. The price is 2 MB in the desktop and Android programs; the web
app and `pkm-mcp` do not contain it (feature `disk-index`).

## How it works

- One file per vault, `index/<vault id>/notes-<n>.db` in the app's own data:
  folder 0700, file 0600, `CACHEDIR.TAG`. A vault named on the command line has
  it in the cache folder. `keep_index` refuses a folder inside the vault.
- In memory: a small card per file (path, title, tags, properties, stamp). On
  disk: the same cards, what Tasks, Flake, backlinks and tags take from a note,
  and for each word the notes that hold it.
- Search and ranking are one code for memory and disk (`Shelf` in
  `pkm-retrieval`), so results and order are the same.
- **Never old text.** Every file is compared by its stamp at each look; a
  passage is read from the file, not from the index. A file written in the
  moment it was read is read again at the next start.
- **Built again without a question** when it is missing, was made by another
  build that reads notes differently (`build.rs` hashes that code), or a
  checksum is wrong. Once a week the whole file is looked through.
- An edited note gets a new row; old rows are swept out in the background.

## Before and after

Core only, `scripts/gen_large_vault.py`, release build, the same container.
`cargo run --release -p pkm-vault-fs --example index_bench -- VAULT INDEX`.
Times are the first and the repeated call; memory is the resident size.

| 10,000 notes | Before | First start | Next start |
|---|---|---|---|
| Search complete | 1.0 s | 0.85 s | **0.02 s** |
| Search, four queries | 20–26 ms | 8–13 ms | 8–19 ms |
| Tasks, 20,160 of them | 280 / 31 ms | 30 / 26 ms | 72 / 40 ms |
| Flake | 283 / 84 ms | 46 / 42 ms | 79 / 40 ms |
| Backlinks | 76 / 49 ms | 31 / 31 ms | 31 / 32 ms |
| Tags | 431 / 47 ms | 31 / 31 ms | 29 / 31 ms |
| A base over all notes | 268 / 84 ms | 91 / 83 ms | 77 / 76 ms |
| Memory at the end, at most | 350 MB | 87 MB | 62 MB |
| Index | – | 9 MB | |

| 100,000 notes | Before | First start | Next start |
|---|---|---|---|
| Search complete | 13.2 s | 11.3 s | **0.15 s** |
| Search "t", all notes | 40 ms | 65 ms | 65 ms |
| Search "note 0012", 64 notes | 8 ms | 16 ms | 17 ms |
| Tasks, 199,780 of them | 2,849 / 350 ms | 453 / 457 ms | 826 / 629 ms |
| Flake | 3,498 / 1,229 ms | 589 / 619 ms | 803 / 517 ms |
| Backlinks | 1,009 / 683 ms | 521 / 516 ms | 463 / 454 ms |
| Tags | 5,373 / 684 ms | 279 / 312 ms | 281 / 278 ms |
| A base over all notes | 2,811 / 1,076 ms | 1,597 / 1,282 ms | 1,071 / 1,014 ms |
| Memory at the end, at most | 1,187 MB | 591 MB | 477 MB |
| Index | – | 84 MB | |

| 1,000,000 notes | Before | First start | Next start |
|---|---|---|---|
| Search complete | 583 s | 125–186 s | **1.4–1.9 s** |
| Search "t", all notes | 0.8–1.4 s | 0.8 s | 0.7 s |
| Search "note 0012", 247 notes | 0.27 s | 0.25–0.34 s | 0.21–0.32 s |
| Tasks (no note has a marked one) | 33.0 / 4.8 s | 0.7 / 0.8 s | 0.6 / 0.6 s |
| Flake | 80.2 / 17.4 s | 11.0 / 11.1 s | 8.7 / 9.0 s |
| Backlinks | not run | 9.3 / 8.8 s | 8.5 / 10.7 s |
| Memory, at most | 7,827 MB | **1,747 MB** | **947 MB** |
| Index | – | 846 MB | |

A walk over the files now and then adds 50 ms at 100,000 and 600 ms at
1,000,000 notes to one search. The first start of 1,000,000 was measured before
the last changes to loading and Tasks; both next starts after the loading one.

- Slower than before with 100,000 notes, all under 0.7 s: a single search (8 to
  25 ms more), and Tasks asked again (0.1 to 0.3 s more).
- In 10,000 notes nothing is slower. Tasks asked again varies between 26 and
  40 ms; three runs in turn gave 30 ms, and 33 ms for the code before.
- The first start still reads every note. Search answers from what is read.

## Not covered

- Not measured: the real app with its window, Android, a disk that was not
  read before, 1,000,000 notes with the search model on.
- Bases, the digest, planning a rename and the passage search of agents still
  hold every note in memory when used, and so does standalone `pkm-mcp`. With
  1,000,000 notes the 2 GB hold for search, Tasks, Flake, backlinks and tags.
- The model's vectors stay in memory while the model is on.
