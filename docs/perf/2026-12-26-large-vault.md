# A vault of a million files (December 26, 2026)

Goal: core and window together stay under 3 GB while a database is opened,
sorted and scrolled in a vault of 1,000,000 files. Before, the kernel killed
the core of the Linux app at 6.5 GB plus swap, 19 minutes after its start.

**The vault.** 1,000 folders of 1,000 files: 960,000 notes of 1.5 KB with a
title, two of six tags, a link, tasks and a table; 20,000 pictures, 10,000 PDFs,
10,000 txt, json and canvas files; no base. Synthetic. A session container with
4 cores and 16 GB, release builds, files in the page cache.

## What the core held

`core_memory VAULT INDEX SECONDS` (an example of `pkm-vault-fs`). Resident
memory after the step, and the highest during it. Before: `main` of
December 25, with 14.5 GB allowed. After: a control group with **3,072 MB**,
in which nothing was killed.

| Step | Before | After |
|---|---|---|
| Start, index there | 326 / 397 MB | 327 / 397 MB |
| Databases, all notes | 14.4 s, 2,634 / 3,070 MB | 5.6 s, 595 / 669 MB |
| The same again | 14.5 s, 2,875 / 3,104 MB | 2.4 s, 595 MB |
| Four at once | 68 s, 4,537 / **12,770 MB** | 4.8 s, 595 MB |
| To the window, one answer | 112 MB | 26 KB |
| The search model reads | 4,582 MB after 15,247 notes | 961 / 1,066 MB after all 960,000 |
| Everything together | 15.4 s, 4,902 / 5,149 MB | 5.5 s, 1,268 / 1,349 MB |

The model here is a stand-in without a cost of its own, with vectors of the
real size. Three things held the memory: every row of a base with every cell,
once for each question that ran; those rows as JSON; and the model's vectors.

## The real app

`scripts/desktop_large_vault.mjs` uses the Linux app through WebDriver: core
and all processes of the window in one control group of **3,072 MB**, with the
real search model reading notes meanwhile. Second start.

| Step | Time | Core | Window | Both, at most |
|---|---|---|---|---|
| Window is there | 1.8 s | 1,184 MB | 185 MB | 1,478 MB |
| Search complete | 4.5 s | 1,495 MB | 181 MB | 1,676 MB |
| Databases, 960,000 notes | 11.8 s | 1,886 MB | 234 MB | 2,175 MB |
| 40 places from first to last | 9.3 s | 1,881 MB | 297 MB | 2,240 MB |
| Sort by name, Z to A | 1.1 s | 1,879 MB | 284 MB | 2,160 MB |
| Find in the view | 4.4 s | 1,743 MB | 361 MB | **2,248 MB** |
| Search all notes | 2.4 s | 1,759 MB | 262 MB | 2,127 MB |
| Tasks | 4.1 s | 1,755 MB | 322 MB | 2,131 MB |
| Flake | 3.1 s | 1,750 MB | 329 MB | 2,163 MB |

The first start, which makes the index, took 201 s and at most 1,959 MB; the
Flake after it 2,356 MB. The model needs about 0.4 GB for itself.

Twenty minutes more, Databases opened again each minute while the model went on
reading (687 to 5,782 notes): the core between 1,316 and 1,518 MB, 1,347 MB at
the end, both at most 2,222 MB. It does not grow. (A second, small copy of the
app ran beside it for about two of the first six minutes and is in their
numbers.)

### Notes opened quickly one after another

The measurements above open few notes, and missed this: a longer run (find and
open three notes, search, Databases, sort, Tags) was killed at 3,072 MB. The side
panel asks for the links around each note, for which the core lists all notes. A
question nobody waited for any more went on, and five ran at once. Now they are
answered one after another, and one that is left ends.

| 1M files | Before | After |
|---|---|---|
| Core after four notes were opened | 2,007–2,122 MB | 1,257 MB |
| The longer run, with the Flake | killed at 3,072 MB | both at most 1,927 MB |

## How

- The core keeps the rows of the bases packed and shared, about 280 bytes a
  note, and gives an answer a number. The window asks for rows by their place, a hundred
  at a time, and drops those far away. Filter, sort, groups, sums and finding
  are in the core.
- An answer stops when a newer question replaces it. After a change only the
  notes that changed are read. Up to 20,000 files (5,000 in a browser)
  each question looks at all of them for changes. Above that, where a look takes
  long, it believes the window about what it wrote itself, and an open view looks
  for what others changed 15 seconds later.
- Who needed only a count, or to know whether a path is there, asks that.
- The model's vectors are in a file beside the index, a byte for each number
  in place of four: about 4.3 GB for this vault once all is read. Memory holds
  only where each one is.
- Tasks and task queries give 20,000 at most, and the counts of all.
- In more than 20,000 files similar notes are found by one pass over the
  vectors, and similar pairs are looked for among the 5,000 notes with the
  most links.

## Not covered

- Android was not measured; it has the same core. In the web app the rows are
  packed too, but the file list and Tasks are still whole in the page, and a
  question that is being worked on cannot be stopped, only those behind it.
- The real model reads about 280 notes a minute on this machine: a million
  take more than two days. Until it is done, search goes by words.
- A bulk change writes and keeps a version of each note: about 12 a second in
  the browser under load. Nobody should change 960,000 at once.
- Memory outside this vault's shape: long notes, or many properties, make the
  rows larger.
