import { Notice } from "./notice";
import { objectFileTitle } from "./object-shell-model.ts";
import { bytesOf, copying } from "./file-upload";
import { FileIcon } from "./file-icon";
import { unansweredDraftKey } from "./draft-store";
import { lazy, Suspense, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import "./explorer-conventional.css";
import { errorMessage, type FolderAction, type FolderEntry, type FolderPlan, type FolderReceipt, type NoteHost,
  type NoteDraft, type ObjectType, type Snapshot, type VaultTag, type VaultTags } from "./host";
import { createPortal } from "react-dom";
import { t } from "./i18n";
import { OpenTag } from "./open-tag";
import { SideSection } from "./side-section";
import { Icon, iconFor } from "./icons";
import { movedStatus } from "./task-actions.ts";
import { drawingName, withDrawingDeleted, withDrawingSaved, withFolderSaved } from "./drawing-model";
import { planNewFolder, movedCopy, folderErrorSentence, placeholderTitle } from "./display-copy";
import { knownNoteCount, explorerUndoLabel, failedListing, nextListing, retryBrowserCall, movePath, nextSelection,
  parentFolder, renameTitle, targetFolder, folderAction, folderApplyDecision, folderBlockMessage, folderCollisionMessage,
  folderConfirmText, folderDropTarget, folderMovePath, folderNoteCount, folderRenamePath,
  folderUndoCall, folderWriteAvailable, undoAfterWrite, type ListingState, type ExplorerUndo,
  type ExplorerRow, type ExplorerSelection, type FolderOp, type FolderPlanView } from "./explorer-model.ts";
import { foldersOf, groupMessage, groupMoves, groupUndo, groupUndoLabel, NONE, pickedWith, pickRange, togglePick, topMost, type Picked } from "./explorer-pick.ts";
import { movesAsNote, type ExplorerMenuCaps } from "./context-menu-model.ts";
import { carryCount, ExplorerInlineRow, FolderConfirmDialog, MoveToDialog, PickedBar, NewFromTemplateDialog, NewMenu, useExplorerTouchDrag } from "./explorer-controls";
import type { NotebookKind } from "./host";
import { isArtifactPath, panelModes, resolvePanelMode, type FileKind, type PanelMode } from "./object-shell-model.ts";
import { findPaths, foldersOfVault, MOST, numbered, pathsOf, pathsThere } from "./vault-paths.ts";

// Objects (object notebooks) and Databases (folder notebooks) load on demand.
const NewBaseDialog = lazy(() => import("./base-new").then((module) => ({ default: module.NewBaseDialog })));
const ObjectsPanel = lazy(() => import("./object-shell").then((module) => ({ default: module.ObjectsPanel })));
const DatabasesList = lazy(() => import("./object-shell").then((module) => ({ default: module.DatabasesList })));

// The file explorer: the vault's folders and notes as a tree, loaded one
// folder at a time. Which folders are open is kept on this device.

type Listing = ListingState<FolderEntry>;

/** A file after its move; one that is no text, such as a picture, has only its path. */
type MovedFile = Snapshot | { path: string };

// A listing that survived a successful load is kept per host for the lifetime
// of the page. Switching files -> objects -> files remounts Explorer; without
// this cache the remount starts from an empty tree and one racing refresh can
// make every note disappear.
const lastGoodListings = new WeakMap<NoteHost, Map<string, Listing>>();

const OPEN_KEY = "pkm-explorer-open";

function loadOpen(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(OPEN_KEY) ?? "[]")); } catch { return new Set(); }
}

function ancestors(path: string): string[] {
  const parts = path.split("/").slice(0, -1);
  return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
}

/** Where a tree row starts, and the room a folder's arrow takes: a file has
 *  none, so its icon stands under the icons of the folders beside it. */
const rowInset = (depth: number, more = 0) => `calc(var(--row-pad) + ${depth * 14 + more}px)`;
const TWIST = 21;

export function Explorer({ host, current, open, openBeside, refresh = 0, disabled, canWrite = true, newDrawing, newRecording, slot,
  onImported, onInlineProblem, onDeleted, onMoved, onUndoChange, undoLabel }: {
  /** Where the New control goes; null until that place exists, undefined for its own row. */
  slot?: HTMLElement | null;
  host: NoteHost;
  current?: string;
  open: (path: string) => void;
  openBeside?: (path: string) => void;
  /** Changes when files may have been added, moved, or removed. */
  refresh?: number;
  disabled?: boolean;
  /** Editing rights, independent of read-only navigation. */
  canWrite?: boolean;
  /** Creates a drawing in a folder ("" is the root); shown only when the app can write drawings. */
  newDrawing?: (folder: string) => void;
  newRecording?: () => void;
  /** Files were imported by a drop: the shell refreshes the tree and says so. */
  onImported?: (path: string) => void;
  /** An inline row owns its own error; the shell clears its status line. */
  onInlineProblem?: () => void;
  /** A file was moved to the trash from a row: the shell says so and
   * refreshes (closing an open tab for it). */
  onDeleted?: (path: string, trashPath?: string) => void;
  /** A note was moved or renamed in the tree: retarget open tabs. */
  onMoved?: (moved: MovedFile, from: string) => void;
  /** The panel owns Undo, so Ctrl+Z and the menu work wherever focus is. */
  onUndoChange?: (undo: ExplorerUndo | null) => void;
  /** Named Undo shown in the Explorer's context menu; empty means no action. */
  undoLabel?: string;
}) {
  const [listings, setListings] = useState<Map<string, Listing>>(() => new Map(lastGoodListings.get(host) ?? []));
  const [expanded, setExpanded] = useState<Set<string>>(loadOpen);
  const [selection, setSelection] = useState<ExplorerSelection>(null);
  /** The rows Ctrl, Shift and Ctrl+A picked; a plain click leaves none. */
  const [picked, setPicked] = useState<Picked>(NONE);
  /** Touch: every tap picks a row, until the bar is closed. */
  const [picking, setPicking] = useState(false);
  const [moving, setMoving] = useState<{ paths: string[]; folders: string[] } | null>(null);
  const [groupConfirm, setGroupConfirm] = useState<{ paths: string[]; text: string } | null>(null);
  const tree = useRef<HTMLElement>(null);
  const [inline, setInline] = useState<{ kind: "folder" | "rename" | "folder-rename"; parent: string; path: string; value: string } | null>(null);
  const [inlineProblem, setInlineProblem] = useState("");
  const [making, setMaking] = useState(false);
  const [folderConfirm, setFolderConfirm] = useState<{ plan: FolderPlan; op: FolderOp; held: Map<string, NoteDraft>; problem: string } | null>(null);
  const [templateFolder, setTemplateFolder] = useState<string | null>(null);
  const [newBaseIn, setNewBaseIn] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropFolder, setDropFolder] = useState<string | null>(null);
  const [touchGhost, setTouchGhost] = useState<{ path: string; label: string; x: number; y: number } | null>(null);
  const dragCancelled = useRef(false);
  const draggingRef = useRef<string | null>(null);
  const hoverTimer = useRef<number | null>(null);
  const suppressClickUntil = useRef(0);
  const folderInput = useRef<HTMLInputElement | null>(null);
  const editable = canWrite && !disabled;
  const hasFolderWrite = folderWriteAvailable(editable, host);

  /** What the pointer carries: the row's name, or how many go with it. */
  function carried(path: string): string {
    const count = pickedWith(picked, path).length;
    return count > 1 ? t("explorer.pickedCount", "{count} selected", { count }) : rowLabel(path);
  }

  function rowLabel(path: string): string {
    return [...listings.values()].flatMap((listing) => listing.entries)
      .find((entry) => entry.path === path)?.name ?? path.split("/").pop() ?? path;
  }

  const pickNone = () => { setPicked(NONE); setPicking(false); };
  /** What is picked and still there: a row that went elsewhere is no part of it. */
  useEffect(() => {
    setPicked((now) => {
      if (!now.paths.length) return now;
      const known = new Set([...listings.values()].flatMap((listing) => listing.entries).map((entry) => entry.path));
      const paths = now.paths.filter((path) => known.has(path));
      return paths.length === now.paths.length ? now : { ...now, paths };
    });
  }, [listings]);

  // Touch drag reuses the mouse move path below; the gesture itself decides
  // hold, scroll, drag, drop and the long-press menu (never both).
  const touch = useExplorerTouchDrag({
    onHold: (path, x, y) => {
      suppressClickUntil.current = Date.now() + 800;
      setTouchGhost({ path, label: carried(path), x, y });
    },
    onStart: (path) => {
      dragCancelled.current = false;
      draggingRef.current = path;
      setDragging(path);
    },
    onMove: (x, y, target) => {
      setTouchGhost((ghost) => ghost ? { ...ghost, x, y } : null);
      setDropFolder(target);
    },
    onEnd: (path, target) => {
      clearDrag();
      setTouchGhost(null);
      if (target !== null) void moveRow(path, target);
    },
    onCancel: () => { clearDrag(); setTouchGhost(null); },
    onMenu: (path, x, y) => {
      const row = document.querySelector<HTMLElement>(`[data-explorer-note="${CSS.escape(path)}"], [data-explorer-folder="${CSS.escape(path)}"]`);
      row?.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true, cancelable: true, clientX: x, clientY: y,
      }));
    },
  });

  const load = useCallback(async (folder: string, cursor?: string | null) => {
    let page: Awaited<ReturnType<NoteHost["listFolder"]>>;
    try {
      // A transient OPFS lock/handle conflict must not decide what the user
      // sees. Only named browser conflicts are retried, with a hard bound.
      page = await retryBrowserCall(() => host.listFolder(folder, cursor), {
        attempts: 3, baseMs: 120, maxMs: 400,
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      });
    } catch (error) {
      setListings((all) => {
        const cached = lastGoodListings.get(host)?.get(folder);
        const previous = all.get(folder) ?? (cursor ? undefined : cached);
        const failed = failedListing(previous, error, "host.listFolder");
        const next = new Map(all).set(folder, failed);
        // Never cache a failure: the last good tree stays available to the
        // next mount and to the retry button.
        if (previous?.entries.length) {
          const good: Map<string, Listing> = new Map(all);
          good.set(folder, { entries: previous.entries, next: previous.next });
          lastGoodListings.set(host, good);
        }
        return next;
      });
      return;
    }
    setListings((all: Map<string, Listing>) => {
      const next = new Map(all).set(folder, nextListing(all.get(folder),
        { entries: page.entries, next: page.next_cursor }, cursor));
      const good: Map<string, Listing> = new Map(next);
      const listing = next.get(folder)!;
      good.set(folder, { entries: listing.entries, next: listing.next });
      lastGoodListings.set(host, good);
      return next;
    });
  }, [host]);

  // The root and every open folder, again whenever files may have changed.
  useEffect(() => {
    void load("");
    for (const folder of expanded) void load(folder);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, refresh]);

  // Show where the open note is.
  useEffect(() => {
    if (!current) return;
    const missing = ancestors(current).filter((folder) => !expanded.has(folder));
    if (!missing.length) return;
    setExpanded((all) => new Set([...all, ...missing]));
    for (const folder of missing) void load(folder);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current]);

  useEffect(() => {
    try { localStorage.setItem(OPEN_KEY, JSON.stringify([...expanded])); } catch { /* not kept */ }
  }, [expanded]);

  useEffect(() => () => {
    if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current);
  }, []);

  function toggle(folder: string) {
    const next = new Set(expanded);
    if (next.has(folder)) next.delete(folder);
    else {
      next.add(folder);
      if (!listings.has(folder)) void load(folder);
    }
    setExpanded(next);
  }

  /** Visible rows in tree order, so arrows never land on a hidden child. */
  function visibleRows(): ExplorerRow[] {
    const rows: ExplorerRow[] = [];
    const walk = (folder: string) => {
      for (const entry of listings.get(folder)?.entries ?? []) {
        rows.push({ path: entry.path, kind: entry.kind === "folder" ? "folder" : "note" });
        if (entry.kind === "folder" && expanded.has(entry.path)) walk(entry.path);
      }
    };
    walk("");
    return rows;
  }

  /** Imports a chosen folder's files, keeping its shape; the core plans the
   * paths and nothing is overwritten. Called with the folder's files as
   * `[path, bytes]` (the web picker) or through `importFolderPath` below. */
  async function importChosen(files: File[]) {
    if (!files.length || !host.importFolder || !editable) return;
    const list: [string, Uint8Array][] = [], long: [string, File][] = [], hidden: [string, string][] = [];
    for (const file of files) {
      const relative = (file as File & { webkitRelativePath?: string }).webkitRelativePath
        || file.name;
      const bytes = await bytesOf(file);
      if (!(bytes instanceof Blob)) list.push([relative, bytes]);
      else if (relative.split("/").some((part) => part.startsWith("."))) hidden.push([relative, "hidden"]);
      else long.push([relative, file]);
    }
    try {
      const report = await host.importFolder(list);
      report.skipped.push(...hidden);
      // One too long for memory is copied by itself, into the same folder.
      for (const [relative, file] of long) {
        onImported?.(copying(file));
        try {
          const { path } = await host.importAttachment!({ bytes: file, name: file.name, folder: relative.split("/").slice(0, -1).join("/") });
          report.copied.push(path);
        } catch {
          report.skipped.push([relative, "failed"]);
        }
      }
      const skipped = report.skipped.length;
      onImported?.(t("files.folderImported", "Imported {copied} files from the folder.", {
        copied: report.copied.length,
      }) + (skipped
        ? ` ${t("files.folderSkipped", "Skipped {count}: {names}.", {
            count: skipped,
            names: report.skipped.map(([path]) => path).join(", "),
          })}`
        : ""));
      void load("");
    } catch (error) {
      onImported?.(errorMessage(error));
    }
  }

  /** A file dropped on the explorer: import it into `folder`, or move an
   *  Explorer row there through the host's revision-checked move. */
  async function dropFiles(event: React.DragEvent, folder: string) {
    const files = Array.from(event.dataTransfer?.files ?? []);
    const internal = event.dataTransfer?.getData("application/x-frostflake-path") ?? "";
    if (!files.length && !internal) {
      const uriList = event.dataTransfer?.getData("text/uri-list") ?? "";
      const link = uriList.split(/\r?\n/).map((line: string) => line.trim())
        .find((line: string) => line && !line.startsWith("#"))
        ?? (event.dataTransfer?.getData("text/plain") ?? "").trim();
      if (link) {
        event.preventDefault();
        onImported?.(t("files.linkNotImported", "Links are not imported. Open the link and save the file, then drop it here."));
      }
      return;
    }
    event.preventDefault();
    if (dragCancelled.current) { clearDrag(); return; }
    if (files.length) {
      const importer = host.importAttachment;
      if (!importer || !editable) return;
      for (const file of files) {
        try {
          if (copying(file)) onImported?.(copying(file));
          const bytes = await bytesOf(file);
          const imported = await importer({ bytes, name: file.name, folder });
          onImported?.(t("files.importedTo", "Imported {path} to {folder}.", {
            path: imported.path,
            folder: folder === "" ? t("files.vaultRoot", "the vault root") : folder,
          }));
          void load(folder);
        } catch (error) {
          onImported?.(errorMessage(error));
        }
      }
      return;
    }
    void moveRow(internal, folder);
    clearDrag();
  }

  function clearDrag() {
    if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
    draggingRef.current = null;
    setDragging(null);
    setDropFolder(null);
    dragCancelled.current = false;
  }

  function dragOver(event: React.DragEvent, folder: string) {
    if (event.dataTransfer?.files?.length || !draggingRef.current || !editable) return;
    // A folder cannot land on itself or inside itself: no highlight, no drop.
    const source = draggingRef.current;
    if (pickedWith(picked, source).some((path) => isFolderPath(path) && folderDropTarget(path, folder) === null)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    if (dropFolder !== folder) {
      setDropFolder(folder);
      if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current);
      hoverTimer.current = window.setTimeout(() => {
        if (folder) {
          setExpanded((all) => new Set(all).add(folder));
          void load(folder);
        }
        hoverTimer.current = null;
      }, 700);
    }
  }

  function dragOut(_event: React.DragEvent, folder: string) {
    if (dropFolder === folder) {
      setDropFolder(null);
      if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current);
      hoverTimer.current = null;
    }
  }

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape" && draggingRef.current) { dragCancelled.current = true; clearDrag(); }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  /** Moves a row's file to the trash at its current revision. */
  async function deleteFromRow(path: string) {
    if (movesWhole(path)) { await beginFolderOp("delete", path); return; }
    if (!host.deleteNote || !editable || deleting) return;
    setDeleting(path);
    try {
      const result = await withDrawingDeleted(path, async () => {
        const snap = await host.readNote(path);
        return host.deleteNote!({ path, expectedRevision: snap.revision });
      });
      onDeleted?.(path, result.trashPath);
      void load(parentFolder(path));
    } catch (error) {
      // A refused delete changes nothing, and says so.
      onImported?.(errorMessage(error));
    } finally {
      setDeleting(null);
    }
  }

  async function moveNoteStep(path: string, to: string): Promise<ExplorerUndo> {
    const moved = await withDrawingSaved(path, async (saved) =>
      host.moveNote!(path, (saved ?? await host.readNote(path)).revision, to));
    onMoved?.(moved, path);
    return { kind: "move", from: path, to: moved.path, revision: moved.revision, path, ...(moved.unlinked ? { unlinked: moved.unlinked } : {}) };
  }

  /** One row move: plan the path, then the host's link-aware, revision-
   *  checked write; the Undo toast reverses it at the returned revision. */
  async function moveTo(path: string, folder: string) {
    if (!host.moveNote || !editable) return;
    const name = path.slice(path.lastIndexOf("/") + 1);
    const taken = await pathsThere(host, [folder ? `${folder.replace(/\/+$/, "")}/${name}` : name]).catch(() => new Set<string>() /* plan with what we know */);
    const plan = movePath(path, folder, [...taken]);
    if ("error" in plan) { onImported?.(plan.error); return; }
    if (movesWhole(path)) { await beginFolderOp("move", path, plan.path); return; }
    try {
      const undo = await moveNoteStep(path, plan.path);
      onUndoChange?.(undo);
      const moved = { path: undo.to!, unlinked: undo.unlinked };
      setSelection({ kind: "note", path: moved.path });
      if (folder) setExpanded((all) => new Set(all).add(folder));
      void load(parentFolder(path));
      if (folder) void load(folder);
      onImported?.(movedStatus(movedCopy(t, moved.path, moved.unlinked), moved.unlinked));
    } catch (error) {
      onImported?.(errorMessage(error));
    }
  }

  /** A picture, a PDF and any other file that is no note: no note's move
   *  reads it, so it takes the path of a folder, as a tree of one file. */
  function movesWhole(path: string): boolean {
    return hasFolderWrite && !movesAsNote(path);
  }

  function isFolderPath(path: string): boolean {
    return [...listings.values()].some((listing) => listing.entries.some(
      (entry) => entry.path === path && entry.kind === "folder"));
  }

  function noteMoves(plan: FolderPlan): { from: string; to: string }[] {
    return plan.entries.filter((entry) => entry.revision !== null).map((entry) => ({
      from: entry.path, to: plan.to + entry.path.slice(plan.from.length),
    }));
  }

  /** Unsaved words are flushed to the host draft store before the plan is
   *  made; a store that refuses them stops the whole folder operation. */
  async function draftsBefore(paths: string[]): Promise<Map<string, NoteDraft> | null> {
    const held = new Map<string, NoteDraft>();
    if (!host.getDraft) return held;
    try {
      for (const path of paths.flatMap((path) => [path, unansweredDraftKey(path)])) {
        const draft = await host.getDraft(path);
        if (draft) {
          if (!host.putDraft) throw new Error("no draft store");
          await host.putDraft(draft);
          held.set(path, draft);
        }
      }
    } catch {
      onImported?.(t("explorer.folderDraftFailed", "The folder was not changed: an unsaved draft could not be kept."));
      return null;
    }
    return held;
  }

  async function moveDrafts(held: Map<string, NoteDraft>, moves: { from: string; to: string }[]) {
    if (!host.putDraft || !host.clearDraft) return;
    for (const { from, to } of moves.flatMap(({ from, to }) => [{ from, to }, { from: unansweredDraftKey(from), to: unansweredDraftKey(to) }])) {
      const draft = held.get(from);
      if (!draft) continue;
      try {
        await host.putDraft({ ...draft, path: to });
        await host.clearDraft(from);
      } catch { /* Keep the old draft rather than lose unsaved words. */ }
    }
  }

  /** A file after its move; one that is no text has only its path. */
  const movedFile = (path: string): Promise<MovedFile> => host.readNote(path).catch(() => ({ path }));

  /** One write for all three folder operations. Tabs and drafts use the same
   *  note-move callbacks a single note rename uses; no second tab path. */
  async function folderStep(plan: FolderPlan, op: FolderOp, held: Map<string, NoteDraft>): Promise<ExplorerUndo> {
    const apply = (op === "delete" ? host.deleteFolder : op === "rename" ? host.renameFolder : host.moveFolder)!;
    const file = plan.entries.length === 1 && plan.entries[0].revision !== null && plan.entries[0].path === plan.from;
    const receipt: FolderReceipt = await withFolderSaved(plan.from, op === "delete" ? null : plan.to, () => apply.call(host, plan));
    const moves = noteMoves(plan);
    if (op === "delete") {
      for (const { from } of moves) onDeleted?.(from);
    } else {
      for (const { from, to } of moves) onMoved?.(await movedFile(to), from);
      await moveDrafts(held, moves);
    }
    return { kind: `folder-${op}`, file, path: plan.from, from: plan.from, to: plan.to, receiptId: receipt.id, entries: moves,
      ...(plan.unwritten ? { unlinked: plan.unwritten.map((link) => link.path) } : {}) };
  }

  async function applyFolderPlan(plan: FolderPlan, op: FolderOp, held: Map<string, NoteDraft>) {
    if (!(op === "delete" ? host.deleteFolder : op === "rename" ? host.renameFolder : host.moveFolder)) return;
    setMaking(true);
    try {
      const undo = await folderStep(plan, op, held);
      const { file } = undo;
      onUndoChange?.(undo);
      setInline(null);
      setSelection(op === "delete" ? { kind: "folder", path: parentFolder(plan.from) } : { kind: file ? "note" : "folder", path: plan.to });
      setExpanded((all) => new Set([...all, parentFolder(plan.from), parentFolder(plan.to)]));
      void load(parentFolder(plan.from));
      if (op !== "delete") void load(parentFolder(plan.to));
      if (op === "delete") {
        onImported?.(file ? t("note.trashed", "Moved {path} to the trash.", { path: plan.from }) : t("explorer.folderTrashed", "Moved folder {folder} and its {count} notes to Trash.",
          { folder: plan.from.slice(plan.from.lastIndexOf("/") + 1), count: folderNoteCount(plan) }));
      } else {
        onImported?.(movedStatus(movedCopy(t, plan.to, undo.unlinked), undo.unlinked));
      }
    } catch (error) {
      onImported?.(errorMessage(error));
    } finally {
      setMaking(false);
      setFolderConfirm(null);
    }
  }

  /** Plan first, preview the plan, then apply only what the plan says is safe. */
  async function beginFolderOp(op: FolderOp, path: string, newPath?: string, onProblem?: (message: string) => void) {
    if (!hasFolderWrite || !host.planFolder || making) return;
    const report = onProblem ?? ((message: string) => onImported?.(message));
    let plan: FolderPlan;
    try {
      // The plan holds the files as they are: an open drawing is saved before it.
      // One that cannot be saved stops a move, not a delete.
      await withFolderSaved(path, path, async () => {}).catch((error) => { if (op !== "delete") throw error; });
      plan = await host.planFolder(folderAction(op, path, newPath) as FolderAction);
    } catch (error) {
      report(errorMessage(error));
      return;
    }
    const collision = folderCollisionMessage(plan);
    if (collision) { report(collision); return; }
    const held = await draftsBefore(noteMoves(plan).map((move) => move.from));
    if (!held) return;
    const decision = folderApplyDecision(plan, false);
    if (decision === "block") { report(folderBlockMessage(plan)); return; }
    if (decision === "confirm") { setFolderConfirm({ plan, op, held, problem: "" }); return; }
    await applyFolderPlan(plan, op, held);
  }

  async function confirmFolderOp() {
    if (!folderConfirm || making) return;
    if (folderApplyDecision(folderConfirm.plan, true) !== "apply") {
      setFolderConfirm(null);
      return;
    }
    await applyFolderPlan(folderConfirm.plan, folderConfirm.op, folderConfirm.held);
  }

  /** Runs one step after the other. What could not be done stays as it was and is named; the rest has one Undo. */
  async function runGroup(verb: "move" | "delete", paths: string[], step: (path: string) => Promise<ExplorerUndo>, folder = "") {
    if (making) return;
    setMaking(true);
    const steps: ExplorerUndo[] = [];
    const failed: { path: string; message: string }[] = [];
    try {
      for (const path of paths) {
        try { steps.push(await step(path)); } catch (error) { failed.push({ path, message: errorMessage(error) }); }
      }
    } finally {
      setMaking(false);
    }
    // After the steps: each of them told the panel its own Undo.
    if (steps.length) onUndoChange?.(groupUndo(steps));
    const moved = verb === "move" ? steps.map((done) => done.to!) : [];
    setPicked({ paths: moved.length > 1 ? moved : [], anchor: moved[0] ?? null });
    setPicking(false);
    setSelection(null);
    if (folder) setExpanded((all) => new Set(all).add(folder));
    for (const parent of new Set([folder, ...paths.map(parentFolder)])) void load(parent);
    const unlinked = steps.flatMap((done) => done.unlinked ?? []);
    onImported?.(movedStatus(groupMessage(verb, steps.length, failed, folder, unlinked), unlinked));
  }

  /** Plans one folder, or a file no note's move reads; refuses what the plan does not allow. */
  async function planWhole(op: FolderOp, path: string, to?: string): Promise<{ plan: FolderPlan; held: Map<string, NoteDraft> }> {
    await withFolderSaved(path, path, async () => {}).catch((error) => { if (op !== "delete") throw error; });
    const plan = await host.planFolder!(folderAction(op, path, to) as FolderAction);
    const refused = folderApplyDecision(plan, true) === "block" && folderBlockMessage(plan);
    if (refused) throw new Error(refused);
    const held = await draftsBefore(noteMoves(plan).map((move) => move.from));
    if (!held) throw new Error(t("explorer.folderDraftFailed", "The folder was not changed: an unsaved draft could not be kept."));
    return { plan, held };
  }
  const whole = (path: string) => isFolderPath(path) || movesWhole(path);

  async function moveGroup(paths: string[], folder: string) {
    if (!editable || !host.moveNote || making) return;
    let taken: string[] = [];
    try { 
      const [files, folders] = await findPaths(host, [{ folder, direct: true, names: paths.map((path) => path.slice(path.lastIndexOf("/") + 1)), limit: MOST }, { folder, folders: true, limit: MOST }]);
      taken = [...files.paths, ...folders.paths.map((path) => `${path}/`)];
    } catch { /* plan with what we know */ }
    const planned = groupMoves(paths, folder, taken);
    if ("error" in planned) { onImported?.(planned.error); return; }
    const to = new Map(planned.moves.map((move) => [move.from, move.to]));
    await runGroup("move", [...to.keys()], async (path) => {
      if (!whole(path)) return moveNoteStep(path, to.get(path)!);
      const { plan, held } = await planWhole("move", path, to.get(path));
      return folderStep(plan, "move", held);
    }, folder);
  }

  async function deleteGroup(paths: string[], confirmed = false) {
    if (!editable || !host.deleteNote || making) return;
    const roots = topMost(paths);
    if (!confirmed) {
      // As for one folder: what is in it is not on the screen, so its notes are counted first.
      let notes = 0;
      try {
        for (const path of roots.filter(isFolderPath)) notes += folderNoteCount(await host.planFolder!(folderAction("delete", path) as FolderAction));
      } catch (error) { onImported?.(errorMessage(error)); return; }
      if (notes) {
        setGroupConfirm({ paths: roots, text: t("explorer.groupDeleteConfirm", "Move {count} items to Trash? Notes in the folders among them: {notes}.", { count: roots.length, notes }) });
        return;
      }
    }
    await runGroup("delete", roots, async (path) => {
      if (whole(path)) {
        const { plan, held } = await planWhole("delete", path);
        return folderStep(plan, "delete", held);
      }
      const result = await withDrawingDeleted(path, async () =>
        host.deleteNote!({ path, expectedRevision: (await host.readNote(path)).revision }));
      onDeleted?.(path, result.trashPath);
      return { kind: "delete", path, trashPath: result.trashPath };
    });
  }

  async function chooseFolder(paths: string[]) {
    const known = [...listings.values()].flatMap((listing) => listing.entries).filter((entry) => entry.kind === "folder").map((entry) => entry.path);
    setMoving({ paths, folders: foldersOf((await foldersOfVault(host).catch(() => [])).map((folder) => `${folder}/`), known) });
  }

  /** A click on a row: with Ctrl or Shift it picks, and nothing opens. */
  function pick(event: React.MouseEvent, kind: "folder" | "note", path: string): boolean {
    if (event.shiftKey) {
      window.getSelection()?.removeAllRanges();
      setPicked(pickRange(visibleRows(), picked, path, selection?.path ?? null));
    } else if (event.ctrlKey || event.metaKey || picking) setPicked(togglePick(picked, path, picking ? null : selection));
    else { pickNone(); return false; }
    setSelection({ kind, path });
    return true;
  }

  function startFolderRename(path: string) {
    if (!hasFolderWrite) return;
    const entry = [...listings.values()].flatMap((listing) => listing.entries).find((item) => item.path === path);
    if (!entry) return;
    setInline({ kind: "folder-rename", parent: parentFolder(path), path, value: entry.name });
    setInlineProblem("");
    setSelection({ kind: "folder", path });
  }

  /** A row drag is a note move as before, or a whole-folder move. */
  async function moveRow(path: string, folder: string) {
    const group = pickedWith(picked, path);
    if (group.length > 1) { await moveGroup(group, folder); return; }
    if (!isFolderPath(path)) { await moveTo(path, folder); return; }
    if (!hasFolderWrite) return;
    const target = folderDropTarget(path, folder);
    if (target === null) return;
    await beginFolderOp("move", path, folderMovePath(path, target).path);
  }

  async function createNoteIn(folder: string) {
    if (!host.createNote || !editable) return;
    try {
      const receipt = await host.createNote({ title: "New note", folder });
      onUndoChange?.("revision" in receipt
        ? { kind: "create", path: receipt.path, revision: receipt.revision }
        : null);
      void load(folder);
      onImported?.(t("explorer.noteCreated", "Created {path}.", { path: receipt.path }));
      open(receipt.path);
    } catch (error) {
      onImported?.(errorMessage(error));
    }
  }

  function newFolderIn(folder: string) {
    if (!host.createNote || !editable) return;
    setExpanded((all) => new Set(all).add(folder));
    if (folder && !listings.has(folder)) void load(folder);
    setInline({ kind: "folder", parent: folder, path: "", value: "" });
    setInlineProblem("");
  }

  function startRename(path: string) {
    if (!host.renameNote || !editable) return;
    const entry = [...listings.values()].flatMap((listing) => listing.entries).find((item) => item.path === path);
    if (!entry) return;
    setInline({ kind: "rename", parent: parentFolder(path), path, value: inlineTitle(entry.name) });
    setInlineProblem("");
    setSelection({ kind: "note", path });
  }

  async function commitInline(value: string) {
    if (!inline || making) return;
    if (inline.kind === "folder-rename") {
      const target = folderRenamePath(inline.path, value);
      if ("error" in target) { setInlineProblem(target.error); return; }
      await beginFolderOp("rename", inline.path, target.path, setInlineProblem);
      return;
    }
    if (inline.kind === "folder") {
      if (!host.createNote) return;
      let taken: string[] = [];
      try { 
        const [there, notes] = await Promise.all([pathsOf(host, { folder: [inline.parent, value.trim()].filter(Boolean).join("/"), limit: 1 }), numbered(host, "New note")]);
        taken = [...there, ...notes];
      } catch { /* plan with what we know */ }
      const plan = planNewFolder(inline.parent, value, taken);
      if ("error" in plan) { setInlineProblem(plan.error); return; }
      setMaking(true);
      setInlineProblem("");
      onInlineProblem?.();
      try {
        const note = await host.createNote({ title: placeholderTitle(plan.note), folder: plan.folder });
        setInline(null);
        setExpanded((all) => new Set(all).add(plan.folder));
        void load(inline.parent);
        void load(plan.folder);
        onImported?.(t("files.folderCreated", "Created the folder {folder} with a new note.", { folder: plan.folder }));
        open(note.path);
      } catch (error) {
        setInlineProblem(folderErrorSentence(error, t));
      } finally {
        setMaking(false);
      }
      return;
    }
    const plan = renameTitle(value, inline.path);
    if ("error" in plan) { setInlineProblem(plan.error); return; }
    if (movesWhole(inline.path)) {
      const name = inline.path.slice(inline.path.lastIndexOf("/") + 1);
      const to = `${inline.path.slice(0, -name.length)}${plan.title}${name.includes(".") ? name.slice(name.lastIndexOf(".")) : ""}`;
      if (to === inline.path) { setInline(null); return; }
      await beginFolderOp("rename", inline.path, to, setInlineProblem);
      return;
    }
    if (!host.renameNote) return;
    setMaking(true);
    setInlineProblem("");
    try {
      const moved = await withDrawingSaved(inline.path, () => host.renameNote!({ path: inline.path, newTitle: plan.title }));
      setInline(null);
      onUndoChange?.({ kind: "rename", from: inline.path, to: moved.path, revision: moved.revision, path: moved.path });
      onMoved?.(moved, inline.path);
      setSelection({ kind: "note", path: moved.path });
      void load(parentFolder(inline.path));
      onImported?.(movedStatus(movedCopy(t, moved.path, moved.unlinked), moved.unlinked));
    } catch (error) {
      setInlineProblem(errorMessage(error));
    } finally {
      setMaking(false);
    }
  }

  // Row commands come from the app's context menu (right click or long press).
  const handleCommand = useRef<(command: string, path: string) => void>(() => {});
  handleCommand.current = (command, path) => {
    const target = command.startsWith("new") ? targetFolder(selection, current) : path;
    const group = pickedWith(picked, path);
    switch (command) {
      // The finger that held is long up: the next tap is a real one.
      case "select": suppressClickUntil.current = 0; setPicking(true); setPicked(togglePick(picked, path, null)); break;
      case "groupMove": void chooseFolder(group); break;
      case "groupDelete": void deleteGroup(group); break;
      case "groupCopy": void navigator.clipboard?.writeText(group.join("\n")); break;
      case "groupClear": pickNone(); break;
      case "open": open(path); break;
      case "openBeside": openBeside?.(path); break;
      case "rename": if (isFolderPath(path) && hasFolderWrite) startFolderRename(path); else startRename(path); break;
      case "copyPath": void navigator.clipboard?.writeText(path); break;
      case "delete": if (isFolderPath(path) && hasFolderWrite) void beginFolderOp("delete", path); else void deleteFromRow(path); break;
      case "newNote": void createNoteIn(target); break;
      case "newNoteHere": void createNoteIn(path); break;
      case "newNoteFromTemplate": setTemplateFolder(target); break;
      case "newFolder": newFolderIn(target); break;
      case "newFolderHere": newFolderIn(path); break;
      case "newBase": if (host.createBaseFile && editable) setNewBaseIn(target); break;
      case "importFolder": folderInput.current?.click(); break;
      case "newRecording": newRecording?.(); break;
      case "newDrawing": newDrawing?.(command.startsWith("new") && !path ? target : path); break;
    }
  };
  useEffect(() => {
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<{ command: string; path: string }>).detail;
      if (detail) handleCommand.current(detail.command, detail.path);
    };
    window.addEventListener("pkm-explorer-command", listener);
    return () => window.removeEventListener("pkm-explorer-command", listener);
  }, []);

  const rowOf = (path: string) => tree.current?.querySelector<HTMLElement>(`[data-explorer-note="${CSS.escape(path)}"], [data-explorer-folder="${CSS.escape(path)}"]`);

  function onTreeKey(event: React.KeyboardEvent<HTMLElement>) {
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) return;
    // The focused row is the keyboard target; a plain click still opens the
    // note as before, and focusing a row must not re-render it under the pointer.
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusedNote = focused?.dataset.explorerNote;
    const focusedFolder = focused?.dataset.explorerFolder;
    const target: ExplorerSelection = focusedNote ? { kind: "note", path: focusedNote }
      : focusedFolder ? { kind: "folder", path: focusedFolder } : selection;
    const key = event.key;
    if (key === "Escape") {
      setInline(null);
      setSelection(null);
      pickNone();
      dragCancelled.current = true;
      return;
    }
    if (key === "ArrowUp" || key === "ArrowDown" || key === "ArrowLeft" || key === "ArrowRight") {
      const rows = visibleRows();
      const next = nextSelection(rows, target, key);
      event.preventDefault();
      if (next.toggle) toggle(next.toggle);
      setSelection(next.selection);
      if (next.selection && event.shiftKey && (key === "ArrowUp" || key === "ArrowDown")) setPicked(pickRange(rows, picked, next.selection.path, target?.path ?? null));
      else pickNone();
      // The next key goes on from there.
      if (next.selection) rowOf(next.selection.path)?.focus();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && key.toLowerCase() === "a") {
      event.preventDefault();
      const rows = visibleRows();
      setPicked({ paths: rows.map((row) => row.path), anchor: rows[0]?.path ?? null });
      return;
    }
    if (key === " " && (event.ctrlKey || event.metaKey) && target) {
      event.preventDefault();
      setPicked(togglePick(picked, target.path, null));
      return;
    }
    if (key === "Enter" && target) {
      event.preventDefault();
      if (target.kind === "folder") toggle(target.path);
      else open(target.path);
      return;
    }
    if (key === "F2" && target) {
      event.preventDefault();
      if (target.kind === "folder") { if (hasFolderWrite) startFolderRename(target.path); }
      else startRename(target.path);
      return;
    }
    if (key === "Delete" && target) {
      event.preventDefault();
      const group = pickedWith(picked, target.path);
      if (group.length > 1) { void deleteGroup(group); return; }
      if (target.kind === "folder") { if (hasFolderWrite) void beginFolderOp("delete", target.path); }
      else void deleteFromRow(target.path);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && key.toLowerCase() === "n") {
      event.preventDefault();
      void createNoteIn(targetFolder(target, current));
    }
  }

  const isPicking = picking || picked.paths.length > 0;
  const chosen = (path: string) => picked.paths.includes(path) || undefined;

  function render(folder: string, depth: number): ReactNode {
    const listing = listings.get(folder);
    if (!listing) return <p className="tree-note" style={{ paddingLeft: rowInset(depth, TWIST) }}>Loading…</p>;
    const refreshNotice = listing.error
      ? <p className="tree-note explorer-refresh-error" role="status">{listing.error}
          <button type="button" className="ghost explorer-refresh-retry"
            onClick={() => void load(folder)}>{t("explorer.retryRefresh", "Try again")}</button>
          {listing.detail && <details className="explorer-refresh-detail">
            <summary>{t("explorer.refreshDetail", "Error details")}</summary>
            <code>{listing.detail}</code>
          </details>}
        </p>
      : null;
    const entries = [...listing.entries];
    if (inline?.kind === "folder" && inline.parent === folder) {
      entries.unshift({ kind: "folder", path: "", name: "" });
    }
    if (!entries.length && folder) {
      return <>{refreshNotice}<p className="tree-note" style={{ paddingLeft: rowInset(depth, TWIST) }}>{t("explorer.emptyFolder", "Empty folder")}</p></>;
    }
    if (!entries.length) return refreshNotice;
    return (
      <>
        {refreshNotice}
        <ul className="tree" role={depth === 0 ? undefined : "group"}>
        {entries.map((entry) => {
          if (entry.path === "" && inline?.kind === "folder") {
            return <li key="new-folder-row"><ExplorerInlineRow value={inline.value} depth={depth + 1}
              problem={inlineProblem} onCommit={(value) => void commitInline(value)}
              onCancel={() => { setInline(null); setInlineProblem(""); }} /></li>;
          }
          if ((inline?.kind === "rename" || inline?.kind === "folder-rename") && entry.path === inline.path) {
            return <li key={entry.path}><ExplorerInlineRow keeps value={inline.value} depth={depth + 1}
              problem={inlineProblem} onCommit={(value) => void commitInline(value)}
              onCancel={() => { setInline(null); setInlineProblem(""); }} /></li>;
          }
          if (entry.kind === "folder") {
            const selected = selection?.path === entry.path && !isPicking;
            return <li key={entry.path}>
              <button type="button" data-picked={chosen(entry.path)} aria-pressed={isPicking ? !!chosen(entry.path) : undefined}
                className={`row tree-row${selected ? " is-selected" : ""}${dropFolder === entry.path ? " is-drop-target" : ""}`}
                aria-expanded={expanded.has(entry.path)} title={entry.path} data-explorer-folder={entry.path}
                data-note-count={knownNoteCount(listings, entry.path) ?? undefined} data-drop-folder={entry.path}
                draggable={hasFolderWrite}
                style={{ paddingLeft: rowInset(depth) }}
                onClick={(event) => { if (Date.now() < suppressClickUntil.current || pick(event, "folder", entry.path)) return; setSelection({ kind: "folder", path: entry.path }); toggle(entry.path); }}
                onDragStart={(event) => {
                  if (!hasFolderWrite) { event.preventDefault(); return; }
                  dragCancelled.current = false;
                  draggingRef.current = entry.path;
                  setDragging(entry.path);
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("application/x-frostflake-path", entry.path);
                  event.dataTransfer.setData("text/plain", entry.path);
                  if (pickedWith(picked, entry.path).length > 1) carryCount(event, carried(entry.path));
                }}
                onDragEnd={() => clearDrag()}
                onDragEnter={(event) => { event.stopPropagation(); dragOver(event, entry.path); }}
                onDragOver={(event) => { event.stopPropagation(); dragOver(event, entry.path); }}
                onDragLeave={(event) => dragOut(event, entry.path)}
                onDrop={(event) => { event.stopPropagation(); void dropFiles(event, entry.path); }}>
                <span className="twist" aria-hidden="true"><Icon name="chevron" /></span>
                <Icon name="folder" /><span>{entry.name}</span>
              </button>
              {expanded.has(entry.path) && render(entry.path, depth + 1)}
            </li>;
          }
          const selected = selection?.path === entry.path && !isPicking;
          return <li key={entry.path} className="tree-file">
            <button type="button" data-picked={chosen(entry.path)} aria-pressed={isPicking ? !!chosen(entry.path) : undefined}
              className={`row tree-row${selected ? " is-selected" : ""}`}
              aria-current={entry.path === current} title={entry.path}
              data-open-path={entry.path} data-explorer-note={entry.path}
              data-drop-folder={parentFolder(entry.path)} disabled={disabled}
              style={{ paddingLeft: rowInset(depth, TWIST) }}
              aria-keyshortcuts={openBeside ? "Control+Enter" : undefined}
              draggable={editable && !!host.moveNote}
              onDragStart={(event) => {
                dragCancelled.current = false;
                draggingRef.current = entry.path;
                setDragging(entry.path);
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("application/x-frostflake-path", entry.path);
                event.dataTransfer.setData("text/plain", entry.path);
                if (pickedWith(picked, entry.path).length > 1) carryCount(event, carried(entry.path));
              }}
              onDragEnd={() => clearDrag()}
              onDragOver={(event) => { event.stopPropagation(); dragOver(event, parentFolder(entry.path)); }}
              onDrop={(event) => { event.stopPropagation(); void dropFiles(event, parentFolder(entry.path)); }}
              onKeyDown={(event) => {
                // Only beside: the tree's own Enter would open it in the editor as well.
                if (openBeside && event.ctrlKey && event.key === "Enter") { event.preventDefault(); event.stopPropagation(); openBeside(entry.path); }
              }}
              onClick={(event) => {
                if (Date.now() < suppressClickUntil.current || pick(event, "note", entry.path)) return;
                setSelection({ kind: "note", path: entry.path });
                open(entry.path);
              }}>
              <FileIcon path={entry.path} name={entry.kind === "base" || entry.kind === "sheet" ? "table"
                : entry.kind === "canvas" ? "canvas" : entry.kind === "drawing" ? "drawing"
                  : isArtifactPath(entry.name) ? "artifact" : /\.(png|jpe?g|gif|webp|avif|svg|bmp)$/i.test(entry.name) ? "image" : "file"} />
              <span>{entry.kind === "drawing" ? drawingName(entry.name) : entry.name.replace(/\.artifact\.html$|\.(md|base|csv|canvas)$/i, "")}</span>
            </button>
          </li>;
        })}
        {listing.next && (
          <li>
            <button type="button" className="ghost tree-more" style={{ marginLeft: rowInset(depth, TWIST - 8) }}
              onClick={() => void load(folder, listing.next)}>{t("explorer.showMore", "Show more")}</button>
          </li>
        )}
        </ul>
      </>
    );
  }

  const caps: ExplorerMenuCaps = {
    canWrite: editable, hasDrawing: !!newDrawing, hasBeside: !!openBeside,
    noteCount: 0, hasFolderWrite, hasRename: !!host.renameNote, hasTrash: !!host.deleteNote,
  };
  const canImport = !!host.importFolder && editable;
  const newMenu = <NewMenu disabled={disabled} canWrite={editable} hasDrawing={!!newDrawing} hasBase={!!host.createBaseFile}
    hasImport={canImport} hasRecording={!!newRecording} onCommand={(command) => handleCommand.current(command, "")} />;
  return (
    <>
      {slot ? createPortal(newMenu, slot) : slot === undefined && <div className="explorer-actions">{newMenu}</div>}
      {canImport && <input ref={folderInput} type="file" multiple hidden
        {...({ webkitdirectory: "" } as Record<string, string>)}
        aria-label={t("files.importFolder", "Import a folder")}
        onChange={(event) => {
          // Emptying the field empties its list too, so the files are taken out first.
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          void importChosen(files);
        }} />}
      {newBaseIn !== null && <Suspense fallback={null}><NewBaseDialog host={host} folder={newBaseIn} mobile={window.matchMedia("(max-width: 820px)").matches}
        onClose={() => setNewBaseIn(null)} onCreated={(path) => {
          setNewBaseIn(null);
          setExpanded((all) => new Set(all).add(newBaseIn));
          void load(newBaseIn);
          open(path);
        }} /></Suspense>}
      {templateFolder !== null && <NewFromTemplateDialog host={host} folder={templateFolder}
        onClose={() => setTemplateFolder(null)}
        onCreated={(receipt, message) => { setTemplateFolder(null); void load(templateFolder); onImported?.(message); open(receipt.path); }} />}
      {(picking || picked.paths.length > 1) && <PickedBar count={topMost(picked.paths).length} busy={making}
        onMove={editable && host.moveNote ? () => void chooseFolder(topMost(picked.paths)) : undefined}
        onTrash={editable && host.deleteNote ? () => void deleteGroup(picked.paths) : undefined} onClose={pickNone} />}
      <nav ref={tree} aria-label="Files" data-picking={isPicking || undefined} className={dragging || touchGhost ? "is-dragging" : ""}
        data-explorer-caps={JSON.stringify(caps)} data-explorer-folder-write={hasFolderWrite ? "true" : "false"}
        data-explorer-undo-label={undoLabel ?? ""}
        {...touch}
        onKeyDown={onTreeKey}
        onDragOver={(event) => dragOver(event, "")}
        onDragLeave={(event) => dragOut(event, "")}
        onDrop={(event) => void dropFiles(event, "")}>
        <div className="explorer-empty-note">{(() => {
          const listing = listings.get("");
          return (!listing || !listing.entries.length) && inline?.kind !== "folder"
            ? <p className="tree-note" style={{ paddingLeft: rowInset(0, TWIST) }}>{t("explorer.noNotesYet", "No notes yet")}</p> : null;
        })()}</div>
        {render("", 0)}
        <div className={`explorer-empty${dropFolder === "" ? " is-drop-target" : ""}`}
          data-explorer-empty="root" aria-label={t("explorer.emptyArea", "Empty area")} />
      </nav>
      {folderConfirm && <FolderConfirmDialog text={folderConfirmText(folderConfirm.plan, folderConfirm.op)}
        problem={folderConfirm.problem} busy={making}
        onConfirm={() => void confirmFolderOp()} onCancel={() => setFolderConfirm(null)} />}
      {groupConfirm && <FolderConfirmDialog title={t("explorer.groupDeleteTitle", "Move to the Trash")} text={groupConfirm.text} problem="" busy={making}
        onConfirm={() => { const { paths } = groupConfirm; setGroupConfirm(null); void deleteGroup(paths, true); }} onCancel={() => setGroupConfirm(null)} />}
      {moving && <MoveToDialog count={moving.paths.length} folders={moving.folders} onClose={() => setMoving(null)}
        onChoose={(folder) => { setMoving(null); void moveGroup(moving.paths, folder); }} />}
      {touchGhost && <div className="touch-drag-ghost" data-touch-drag-ghost aria-hidden="true"
        style={{ left: touchGhost.x, top: touchGhost.y }}>
        <Icon name="file" />
        <span>{touchGhost.label}</span>
      </div>}
    </>
  );
}

function inlineTitle(name: string): string {
  return name.replace(/\.excalidraw\.md$|\.artifact\.html$|(\.(md|base|csv|canvas|excalidraw))$/i, "");
}

export type ExplorerMode = PanelMode;

const MODE_KEY = "pkm-explorer-mode";

function loadMode(): string | null {
  try { return localStorage.getItem(MODE_KEY); } catch { return null; }
}

function TagRows({ tags, selected, onSelect }: {
  tags: VaultTag[];
  selected: string | null;
  onSelect: (name: string) => void;
}) {
  return <ul className="tag-tree">{tags.map((tag) => {
    const label = <>
      <button type="button" className="tag-link" data-tag-link={tag.name}
        aria-current={selected === tag.name ? "true" : undefined}
        title={tag.name} onClick={() => onSelect(tag.name)}>#{tag.segment}</button>
      <small aria-label={t("explorer.tagCount", "{count} notes", { count: tag.total_notes })}>{tag.total_notes}</small>
    </>;
    return <li key={tag.name} data-tag={tag.name}>
      {tag.children.length ? <details><summary className="row tag-row"><Icon name="chevron" />{label}</summary>
        <TagRows tags={tag.children} selected={selected} onSelect={onSelect} /></details>
        : <div className="row tag-row"><span className="tag-gap" aria-hidden="true" />{label}</div>}
    </li>;
  })}</ul>;
}

/** The tags of an object notebook, under its objects; a notebook without a tag has no such part. */
function SideTags({ host, refresh, current }: { host: NoteHost; refresh: number; current?: string }) {
  const [count, setCount] = useState<number | null>(null);
  // A save changes the list; the tags are read once the writing has paused.
  const [settled, setSettled] = useState(refresh);
  useEffect(() => { const timer = setTimeout(() => setSettled(refresh), 600); return () => clearTimeout(timer); }, [refresh]);
  return <SideSection id="tags" title={t("explorer.tags", "Tags")} hidden={count === 0} className="side-tags">
    <TagExplorer host={host} refresh={settled} current={current} onTree={setCount} />
  </SideSection>;
}

/** The vault's tags; one lists its notes in the page. Renaming lives in Settings → Vault → Vault maintenance. */
export function TagExplorer({ host, refresh, current, onTree }: {
  host: NoteHost; refresh: number;
  /** The tag whose notes are listed now. */
  current?: string;
  /** Told what tags there are once they are read. */
  onTree?: (count: number) => void;
}) {
  const [tree, setTree] = useState<VaultTags | null>(null);
  const [error, setError] = useState("");
  const openTag = useContext(OpenTag);
  useEffect(() => {
    let active = true;
    void host.tagTree?.().then((value) => {
      if (active) { setTree(value); setError(""); onTree?.(value.tags.length); }
    }, (failure) => {
      if (active) setError(errorMessage(failure));
    });
    return () => { active = false; };
  }, [host, refresh, onTree]);

  return <nav aria-label={t("explorer.tags", "Tags")} aria-busy={!tree && !error}>
    {error && <p className="notice" role="alert">{error}</p>}
    {!tree && !error && <p role="status">{t("explorer.loadingTags", "Loading tags…")}</p>}
    {tree && (tree.tags.length ? <TagRows tags={tree.tags} selected={current ?? null} onSelect={(name) => openTag?.(name)} />
      : <p>{t("explorer.noTags", "No tags yet.")}</p>)}
  </nav>;
}

/** Explorer modes are kept on this device. */
export function ExplorerPanel({ host, current, open, refresh = 0, disabled, canWrite = true, objects, notebook, newDrawing, newRecording, openBeside, tools, files, tag, onFiles, onNewObject, onNewFile, onNewType, onImported, onInlineProblem, onDeleted, onMoved }: {
  host: NoteHost;
  /** The notebook's kind: an object notebook shows Objects only; null while the host answers. */
  notebook?: NotebookKind | null;
  current?: string;
  open: (path: string) => void;
  openBeside?: (path: string) => void;
  refresh?: number;
  disabled?: boolean;
  /** Editing rights, separate from read-only navigation. */
  canWrite?: boolean;
  /** The vault's object types, or null when the host has none. */
  objects: ObjectType[] | null;
  tools?: ReactNode;
  /** Creates a drawing in a folder; absent when the host cannot create drawings. */
  newDrawing?: (folder: string) => void;
  newRecording?: () => void;
  /** Files were imported by a drop: the shell refreshes the tree and says so. */
  /** Object notebooks: the list of files that is open, and opens one. */
  files?: FileKind;
  /** The tag whose notes are listed now. */
  tag?: string;
  onFiles?: (kind: FileKind) => void;
  /** Object notebooks: makes an object of a type, or a new type. */
  onNewObject?: (type: string) => void;
  onNewFile?: (kind: FileKind) => { label: string; run: () => void } | undefined;
  onNewType?: () => void;
  onImported?: (path: string) => void;
  /** An inline row owns its own error; the shell clears its status line. */
  onInlineProblem?: () => void;
  /** A file was moved to the trash from a row (see `Explorer`). */
  onDeleted?: (path: string, trashPath?: string) => void;
  /** A note was moved or renamed in the tree. */
  onMoved?: (moved: MovedFile, from: string) => void;
}) {
  const [stored, setMode] = useState<string | null>(loadMode);
  // On the desktop the New control sits on the heading's line.
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  // One last action for the whole Explorer: the menu and Ctrl+Z both reverse
  // it, and the label says which action it is. Deletes restore from Trash.
  const [undo, setUndo] = useState<ExplorerUndo | null>(null);
  const undoRef = useRef(undo);
  undoRef.current = undo;
  const undoing = useRef(false);
  /** Its notice was closed or went by itself; Ctrl+Z and the menu still reverse it. */
  const [unsaid, setUnsaid] = useState<ExplorerUndo | null>(null);
  const undoLabel = undo?.steps ? groupUndoLabel(undo.steps) : explorerUndoLabel(undo?.kind ?? null, undo?.file);
  const objectShell = notebook === "objects";
  const modes = panelModes(notebook, !!host.tagTree);
  const mode = resolvePanelMode(stored, modes);
  function choose(next: ExplorerMode) {
    setMode(next);
    try { localStorage.setItem(MODE_KEY, next); } catch { /* not kept */ }
  }

  const performUndo = useCallback(async () => {
    const action = undoRef.current;
    // One Undo at a time: a second key press or a menu click during the host
    // write must not reverse anything twice or clobber a newer action.
    if (!action || disabled || undoing.current) return;
    undoing.current = true;
    /** Reverses one action and says what came back; null when the host cannot. `written` runs as soon as
     *  the files are back: an Undo still offered while the notes are read again would undo nothing. */
    const reverse = async (action: ExplorerUndo, written: () => void, inGroup = false): Promise<string | null> => {
      // Folder writes reverse by receipt. A failure leaves the receipt's
      // action visible: the tree changed, so nothing was retried silently.
      const call = folderUndoCall(action.kind, action.receiptId);
      if (call && host.undoFolder) {
        const undoFolder = () => host.undoFolder!(call.id);
        const receipt = action.kind !== "folder-delete" && action.from && action.to
          ? await withFolderSaved(action.to, action.from, undoFolder) : await undoFolder();
        written();
        if (action.kind !== "folder-delete" && receipt.from === action.to) {
          for (const entry of action.entries ?? []) {
            if (!entry.to.startsWith(receipt.from)) continue;
            const back = receipt.to + entry.to.slice(receipt.from.length);
            onMoved?.(await host.readNote(back).catch((): MovedFile => ({ path: back })), entry.to);
          }
        }
        return t("explorer.folderUndone", "{label}: {path}.", { label: explorerUndoLabel(action.kind, action.file), path: receipt.to });
      }
      if (action.kind === "delete" && host.restoreFromTrash && action.trashPath) {
        const restored = await host.restoreFromTrash(action.trashPath);
        written();
        return t("trash.restored", "Restored {path}.", { path: restored.path });
      }
      if (action.kind === "create" && host.deleteNote && action.revision) {
        const deleted = await withDrawingDeleted(action.path, () =>
          host.deleteNote!({ path: action.path, expectedRevision: action.revision! }));
        written();
        onDeleted?.(action.path, deleted.trashPath);
        return t("explorer.createUndone", "Removed the new note {path} to Trash.", { path: action.path });
      }
      if ((action.kind === "move" || action.kind === "rename") && host.moveNote
        && action.from && action.to && action.revision) {
        const moved = await withDrawingSaved(action.to, async (saved) => {
          // The moves after this one may have written new links into it.
          const revision = saved?.revision ?? (inGroup ? (await host.readNote(action.to!)).revision : action.revision!);
          return host.moveNote!(action.to!, revision, action.from!);
        });
        written();
        onMoved?.(moved, action.to);
        return t("explorer.moveUndone", "Move undone: {path}.", { path: moved.path });
      }
      return null;
    };
    try {
      if (!action.steps) {
        const said = await reverse(action, () => setUndo((current) => undoAfterWrite(current, action)));
        if (said !== null) onImported?.(said);
        return;
      }
      // The last step first. What cannot go back stops here: it and the steps before it stay undoable.
      const left = [...action.steps];
      try {
        while (left.length) {
          const step = left[left.length - 1];
          await reverse(step, () => { left.pop(); }, true);
          // The host cannot take this one back: say nothing was forgotten, and stop.
          if (left[left.length - 1] === step) return;
        }
      } finally {
        if (left.length < action.steps.length) setUndo((current) => (current === action ? groupUndo(left) : current));
      }
      onImported?.(t("explorer.groupUndone", "{count} items are back where they were.", { count: action.steps.length }));
    } catch (error) {
      // A stale revision or external edit refuses the undo; keep the action
      // visible so the user can decide, and say what happened.
      onImported?.(errorMessage(error));
    } finally {
      undoing.current = false;
    }
  }, [disabled, host, onImported, onDeleted, onMoved]);

  /** The base goes to the Trash; the notes it lists stay where they are. */
  async function deleteBase(path: string) {
    try {
      const { revision } = await host.readNote(path);
      const { trashPath } = await host.deleteNote!({ path, expectedRevision: revision });
      onDeleted?.(path, trashPath);
      if (trashPath && host.restoreFromTrash) setUndo({ kind: "delete", path, trashPath });
    } catch (error) {
      onImported?.(errorMessage(error));
    }
  }

  // Ctrl/Cmd+Z reverses the last Explorer action when focus is outside an
  // editor; inside a text field or ProseMirror the editor keeps its own undo.
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "z"
        || event.altKey || event.shiftKey || event.defaultPrevented) return;
      const active = document.activeElement as HTMLElement | null;
      if (active?.closest('.ProseMirror, [contenteditable="true"], [contenteditable=""], textarea, input, select, [role="gridcell"]')) return;
      if ((event.target as HTMLElement | null)?.closest?.('.ProseMirror, [contenteditable="true"], textarea, input')) return;
      if (!undoRef.current) return;
      event.preventDefault();
      void performUndo();
    };
    const command = () => { void performUndo(); };
    window.addEventListener("keydown", key);
    window.addEventListener("pkm-explorer-undo", command);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("pkm-explorer-undo", command);
    };
  }, [performUndo]);
  const modeLabel = (each: PanelMode) => each === "files" ? t("explorer.files", "Files")
    : each === "tags" ? t("explorer.tags", "Tags") : t("explorer.databases", "Databases");
  // The host has not said which kind of notebook this is yet: show nothing
  // rather than a file tree that an object notebook would then take away.
  if (notebook === null) return <section className="explorer" aria-label="Explorer" aria-busy="true" />;
  if (objectShell) {
    return (
      <section className="explorer object-shell" aria-label={t("objects.title", "Objects")}>
        {tools && <div className="explorer-head">{tools}</div>}
        <Suspense fallback={<p className="tree-note" role="status">{t("objects.loading", "Loading objects…")}</p>}>
          <ObjectsPanel host={host} types={objects ?? []} current={current} open={open} files={files} onFiles={(kind) => { if (!disabled) onFiles?.(kind); }} refresh={refresh}
            canWrite={canWrite && !disabled} onImported={onImported} onNew={onNewObject} onNewFile={onNewFile} onNewType={onNewType} />
          {host.tagTree && <SideTags host={host} refresh={refresh} current={tag} />}
        </Suspense>
      </section>
    );
  }
  return (
    <section className="explorer" aria-label="Explorer">
      <div className="explorer-head">
        <div className="explorer-title"><h2 className="cap">Explorer</h2>
          {!tools && mode === "files" && <div className="explorer-tools" ref={setSlot} />}</div>
        <div className="seg" role="group" aria-label="Explorer mode">
          {modes.map((each) => <button key={each} type="button" aria-pressed={mode === each}
            data-explorer-mode={each} onClick={() => choose(each)}>{modeLabel(each)}</button>)}
        </div>
        {tools}
      </div>
      {undo && undo !== unsaid && <Notice key={`${undoLabel} ${undo.path ?? undo.to ?? ""}`} text={undo.steps ? t("explorer.groupDone", "Done.") : objectFileTitle(undo.to ?? undo.path ?? "")}
        undo={() => void performUndo()} undoLabel={undoLabel} busy={disabled} onClose={() => setUnsaid(undo)}
        mark={{ "data-explorer-undo": "", ...(undo.kind === "delete" ? { "data-trash-undo": "" } : {}) }} />}
      {mode === "files"
        ? <Explorer slot={tools ? undefined : slot} host={host} current={current} refresh={refresh} disabled={disabled} canWrite={canWrite} open={open} openBeside={openBeside} newDrawing={newDrawing} newRecording={newRecording} onMoved={onMoved} onImported={onImported} onInlineProblem={onInlineProblem}
          onUndoChange={setUndo} undoLabel={undoLabel} onDeleted={(path, trashPath) => {
            onDeleted?.(path, trashPath);
            if (trashPath && host.restoreFromTrash) setUndo({ kind: "delete", path, trashPath });
          }} />
        : mode === "tags" ? <TagExplorer host={host} refresh={refresh} current={tag} />
          : <Suspense fallback={<p className="tree-note" role="status">{t("explorer.loadingDatabases", "Loading databases…")}</p>}>
            <DatabasesList host={host} current={current} open={open} refresh={refresh} canWrite={canWrite && !disabled}
              onDelete={canWrite && !disabled && host.deleteNote ? (path) => void deleteBase(path) : undefined} />
          </Suspense>}
    </section>
  );
}
