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

## Changing many notes at once

A property set on many notes of a list, its Undo, the Trash and bringing them
back went one note at a time. Now the core takes 200 in one call.

The Linux release build, driven as a user does, on a synthetic list of notes
in one folder; ext4 on a virtual disk, 4 cores. A flush of that disk takes
about 0.4 ms, which is faster than an ordinary SSD, so the same was measured
with 2 and 5 ms added to each flush (syncs that wait at the same moment share
one, as they do in a disk). "Before" is one run, "after" the median of three.
After every step each note was compared to the byte.

| 10,000 notes | Before | After | Before, +2 ms | After, +2 ms | After, +5 ms |
|---|---|---|---|---|---|
| Set a property | 100.7 s | 2.9 s | 224.1 s | 7.0 s | 14.0 s |
| Undo | 37.0 s | 2.4 s | 141.0 s | 6.9 s | 13.5 s |
| Move to trash | 64 notes in 61 s | 1.4 s | 65 notes in 61 s | 4.8 s | 10.4 s |
| Undo of that | | 1.6 s | | 1.9 s | 2.4 s |

| 1,000 notes | Before | After | Before, +2 ms | After, +2 ms |
|---|---|---|---|---|
| Set a property | 6.3 s | 0.6 s | 17.7 s | 0.8 s |
| Undo | 3.8 s | 0.4 s | 14.1 s | 0.8 s |
| Move to trash | 37.6 s | 0.2 s | 57.4 s | 0.5 s |
| Undo of that | 5.0 s | 0.3 s | 9.9 s | 0.3 s |

The app and its window held at most 673 MB with 10,000 notes, the file cache
included.

### Where the time went

Measured inside every sync, 1,000 notes before the change:

| | Whole | Waiting for the disk | With +2 ms |
|---|---|---|---|
| Set a property | 3.8 s | 0.7 s | 9.3 of 14.2 s |
| Undo | 2.6 s | 0.7 s | 9.1 of 12.6 s |
| Move to trash | 33.0 s | 1.4 s | 16.2 of 47.8 s |

- Each note waited for the disk four times, one after another: its old text, the
  list of versions, the new text, the folder. In the Trash seven times.
- The Trash read the whole vault several times for each note, to find a free
  name and the links that would break. That grows with the square of the
  notes, so 10,000 would have taken hours.
- The rest was a call from the window for each step of each note, and reading
  the templates again for each.

Now the notes of a batch are read and planned on all cores and written by 32
threads, so their syncs share flushes, and each folder is synced once. There
are still three syncs a note; they no longer wait for one another.

### What is kept, and what it costs

- The revision of each note is compared when it is read and again right before it is
  replaced. One that changed meanwhile is planned again on its new text, three
  times at most, and is then named.
- The old text and the new one are on the disk before the note is replaced. If
  the old text cannot be kept, the note is not changed; a single save goes on
  in that case.
- A crash leaves each note old or new. Tested by ending the process in the
  middle of a batch and by syncs that fail; a real power cut was not.
- If the folder cannot be synced after the rename, the note is changed all the
  same. It is counted as done, Undo is offered, and the message says by itself
  that the disk did not confirm it. This holds for the change, its undo, the
  Trash and what comes back from it.
- Two names that are one file on some disks (`Note.md` and `note.md`, or an
  accent written in two ways) are never in one batch, so the second change is
  planned on the first. `Folder//Note.md` is refused.
- Stop ends between two calls, so up to 200 notes later.
- Notes that failed are named, the others are saved. Undo takes back what was
  done, also after a Stop, and what then fails can be tried again. A note that
  changed elsewhere since is named and stays as it is.
- The syncs are the price of the second point: with 5 ms added to each flush
  they are about 11 of the 14 s for 10,000 notes.

Not measured: Android, which has the same core, and a hard disk.

## Everyday tasks in 10,000, 100,000 and 1,000,000 files

The Linux release build with the changes on this page, in a window of 960 × 700,
driven through WebDriver; a time ends when the page shows the result. The vaults
have the shape described at the top (96% notes). 4 cores, 16 GB, files in the
page cache, core and window in a control group of 3,072 MB, in which nothing was
killed. **No search model**, so search goes by words. The median of three runs,
each with a new window; the lowest and highest in brackets where they differ much.

| Task | 10,000 | 100,000 | 1,000,000 |
|---|---|---|---|
| First start: window is there | 1.3 s | 1.4 s | 1.5 s |
| First start: index made, search complete (one run) | 1.5 s | 14 s | 166 s |
| Later start: window is there | 1.4 s | 1.4 s | 1.7 s |
| Later start: search complete | 1.6 s | 1.5 s | 4.2 s |
| Find a note by name | 0.12 s | 0.19 s | 1.2 s (0.2–2.8) |
| Open it | 0.42 s | 0.52 s | 0.54 s |
| Type a word, until it is in the file | 0.39 s | 0.29 s | 0.25 s |
| Search two words | 0.14 s | 0.16 s | 1.6 s (0.7–5.1) |
| Search one common word | 0.11 s | 0.15 s | 1.3 s |
| Open Databases, all notes | 0.24 s | 0.96 s | 8.1 s |
| Jump to another place in it | 0.16 s | 0.20 s | 0.18 s |
| Sort by name | 0.23 s | 0.39 s | 0.58 s |
| Open it again after one note changed | 0.15 s | 0.41 s | 3.2 s |
| Tags with their counts | 0.13 s | 0.21 s | 1.9 s |
| Tasks | 0.32 s | 0.94 s | 3.4 s |
| Flake, whole vault | 0.26 s | 0.62 s | 7.1 s |

| Memory, core and window together | 10,000 | 100,000 | 1,000,000 |
|---|---|---|---|
| Right after a later start | 408 MB | 432 MB | 879 MB |
| Most, during all of the above | 740 MB | 1,076 MB | 2,048 MB |
| Most, while the index is made | 416 MB | 680 MB | 2,033 MB |
| Ten seconds after the last task | 672 MB | 920 MB | 1,552 MB |
| Index on the disk | 17 MB | 95 MB | 861 MB |

Memory is the proportional share (PSS), read about every 0.15 s, so a shorter
peak can be missed. The model needs about 0.4 GB more.

- Up to 100,000 files everything answers within a second. At a million, opening
  and editing a note, and moving and sorting in an open database, stay quick.
- At a million these are slow: Databases and Flake the first time (7 to 8 s),
  and finding or searching, which mostly takes 1 to 3 s and at worst 5.
- With a cold disk the first start and the first reading take longer; that was
  not measured, nor were Android and the web app.

This measuring also found a note that did not appear when it was opened from
Flake: its tab could keep the name of the view. Fixed, with a test.

## Not covered

- Android was not measured; it has the same core. In the web app the rows are
  packed too, but the file list and Tasks are still whole in the page, and a
  question that is being worked on cannot be stopped, only those behind it.
- The real model reads about 280 notes a minute on this machine: a million
  take more than two days. Until it is done, search goes by words.
- In the browser a bulk change still goes one note at a time: about 12 a second
  under load. Several files put in the Trash from Explorer do too, everywhere.
- Memory outside this vault's shape: long notes, or many properties, make the
  rows larger.
