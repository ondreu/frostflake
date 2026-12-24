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

@@TABLE@@

- A single search in 100,000 notes takes longer than before for rare words:
  it looks at the word lists on the disk. In 10,000 notes nothing is slower.
- The first start still reads every note. Search answers from what is read.

## Not covered

- Not measured: the real app with its window, Android, a disk that was not
  read before, 1,000,000 notes with the search model on.
- Bases, the digest, planning a rename and the passage search of agents still
  hold every note in memory when used, and so does standalone `pkm-mcp`. With
  1,000,000 notes the 2 GB hold for search, Tasks, Flake, backlinks and tags.
- The model's vectors stay in memory while the model is on.
