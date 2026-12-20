import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import "./explorer-conventional.css";
import { errorMessage, type FolderAction, type FolderEntry, type FolderPlan, type FolderReceipt, type NoteHost,
  type NoteDraft, type ObjectType, type Snapshot, type VaultTag, type VaultTags } from "./host";
import { t } from "./i18n";
import { Icon, iconFor } from "./icons";
import { drawingName } from "./drawing-model";
import { planNewFolder, explorerDeleteNotice, folderErrorSentence, placeholderTitle } from "./display-copy";
import { explorerUndoLabel, failedListing, nextListing, retryBrowserCall, movePath, nextSelection,
  parentFolder, renameTitle, targetFolder, folderAction, folderApplyDecision, folderBlockMessage, folderCollisionMessage,
  folderConfirmText, folderDropTarget, folderMovePath, folderNoteCount, folderRenamePath,
  folderUndoCall, folderWriteAvailable, undoAfterWrite, type ListingState, type ExplorerUndo,
  type ExplorerRow, type ExplorerSelection, type FolderOp, type FolderPlanView } from "./explorer-model.ts";
import { announceNewBase, createNewBase, NEW_BASE_CREATED } from "./new-base.ts";
import type { ExplorerMenuCaps } from "./context-menu-model.ts";
import { ExplorerInlineRow, FolderConfirmDialog, NewFromTemplateDialog, NewMenu, useExplorerTouchDrag } from "./explorer-controls";

// The file explorer: the vault's folders and notes as a tree, loaded one
// folder at a time. Which folders are open is kept on this device.

type Listing = ListingState<FolderEntry>;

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

export function Explorer({ host, current, open, openBeside, refresh = 0, disabled, canWrite = true, newDrawing,
  onImported, onInlineProblem, onDeleted, onMoved, onUndoChange, undoLabel }: {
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
  /** Files were imported by a drop: the shell refreshes the tree and says so. */
  onImported?: (path: string) => void;
  /** An inline row owns its own error; the shell clears its status line. */
  onInlineProblem?: () => void;
  /** A file was moved to the trash from a row: the shell says so and
   * refreshes (closing an open tab for it). */
  onDeleted?: (path: string, trashPath?: string) => void;
  /** A note was moved or renamed in the tree: retarget open tabs. */
  onMoved?: (moved: Snapshot, from: string) => void;
  /** The panel owns Undo, so Ctrl+Z and the menu work wherever focus is. */
  onUndoChange?: (undo: ExplorerUndo | null) => void;
  /** Named Undo shown in the Explorer's context menu; empty means no action. */
  undoLabel?: string;
}) {
  const [listings, setListings] = useState<Map<string, Listing>>(() => new Map(lastGoodListings.get(host) ?? []));
  const [expanded, setExpanded] = useState<Set<string>>(loadOpen);
  const [selection, setSelection] = useState<ExplorerSelection>(null);
  const [inline, setInline] = useState<{ kind: "folder" | "rename" | "folder-rename"; parent: string; path: string; value: string } | null>(null);
  const [inlineProblem, setInlineProblem] = useState("");
  const [making, setMaking] = useState(false);
  const [folderConfirm, setFolderConfirm] = useState<{ plan: FolderPlan; op: FolderOp; held: Map<string, NoteDraft>; problem: string } | null>(null);
  const [templateFolder, setTemplateFolder] = useState<string | null>(null);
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

  function rowLabel(path: string): string {
    return [...listings.values()].flatMap((listing) => listing.entries)
      .find((entry) => entry.path === path)?.name ?? path.split("/").pop() ?? path;
  }

  // Touch drag reuses the mouse move path below; the gesture itself decides
  // hold, scroll, drag, drop and the long-press menu (never both).
  const touch = useExplorerTouchDrag({
    onHold: (path, x, y) => {
      suppressClickUntil.current = Date.now() + 800;
      setTouchGhost({ path, label: rowLabel(path), x, y });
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
  async function importChosen(files: FileList | null) {
    if (!files?.length || !host.importFolder || !editable) return;
    const list: [string, Uint8Array][] = [];
    for (const file of Array.from(files)) {
      const relative = (file as File & { webkitRelativePath?: string }).webkitRelativePath
        || file.name;
      list.push([relative, new Uint8Array(await file.arrayBuffer())]);
    }
    try {
      const report = await host.importFolder(list);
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
          const bytes = new Uint8Array(await file.arrayBuffer());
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
    if (isFolderPath(source) && folderDropTarget(source, folder) === null) return;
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
    if (!host.deleteNote || !editable || deleting) return;
    setDeleting(path);
    try {
      const snap = await host.readNote(path);
      const result = await host.deleteNote({ path, expectedRevision: snap.revision });
      onDeleted?.(path, result.trashPath);
      void load(parentFolder(path));
    } catch {
      // The shell keeps the error text; a refused delete changes nothing.
    } finally {
      setDeleting(null);
    }
  }

  /** One row move: plan the path, then the host's link-aware, revision-
   *  checked write; the Undo toast reverses it at the returned revision. */
  async function moveTo(path: string, folder: string) {
    if (!host.moveNote || !editable) return;
    let taken: string[] = [];
    try { taken = await host.listPaths(); } catch { /* plan with what we know */ }
    const plan = movePath(path, folder, taken);
    if ("error" in plan) { onImported?.(plan.error); return; }
    try {
      const snap = await host.readNote(path);
      const moved = await host.moveNote(path, snap.revision, plan.path);
      onUndoChange?.({ kind: "move", from: path, to: moved.path, revision: moved.revision, path });
      onMoved?.(moved, path);
      setSelection({ kind: "note", path: moved.path });
      if (folder) setExpanded((all) => new Set(all).add(folder));
      void load(parentFolder(path));
      if (folder) void load(folder);
      onImported?.(t("explorer.movedTo", "Moved to {path}. Links to it were updated.", { path: moved.path }));
    } catch (error) {
      onImported?.(errorMessage(error));
    }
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
      for (const path of paths) {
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
    for (const { from, to } of moves) {
      const draft = held.get(from);
      if (!draft) continue;
      try {
        await host.putDraft({ ...draft, path: to });
        await host.clearDraft(from);
      } catch { /* Keep the old draft rather than lose unsaved words. */ }
    }
  }

  /** One apply for all three folder operations. Tabs and drafts use the same
   *  note-move callbacks a single note rename uses; no second tab path. */
  async function applyFolderPlan(plan: FolderPlan, op: FolderOp, held: Map<string, NoteDraft>) {
    const apply = op === "delete" ? host.deleteFolder : op === "rename" ? host.renameFolder : host.moveFolder;
    if (!apply) return;
    setMaking(true);
    try {
      const receipt: FolderReceipt = await apply(plan);
      const moves = noteMoves(plan);
      if (op === "delete") {
        for (const { from } of moves) onDeleted?.(from);
      } else {
        for (const { from, to } of moves) {
          try { onMoved?.(await host.readNote(to), from); }
          catch { /* A non-note file has no tab to retarget. */ }
        }
        await moveDrafts(held, moves);
      }
      onUndoChange?.({ kind: `folder-${op}`, path: plan.from, from: plan.from, to: plan.to,
        receiptId: receipt.id, entries: moves });
      setInline(null);
      setSelection({ kind: "folder", path: op === "delete" ? parentFolder(plan.from) : plan.to });
      setExpanded((all) => new Set([...all, parentFolder(plan.from), parentFolder(plan.to)]));
      void load(parentFolder(plan.from));
      if (op !== "delete") void load(parentFolder(plan.to));
      if (op === "delete") {
        onImported?.(t("explorer.folderTrashed", "Moved folder {folder} and its {count} notes to Trash.",
          { folder: plan.from.slice(plan.from.lastIndexOf("/") + 1), count: folderNoteCount(plan) }));
      } else {
        onImported?.(t("explorer.movedTo", "Moved to {path}. Links to it were updated.", { path: plan.to }));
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

  async function createBaseIn(folder: string) {
    if (!host.createBaseFile || !editable) return;
    try {
      const made = await createNewBase(host, folder);
      void load(folder);
      onImported?.(t("bases.baseCreated", "Created {path}.", { path: made.path }));
      open(made.path);
      announceNewBase(folder, made.path);
    } catch (error) {
      onImported?.(errorMessage(error));
    }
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
      try { taken = await host.listPaths(); } catch { /* plan with what we know */ }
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
    if (!host.renameNote) return;
    setMaking(true);
    setInlineProblem("");
    try {
      const moved = await host.renameNote({ path: inline.path, newTitle: plan.title });
      setInline(null);
      onUndoChange?.({ kind: "rename", from: inline.path, to: moved.path, revision: moved.revision, path: moved.path });
      onMoved?.(moved, inline.path);
      setSelection({ kind: "note", path: moved.path });
      void load(parentFolder(inline.path));
      onImported?.(t("explorer.movedTo", "Moved to {path}. Links to it were updated.", { path: moved.path }));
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
    switch (command) {
      case "open": open(path); break;
      case "openBeside": openBeside?.(path); break;
      case "rename": if (isFolderPath(path) && hasFolderWrite) startFolderRename(path); else startRename(path); break;
      case "copyPath": void navigator.clipboard?.writeText(path); break;
      case "delete": if (isFolderPath(path) && hasFolderWrite) void beginFolderOp("delete", path); else void deleteFromRow(path); break;
      case "duplicate": onImported?.(t("explorer.duplicateUnavailable", "This host cannot duplicate a note yet.")); break;
      case "newNote": void createNoteIn(target); break;
      case "newNoteHere": void createNoteIn(path); break;
      case "newNoteFromTemplate": setTemplateFolder(target); break;
      case "newFolder": newFolderIn(target); break;
      case "newFolderHere": newFolderIn(path); break;
      case "newBase": void createBaseIn(target); break;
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
  // A base created from the Bases screen (or the New menu) arrives here:
  // expand its folder and put its name in rename mode, as for a new folder.
  useEffect(() => {
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<{ folder: string; path: string }>).detail;
      if (!detail?.path) return;
      setExpanded((all: Set<string>) => new Set(all).add(detail.folder));
      void load(detail.folder);
      const name = detail.path.slice(detail.path.lastIndexOf("/") + 1);
      setInline({ kind: "rename", parent: detail.folder, path: detail.path, value: inlineTitle(name) });
      setInlineProblem("");
    };
    window.addEventListener(NEW_BASE_CREATED, listener);
    return () => window.removeEventListener(NEW_BASE_CREATED, listener);
  }, [load]);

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
      dragCancelled.current = true;
      return;
    }
    if (key === "ArrowUp" || key === "ArrowDown" || key === "ArrowLeft" || key === "ArrowRight") {
      const next = nextSelection(visibleRows(), target, key);
      event.preventDefault();
      if (next.toggle) toggle(next.toggle);
      setSelection(next.selection);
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
      if (target.kind === "folder") { if (hasFolderWrite) void beginFolderOp("delete", target.path); }
      else void deleteFromRow(target.path);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && key.toLowerCase() === "n") {
      event.preventDefault();
      void createNoteIn(targetFolder(target, current));
    }
  }

  function folderCount(folder: string): number {
    return (listings.get(folder)?.entries ?? []).filter((entry) => entry.kind !== "folder").length;
  }

  function render(folder: string, depth: number): ReactNode {
    const listing = listings.get(folder);
    if (!listing) return <p className="tree-note" style={{ paddingLeft: depth * 14 + 8 }}>Loading…</p>;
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
      return <>{refreshNotice}<p className="tree-note" style={{ paddingLeft: depth * 14 + 26 }}>{t("explorer.emptyFolder", "Empty folder")}</p></>;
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
            return <li key={entry.path}><ExplorerInlineRow value={inline.value} depth={depth + 1}
              problem={inlineProblem} onCommit={(value) => void commitInline(value)}
              onCancel={() => { setInline(null); setInlineProblem(""); }} /></li>;
          }
          if (entry.kind === "folder") {
            const selected = selection?.path === entry.path;
            return <li key={entry.path}>
              <button type="button" className={`row tree-row${selected ? " is-selected" : ""}${dropFolder === entry.path ? " is-drop-target" : ""}`}
                aria-expanded={expanded.has(entry.path)} title={entry.path} data-explorer-folder={entry.path}
                data-note-count={folderCount(entry.path)} data-drop-folder={entry.path}
                draggable={hasFolderWrite}
                style={{ paddingLeft: depth * 14 + 6 }}
                onClick={() => { if (Date.now() < suppressClickUntil.current) return; setSelection({ kind: "folder", path: entry.path }); toggle(entry.path); }}
                onDragStart={(event) => {
                  if (!hasFolderWrite) { event.preventDefault(); return; }
                  dragCancelled.current = false;
                  draggingRef.current = entry.path;
                  setDragging(entry.path);
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("application/x-frostflake-path", entry.path);
                  event.dataTransfer.setData("text/plain", entry.path);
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
          const selected = selection?.path === entry.path;
          return <li key={entry.path} className="tree-file">
            <button type="button" className={`row tree-row${selected ? " is-selected" : ""}`}
              aria-current={entry.path === current} title={entry.path}
              data-open-path={entry.path} data-explorer-note={entry.path}
              data-drop-folder={parentFolder(entry.path)} disabled={disabled}
              aria-keyshortcuts={openBeside ? "Control+Enter" : undefined}
              draggable={editable && !!host.moveNote}
              onDragStart={(event) => {
                dragCancelled.current = false;
                draggingRef.current = entry.path;
                setDragging(entry.path);
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("application/x-frostflake-path", entry.path);
                event.dataTransfer.setData("text/plain", entry.path);
              }}
              onDragEnd={() => clearDrag()}
              onDragOver={(event) => { event.stopPropagation(); dragOver(event, parentFolder(entry.path)); }}
              onDrop={(event) => { event.stopPropagation(); void dropFiles(event, parentFolder(entry.path)); }}
              onKeyDown={(event) => {
                if (openBeside && event.ctrlKey && event.key === "Enter") { event.preventDefault(); openBeside(entry.path); }
              }}
              onClick={(event) => {
                if (Date.now() < suppressClickUntil.current) return;
                setSelection({ kind: "note", path: entry.path });
                if (event.ctrlKey && openBeside) openBeside(entry.path);
                else open(entry.path);
              }}>
              <Icon name={entry.kind === "base" || entry.kind === "sheet" ? "table"
                : entry.kind === "canvas" ? "canvas" : entry.kind === "drawing" ? "drawing" : "file"} />
              <span>{entry.kind === "drawing" ? drawingName(entry.name) : entry.name.replace(/\.(md|base|csv|canvas)$/i, "")}</span>
            </button>
          </li>;
        })}
        {listing.next && (
          <li>
            <button type="button" className="ghost tree-more" style={{ marginLeft: depth * 14 + 22 }}
              onClick={() => void load(folder, listing.next)}>{t("explorer.showMore", "Show more")}</button>
          </li>
        )}
        </ul>
      </>
    );
  }

  const caps: ExplorerMenuCaps = {
    canWrite: editable, hasDrawing: !!newDrawing, hasBeside: !!openBeside,
    noteCount: 0, hasFolderWrite, hasDuplicate: false,
  };
  return (
    <>
      <div className="explorer-actions">
        <NewMenu disabled={disabled} canWrite={editable} hasDrawing={!!newDrawing} hasBase={!!host.createBaseFile}
          onCommand={(command) => handleCommand.current(command, "")} />
      </div>
      {templateFolder !== null && <NewFromTemplateDialog host={host} folder={templateFolder}
        onClose={() => setTemplateFolder(null)}
        onCreated={(receipt, message) => { setTemplateFolder(null); void load(templateFolder); onImported?.(message); open(receipt.path); }} />}
      {host.importFolder && editable && (
        <div className="explorer-actions">
          <input ref={folderInput} type="file" multiple hidden
            {...({ webkitdirectory: "" } as Record<string, string>)}
            aria-label={t("files.importFolder", "Import a folder")}
            onChange={(event) => {
              const files = event.currentTarget.files;
              event.currentTarget.value = "";
              void importChosen(files);
            }} />
          <button type="button" className="ghost" disabled={disabled}
            onClick={() => folderInput.current?.click()}>
            <Icon name="folder" /><span>{t("files.importFolder", "Import a folder")}</span>
          </button>
        </div>
      )}
      <nav aria-label="Files" className={dragging || touchGhost ? "is-dragging" : ""}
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
            ? <p className="tree-note" style={{ paddingLeft: 26 }}>{t("explorer.noNotesYet", "No notes yet")}</p> : null;
        })()}</div>
        {render("", 0)}
        <div className={`explorer-empty${dropFolder === "" ? " is-drop-target" : ""}`}
          data-explorer-empty="root" aria-label={t("explorer.emptyArea", "Empty area")} />
      </nav>
      {folderConfirm && <FolderConfirmDialog text={folderConfirmText(folderConfirm.plan, folderConfirm.op)}
        problem={folderConfirm.problem} busy={making}
        onConfirm={() => void confirmFolderOp()} onCancel={() => setFolderConfirm(null)} />}
      {touchGhost && <div className="touch-drag-ghost" data-touch-drag-ghost aria-hidden="true"
        style={{ left: touchGhost.x, top: touchGhost.y }}>
        <Icon name="file" />
        <span>{touchGhost.label}</span>
      </div>}
    </>
  );
}

function inlineTitle(name: string): string {
  return name.replace(/\.excalidraw\.md$|(\.(md|base|csv|canvas|excalidraw))$/i, "");
}

export type ExplorerMode = "files" | "objects" | "tags";

const MODE_KEY = "pkm-explorer-mode";

function loadMode(): ExplorerMode {
  try {
    const mode = localStorage.getItem(MODE_KEY);
    return mode === "objects" || mode === "tags" ? mode : "files";
  } catch { return "files"; }
}

/** The object types, each opening its base; a type with no base yet can create its list. */
function ObjectsList({ host, types, current, open, refresh }: {
  host: NoteHost; types: ObjectType[]; current?: string; open: (path: string) => void; refresh: number;
}) {
  const [missing, setMissing] = useState<ObjectType | null>(null);
  const [creating, setCreating] = useState(false);
  const [problem, setProblem] = useState("");
  async function choose(type: ObjectType) {
    setProblem("");
    try {
      if (!(await host.listPaths()).includes(type.base)) {
        setMissing(type);
        return;
      }
    } catch { /* open it and let the base view say what is wrong */ }
    setMissing(null);
    open(type.base);
  }
  async function createList(type: ObjectType) {
    if (!host.ensureObjectBase || creating) return;
    setCreating(true);
    setProblem("");
    try {
      const base = await host.ensureObjectBase(type.name);
      setCreating(false);
      if (base.status === "failed") {
        setMissing(type);
        setProblem(base.message ?? t("objects.baseFailed", "The list could not be created."));
        return;
      }
      setMissing(null);
      if (base.status === "base_modified") {
        setProblem(t("objects.baseHandEdited", "{name}'s list was edited by hand, so it was left as it is.", { name: type.name }));
        open(type.base);
        return;
      }
      open(type.base);
    } catch (error) {
      setCreating(false);
      setMissing(type);
      setProblem(errorMessage(error));
    }
  }
  useEffect(() => { setMissing(null); setProblem(""); }, [refresh]);
  return (
    <nav aria-label="Objects">
      {types.length === 0 && <p className="tree-note">No object types yet. Add one in Settings → Objects.</p>}
      <ul className="tree">
        {types.map((type) => (
          <li key={type.name}>
            <button type="button" className="row tree-row" data-base={type.base} aria-current={type.base === current}
              style={{ paddingLeft: 10 }} onClick={() => void choose(type)}>
              <Icon name={iconFor(type.icon)} /><span>{type.name}</span>
            </button>
          </li>
        ))}
      </ul>
      {missing && <p className="tree-note" role="status">
        {t("objects.noBaseYet", "{name} has no list yet.", { name: missing.name })}
        {host.ensureObjectBase && <> <button type="button" className="secondary" disabled={creating}
          onClick={() => void createList(missing)}>
          {creating ? t("objects.creatingList", "Creating…") : t("objects.createList", "Create the {name} list", { name: missing.name })}
        </button></>}
        {!host.ensureObjectBase && <span> {t("objects.baseWithFirstObject", "It is created with the first object.")}</span>}
      </p>}
      {problem && <p className="tree-note" role="alert">{problem}</p>}
    </nav>
  );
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
        : <div className="row tag-row">{label}</div>}
    </li>;
  })}</ul>;
}

/** Tags and their notes. Renaming lives in Settings → Vault → Vault maintenance. */
function TagExplorer({ host, refresh, open }: { host: NoteHost; refresh: number; open: (path: string) => void }) {
  const [tree, setTree] = useState<VaultTags | null>(null);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [notes, setNotes] = useState<{ path: string; title: string }[] | null>(null);
  const [notesError, setNotesError] = useState("");

  const loadTree = useCallback(() => {
    let active = true;
    void host.tagTree?.().then((value) => {
      if (active) { setTree(value); setError(""); }
    }, (failure) => {
      if (active) setError(errorMessage(failure));
    });
    return () => { active = false; };
  }, [host]);

  useEffect(() => {
    const stop = loadTree();
    return () => { stop(); };
  }, [host, refresh, loadTree]);

  function select(name: string) {
    setSelected(name);
    setNotes(null);
    setNotesError("");
    if (!host.tagNotes) {
      setNotesError(t("explorer.tagListUnavailable", "This host cannot list tagged notes."));
      return;
    }
    void host.tagNotes(name).then(
      (paths) => setNotes(paths.map((path) => ({ path,
        title: path.split("/").pop()?.replace(/\.md$/i, "") ?? path })).sort((a, b) => a.title.localeCompare(b.title))),
      (failure) => setNotesError(errorMessage(failure)),
    );
  }

  return <nav aria-label={t("explorer.tags", "Tags")} aria-busy={!tree && !error}>
    {error && <p className="notice" role="alert">{error}</p>}
    {!tree && !error && <p role="status">{t("explorer.loadingTags", "Loading tags…")}</p>}
    {tree && (tree.tags.length ? <TagRows tags={tree.tags} selected={selected} onSelect={select} />
      : <p>{t("explorer.noTags", "No tags yet.")}</p>)}
    {selected && <section className="tag-notes" aria-label={t("explorer.taggedNotes", "Notes tagged #{tag}", { tag: selected })}>
      <h3>#{selected}</h3>
      {notesError && <p className="notice" role="alert">{notesError}</p>}
      {!notes && !notesError && <p role="status">{t("explorer.loadingTaggedNotes", "Loading notes…")}</p>}
      {notes?.length === 0 && <p>{t("explorer.noTaggedNotes", "No notes carry this tag yet.")}</p>}
      {!!notes?.length && <ul className="tree">
        {notes.map((hit) => <li key={hit.path}>
          <button type="button" className="row tree-row" data-tag-note={hit.path} onClick={() => open(hit.path)}>
            <Icon name="file" /><span>{hit.title}</span><small>{hit.path}</small>
          </button>
        </li>)}
      </ul>}
    </section>}
  </nav>;
}

/** Explorer modes are kept on this device. */
export function ExplorerPanel({ host, current, open, refresh = 0, disabled, canWrite = true, objects, newDrawing, openBeside, tools, onImported, onInlineProblem, onDeleted, onMoved }: {
  host: NoteHost;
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
  /** Files were imported by a drop: the shell refreshes the tree and says so. */
  onImported?: (path: string) => void;
  /** An inline row owns its own error; the shell clears its status line. */
  onInlineProblem?: () => void;
  /** A file was moved to the trash from a row (see `Explorer`). */
  onDeleted?: (path: string, trashPath?: string) => void;
  /** A note was moved or renamed in the tree. */
  onMoved?: (moved: Snapshot, from: string) => void;
}) {
  const [stored, setMode] = useState<ExplorerMode>(loadMode);
  // One last action for the whole Explorer: the menu and Ctrl+Z both reverse
  // it, and the label says which action it is. Deletes restore from Trash.
  const [undo, setUndo] = useState<ExplorerUndo | null>(null);
  const undoRef = useRef(undo);
  undoRef.current = undo;
  const undoing = useRef(false);
  const undoLabel = explorerUndoLabel(undo?.kind ?? null);
  const mode = stored === "objects" && objects ? "objects" : stored === "tags" && host.tagTree ? "tags" : "files";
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
    try {
      // Folder writes reverse by receipt. A failure leaves the receipt's
      // action visible: the tree changed, so nothing was retried silently.
      const call = folderUndoCall(action.kind, action.receiptId);
      if (call && host.undoFolder) {
        const receipt = await host.undoFolder(call.id);
        setUndo((current) => undoAfterWrite(current, action));
        if (action.kind !== "folder-delete" && receipt.from === action.to) {
          for (const entry of action.entries ?? []) {
            if (!entry.to.startsWith(receipt.from)) continue;
            const back = receipt.to + entry.to.slice(receipt.from.length);
            try { onMoved?.(await host.readNote(back), entry.to); }
            catch { /* A non-note file has no tab to retarget. */ }
          }
        }
        onImported?.(t("explorer.folderUndone", "{label}: {path}.",
          { label: explorerUndoLabel(action.kind), path: receipt.to }));
        return;
      }
      if (action.kind === "delete" && host.restoreFromTrash && action.trashPath) {
        const restored = await host.restoreFromTrash(action.trashPath);
        setUndo((current) => undoAfterWrite(current, action));
        onImported?.(t("trash.restored", "Restored {path}.", { path: restored.path }));
        return;
      }
      if (action.kind === "create" && host.deleteNote && action.revision) {
        const deleted = await host.deleteNote({ path: action.path, expectedRevision: action.revision });
        setUndo((current) => undoAfterWrite(current, action));
        onDeleted?.(action.path, deleted.trashPath);
        onImported?.(t("explorer.createUndone", "Removed the new note {path} to Trash.", { path: action.path }));
        return;
      }
      if ((action.kind === "move" || action.kind === "rename") && host.moveNote
        && action.from && action.to && action.revision) {
        const moved = await host.moveNote(action.to, action.revision, action.from);
        setUndo((current) => undoAfterWrite(current, action));
        onMoved?.(moved, action.to);
        onImported?.(t("explorer.moveUndone", "Move undone: {path}.", { path: moved.path }));
      }
    } catch (error) {
      // A stale revision or external edit refuses the undo; keep the action
      // visible so the user can decide, and say what happened.
      onImported?.(errorMessage(error));
    } finally {
      undoing.current = false;
    }
  }, [disabled, host, onImported, onDeleted, onMoved]);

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
  return (
    <section className="explorer" aria-label="Explorer">
      <div className="explorer-head">
        <h2 className="cap">Explorer</h2>
        <div className="seg" role="group" aria-label="Explorer mode">
          <button type="button" aria-pressed={mode === "files"} onClick={() => choose("files")}>Files</button>
          <button type="button" aria-pressed={mode === "tags"}
            disabled={!host.tagTree} onClick={() => choose("tags")}>{t("explorer.tags", "Tags")}</button>
          {objects && <button type="button" aria-pressed={mode === "objects"} onClick={() => choose("objects")}>Objects</button>}
        </div>
        {tools}
      </div>
      {undo && <p className="explorer-trash-notice" role="status">
        <button type="button" data-explorer-undo
          className={`secondary ${undo.kind === "delete" ? "trash-undo" : "explorer-undo"}`}
          disabled={disabled} onClick={() => void performUndo()}>{undo.kind === "delete" ? explorerDeleteNotice(t) : undoLabel}</button>
      </p>}
      {mode === "files"
        ? <Explorer host={host} current={current} refresh={refresh} disabled={disabled} canWrite={canWrite} open={open} openBeside={openBeside} newDrawing={newDrawing} onMoved={onMoved} onImported={onImported} onInlineProblem={onInlineProblem}
          onUndoChange={setUndo} undoLabel={undoLabel} onDeleted={(path, trashPath) => {
            onDeleted?.(path, trashPath);
            if (trashPath && host.restoreFromTrash) setUndo({ kind: "delete", path, trashPath });
          }} />
        : mode === "tags" ? <TagExplorer host={host} refresh={refresh} open={open} />
          : <ObjectsList host={host} types={objects ?? []} current={current} open={open} refresh={refresh} />}
    </section>
  );
}