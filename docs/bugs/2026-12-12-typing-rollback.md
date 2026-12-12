# TYP-01 — fast Enter bursts rolled the editor back

Branch: `iris/typing-rollback` (from `origin/main` `f583875c0f`). Only
synthetic notes were used; no user vault was touched. All heavy runs were
GitHub Actions jobs; nothing was built on the NAS and no local Bazzite job
was launched.

## Report

Desktop AppImage, V9 rich editor, nightly `680828f`: "when writing quickly,
like few letters - enter - few letters - enter, after a bit it gets rolled
back so few lines disappear".

## Reproduction

Two harnesses, both wired into the normal gates:

- `scripts/web_drafts.mjs` — `typingBurst`: an empty synthetic note, 24
  `lineNN` lines, 5–30 ms per key, Enter between lines; asserts every line
  in `.preview` and in the stored bytes after settling, then reloads,
  reopens and asserts again. Called for OPFS, IndexedDB and a 4x CPU-throttled
  IndexedDB pass from `scripts/web_checks.sh`.
- `scripts/desktop_window.mjs` — the same 24 lines typed through the native
  window/WebDriver harness, then editor and on-disk assertions after 5 s and
  after a window restart. Called from `scripts/desktop_checks.sh`.

RED evidence: `check.yml` run **49023715391**, head
`a2138bc256f671856bc541e7d5d9152dce6b2732` (test-only commit, pushed before
the fix): `web` and `desktop` both failed with
`AssertionError: editor lost line01 after settling`; `check`, `windows`,
`docker`, `supply-chain` green. A later diagnostic run (**49029107301**, head
`67698eb8ed`) sampled the state every 500 ms:

```
t=500ms   editorLines=24/24 diskLines=0/24 status=Note loaded.
t=1000ms  editorLines=1/24  diskLines=24/24 status=Saved.
t=5000ms  editorLines=1/24  diskLines=24/24 status=Saved.
```

So the autosave wrote every line correctly; the editor alone was rolled back.

## Root cause

`rich-editor.tsx` `capture()` joins consecutive Enter-separated pending
paragraphs (same anchor) into ONE append, with `extraEntries` for the later
paragraphs. Consecutive lines parse as a single paragraph, so
`matchSavedPending()` matched the merged 24-line text to that one saved unit
and rebased the head entry's `baseText` to all 24 lines. The head Tiptap node
itself still contained only its first line (`line00`). `sync()` then treated
`text !== baseText` as a live edit, kept that stale node and marked the saved
unit absorbed; the 23 extra pending entries had been discarded after the
match. Result: the file held all lines, the editor showed only `line00`, and
a later save would have written the rolled-back document.

## Fix

`packages/ui/src/rich-editor.tsx`:

- `SyncOptions` gains a `rebased` set, passed from the save path.
- `sync()` does not keep a rebased node whose text is a strict prefix of its
  new `baseText`; that node is the stale head of a merged pending block and
  is rebuilt from the saved bytes. Text extending beyond the saved prefix is
  a real edit typed during the save and stays dirty.
- A caret that was in one of the merged pending paragraphs is placed at the
  end of the just-written text instead of being stranded in the rebuilt head.

## Green evidence

Run **49030095383**, head `ab93d4f4c8`, confirmed the fix with
`TYP-01 t=1000..5000ms: editorLines=24/24 diskLines=24/24` in OPFS and
IndexedDB; that run's `web` job then failed on a harness-only typo (the
`--burst-only` flag was declared in camelCase), fixed in `3e8660ed744`.

The final all-six-jobs green `check.yml` run and its head SHA are given in
the task report; no commit follows that gate. The final tip includes the
fix, both failing-first tests, the harness wiring and this documentation.
