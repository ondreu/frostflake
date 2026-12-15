# Conflict resolver, kept simple

Status: approved by the user on December 14. Scope: "conflict resolver, kept simple" in
[plan.md](../../../plan.md). Background: [Plainva comparison](../plainva-comparison.md)
section 2 ("Conflict resolver that preserves the working copy") and brief 5 in section 1.
This copies the *behaviour and wording*, not Plainva's `.CONFLICT` sidecar convention.

## Intent

A pending conflict must never cost the user a keystroke. While two devices disagree about one
note, the user keeps writing in the note as usual. The note on disk is the working copy; a
small record held by the host (outside the vault, never a sidecar file) names the revision those
edits produced. Whatever exit the user chooses later, that revision is one of the inputs, so no
choice can overwrite work typed while the banner was up.

## What the user sees

- While a conflict pends for the open note, a banner above it says exactly: "This note has a
  conflict. Your edits are kept safe." with a **Review** button. Later keeps the banner up.
- Review opens one comparison: **base**, **mine** (the working copy, including edits made while
  the banner was up) and **theirs**. Three columns on desktop and narrow desktop; tabs on a
  phone (412x915 and 360x800). Both Glacier themes, English i18n keys with English defaults,
  keyboard and touch reachable.
- Four exits, each one revision-checked core write (or no note write where none is needed),
  snapshotted before it happens and undoable through the existing version/undo path:
  - **Adopt** — choose mine, theirs, or the merged result. The merged result is the existing
    core three-way merge, offered only when it is clean.
  - **Keep both** — theirs becomes a separate note with a clearly named title next to the
    original; mine stays at the original path.
  - **Discard** — theirs goes to local history only; mine stays at the path.
  - **Later** — nothing is written; the conflict stays pending and the banner stays.

Every side is already in local history: the merged [safety net](../safety-net.md) snapshot
store records replaced bytes outside the vault, and sync keeps both conflict heads. No new
vault file is written for any exit.

## Where it lives

The pure decision logic is shared TypeScript (`packages/ui/src/conflict-exits.ts`), so web,
desktop and Android use one set of rules and `node --test` can prove them without a browser.
It consumes existing primitives: `wholeNotePatches` for the single revision-checked write, the
existing core `mergeNotes` for the merged result, `listPendingConflicts` /
`resolvePendingConflict` for the durable record, and the existing snapshot + undo facilities.
The banner and comparison live in shared UI (`conflict-banner.tsx`, `pending-conflicts.tsx`),
so the desktop, web, Android (desktop code) and Tauri hosts all get the same flow. The browser
working-copy record is in IndexedDB/localStorage, not OPFS vault storage. No new WASM export:
`pkm_web.wasm` keeps its exact bytes and Brotli size.

MCP is propose-only: a read-only call returns the exact plan (bytes, target path, expected
revision) for an exit; applying it needs write access and an explicit user confirmation.

## Non-goals

No `.CONFLICT` sidecars, no change to sync transport or crypto, no new merge algorithm, no
automatic resolution, no change to the existing legacy conflict-copy flow, and no removal of
an existing capability. Binary conflicts keep their current preview-only comparison and can
still use every exit; "merged" is offered only for text with a clean merge.

## Evidence

Failing-first tests in `packages/ui/tests/conflict-exits.test.ts` pin exact bytes for all four
exits, undo restoration, and a working copy that survives Later and is adopted afterwards. A
web journey (`scripts/web_conflict_resolver.mjs`) uses two devices on OPFS and IndexedDB, types
in the banner state and resolves each way; `scripts/desktop_window.mjs` gains a step. README,
PARITY and `docs/verification.md` are updated with the honest results.
